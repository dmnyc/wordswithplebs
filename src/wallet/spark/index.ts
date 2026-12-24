/**
 * Spark Wallet Module
 *
 * Self-custodial Lightning & Spark (BTC + USDB) wallet integration
 * using @breeztech/breez-sdk-spark v0.29.x.
 */

import type {
  BreezSdk,
  ConversionOptions,
  Payment,
  PrepareLnurlPayRequest,
  PrepareSendPaymentRequest,
  SdkEvent,
  TokenBalance,
} from "@breeztech/breez-sdk-spark/web";
import {
  saveMnemonic,
  saveMnemonicCiphertext,
  getStoredMnemonic,
  setStoredMnemonic,
  loadMnemonic,
  hasMnemonic,
  deleteMnemonic,
} from "./storage";
import type { SparkPayment } from "../../types/wallet";

// --- USDB Stable Balance Constants (Spark Mainnet) ---
export const USDB_TOKEN_IDENTIFIER =
  "btkn1xgrvjwey5ngcagvap2dzzvsy4uk8ua9x69k82dwvt5e7ef9drm9qztux87";
export const USDB_LABEL = "USDB";
export const USDB_DECIMALS = 6;

// --- State ---
let _sdkInstance: BreezSdk | null = null;
let _wasmInitialized = false;
let _currentPubkey: string | null = null;
let _eventListenerId: string | null = null;

// Observable state (simple callbacks for React integration)
type StateListener = () => void;
const stateListeners: Set<StateListener> = new Set();

let _walletBalance: number | null = null;
let _usdbBalanceRaw: string | null = null;
let _usdbBalanceFormatted: string | null = null;
let _stableBalanceActive = false;
let _sparkAddress: string | null = null;
let _walletInitialized = false;
let _sparkLoading = false;
let _lightningAddress: string | null = null;
let _recentPayments: SparkPayment[] = [];
let _hasSynced = false;
/** The first sync gave up, so the balance is unknown rather than on its way. */
let _syncFailed = false;
/**
 * Whether this session has downloaded the payment history. Tracked apart from
 * `_hasSynced`: the SDK saves the balance first, and after a reload it can
 * report "synced" with none of the payments saved.
 */
export type SparkHistorySync = "syncing" | "synced" | "failed";
let _historySync: SparkHistorySync = "syncing";
/** Goes up whenever the saved payments may have changed. */
let _historyVersion = 0;
let _firstSync: { sdk: BreezSdk; promise: Promise<void> } | null = null;
/** How long the first sync may take before the wallet counts as unreachable. */
const FIRST_SYNC_MAX_MS = 30_000;
/**
 * How long the payment history may take. The SDK downloads it 50 payments at a
 * time, oldest first, so a wallet with years of them needs minutes.
 */
const HISTORY_SYNC_MAX_MS = 600_000;
/** Waits before each attempt, for a sync that fails outright. */
const FIRST_SYNC_ATTEMPTS_MS = [0, 3_000, 8_000];

function notifyListeners() {
  stateListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* ignore */
    }
  });
}

// --- Pure Token & Payment Helpers (exported for UI and unit tests) ---

/**
 * Format raw integer token base units into a human-readable decimal string
 * without floating-point precision loss.
 * Examples (decimals=6): 0n -> "0.00", 12500000n -> "12.50", 1234567n -> "1.234567"
 */
export function formatTokenAmount(
  rawUnits: bigint | string | number,
  decimals: number = USDB_DECIMALS,
  minFractionDigits = 2,
): string {
  if (typeof rawUnits === "number" && !Number.isFinite(rawUnits)) {
    throw new Error("Token amount must be a finite number");
  }
  const value =
    typeof rawUnits === "bigint"
      ? rawUnits
      : BigInt(
          typeof rawUnits === "number" ? Math.trunc(rawUnits) : rawUnits || "0",
        );

  const negative = value < 0n;
  const abs = negative ? -value : value;

  if (decimals <= 0) {
    return `${negative ? "-" : ""}${abs.toString()}`;
  }

  const divisor = 10n ** BigInt(decimals);
  const whole = abs / divisor;
  const fraction = abs % divisor;

  const fullFraction = fraction.toString().padStart(decimals, "0");
  // Trim trailing zeros down to minFractionDigits
  const minDigits = Math.min(Math.max(0, minFractionDigits), decimals);
  let trimmed = fullFraction.replace(/0+$/, "");
  if (trimmed.length < minDigits) {
    trimmed = trimmed.padEnd(minDigits, "0");
  }

  const sign = negative ? "-" : "";
  return trimmed.length > 0
    ? `${sign}${whole.toString()}.${trimmed}`
    : `${sign}${whole.toString()}`;
}

/**
 * Parse a human-readable token decimal string (e.g. "5.25" or ".5") into exact integer
 * base units (bigint) for the given number of decimals.
 */
export function parseTokenAmount(
  amountStr: string,
  decimals: number = USDB_DECIMALS,
): bigint {
  const cleaned = amountStr.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^(\d+(\.\d+)?|\.\d+)$/.test(cleaned)) {
    throw new Error("Please enter a valid positive amount");
  }

  const [rawWhole, fracPart = ""] = cleaned.split(".");
  const wholePart = rawWhole || "0";
  if (fracPart.length > decimals) {
    throw new Error(`Amount can have at most ${decimals} decimal places`);
  }

  const paddedFrac = fracPart.padEnd(decimals, "0");
  const raw = BigInt(`${wholePart}${paddedFrac}`);
  if (raw <= 0n) {
    throw new Error("Amount must be greater than 0");
  }
  return raw;
}

/**
 * Extract USDB token balance from GetInfoResponse.tokenBalances (supports both Map and plain object).
 */
export function extractUsdbBalance(
  tokenBalances:
    | Map<string, TokenBalance>
    | Record<string, TokenBalance>
    | undefined
    | null,
): { raw: bigint; formatted: string; decimals: number } | null {
  if (!tokenBalances) return null;

  let entry: TokenBalance | undefined;
  if (tokenBalances instanceof Map) {
    entry = tokenBalances.get(USDB_TOKEN_IDENTIFIER);
    if (!entry) {
      for (const value of tokenBalances.values()) {
        if (value?.tokenMetadata?.ticker?.toUpperCase() === USDB_LABEL) {
          entry = value;
          break;
        }
      }
    }
  } else if (typeof tokenBalances === "object") {
    entry = tokenBalances[USDB_TOKEN_IDENTIFIER];
    if (!entry) {
      for (const value of Object.values(tokenBalances)) {
        if (value?.tokenMetadata?.ticker?.toUpperCase() === USDB_LABEL) {
          entry = value;
          break;
        }
      }
    }
  }

  if (!entry) return null;

  const decimals = entry.tokenMetadata?.decimals ?? USDB_DECIMALS;
  const raw =
    typeof entry.balance === "bigint"
      ? entry.balance
      : BigInt(entry.balance ?? 0);
  return {
    raw,
    formatted: formatTokenAmount(raw, decimals, 2),
    decimals,
  };
}

/**
 * Extract Lightning/Spark preimage from a Breez SDK 0.29 Payment.
 */
export function extractPaymentPreimage(payment: Payment | undefined): string {
  if (!payment?.details) return "";
  if (
    payment.details.type === "lightning" ||
    payment.details.type === "spark"
  ) {
    return payment.details.htlcDetails?.preimage || "";
  }
  return "";
}

/**
 * Map a Breez SDK 0.29 Payment to our internal SparkPayment representation.
 * Handles BTC (Lightning, Spark, on-chain) and Spark tokens (including USDB).
 */
export function mapSdkPayment(p: Payment): SparkPayment {
  const isIncoming = p.paymentType === "receive";

  let timestamp = Number(p.timestamp || Math.floor(Date.now() / 1000));
  if (timestamp > 4102444800) {
    timestamp = Math.floor(timestamp / 1000);
  }

  const status: SparkPayment["status"] =
    p.status === "completed"
      ? "succeeded"
      : p.status === "failed"
        ? "failed"
        : "pending";

  const details = p.details;
  // Two different things carry conversion data. A payment whose own details
  // have `conversionInfo` IS a conversion step: sats or tokens moving to or
  // from the conversion pool inside your wallet, a swap. A payment with only
  // `conversionDetails` is a real payment to or from someone else that was
  // converted on the way (e.g. a Lightning receive auto-converted to USDB).
  const isSwap = Boolean(
    details && "conversionInfo" in details && details.conversionInfo !== undefined,
  );
  const wasConverted = !isSwap && Boolean(p.conversionDetails?.conversions?.length);
  const autoConversion =
    isSwap &&
    details &&
    "conversionInfo" in details &&
    details.conversionInfo?.type === "amm" &&
    details.conversionInfo.purpose?.type === "autoConversion";
  const swapNote = autoConversion ? "Auto-converted" : "Swap";

  // Token payment (e.g., USDB)
  if (details?.type === "token") {
    const decimals = details.metadata?.decimals ?? USDB_DECIMALS;
    const ticker =
      details.metadata?.ticker ||
      (details.metadata?.identifier === USDB_TOKEN_IDENTIFIER
        ? USDB_LABEL
        : "TOKEN");
    const rawAmount =
      typeof p.amount === "bigint" ? p.amount : BigInt(p.amount ?? 0);
    const formatted = formatTokenAmount(rawAmount, decimals, 2);

    // Only a real memo; the list titles token rows itself (WalletSettings).
    const description = details.invoiceDetails?.description || undefined;

    return {
      id: p.id || details.txHash || String(Date.now()),
      type: isIncoming ? "incoming" : "outgoing",
      amountSats: 0,
      description,
      invoice: details.invoiceDetails?.invoice || undefined,
      txId: details.txHash || undefined,
      createdAt: timestamp,
      status,
      asset: "token",
      tokenIdentifier: details.metadata?.identifier,
      tokenTicker: ticker,
      tokenDecimals: decimals,
      tokenAmountRaw: rawAmount.toString(),
      tokenAmountFormatted: formatted,
      isSwap,
      conversionNote: isSwap
        ? swapNote
        : wasConverted
          ? isIncoming
            ? `Converted from ${ticker}`
            : `Paid with ${ticker}`
          : undefined,
    };
  }

  // BTC / Lightning / Spark / Deposit / Withdraw payment
  const amountSats = Number(p.amount ?? 0n);
  const feesNum = Number(p.fees ?? 0n);
  const feesSats = feesNum > 0 ? feesNum : undefined;

  let description: string | undefined;
  let invoice: string | undefined;
  let preimage: string | undefined;
  let paymentHash: string | undefined;
  let lnAddress: string | undefined;
  let zapRequestJson: string | undefined;
  let txId: string | undefined;
  let onchainAddress: string | undefined;

  if (details?.type === "lightning") {
    description =
      details.lnurlReceiveMetadata?.senderComment ||
      details.lnurlPayInfo?.comment ||
      details.description ||
      undefined;
    invoice = details.invoice || undefined;
    preimage = details.htlcDetails?.preimage;
    paymentHash = details.htlcDetails?.paymentHash;
    lnAddress = details.lnurlPayInfo?.lnAddress || undefined;
    zapRequestJson = details.lnurlReceiveMetadata?.nostrZapRequest;
  } else if (details?.type === "spark") {
    description = details.invoiceDetails?.description || undefined;
    invoice = details.invoiceDetails?.invoice || undefined;
    preimage = details.htlcDetails?.preimage;
    paymentHash = details.htlcDetails?.paymentHash;
  } else if (details?.type === "deposit") {
    description = "On-chain deposit";
    txId = details.txId || undefined;
  } else if (details?.type === "withdraw") {
    description = "On-chain withdrawal";
    txId = details.txId || undefined;
    onchainAddress = details.destinationAddress || undefined;
  }

  return {
    id: p.id || paymentHash || String(Date.now()),
    type: isIncoming ? "incoming" : "outgoing",
    amountSats: Number.isFinite(amountSats) ? amountSats : 0,
    feesSats,
    description,
    invoice,
    preimage,
    paymentHash,
    lnAddress,
    txId,
    onchainAddress,
    createdAt: timestamp,
    status,
    asset: "btc",
    zapRequestJson,
    isSwap,
    conversionNote: isSwap
      ? swapNote
      : wasConverted
        ? isIncoming
          ? `Converted to ${USDB_LABEL}`
          : `Paid with ${USDB_LABEL}`
        : undefined,
  };
}

// --- Public State Accessors ---
export function getSparkState() {
  return {
    balance: _walletBalance,
    usdbBalanceRaw: _usdbBalanceRaw,
    usdbBalanceFormatted: _usdbBalanceFormatted,
    stableBalanceActive: _stableBalanceActive,
    sparkAddress: _sparkAddress,
    initialized: _walletInitialized,
    loading: _sparkLoading,
    lightningAddress: _lightningAddress,
    recentPayments: _recentPayments,
    syncFailed: _syncFailed,
    historySync: _historySync,
    historyVersion: _historyVersion,
  };
}

export function subscribeToSparkState(listener: StateListener): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

// --- Event Callback System ---
type SparkEventCallback = (event: SdkEvent) => void;
const _eventCallbacks: SparkEventCallback[] = [];

export function onSparkEvent(callback: SparkEventCallback): () => void {
  _eventCallbacks.push(callback);
  return () => {
    const index = _eventCallbacks.indexOf(callback);
    if (index > -1) {
      _eventCallbacks.splice(index, 1);
    }
  };
}

/**
 * Dynamically import bip39 with Buffer polyfill
 */
async function getBip39(): Promise<{
  generateMnemonic: (strength?: number) => string;
}> {
  if (typeof globalThis !== "undefined" && !(globalThis as { Buffer?: unknown }).Buffer) {
    const { Buffer } = await import("buffer");
    (globalThis as { Buffer?: unknown }).Buffer = Buffer;
  }
  const bip39 = await import("bip39");
  return bip39;
}

/**
 * Validate mnemonic format
 */
function validateMnemonic(mnemonic: string): boolean {
  const words = mnemonic.trim().split(/\s+/);
  const validWordCounts = [12, 15, 18, 21, 24];

  if (!validWordCounts.includes(words.length)) {
    console.warn("[Spark] Invalid mnemonic word count:", words.length);
    return false;
  }

  for (const word of words) {
    if (!/^[a-z]+$/.test(word)) {
      console.warn("[Spark] Invalid mnemonic word:", word);
      return false;
    }
  }

  return true;
}

/**
 * Initialize the WASM module
 */
async function initWasm(): Promise<void> {
  if (_wasmInitialized) return;

  try {
    const { default: init } = await import("@breeztech/breez-sdk-spark/web");
    await init();
    _wasmInitialized = true;
    console.log("[Spark] WASM module initialized");
  } catch (error) {
    console.error("[Spark] Failed to initialize WASM:", error);
    throw error;
  }
}

/**
 * Helper to add timeout to promises
 */
function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  operation: string,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(`${operation} timed out after ${timeoutMs / 1000}s`),
          ),
        timeoutMs,
      ),
    ),
  ]);
}

function upsertRecentPayment(payment: SparkPayment) {
  const existingIdx = _recentPayments.findIndex((p) => p.id === payment.id);
  if (existingIdx >= 0) {
    const next = [..._recentPayments];
    next[existingIdx] = payment;
    _recentPayments = next;
  } else {
    _recentPayments = [payment, ..._recentPayments].slice(0, 30);
  }
}

/**
 * Set up SDK event listener - CRITICAL: must be called immediately after connect
 */
async function setupEventListener(): Promise<void> {
  if (!_sdkInstance) return;

  const listener = {
    onEvent: (event: SdkEvent) => {
      switch (event.type) {
        case "paymentSucceeded":
        case "paymentPending":
        case "paymentFailed":
        case "paymentMetadataUpdated": {
          const payment = mapSdkPayment(event.payment);
          upsertRecentPayment(payment);
          _historyVersion++;
          if (event.type === "paymentSucceeded") {
            refreshBalanceInternal();
          }
          notifyListeners();
          break;
        }
        case "synced": {
          void markSynced();
          break;
        }
        case "lightningAddressChanged": {
          _lightningAddress =
            event.lightningAddress?.lightningAddress ?? null;
          notifyListeners();
          break;
        }
        case "stableBalanceConversionFailed": {
          console.warn(
            "[Spark] Stable balance conversion failed:",
            event.error,
            event.retryInSecs ? `(retrying in ${event.retryInSecs}s)` : "",
          );
          break;
        }
        default:
          break;
      }

      // Notify external callbacks
      _eventCallbacks.forEach((callback) => {
        try {
          callback(event);
        } catch {
          /* ignore */
        }
      });
    },
  };

  _eventListenerId = await _sdkInstance.addEventListener(listener);
}

/** A full sync the app asked for has finished, payments included. */
async function markHistorySynced(): Promise<void> {
  _historySync = "synced";
  await markSynced();
}

async function markSynced(): Promise<void> {
  _hasSynced = true;
  _syncFailed = false;
  _historyVersion++;
  await Promise.all([refreshBalanceInternal(), refreshUserSettingsInternal()]);
}

/**
 * Sync a wallet this session hasn't synced yet. On a new device its balance is
 * and history are unknown until then, so this keeps trying, and says so if it
 * can't. A sync that finishes after that still counts.
 */
function startFirstSync(): Promise<void> {
  const sdk = _sdkInstance;
  if (!sdk || _historySync === "synced") return Promise.resolve();
  if (_firstSync?.sdk === sdk) return _firstSync.promise;

  _syncFailed = false;
  _historySync = "syncing";
  notifyListeners();
  const waiting = () => _sdkInstance === sdk && _historySync !== "synced";
  const giveUp = () => {
    if (_firstSync !== mine) return;
    _firstSync = null; // the next try starts afresh
    if (!waiting()) return;
    if (!_hasSynced) _syncFailed = true;
    _historySync = "failed";
    notifyListeners();
  };
  // With the balance in, the rest of a long history may take its time.
  const balanceTimer = setTimeout(() => {
    if (!_hasSynced) giveUp();
  }, FIRST_SYNC_MAX_MS);
  const historyTimer = setTimeout(giveUp, HISTORY_SYNC_MAX_MS);
  const run = async () => {
    for (const wait of FIRST_SYNC_ATTEMPTS_MS) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (!waiting()) return;
      try {
        await sdk.syncWallet({});
        if (_sdkInstance === sdk) await markHistorySynced();
        return;
      } catch (e) {
        console.warn("[Spark] First sync failed:", e);
      }
    }
  };
  const mine = {
    sdk,
    promise: run().finally(() => {
      clearTimeout(balanceTimer);
      clearTimeout(historyTimer);
      giveUp();
    }),
  };
  _firstSync = mine;
  return mine.promise;
}

/**
 * Internal balance refresh - NEVER use ensureSynced: true (causes 30+ second hangs)
 */
async function refreshBalanceInternal(): Promise<void> {
  if (!_sdkInstance) return;
  try {
    const info = await _sdkInstance.getInfo({ ensureSynced: false });
    const nextBalance = Number(info.balanceSats ?? 0);
    const usdb = extractUsdbBalance(info.tokenBalances);

    if (Number.isFinite(nextBalance)) {
      if (!(nextBalance === 0 && !usdb && !_hasSynced)) {
        _walletBalance = nextBalance;
      }
    }

    if (usdb) {
      _usdbBalanceRaw = usdb.raw.toString();
      _usdbBalanceFormatted = usdb.formatted;
    } else if (_hasSynced || _stableBalanceActive) {
      _usdbBalanceRaw = "0";
      _usdbBalanceFormatted = "0.00";
    }

    notifyListeners();
  } catch (error) {
    console.error("[Spark] Failed to refresh balance:", error);
    if (_hasSynced && _walletBalance === null) {
      _syncFailed = true;
      notifyListeners();
    }
  }
}

/**
 * Read persisted Spark user settings (e.g., whether USDB Stable Balance is active)
 */
async function refreshUserSettingsInternal(): Promise<void> {
  if (!_sdkInstance) return;
  try {
    const settings = await _sdkInstance.getUserSettings();
    _stableBalanceActive = settings.stableBalanceActiveLabel === USDB_LABEL;
    notifyListeners();
  } catch (error) {
    console.debug("[Spark] Could not read user settings:", error);
  }
}

/**
 * Extract lightning address string from SDK response
 */
function extractLightningAddressString(addr: unknown): string | null {
  if (!addr) return null;
  if (typeof addr === "string") return addr;

  if (typeof addr === "object" && addr !== null) {
    const obj = addr as Record<string, unknown>;
    const possibleKeys = [
      "lightningAddress",
      "lightning_address",
      "address",
      "lnAddress",
    ];

    for (const key of possibleKeys) {
      if (typeof obj[key] === "string") return obj[key] as string;
    }

    for (const value of Object.values(obj)) {
      if (typeof value === "string" && value.includes("@")) {
        return value;
      }
    }
  }

  return null;
}

/**
 * Fetch lightning address from SDK
 */
async function fetchLightningAddress(): Promise<void> {
  if (!_sdkInstance) return;

  try {
    const addr = await _sdkInstance.getLightningAddress();
    const address = extractLightningAddressString(addr);
    if (address) {
      _lightningAddress = address;
      notifyListeners();
      console.log("[Spark] Lightning address:", address);
    }
  } catch (error) {
    console.debug("[Spark] No lightning address available:", error);
  }
}

/**
 * Initialize the Breez SDK (v0.29.x with USDB Stable Balance support) and connect the wallet
 * @param pubkey User's Nostr public key
 * @param mnemonic BIP39 mnemonic
 * @param apiKey Breez API key
 */
export async function initializeSdk(
  pubkey: string,
  mnemonic: string,
  apiKey: string,
): Promise<boolean> {
  if (_currentPubkey === pubkey && _sdkInstance) {
    console.log("[Spark] SDK already initialized for this pubkey");
    return true;
  }

  try {
    _sparkLoading = true;
    notifyListeners();

    await disconnectWallet();
    await initWasm();

    const { defaultConfig, SdkBuilder } =
      await import("@breeztech/breez-sdk-spark/web");

    const config = defaultConfig("mainnet");
    config.apiKey = apiKey;
    config.privateEnabledDefault = true;
    // Configure USDB Stable Balance support. Omit defaultActiveLabel so existing
    // BTC wallets stay in sats unless the user opts into USDB via Wallet Settings
    // (persisted user settings automatically take precedence across restarts).
    config.stableBalanceConfig = {
      tokens: [
        {
          label: USDB_LABEL,
          tokenIdentifier: USDB_TOKEN_IDENTIFIER,
        },
      ],
    };

    const cleanMnemonic = mnemonic.trim().toLowerCase().replace(/\s+/g, " ");

    let builder = SdkBuilder.new(config, {
      type: "mnemonic",
      mnemonic: cleanMnemonic,
    });
    builder = await builder.withDefaultStorage("wordswithzaps-spark");
    const building = builder.build();
    try {
      _sdkInstance = await withTimeout(building, 15000, "SDK connect");
    } catch (err) {
      // The build keeps going after the timeout; shut it down if it finishes
      // so it doesn't run on unreferenced.
      building.then((sdk) => sdk.disconnect()).catch(() => {});
      throw err;
    }

    _currentPubkey = pubkey;

    // CRITICAL: Set up event listener immediately after connect
    await setupEventListener();

    // Load cached user settings & balance immediately without blocking on full sync
    await Promise.all([
      refreshUserSettingsInternal(),
      refreshBalanceInternal(),
    ]);

    _walletInitialized = true;
    console.log("[Spark] SDK initialized, starting background sync...");
    notifyListeners();

    // Background sync - don't await
    void startFirstSync();

    // Fetch lightning address in background
    fetchLightningAddress().catch(() => {});

    return true;
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error("[Spark] Failed to initialize SDK:", errorMessage, error);
    _walletInitialized = false;
    // If setup failed after connecting, disconnect rather than orphan the SDK.
    const orphan = _sdkInstance;
    _sdkInstance = null;
    orphan?.disconnect().catch(() => {});
    _currentPubkey = null;
    notifyListeners();
    throw new Error(`Spark SDK initialization failed: ${errorMessage}`);
  } finally {
    _sparkLoading = false;
    notifyListeners();
  }
}

/**
 * Create a new wallet with generated mnemonic
 */
export async function createAndConnectWallet(
  pubkey: string,
  apiKey: string,
): Promise<string> {
  const { generateMnemonic } = await getBip39();
  const newMnemonic = generateMnemonic(128); // 12 words

  await saveMnemonic(pubkey, newMnemonic);

  try {
    await initializeSdk(pubkey, newMnemonic, apiKey);
  } catch (error) {
    deleteMnemonic(pubkey);
    throw error;
  }

  return newMnemonic;
}

/**
 * Connect wallet using stored mnemonic
 */
export async function connectWallet(
  pubkey: string,
  apiKey: string,
): Promise<boolean> {
  const mnemonic = await loadMnemonic(pubkey);
  if (!mnemonic) {
    console.warn("[Spark] No mnemonic found in local storage for this pubkey");
    return false;
  }

  if (!validateMnemonic(mnemonic)) {
    console.error("[Spark] Loaded mnemonic is invalid");
    deleteMnemonic(pubkey);
    return false;
  }

  await initializeSdk(pubkey, mnemonic, apiKey);
  return true;
}

/**
 * Import existing mnemonic and connect
 */
export async function importAndConnectWallet(
  pubkey: string,
  mnemonic: string,
  apiKey: string,
  /** The same mnemonic already encrypted to the user, to skip a signer request. */
  ciphertext?: string,
): Promise<boolean> {
  if (!validateMnemonic(mnemonic)) {
    throw new Error("Invalid mnemonic phrase");
  }

  const before = getStoredMnemonic(pubkey);
  if (ciphertext) saveMnemonicCiphertext(pubkey, ciphertext);
  else await saveMnemonic(pubkey, mnemonic);

  try {
    await initializeSdk(pubkey, mnemonic, apiKey);
  } catch (error) {
    // Put back a wallet that was already saved here. One from an online backup
    // stays saved, so it can be tried again without another signer request.
    if (before !== null) setStoredMnemonic(pubkey, before);
    else if (!ciphertext) deleteMnemonic(pubkey);
    throw error;
  }

  return true;
}

/**
 * Disconnect wallet
 */
export async function disconnectWallet(): Promise<void> {
  try {
    if (_sdkInstance) {
      if (_eventListenerId) {
        try {
          await _sdkInstance.removeEventListener(_eventListenerId);
        } catch {
          /* ignore */
        }
        _eventListenerId = null;
      }
      try {
        await _sdkInstance.disconnect();
      } catch {
        /* ignore */
      }
    }
  } finally {
    _sdkInstance = null;
    _currentPubkey = null;
    _walletBalance = null;
    _usdbBalanceRaw = null;
    _usdbBalanceFormatted = null;
    _stableBalanceActive = false;
    _sparkAddress = null;
    _walletInitialized = false;
    _lightningAddress = null;
    _recentPayments = [];
    _hasSynced = false;
    _syncFailed = false;
    _historySync = "syncing";
    _historyVersion++;
    _firstSync = null;
    notifyListeners();
  }
}

/**
 * Check if wallet is initialized
 */
export function isSparkInitialized(): boolean {
  return _walletInitialized && _sdkInstance !== null;
}

/**
 * Get whether Stable Balance (USDB) is currently enabled
 */
export function isStableBalanceEnabled(): boolean {
  return _stableBalanceActive;
}

/**
 * Refresh Stable Balance / user settings from SDK
 */
export async function refreshSparkUserSettings(): Promise<boolean> {
  await refreshUserSettingsInternal();
  return _stableBalanceActive;
}

/**
 * Enable or disable USDB Stable Balance mode.
 * When enabled, incoming payments automatically convert to USDB and outgoing
 * BTC/Lightning payments automatically convert from USDB if sats are insufficient.
 * When disabled, the SDK converts USDB back to sats.
 */
export async function setStableBalanceEnabled(
  enabled: boolean,
): Promise<boolean> {
  if (!_sdkInstance) throw new Error("Spark SDK not initialized");

  try {
    _sparkLoading = true;
    notifyListeners();

    await withTimeout(
      _sdkInstance.updateUserSettings({
        stableBalanceActiveLabel: enabled
          ? { type: "set", label: USDB_LABEL }
          : { type: "unset" },
      }),
      20000,
      "Update Stable Balance setting",
    );

    await refreshUserSettingsInternal();
    await refreshBalanceInternal();
    return _stableBalanceActive;
  } catch (error) {
    console.error("[Spark] Failed to update Stable Balance setting:", error);
    throw error;
  } finally {
    _sparkLoading = false;
    notifyListeners();
  }
}

/**
 * Get current balance (sats) and refresh USDB token balance
 * @param forceSync If true, waits for wallet sync before returning balance
 */
export async function getSparkBalance(
  forceSync = false,
): Promise<number | null> {
  if (!_sdkInstance) throw new Error("Spark SDK not initialized");

  if (forceSync) {
    try {
      console.log("[Spark] Force syncing wallet...");
      await withTimeout<unknown>(
        _historySync === "synced" ? _sdkInstance.syncWallet({}) : startFirstSync(),
        10000,
        "Force sync",
      );
      _historyVersion++;
      console.log("[Spark] Sync complete");
    } catch (e) {
      console.warn("[Spark] Force sync failed/timed out:", e);
    }
  }

  await refreshBalanceInternal();
  return _walletBalance ?? null;
}

export interface SendSparkPaymentOptions {
  /** Spark token identifier (e.g. USDB_TOKEN_IDENTIFIER) when sending tokens */
  tokenIdentifier?: string;
  /** Exact raw token base units (bigint) when sending tokens */
  tokenAmountUnits?: bigint;
  /** Optional inline conversion options (e.g. toBitcoin / fromBitcoin) */
  conversionOptions?: ConversionOptions;
}

export interface ParsedSparkInputSummary {
  type:
    | "sparkAddress"
    | "sparkInvoice"
    | "lightningAddress"
    | "lnurlPay"
    | "bolt11Invoice"
    | "bitcoinAddress"
    | "other";
  hasEmbeddedAmount: boolean;
  isUsdb: boolean;
  formattedAmount?: string;
}

/**
 * Parse a payment string with the Breez SDK so the UI can accurately distinguish
 * plain Spark addresses from USDB/BTC Spark invoices (both are bech32m spark1.../sp1...).
 */
export async function parseSparkPaymentInput(
  input: string,
): Promise<ParsedSparkInputSummary | null> {
  if (!_sdkInstance) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  try {
    const parsed = await _sdkInstance.parse(trimmed);
    if (parsed.type === "sparkAddress") {
      return { type: "sparkAddress", hasEmbeddedAmount: false, isUsdb: false };
    }
    if (parsed.type === "sparkInvoice") {
      const isUsdb = parsed.tokenIdentifier === USDB_TOKEN_IDENTIFIER;
      const hasEmbeddedAmount =
        parsed.amount !== undefined && BigInt(parsed.amount) > 0n;
      const formattedAmount = hasEmbeddedAmount
        ? isUsdb
          ? `$${formatTokenAmount(parsed.amount!, USDB_DECIMALS, 2)} USDB`
          : `${Number(parsed.amount!).toLocaleString()} sats`
        : undefined;
      return {
        type: "sparkInvoice",
        hasEmbeddedAmount,
        isUsdb,
        formattedAmount,
      };
    }
    if (parsed.type === "lightningAddress") {
      return {
        type: "lightningAddress",
        hasEmbeddedAmount: false,
        isUsdb: false,
      };
    }
    if (parsed.type === "lnurlPay") {
      return { type: "lnurlPay", hasEmbeddedAmount: false, isUsdb: false };
    }
    if (parsed.type === "bolt11Invoice") {
      const hasEmbeddedAmount =
        parsed.amountMsat !== undefined && Number(parsed.amountMsat) > 0;
      const formattedAmount = hasEmbeddedAmount
        ? `${Math.ceil(Number(parsed.amountMsat) / 1000).toLocaleString()} sats`
        : undefined;
      return {
        type: "bolt11Invoice",
        hasEmbeddedAmount,
        isUsdb: false,
        formattedAmount,
      };
    }
    if (parsed.type === "bitcoinAddress") {
      return { type: "bitcoinAddress", hasEmbeddedAmount: false, isUsdb: false };
    }
    return { type: "other", hasEmbeddedAmount: false, isUsdb: false };
  } catch {
    return null;
  }
}

/**
 * Send payment to BOLT11 invoice, LNURL, Lightning address, Spark address,
 * Spark invoice (BTC or USDB), or Bitcoin address.
 */
export async function sendSparkPayment(
  destination: string,
  amountSats?: number,
  comment?: string,
  options?: SendSparkPaymentOptions,
): Promise<{ preimage: string }> {
  if (!_sdkInstance) throw new Error("Spark SDK not initialized");

  const trimmed = destination.trim();
  const validAmountSats =
    amountSats !== undefined && Number.isFinite(amountSats) && amountSats > 0
      ? amountSats
      : undefined;

  try {
    _sparkLoading = true;
    notifyListeners();

    const parsedInput = await _sdkInstance.parse(trimmed);
    const usdbBalanceUnits =
      _usdbBalanceRaw && /^-?\d+$/.test(_usdbBalanceRaw)
        ? BigInt(_usdbBalanceRaw)
        : 0n;
    const hasUsdb = usdbBalanceUnits > 0n;

    const isTokenPayment =
      Boolean(options?.tokenIdentifier) ||
      (parsedInput.type === "sparkInvoice" &&
        Boolean(parsedInput.tokenIdentifier));

    // Derive required BTC sats from either explicit amountSats or invoice-embedded amount
    let requiredBtcSats = validAmountSats;
    if (requiredBtcSats === undefined && !isTokenPayment) {
      if (parsedInput.type === "bolt11Invoice" && parsedInput.amountMsat) {
        const msat = Number(parsedInput.amountMsat);
        if (Number.isFinite(msat) && msat > 0) {
          requiredBtcSats = Math.ceil(msat / 1000);
        }
      } else if (
        parsedInput.type === "sparkInvoice" &&
        !parsedInput.tokenIdentifier &&
        parsedInput.amount
      ) {
        const sats = Number(parsedInput.amount);
        if (Number.isFinite(sats) && sats > 0) {
          requiredBtcSats = sats;
        }
      }
    }

    const needsInlineUsdbToBtc =
      !options?.conversionOptions &&
      !isTokenPayment &&
      !_stableBalanceActive &&
      hasUsdb &&
      _walletBalance !== null &&
      requiredBtcSats !== undefined &&
      _walletBalance < requiredBtcSats;

    const effectiveConversionOptions: ConversionOptions | undefined =
      options?.conversionOptions ??
      (needsInlineUsdbToBtc
        ? {
            conversionType: {
              type: "toBitcoin",
              fromTokenIdentifier: USDB_TOKEN_IDENTIFIER,
            },
          }
        : undefined);

    // Handle Lightning address / LNURL-pay
    if (
      parsedInput.type === "lightningAddress" ||
      parsedInput.type === "lnurlPay"
    ) {
      if (validAmountSats === undefined) {
        throw new Error("Amount is required for Lightning address payments");
      }

      const paymentTimeoutMs =
        _stableBalanceActive || effectiveConversionOptions ? 35000 : 20000;

      const payRequest =
        parsedInput.type === "lightningAddress"
          ? parsedInput.payRequest
          : parsedInput;

      const prepareReq: PrepareLnurlPayRequest = {
        payRequest,
        amount: BigInt(Math.round(validAmountSats)),
        ...(comment ? { comment } : {}),
        ...(effectiveConversionOptions
          ? { conversionOptions: effectiveConversionOptions }
          : {}),
      };

      const prepareResponse = await withTimeout(
        _sdkInstance.prepareLnurlPay(prepareReq),
        20000,
        "Prepare LNURL payment",
      );

      const result = await withTimeout(
        _sdkInstance.lnurlPay({ prepareResponse }),
        paymentTimeoutMs,
        "LNURL payment",
      );

      await refreshBalanceInternal();
      return { preimage: extractPaymentPreimage(result.payment) };
    }

    // Handle BOLT11 invoice, Spark address, Spark invoice (BTC or USDB), Bitcoin address
    const amountBigInt =
      options?.tokenAmountUnits !== undefined
        ? options.tokenAmountUnits
        : validAmountSats !== undefined
          ? BigInt(Math.round(validAmountSats))
          : undefined;

    // If paying a USDB Spark invoice or USDB transfer with insufficient USDB but with BTC, convert fromBitcoin
    let sendConversionOptions = effectiveConversionOptions;
    const isUsdbTransfer =
      options?.tokenIdentifier === USDB_TOKEN_IDENTIFIER ||
      (parsedInput.type === "sparkInvoice" &&
        parsedInput.tokenIdentifier === USDB_TOKEN_IDENTIFIER);
    const requiredUsdbUnits =
      options?.tokenAmountUnits ??
      (parsedInput.type === "sparkInvoice" && parsedInput.amount !== undefined
        ? BigInt(parsedInput.amount)
        : undefined);
    const insufficientUsdb =
      requiredUsdbUnits !== undefined
        ? usdbBalanceUnits < requiredUsdbUnits
        : !hasUsdb;

    if (
      !sendConversionOptions &&
      isUsdbTransfer &&
      insufficientUsdb &&
      (_walletBalance ?? 0) > 0
    ) {
      sendConversionOptions = {
        conversionType: { type: "fromBitcoin" },
      };
    }

    const paymentTimeoutMs =
      _stableBalanceActive || sendConversionOptions ? 35000 : 20000;

    const prepareRequest: PrepareSendPaymentRequest = {
      paymentRequest: { type: "input", input: trimmed },
      ...(amountBigInt !== undefined ? { amount: amountBigInt } : {}),
      ...(options?.tokenIdentifier
        ? { tokenIdentifier: options.tokenIdentifier }
        : {}),
      ...(sendConversionOptions
        ? { conversionOptions: sendConversionOptions }
        : {}),
    };

    const prepareResponse = await withTimeout(
      _sdkInstance.prepareSendPayment(prepareRequest),
      20000,
      "Prepare payment",
    );

    const result = await withTimeout(
      _sdkInstance.sendPayment({ prepareResponse }),
      paymentTimeoutMs,
      "Send payment",
    );

    await refreshBalanceInternal();
    return { preimage: extractPaymentPreimage(result.payment) };
  } catch (error) {
    console.error("[Spark] Payment failed:", error);
    throw error;
  } finally {
    _sparkLoading = false;
    notifyListeners();
  }
}

/**
 * Create BOLT11 invoice to receive BTC (or auto-convert to USDB when Stable Balance is enabled)
 */
export async function createSparkInvoice(
  amountSats: number,
  description?: string,
): Promise<{ invoice: string; paymentHash?: string }> {
  if (!_sdkInstance) throw new Error("Spark SDK not initialized");

  try {
    _sparkLoading = true;
    notifyListeners();

    const response = await withTimeout(
      _sdkInstance.receivePayment({
        paymentMethod: {
          type: "bolt11Invoice",
          amountSats: Math.round(amountSats),
          description: description || "Words With Zaps payment",
        },
      }),
      20000,
      "Create invoice",
    );

    const invoice = response?.paymentRequest;
    if (!invoice) {
      throw new Error("SDK did not return an invoice");
    }

    return { invoice };
  } catch (error) {
    console.error("[Spark] Failed to create invoice:", error);
    throw error;
  } finally {
    _sparkLoading = false;
    notifyListeners();
  }
}

/**
 * Get this wallet's static Spark address (can receive BTC and USDB directly with 0 fee)
 */
export async function getSparkAddress(): Promise<string> {
  if (_sparkAddress) return _sparkAddress;
  if (!_sdkInstance) throw new Error("Spark SDK not initialized");

  const response = await withTimeout(
    _sdkInstance.receivePayment({
      paymentMethod: { type: "sparkAddress" },
    }),
    15000,
    "Get Spark address",
  );

  const address = response?.paymentRequest;
  if (!address) {
    throw new Error("SDK did not return a Spark address");
  }

  _sparkAddress = address;
  notifyListeners();
  return address;
}

/**
 * Create a Spark invoice denominated in USDB
 */
export async function createSparkUsdbInvoice(
  amountUsdb?: string,
  description?: string,
): Promise<{ invoice: string }> {
  if (!_sdkInstance) throw new Error("Spark SDK not initialized");

  try {
    _sparkLoading = true;
    notifyListeners();

    const amount =
      amountUsdb && amountUsdb.trim()
        ? parseTokenAmount(amountUsdb, USDB_DECIMALS)
        : undefined;

    const response = await withTimeout(
      _sdkInstance.receivePayment({
        paymentMethod: {
          type: "sparkInvoice",
          tokenIdentifier: USDB_TOKEN_IDENTIFIER,
          ...(amount !== undefined ? { amount } : {}),
          description: description || "Words With Zaps USDB payment",
        },
      }),
      20000,
      "Create USDB invoice",
    );

    const invoice = response?.paymentRequest;
    if (!invoice) {
      throw new Error("SDK did not return a USDB invoice");
    }

    return { invoice };
  } catch (error) {
    console.error("[Spark] Failed to create USDB invoice:", error);
    throw error;
  } finally {
    _sparkLoading = false;
    notifyListeners();
  }
}

/**
 * Get Lightning address for this wallet
 */
export function getSparkLightningAddress(): string | null {
  return _lightningAddress;
}

/**
 * Fetch lightning address from SDK (force refresh)
 * Returns the address or null if not registered
 */
export async function refreshSparkLightningAddress(): Promise<string | null> {
  if (!_sdkInstance) return null;

  try {
    const addr = await _sdkInstance.getLightningAddress();
    const address = extractLightningAddressString(addr);
    _lightningAddress = address;
    notifyListeners();
    return address;
  } catch (error) {
    console.debug("[Spark] No lightning address available:", error);
    _lightningAddress = null;
    notifyListeners();
    return null;
  }
}

/**
 * Check if a @breez.tips username is available
 */
export async function checkLightningAddressAvailable(
  username: string,
): Promise<boolean> {
  if (!_sdkInstance) throw new Error("Spark SDK not initialized");

  try {
    return await _sdkInstance.checkLightningAddressAvailable({ username });
  } catch (error) {
    console.error(
      "[Spark] Failed to check lightning address availability:",
      error,
    );
    throw error;
  }
}

/**
 * Register a @breez.tips lightning address
 */
export async function registerLightningAddress(
  username: string,
  description?: string,
): Promise<string> {
  if (!_sdkInstance) throw new Error("Spark SDK not initialized");

  try {
    _sparkLoading = true;
    notifyListeners();

    const result = await _sdkInstance.registerLightningAddress({
      username,
      description: description || "Words With Zaps wallet",
    });

    const address = extractLightningAddressString(result);
    if (address) {
      _lightningAddress = address;
      notifyListeners();
    }

    return address || `${username}@breez.tips`;
  } catch (error) {
    console.error("[Spark] Failed to register lightning address:", error);
    throw error;
  } finally {
    _sparkLoading = false;
    notifyListeners();
  }
}

/**
 * Delete the registered @breez.tips lightning address
 */
export async function deleteLightningAddress(): Promise<void> {
  if (!_sdkInstance) throw new Error("Spark SDK not initialized");

  try {
    _sparkLoading = true;
    notifyListeners();

    await _sdkInstance.deleteLightningAddress();
    _lightningAddress = null;
    notifyListeners();
    console.log("[Spark] Lightning address deleted");
  } catch (error) {
    console.error("[Spark] Failed to delete lightning address:", error);
    throw error;
  } finally {
    _sparkLoading = false;
    notifyListeners();
  }
}

/**
 * List recent payments (both BTC and Spark tokens like USDB). Throws when they
 * can't be read, so that never looks like an empty history.
 */
export async function listSparkPayments(
  options: { limit?: number; offset?: number } = {},
): Promise<SparkPayment[]> {
  if (!_sdkInstance) throw new Error("Spark SDK not initialized");

  try {
    const response = await withTimeout(
      _sdkInstance.listPayments({
        limit: options.limit || 20,
        offset: options.offset || 0,
      }),
      10000,
      "listPayments",
    );

    return (response?.payments || []).map(mapSdkPayment);
  } catch (error) {
    console.error("[Spark] Failed to list payments:", error);
    throw error;
  }
}

/**
 * Check if mnemonic exists for pubkey
 */
export function hasSparkMnemonic(pubkey: string): boolean {
  return hasMnemonic(pubkey);
}

/**
 * Delete mnemonic for pubkey
 */
export function deleteSparkMnemonic(pubkey: string): void {
  deleteMnemonic(pubkey);
}

export default {
  USDB_TOKEN_IDENTIFIER,
  USDB_LABEL,
  USDB_DECIMALS,
  formatTokenAmount,
  parseTokenAmount,
  extractUsdbBalance,
  extractPaymentPreimage,
  mapSdkPayment,
  initializeSdk,
  createAndConnectWallet,
  connectWallet,
  importAndConnectWallet,
  disconnectWallet,
  isSparkInitialized,
  isStableBalanceEnabled,
  refreshSparkUserSettings,
  setStableBalanceEnabled,
  getSparkBalance,
  sendSparkPayment,
  createSparkInvoice,
  getSparkAddress,
  createSparkUsdbInvoice,
  getSparkLightningAddress,
  refreshSparkLightningAddress,
  checkLightningAddressAvailable,
  registerLightningAddress,
  deleteLightningAddress,
  listSparkPayments,
  hasSparkMnemonic,
  deleteSparkMnemonic,
  getSparkState,
  subscribeToSparkState,
  onSparkEvent,
};
