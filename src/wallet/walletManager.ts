/**
 * Wallet Manager
 *
 * Unified interface for managing wallet types.
 * Routes operations to Spark (embedded) or Bitcoin Connect (external).
 */

import { gameAddressOf, gameIdFromAddress } from "../nostr/threadReply";
import { fetchLnurl } from "./lnurlFetch";
import {
  applyLocalZapMetadata,
  recordOutgoingZap,
  sanitizeDescription,
} from "./zapHistory";
import {
  WalletKind,
  type Wallet,
  type ZapParams,
  type Transaction,
} from "../types/wallet";
import {
  getWalletStoreState,
  subscribeToWalletStore,
  addWallet,
  removeWallet,
  setActiveWallet,
  getActiveWallet,
  getWalletByKind,
  updateWalletData,
  clearAllWallets,
  setWalletBalance,
  setWalletUsdbBalance,
  setWalletStableBalanceActive,
  setWalletLoading,
  setWalletUnreachable,
  updateWalletName,
  setWalletLastSync,
} from "./walletStore";
import {
  connectWallet as connectSparkWallet,
  importAndConnectWallet as importSparkWallet,
  disconnectWallet as disconnectSparkWallet,
  getSparkBalance,
  sendSparkPayment,
  createSparkInvoice,
  createSparkUsdbInvoice,
  getSparkAddress,
  setStableBalanceEnabled as setSparkStableBalanceEnabled,
  isSparkInitialized,
  getSparkLightningAddress,
  hasSparkMnemonic,
  deleteSparkMnemonic,
  getSparkState,
  listSparkPayments,
  subscribeToSparkState,
  USDB_TOKEN_IDENTIFIER,
  USDB_DECIMALS,
  parseTokenAmount,
} from "./spark";
import {
  listSparkBackups,
  restoreSparkBackup,
  hasEncryptionSupport,
  type SparkBackupEntry,
} from "./spark/backup";
import {
  isBitcoinConnectEnabled,
  isBitcoinConnectConnected,
  payWithBitcoinConnect,
  makeBitcoinConnectInvoice,
  listBitcoinConnectTransactions,
  getBitcoinConnectCapabilities,
  initBitcoinConnect,
  restoreBitcoinConnectForUser,
  suspendBitcoinConnectSession,
  detachForeignBitcoinConnect,
  hasBitcoinConnectConfigForUser,
} from "./bitcoinConnect";
import {
  connectNwcWallet,
  disconnectNwcWallet,
  NwcConnectAbortedError,
  getNwcBalance,
  payNwcInvoice,
  makeNwcInvoice,
  listNwcTransactions,
  isNwcConnected,
  getNwcState,
  getNwcLightningAddress,
  subscribeToNwcState,
  parseNwcUri,
  formatNwcWalletLabel,
  saveNwcUri,
  saveNwcCiphertext,
  loadNwcUri,
  hasNwcUri,
  deleteNwcUri,
  locateNwcBackups,
  findNwcBackup,
  type NwcState,
  type NwcBackupLocation,
} from "./nwc";
import {
  getCurrentUser,
  ensureNDK,
  createEvent,
  getNDK,
} from "../nostr/client";
import { fetchProfile } from "../nostr/profiles";
import { SignerReadError, signerConfirmed } from "../nostr/signerCheck";
import { DEFAULT_RELAYS } from "../types/nostr";

// Environment variable for Breez API key
function getBreezApiKey(): string {
  return import.meta.env?.VITE_BREEZ_SPARK_API_KEY || "";
}

// Per-pubkey wallet preference key ("spark" | "nwc" | "bitcoin-connect" | "none")
const WALLET_PREF_PREFIX = "wwz_wallet_pref_";
export type WalletPreference = "spark" | "nwc" | "bitcoin-connect" | "none";

export function getWalletPreference(pubkey: string): WalletPreference | null {
  try {
    const raw = localStorage.getItem(`${WALLET_PREF_PREFIX}${pubkey}`);
    if (
      raw === "spark" ||
      raw === "nwc" ||
      raw === "bitcoin-connect" ||
      raw === "none"
    ) {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export function setWalletPreference(
  pubkey: string,
  pref: WalletPreference,
): void {
  try {
    localStorage.setItem(`${WALLET_PREF_PREFIX}${pubkey}`, pref);
  } catch {
    // Ignore storage errors
  }
}

// State
let sparkStateUnsubscribe: (() => void) | null = null;
let nwcStateUnsubscribe: (() => void) | null = null;
let restoredForPubkey: string | null = null;
let restorePromise: Promise<boolean> | null = null;
let restorePromisePubkey: string | null = null;
/**
 * The restore is still opening a wallet, so others that need it should wait.
 * False once it has one: it then reads the balance, and must not wait on itself.
 */
let restoreOpening = false;
/**
 * A connected NWC wallet the signer declined to encrypt for storage. Kept in
 * memory only, so it works until the page closes or the person signs out.
 */
let unsavedNwc: { pubkey: string; uri: string } | null = null;
/** Reconnects in progress, so screens that need the wallet together share one. */
const reconnecting = new Map<WalletKind, Promise<boolean>>();
/**
 * Bumped whenever the wallet session is suspended (logout / account switch).
 * In-flight auto-restores capture it and abort if it changes underneath them.
 */
let walletSessionGeneration = 0;

function ensureSparkWalletInStore(pubkey: string): Wallet {
  const state = getWalletStoreState();
  // Remove any Spark wallets owned by a different account
  for (const w of state.wallets) {
    if (w.kind === WalletKind.SPARK && w.data?.pubkey && w.data.pubkey !== pubkey) {
      removeWallet(w.id);
    }
  }

  const existing = getWalletByKind(WalletKind.SPARK);
  if (existing) {
    if (existing.data?.pubkey !== pubkey || !existing.data?.hasMnemonic) {
      updateWalletData(existing.id, {
        ...existing.data,
        hasMnemonic: true,
        pubkey,
      });
    }
    if (!existing.active) {
      setActiveWallet(existing.id);
    }
    return getWalletByKind(WalletKind.SPARK) || existing;
  }

  const wallet = addWallet(WalletKind.SPARK, "Spark Wallet", {
    hasMnemonic: true,
    pubkey,
  });
  setActiveWallet(wallet.id);
  return wallet;
}

function ensureNwcWalletInStore(
  pubkey: string,
  nwcState: NwcState,
  uri: string,
  customName?: string,
): Wallet {
  const state = getWalletStoreState();
  for (const w of state.wallets) {
    if (w.kind === WalletKind.NWC && w.data?.pubkey && w.data.pubkey !== pubkey) {
      removeWallet(w.id);
    }
  }

  const parsed = parseNwcUri(uri);
  const displayName =
    customName?.trim() ||
    (parsed
      ? formatNwcWalletLabel(parsed, nwcState.alias)
      : nwcState.alias || nwcState.lightningAddress || "NWC Wallet");

  const walletData: Wallet["data"] = {
    pubkey,
    walletPubkey: nwcState.walletPubkey || parsed?.walletPubkey,
    relays: nwcState.relays.length > 0 ? nwcState.relays : parsed?.relays,
    lud16: nwcState.lightningAddress || parsed?.lud16,
    alias: nwcState.alias || undefined,
    capabilities: nwcState.capabilities,
  };

  const existing = getWalletByKind(WalletKind.NWC);
  if (existing) {
    const replaced = existing.data?.walletPubkey !== walletData.walletPubkey;
    updateWalletData(existing.id, walletData);
    if (replaced || customName) updateWalletName(existing.id, displayName);
    if (!existing.active) {
      setActiveWallet(existing.id);
    }
    return getWalletByKind(WalletKind.NWC) || existing;
  }

  const wallet = addWallet(WalletKind.NWC, displayName, walletData);
  setActiveWallet(wallet.id);
  return wallet;
}

function syncSparkStateToStore(): void {
  const active = getActiveWallet();
  if (!active || active.kind !== WalletKind.SPARK) return;
  const sparkState = getSparkState();
  if (sparkState.balance !== null && sparkState.balance !== undefined) {
    setWalletBalance(sparkState.balance);
    setWalletLastSync(Date.now());
  }
  if (
    sparkState.usdbBalanceRaw !== null &&
    sparkState.usdbBalanceFormatted !== null
  ) {
    setWalletUsdbBalance(
      sparkState.usdbBalanceRaw,
      sparkState.usdbBalanceFormatted,
    );
  }
  setWalletStableBalanceActive(Boolean(sparkState.stableBalanceActive));
  if (sparkState.syncFailed !== undefined && sparkState.initialized) {
    setWalletUnreachable(sparkState.syncFailed && getWalletStoreState().balance === null);
  }
}

/**
 * Show the wallet saved in this browser even though it didn't open, so there
 * is something to try again or switch from.
 */
function showUnreachableWallet(pubkey: string): void {
  const active = getActiveWallet();
  if (!active) {
    const pref = getWalletPreference(pubkey);
    const kind =
      pref === "nwc" || !hasSparkMnemonic(pubkey) ? WalletKind.NWC : WalletKind.SPARK;
    if (pref === "none" || pref === "bitcoin-connect" || !hasSavedWallet(kind, pubkey)) return;
    const wallet = addWallet(
      kind,
      kind === WalletKind.NWC ? "NWC Wallet" : "Spark Wallet",
      kind === WalletKind.NWC ? { pubkey } : { pubkey, hasMnemonic: true },
    );
    setActiveWallet(wallet.id);
  } else if (active.kind === WalletKind.SPARK ? isSparkInitialized() : isNwcConnected()) {
    return;
  }
  if (getWalletStoreState().balance === null) setWalletUnreachable(true);
}

function syncNwcStateToStore(): void {
  const active = getActiveWallet();
  if (!active || active.kind !== WalletKind.NWC) return;
  const nwcState = getNwcState();
  if (nwcState.balance !== null && nwcState.balance !== undefined) {
    setWalletBalance(nwcState.balance);
    setWalletLastSync(Date.now());
  }
}

function ensureSparkStateBridge(): void {
  if (!sparkStateUnsubscribe) {
    sparkStateUnsubscribe = subscribeToSparkState(() => {
      syncSparkStateToStore();
    });
  }
  if (!nwcStateUnsubscribe) {
    nwcStateUnsubscribe = subscribeToNwcState(() => {
      syncNwcStateToStore();
    });
  }
}

// Re-export wallet store state access
export { getWalletStoreState, subscribeToWalletStore };

/**
 * Check if input is a Lightning address
 */
function isLightningAddress(input: string): boolean {
  return /^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(input.trim());
}

/** The connection string for this account: this session's, else the saved one. */
async function currentNwcUri(pubkey: string): Promise<string | null> {
  return unsavedNwc?.pubkey === pubkey ? unsavedNwc.uri : loadNwcUri(pubkey);
}

/**
 * Keep a connection string on this device, encrypted. When the signer declines
 * that, it is held for this session only. Returns whether it was saved.
 */
async function keepNwcUri(
  pubkey: string,
  uri: string,
  ciphertext?: string,
): Promise<boolean> {
  if (ciphertext) saveNwcCiphertext(pubkey, ciphertext);
  const saved = ciphertext ? true : (await saveNwcUri(pubkey, uri)) !== false;
  unsavedNwc = saved ? null : { pubkey, uri };
  return saved;
}

/**
 * Connect a bring-your-own NWC wallet using a `nostr+walletconnect://` URI.
 * `saved` is false when the signer declined to encrypt it for this browser.
 */
export async function connectNwc(
  uri: string,
  options?: {
    name?: string;
    /** The same string already encrypted to the user, to skip a signer request. */
    ciphertext?: string;
  },
): Promise<{ success: boolean; wallet?: Wallet; error?: string; saved?: boolean }> {
  try {
    setWalletLoading(true);
    ensureSparkStateBridge();

    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) {
      throw new Error("Must be logged in to connect an NWC wallet");
    }

    const parsed = parseNwcUri(uri);
    if (!parsed) {
      throw new Error(
        "Invalid NWC connection string. Expected nostr+walletconnect://...",
      );
    }

    const nwcState = await connectNwcWallet(parsed.rawUri);
    const saved = await keepNwcUri(
      currentUser.pubkey,
      parsed.rawUri,
      options?.ciphertext,
    );

    const wallet = ensureNwcWalletInStore(
      currentUser.pubkey,
      nwcState,
      parsed.rawUri,
      options?.name,
    );
    setWalletPreference(currentUser.pubkey, "nwc");
    restoredForPubkey = currentUser.pubkey;

    syncNwcStateToStore();
    return { success: true, wallet, saved };
  } catch (e) {
    const error = e instanceof Error ? e.message : "NWC connection failed";
    console.error("[WalletManager] NWC connection failed:", error);
    return { success: false, error };
  } finally {
    setWalletLoading(false);
  }
}

/**
 * Connect a new wallet (or reconnect a saved browser wallet)
 */
export async function connectWallet(
  kind: WalletKind,
): Promise<{ success: boolean; wallet?: Wallet; error?: string }> {
  try {
    setWalletLoading(true);
    ensureSparkStateBridge();

    let wallet: Wallet;

    switch (kind) {
      case WalletKind.SPARK: {
        const currentUser = getCurrentUser();
        if (!currentUser?.pubkey) {
          throw new Error("Must be logged in to connect Spark wallet");
        }
        if (!getBreezApiKey()) {
          throw new Error("Breez API key not configured");
        }
        const connected = await connectSparkWallet(
          currentUser.pubkey,
          getBreezApiKey(),
        );
        if (!connected) {
          throw new Error("Failed to connect Spark wallet");
        }
        wallet = ensureSparkWalletInStore(currentUser.pubkey);
        setWalletPreference(currentUser.pubkey, "spark");
        restoredForPubkey = currentUser.pubkey;
        break;
      }

      case WalletKind.NWC: {
        const currentUser = getCurrentUser();
        if (!currentUser?.pubkey) {
          throw new Error("Must be logged in to connect NWC wallet");
        }
        const savedUri = await currentNwcUri(currentUser.pubkey);
        if (!savedUri) {
          throw new Error("No saved NWC connection string found in browser");
        }
        const nwcState = await connectNwcWallet(savedUri);
        wallet = ensureNwcWalletInStore(
          currentUser.pubkey,
          nwcState,
          savedUri,
        );
        setWalletPreference(currentUser.pubkey, "nwc");
        restoredForPubkey = currentUser.pubkey;
        break;
      }

      default:
        throw new Error(`Unknown wallet kind: ${kind}`);
    }

    // Sync balance from active provider state
    syncSparkStateToStore();
    syncNwcStateToStore();

    if (kind === WalletKind.SPARK) {
      await refreshBalance();
    }
    return { success: true, wallet };
  } catch (e) {
    const error = e instanceof Error ? e.message : "Connection failed";
    console.error("[WalletManager] Connection failed:", error);
    return { success: false, error };
  } finally {
    setWalletLoading(false);
  }
}

/** Whether this account has a wallet of `kind` saved in this browser. */
function hasSavedWallet(kind: WalletKind, pubkey: string): boolean {
  return kind === WalletKind.SPARK ? hasSparkMnemonic(pubkey) : hasNwcUri(pubkey);
}

function otherKind(kind: WalletKind): WalletKind {
  return kind === WalletKind.SPARK ? WalletKind.NWC : WalletKind.SPARK;
}

/**
 * Explicitly disconnect/remove a wallet (from Wallet Settings).
 *
 * One wallet of each kind can be saved. Removing the one in use switches to
 * the other if there is one; otherwise the user's intent ("none") is recorded
 * so nothing auto-restores until they connect a wallet again. Removing the
 * one not in use leaves the active wallet alone.
 */
export async function disconnectWallet(
  walletId?: string,
  options?: { clearFromBrowser?: boolean },
): Promise<void> {
  const state = getWalletStoreState();
  const wallet = walletId
    ? state.wallets.find((w) => w.id === walletId)
    : getActiveWallet();

  if (!wallet) {
    console.warn("[WalletManager] No wallet to disconnect");
    return;
  }
  await removeWalletOfKind(
    wallet.kind,
    getCurrentUser()?.pubkey || wallet.data?.pubkey,
    options?.clearFromBrowser ?? true,
  );
}

/**
 * Remove the saved wallet of `kind`, including one that hasn't been opened
 * this session (after signing in, only the wallet in use is connected).
 */
export async function forgetWallet(kind: WalletKind): Promise<void> {
  await removeWalletOfKind(kind, getCurrentUser()?.pubkey, true);
}

async function removeWalletOfKind(
  kind: WalletKind,
  ownerPubkey: string | undefined,
  clearFromBrowser: boolean,
): Promise<void> {
  const active = getActiveWallet();
  const wasActive = active?.kind === kind;
  // Before the disconnect, which tells the screens to look again.
  if (ownerPubkey && clearFromBrowser) {
    if (kind === WalletKind.SPARK) deleteSparkMnemonic(ownerPubkey);
    else {
      deleteNwcUri(ownerPubkey);
      unsavedNwc = null;
    }
  }
  try {
    if (kind === WalletKind.SPARK) await disconnectSparkWallet();
    else disconnectNwcWallet();
  } catch (e) {
    // Still removed below even if the disconnect fails.
    console.error("[WalletManager] Disconnect error:", e);
  }

  const stored = getWalletByKind(kind);
  if (stored) removeWallet(stored.id);
  if (!ownerPubkey || !wasActive) return;

  const next = otherKind(kind);
  if (hasSavedWallet(next, ownerPubkey)) {
    setWalletPreference(ownerPubkey, next === WalletKind.SPARK ? "spark" : "nwc");
    const result = await connectWallet(next);
    if (!result.success) {
      throw new Error(
        `Wallet removed, but your other wallet didn't connect: ${result.error}`,
      );
    }
  } else {
    setWalletPreference(ownerPubkey, "none");
  }
}

/**
 * Suspend the active wallet session on Nostr logout without wiping the user's
 * per-pubkey encrypted Spark mnemonic, NWC URI, or saved Bitcoin Connect config.
 * Logging back in with the same account automatically restores the wallet,
 * while logging in with a different account starts isolated.
 */
export async function suspendWalletSession(pubkey?: string): Promise<void> {
  const ownerPubkey = pubkey || getCurrentUser()?.pubkey || undefined;
  restoredForPubkey = null;
  unsavedNwc = null;
  reconnecting.clear();
  // Invalidate any in-flight auto-restore so it can't resurrect a wallet
  // after logout, and make the next login start a fresh restore.
  walletSessionGeneration++;
  restorePromise = null;
  restorePromisePubkey = null;

  try {
    await disconnectSparkWallet();
  } catch (e) {
    console.warn("[WalletManager] Spark session suspend error:", e);
  }

  try {
    disconnectNwcWallet();
  } catch (e) {
    console.warn("[WalletManager] NWC session suspend error:", e);
  }

  clearAllWallets();

  try {
    await suspendBitcoinConnectSession(ownerPubkey);
  } catch (e) {
    console.warn("[WalletManager] Bitcoin Connect session suspend error:", e);
  }
}

/**
 * Ensure the active wallet is connected (reconnect if needed). Opening the
 * saved wallet is a signer request, so calls that overlap share one.
 */
async function ensureWalletConnected(wallet: Wallet): Promise<boolean> {
  const isUp = () =>
    wallet.kind === WalletKind.SPARK ? isSparkInitialized() : isNwcConnected();
  if (isUp()) return true;
  // The sign-in restore may be opening this very wallet.
  if (restorePromise && restoreOpening) {
    await restorePromise.catch(() => false);
    if (isUp()) return true;
  }
  const running = reconnecting.get(wallet.kind);
  if (running) return running;
  const attempt = reconnectWallet(wallet).finally(() => {
    if (reconnecting.get(wallet.kind) === attempt) reconnecting.delete(wallet.kind);
  });
  reconnecting.set(wallet.kind, attempt);
  return attempt;
}

async function reconnectWallet(wallet: Wallet): Promise<boolean> {
  try {
    switch (wallet.kind) {
      case WalletKind.SPARK:
        if (!isSparkInitialized()) {
          const currentUser = getCurrentUser();
          if (getBreezApiKey() && currentUser?.pubkey) {
            try {
              const connected = await connectSparkWallet(
                currentUser.pubkey,
                getBreezApiKey(),
              );
              return connected;
            } catch (error) {
              console.warn("[WalletManager] Spark reconnect failed:", error);
              return false;
            }
          }
          return false;
        }
        return true;

      case WalletKind.NWC:
        if (!isNwcConnected()) {
          const currentUser = getCurrentUser();
          const ownerPubkey = currentUser?.pubkey || wallet.data?.pubkey;
          if (ownerPubkey) {
            try {
              const savedUri = await currentNwcUri(ownerPubkey);
              if (!savedUri) return false;
              await connectNwcWallet(savedUri);
              return true;
            } catch (error) {
              console.warn("[WalletManager] NWC reconnect failed:", error);
              return false;
            }
          }
          return false;
        }
        return true;

      default:
        return false;
    }
  } catch (e) {
    console.warn("[WalletManager] Failed to reconnect wallet:", e);
    return false;
  }
}

/**
 * Refresh wallet balance
 * @param forceSync If true, forces a sync before getting balance (slower but more accurate)
 */
export async function refreshBalance(
  forceSync = false,
): Promise<number | null> {
  const wallet = getActiveWallet();

  // Bitcoin Connect path — refresh the external wallet's balance.
  if (!wallet) {
    if (isBitcoinConnectEnabled() && isBitcoinConnectConnected()) {
      try {
        const { fetchBitcoinConnectBalance } = await import(
          "./bitcoinConnect"
        );
        return await fetchBitcoinConnectBalance();
      } catch (e) {
        console.warn(
          "[WalletManager] Bitcoin Connect balance refresh failed:",
          e,
        );
        return null;
      }
    }
    setWalletBalance(null);
    return null;
  }

  // The user can switch wallets while this waits. A late answer must not be
  // shown, or cached, as the other wallet's balance.
  const stillActive = () => getActiveWallet()?.id === wallet.id;

  try {
    setWalletLoading(true);
    setWalletUnreachable(false);

    const connected = await ensureWalletConnected(wallet);
    if (!connected) {
      if (stillActive()) {
        setWalletBalance(null);
        setWalletUnreachable(true);
      }
      return null;
    }

    let balance: number | null | undefined = null;

    switch (wallet.kind) {
      case WalletKind.SPARK:
        try {
          balance = await getSparkBalance(forceSync);
        } catch (e) {
          console.warn("[WalletManager] Spark balance fetch failed:", e);
          const sparkState = getSparkState();
          balance = sparkState.balance;
        }
        syncSparkStateToStore();
        break;

      case WalletKind.NWC:
        try {
          balance = await getNwcBalance();
        } catch (e) {
          console.warn("[WalletManager] NWC balance fetch failed:", e);
          balance = getNwcState().balance;
        }
        syncNwcStateToStore();
        break;
    }

    if (balance !== null && balance !== undefined && stillActive()) {
      setWalletBalance(balance);
      setWalletLastSync(Date.now());
    } else if (
      wallet.kind === WalletKind.NWC &&
      stillActive() &&
      getNwcState().capabilities?.balance
    ) {
      setWalletUnreachable(true);
    }
    return balance ?? null;
  } catch (e) {
    console.error("[WalletManager] Failed to refresh balance:", e);
    if (stillActive()) {
      setWalletBalance(null);
      setWalletUnreachable(true);
    }
    return null;
  } finally {
    setWalletLoading(false);
  }
}

/**
 * Send a payment via the active wallet
 */
export async function sendPayment(
  invoice: string,
  metadata?: {
    amount?: number;
    description?: string;
    comment?: string;
    /** Optional USDB decimal amount (e.g. "5.00") when sending USDB to a Spark address */
    usdbAmount?: string;
  },
): Promise<{ success: boolean; preimage?: string; error?: string }> {
  const wallet = getActiveWallet();

  // Try BitcoinConnect if no embedded wallet
  if (!wallet) {
    if (isBitcoinConnectEnabled()) {
      try {
        let bolt11Invoice = invoice;

        // If it's a lightning address, we need to resolve it to an invoice first
        if (isLightningAddress(invoice)) {
          if (!metadata?.amount) {
            throw new Error(
              "Amount is required for Lightning address payments",
            );
          }
          bolt11Invoice = await getInvoiceFromLightningAddress(
            invoice,
            metadata.amount,
            metadata?.comment,
          );
        }

        const result = await payWithBitcoinConnect(bolt11Invoice);
        await refreshBalance();
        return { success: true, preimage: result.preimage };
      } catch (e) {
        const error = e instanceof Error ? e.message : "Payment failed";
        return { success: false, error };
      }
    }
    return { success: false, error: "No wallet connected" };
  }

  try {
    setWalletLoading(true);

    const connected = await ensureWalletConnected(wallet);
    if (!connected) {
      // Fall back to BitcoinConnect if available
      if (isBitcoinConnectEnabled()) {
        const result = await payWithBitcoinConnect(invoice);
        return { success: true, preimage: result.preimage };
      }
      throw new Error("Wallet not connected");
    }

    let preimage: string;

    switch (wallet.kind) {
      case WalletKind.SPARK: {
        const tokenOptions = metadata?.usdbAmount
          ? {
              tokenIdentifier: USDB_TOKEN_IDENTIFIER,
              tokenAmountUnits: parseTokenAmount(
                metadata.usdbAmount,
                USDB_DECIMALS,
              ),
            }
          : undefined;

        const result = await sendSparkPayment(
          invoice,
          metadata?.amount,
          metadata?.comment,
          tokenOptions,
        );
        preimage = result.preimage;
        break;
      }

      case WalletKind.NWC: {
        let bolt11Invoice = invoice;
        if (isLightningAddress(invoice)) {
          if (!metadata?.amount) {
            throw new Error(
              "Amount is required for Lightning address payments",
            );
          }
          bolt11Invoice = await getInvoiceFromLightningAddress(
            invoice,
            metadata.amount,
            metadata?.comment,
          );
        }
        const result = await payNwcInvoice(bolt11Invoice);
        preimage = result.preimage;
        break;
      }

      default:
        throw new Error(`Unknown wallet kind: ${wallet.kind}`);
    }

    await refreshBalance();
    return { success: true, preimage };
  } catch (e) {
    const error = e instanceof Error ? e.message : "Payment failed";
    console.error("[WalletManager] Payment failed:", e);
    return { success: false, error };
  } finally {
    setWalletLoading(false);
  }
}

/**
 * Create an invoice for receiving payment
 */
export async function createInvoice(
  amountSats: number,
  description?: string,
): Promise<{ invoice: string; paymentHash?: string }> {
  if (!Number.isFinite(amountSats) || amountSats <= 0) {
    throw new Error("Amount must be greater than 0");
  }

  const wallet = getActiveWallet();

  // Bitcoin Connect path (NWC) — used when no embedded Spark wallet is active.
  if (!wallet) {
    if (
      isBitcoinConnectEnabled() &&
      isBitcoinConnectConnected() &&
      getBitcoinConnectCapabilities().receive
    ) {
      return await makeBitcoinConnectInvoice(amountSats, description);
    }
    throw new Error("No wallet connected");
  }

  try {
    setWalletLoading(true);

    const connected = await ensureWalletConnected(wallet);
    if (!connected) {
      throw new Error("Wallet not connected");
    }

    switch (wallet.kind) {
      case WalletKind.SPARK:
        return await createSparkInvoice(amountSats, description);

      case WalletKind.NWC:
        return await makeNwcInvoice(amountSats, description);

      default:
        throw new Error("Wallet does not support receiving");
    }
  } finally {
    setWalletLoading(false);
  }
}

/**
 * Create a Spark invoice denominated in USDB (Spark wallet only)
 */
export async function createUsdbInvoice(
  amountUsdb?: string,
  description?: string,
): Promise<{ invoice: string }> {
  const wallet = getActiveWallet();
  if (!wallet || wallet.kind !== WalletKind.SPARK) {
    throw new Error("USDB invoices require a Spark wallet");
  }

  try {
    setWalletLoading(true);
    const connected = await ensureWalletConnected(wallet);
    if (!connected) {
      throw new Error("Wallet not connected");
    }
    return await createSparkUsdbInvoice(amountUsdb, description);
  } finally {
    setWalletLoading(false);
  }
}

/**
 * Get the active Spark wallet's static Spark address (for receiving BTC or USDB)
 */
export async function getSparkReceiveAddress(): Promise<string> {
  const wallet = getActiveWallet();
  if (!wallet || wallet.kind !== WalletKind.SPARK) {
    throw new Error("Spark address requires a Spark wallet");
  }
  const connected = await ensureWalletConnected(wallet);
  if (!connected) {
    throw new Error("Wallet not connected");
  }
  return await getSparkAddress();
}

/**
 * Toggle USDB Stable Balance auto-conversion on the active Spark wallet
 */
export async function setStableBalance(enabled: boolean): Promise<boolean> {
  const wallet = getActiveWallet();
  if (!wallet || wallet.kind !== WalletKind.SPARK) {
    throw new Error("Stable Balance (USDB) requires a Spark wallet");
  }

  try {
    setWalletLoading(true);
    const connected = await ensureWalletConnected(wallet);
    if (!connected) {
      throw new Error("Wallet not connected");
    }
    const active = await setSparkStableBalanceEnabled(enabled);
    syncSparkStateToStore();
    return active;
  } finally {
    setWalletLoading(false);
  }
}

interface LnurlPayInfo {
  callback: string;
  allowsNostr?: boolean;
  nostrPubkey?: string;
}

/**
 * Zap a user (game move notification)
 */
export async function zapUser(params: ZapParams): Promise<string> {
  const { recipientPubkey, amountSats, moveDescription } = params;

  // Fetch recipient's Lightning address
  const recipient = await fetchProfile(recipientPubkey, { fresh: true });
  const lud16 = recipient?.lud16;
  const lud06 = recipient?.lud06;

  if (!lud16 && !lud06) {
    throw new Error("Recipient has no Lightning address configured");
  }

  // Get LNURL pay endpoint
  let lnurlPayUrl: string;
  if (lud16) {
    const [name, domain] = lud16.split("@");
    lnurlPayUrl = `https://${domain}/.well-known/lnurlp/${name}`;
  } else {
    lnurlPayUrl = decodeLnurl(lud06!);
  }

  // Fetch LNURL pay info
  const lnurlData = await fetchLnurl<LnurlPayInfo>(lnurlPayUrl);

  let invoice: string;

  if (lnurlData.allowsNostr && lnurlData.nostrPubkey) {
    // Create zap request (NIP-57)
    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) {
      throw new Error("Must be logged in to send zaps");
    }

    // NIP-57 zap request - only include required/valid tags
    // Note: gameId is a UUID, not a valid Nostr event ID, so we omit the "e" tag.
    // The game's address goes in an "a" tag (NIP-57 allows one for an
    // addressable event) so the receipt names the game it came from.
    const zapTags: string[][] = [
      ["relays", ...DEFAULT_RELAYS],
      ["amount", (amountSats * 1000).toString()],
      ["p", recipientPubkey],
    ];
    if (params.gameAddress) zapTags.push(["a", params.gameAddress]);
    if (params.eventId) zapTags.push(["e", params.eventId]);
    const zapRequest = createEvent(9734, moveDescription, zapTags);

    const ndk = getNDK();
    zapRequest.ndk = ndk;
    await zapRequest.sign();

    // Get invoice with zap request
    const callbackUrl = new URL(lnurlData.callback);
    callbackUrl.searchParams.set("amount", (amountSats * 1000).toString());
    callbackUrl.searchParams.set(
      "nostr",
      JSON.stringify(zapRequest.rawEvent()),
    );

    const invoiceData = await fetchLnurl<{ pr?: string }>(callbackUrl);

    if (!invoiceData.pr) {
      throw new Error(
        "The recipient's wallet service didn't return an invoice. No sats were sent.",
      );
    }

    invoice = invoiceData.pr;
  } else {
    // Regular payment without zap
    const callbackUrl = new URL(lnurlData.callback);
    callbackUrl.searchParams.set("amount", (amountSats * 1000).toString());
    callbackUrl.searchParams.set("comment", moveDescription);

    const invoiceData = await fetchLnurl<{ pr?: string }>(callbackUrl);

    if (!invoiceData.pr) {
      throw new Error(
        "The recipient's wallet service didn't return an invoice. No sats were sent.",
      );
    }

    invoice = invoiceData.pr;
  }

  // Pay the invoice
  const result = await sendPayment(invoice, {
    amount: amountSats,
    description: moveDescription,
  });

  if (!result.success) {
    throw new Error(result.error || "Payment failed");
  }

  const senderPubkey = getCurrentUser()?.pubkey;
  if (senderPubkey) {
    recordOutgoingZap(senderPubkey, {
      pubkey: recipientPubkey,
      comment: moveDescription || undefined,
      gameId: params.gameId || undefined,
      noteId: params.eventId ?? null,
      amountSats,
      timestamp: Math.floor(Date.now() / 1000),
      invoice,
      preimage: result.preimage || undefined,
    });
  }

  return result.preimage || "";
}

/**
 * Parse a NIP-57 zap request from a payment description.
 * The description field on Lightning payments may contain the JSON-encoded
 * kind 9734 zap request event that was attached via LNURL.
 */
function parseZapFromDescription(
  description: string | undefined,
  isIncoming: boolean,
): { pubkey: string; comment?: string; gameId?: string } | null {
  if (!description) return null;

  try {
    const parsed = JSON.parse(description);
    // Must be a kind 9734 zap request event
    if (parsed.kind !== 9734 || !parsed.pubkey) return null;
    // Zaps sent from a game name it in an `a` tag (since v1.9.0).
    const gameId = gameIdFromAddress(
      gameAddressOf(Array.isArray(parsed.tags) ? parsed.tags : []),
    );

    // For incoming zaps: the sender is the event pubkey
    // For outgoing zaps: the recipient is in the "p" tag
    if (isIncoming) {
      return {
        pubkey: parsed.pubkey,
        comment: parsed.content || undefined,
        gameId,
      };
    } else {
      const pTag = parsed.tags?.find((t: string[]) => t[0] === "p");
      if (pTag?.[1]) {
        return {
          pubkey: pTag[1],
          comment: parsed.content || undefined,
          gameId,
        };
      }
    }
  } catch {
    // Not JSON or not a zap request — that's fine
  }

  return null;
}

/**
 * Get transaction history from the active wallet
 */
export async function getTransactionHistory(
  options: {
    limit?: number;
    offset?: number;
  } = {},
): Promise<{
  transactions: Transaction[];
  hasMore: boolean;
  /** The wallet couldn't be asked, so this isn't an empty history. */
  failed?: boolean;
}> {
  const wallet = getActiveWallet();
  const limit = options.limit || 30;
  const offset = options.offset || 0;
  const ownerPubkey = getCurrentUser()?.pubkey;

  // Bitcoin Connect path (NWC) — used when no embedded Spark wallet is active.
  if (!wallet) {
    if (
      isBitcoinConnectEnabled() &&
      isBitcoinConnectConnected() &&
      getBitcoinConnectCapabilities().history
    ) {
      try {
        const result = await listBitcoinConnectTransactions({ limit, offset });
        // Try to enrich with zap info from descriptions, same as Spark path.
        const enriched = result.transactions.map((tx) => {
          const zapInfo = parseZapFromDescription(
            tx.description,
            tx.type === "incoming",
          );
          if (zapInfo) {
            tx.zapPubkey = zapInfo.pubkey;
            tx.zapComment = zapInfo.comment;
            tx.zapGameId = zapInfo.gameId;
          }
          tx.description = sanitizeDescription(tx.description);
          return tx;
        });
        return {
          transactions: applyLocalZapMetadata(ownerPubkey, enriched),
          hasMore: result.hasMore,
        };
      } catch (e) {
        console.error(
          "[WalletManager] Bitcoin Connect history failed:",
          e,
        );
        return { transactions: [], hasMore: false };
      }
    }
    return { transactions: [], hasMore: false };
  }

  try {
    const connected = await ensureWalletConnected(wallet);
    if (!connected) {
      return { transactions: [], hasMore: false, failed: true };
    }

    switch (wallet.kind) {
      case WalletKind.SPARK: {
        const payments = await listSparkPayments({ limit, offset });
        const transactions: Transaction[] = payments.map((p) => {
          const tx: Transaction = {
            id: p.id,
            type: p.type,
            amountSats: p.amountSats,
            feesSats: p.feesSats,
            description: sanitizeDescription(p.description),
            invoice: p.invoice,
            paymentHash: p.paymentHash,
            preimage: p.preimage,
            txId: p.txId,
            onchainAddress: p.onchainAddress,
            lnAddress: p.lnAddress,
            timestamp: p.settledAt || p.createdAt,
            status: p.status,
            asset: p.asset,
            tokenTicker: p.tokenTicker,
            tokenAmountFormatted: p.tokenAmountFormatted,
            tokenAmountRaw: p.tokenAmountRaw,
            tokenDecimals: p.tokenDecimals,
            isSwap: p.isSwap,
            conversionNote: p.conversionNote,
          };

          // Extract NIP-57 zap info from lnurlReceiveMetadata.nostrZapRequest or description
          const zapInfo =
            parseZapFromDescription(p.zapRequestJson, p.type === "incoming") ||
            parseZapFromDescription(p.description, p.type === "incoming");
          if (zapInfo) {
            tx.zapPubkey = zapInfo.pubkey;
            tx.zapComment = zapInfo.comment;
            tx.zapGameId = zapInfo.gameId;
          }

          return tx;
        });
        // Spark doesn't have a hasMore flag, estimate based on result count
        return {
          transactions: applyLocalZapMetadata(ownerPubkey, transactions),
          hasMore: payments.length === limit,
        };
      }

      case WalletKind.NWC: {
        const result = await listNwcTransactions({ limit, offset });
        const enriched = result.transactions.map((tx) => {
          const zapInfo = parseZapFromDescription(
            tx.description,
            tx.type === "incoming",
          );
          if (zapInfo) {
            tx.zapPubkey = zapInfo.pubkey;
            tx.zapComment = zapInfo.comment;
            tx.zapGameId = zapInfo.gameId;
          }
          tx.description = sanitizeDescription(tx.description);
          return tx;
        });
        return {
          transactions: applyLocalZapMetadata(ownerPubkey, enriched),
          hasMore: result.hasMore,
        };
      }

      default:
        return { transactions: [], hasMore: false };
    }
  } catch (e) {
    console.error("[WalletManager] Failed to get transaction history:", e);
    return { transactions: [], hasMore: false, failed: true };
  }
}

/**
 * Check if any wallet is ready to use
 */
export function isWalletReady(): boolean {
  const wallet = getActiveWallet();
  if (!wallet) {
    return isBitcoinConnectConnected();
  }

  switch (wallet.kind) {
    case WalletKind.SPARK:
      return isSparkInitialized();
    case WalletKind.NWC:
      return isNwcConnected();
    default:
      return false;
  }
}

/**
 * Get Lightning address for receiving (if available)
 */
export function getLightningAddress(): string | null {
  const wallet = getActiveWallet();
  if (!wallet) return null;

  switch (wallet.kind) {
    case WalletKind.SPARK:
      return getSparkLightningAddress();
    case WalletKind.NWC:
      return getNwcLightningAddress() || wallet.data?.lud16 || null;
    default:
      return null;
  }
}

/**
 * Automatically restore a previously connected wallet for the logged-in user.
 *
 * Handles:
 * 1. Page reloads (eliminates race condition where wallet init ran before Nostr login)
 * 2. Logout & re-login on the same browser (Spark per-pubkey NIP-44 mnemonic, NWC URI, BC config)
 * 3. Cross-device / cleared storage restore from NIP-78 Nostr backups
 *    created by Words With Zaps (when the user hasn't explicitly disconnected)
 */
export async function restoreWalletForUser(pubkey: string): Promise<boolean> {
  if (!pubkey) return false;
  ensureSparkStateBridge();

  if (restorePromise && restorePromisePubkey === pubkey) {
    return restorePromise;
  }

  // Already restored for this pubkey and still connected
  if (restoredForPubkey === pubkey) {
    const active = getActiveWallet();
    if (
      (active?.kind === WalletKind.SPARK && isSparkInitialized()) ||
      (active?.kind === WalletKind.NWC && isNwcConnected()) ||
      isBitcoinConnectConnected()
    ) {
      refreshBalance().catch(() => {});
      return true;
    }
  }

  restorePromisePubkey = pubkey;
  restoreOpening = true;
  const generation = walletSessionGeneration;
  /** Session is still the one this restore was started for. */
  const stillValid = () =>
    generation === walletSessionGeneration &&
    getCurrentUser()?.pubkey === pubkey;
  /** Session is valid AND the user hasn't connected another wallet meanwhile. */
  const canClaim = () =>
    stillValid() && !getActiveWallet() && !isBitcoinConnectConnected();
  /** True when the user logged out / switched account (vs. just a newer restore). */
  const userLeft = () => getCurrentUser()?.pubkey !== pubkey;

  const thisRestore = (async () => {
    let setLoading = false;
    const startLoading = () => {
      if (!setLoading) {
        setLoading = true;
        setWalletLoading(true);
      }
    };

    try {
      // 0. Account isolation: detach any wallet state left over from a different pubkey
      const existingWallets = getWalletStoreState().wallets;
      for (const w of existingWallets) {
        if (w.kind === WalletKind.SPARK) {
          const belongsToOther =
            Boolean(w.data?.pubkey && w.data.pubkey !== pubkey) ||
            (!w.data?.pubkey && !hasSparkMnemonic(pubkey));
          if (belongsToOther) {
            try {
              await disconnectSparkWallet();
            } catch {
              // ignore
            }
            removeWallet(w.id);
          }
        } else if (w.kind === WalletKind.NWC) {
          const belongsToOther =
            Boolean(w.data?.pubkey && w.data.pubkey !== pubkey) ||
            (!w.data?.pubkey && !hasNwcUri(pubkey));
          if (belongsToOther) {
            try {
              disconnectNwcWallet();
            } catch {
              // ignore
            }
            removeWallet(w.id);
          }
        }
      }
      await detachForeignBitcoinConnect(pubkey);

      const pref = getWalletPreference(pubkey);

      // User explicitly disconnected their wallet in Wallet Settings — respect that.
      if (pref === "none") {
        restoredForPubkey = pubkey;
        return false;
      }

      // Everything below asks the signer to decrypt something, except Bitcoin
      // Connect. Wait until it has confirmed the account; if it doesn't, the
      // wallet can still be connected by hand.
      if (pref !== "bitcoin-connect") {
        if (!(await signerConfirmed(pubkey)) || !stillValid()) return false;
      }

      // 1. Local Spark wallet (NIP-44 encrypted mnemonic in localStorage)
      if (
        (pref === "spark" || pref === null) &&
        getBreezApiKey() &&
        hasSparkMnemonic(pubkey)
      ) {
        startLoading();
        try {
          const connected = await connectSparkWallet(pubkey, getBreezApiKey());
          if (!stillValid()) {
            if (connected && userLeft()) {
              await disconnectSparkWallet().catch(() => {});
            }
            return false;
          }
          if (connected) {
            ensureSparkWalletInStore(pubkey);
            setWalletPreference(pubkey, "spark");
            syncSparkStateToStore();
            restoredForPubkey = pubkey;
            restoreOpening = false;
            await refreshBalance();
            return true;
          }
        } catch (e) {
          // They said no (or didn't answer): don't ask about another wallet.
          if (e instanceof SignerReadError) return false;
          console.warn("[WalletManager] Local Spark auto-restore failed:", e);
        }
      }

      // 2. Local NWC wallet (per-pubkey NIP-44 encrypted URI in localStorage)
      if ((pref === "nwc" || pref === null) && hasNwcUri(pubkey)) {
        startLoading();
        try {
          const savedUri = await loadNwcUri(pubkey);
          if (!stillValid()) return false;
          if (savedUri) {
            // Never replace an NWC session the user connected while we were restoring.
            const nwcState = await connectNwcWallet(savedUri, {
              shouldCommit: () => stillValid() && !isNwcConnected(),
            });
            ensureNwcWalletInStore(pubkey, nwcState, savedUri);
            setWalletPreference(pubkey, "nwc");
            syncNwcStateToStore();
            restoredForPubkey = pubkey;
            return true;
          }
        } catch (e) {
          // Superseded by a user connect, logout, or another wallet: stop here.
          if (e instanceof NwcConnectAbortedError) return false;
          if (e instanceof SignerReadError) return false;
          console.warn("[WalletManager] Local NWC auto-restore failed:", e);
        }
      }

      // 3. Local Bitcoin Connect wallet (saved per-pubkey config or legacy bc:config)
      if (
        (pref === "bitcoin-connect" || pref === null) &&
        hasBitcoinConnectConfigForUser(pubkey)
      ) {
        startLoading();
        try {
          const connected = await restoreBitcoinConnectForUser(pubkey);
          if (!stillValid()) {
            if (userLeft()) {
              await suspendBitcoinConnectSession(pubkey).catch(() => {});
            }
            return false;
          }
          setWalletPreference(pubkey, "bitcoin-connect");
          restoredForPubkey = pubkey;
          if (connected) {
            return true;
          }
          // Even if the initial connect check timed out, BC listeners remain
          // attached and will update state as soon as the wallet responds.
          return false;
        } catch (e) {
          console.warn(
            "[WalletManager] Bitcoin Connect auto-restore failed:",
            e,
          );
        }
      }

      // 4. Online backups, for a new device or cleared storage. Finding them
      // needs no signer, so when no wallet was chosen here yet, the one backed
      // up last is opened, and it is the only one the signer is asked to read.
      if (!hasEncryptionSupport()) return false;
      // A wallet saved here that didn't open stays the one to try again.
      if (pref === null && (hasSparkMnemonic(pubkey) || hasNwcUri(pubkey))) return false;
      await ensureNDK().catch(() => {});

      const restoreNwc = async (backups: NwcBackupLocation[]): Promise<boolean | null> => {
        if (backups.length === 0) return null;
        startLoading();
        const candidate = await findNwcBackup(pubkey, backups, { stillWanted: canClaim });
        if (!candidate) return canClaim() ? null : false;
        if (!canClaim()) return false;
        let nwcState: NwcState;
        try {
          // shouldCommit is evaluated after verification and before the swap,
          // so a wallet the user connected meanwhile is never torn down.
          nwcState = await connectNwcWallet(candidate.uri, { shouldCommit: canClaim });
        } catch (e) {
          // Can't reach it right now: keep it, so it can be tried again.
          if (!(e instanceof NwcConnectAbortedError) && candidate.ciphertext && canClaim()) {
            await keepNwcUri(pubkey, candidate.uri, candidate.ciphertext);
            setWalletPreference(pubkey, "nwc");
          }
          throw e;
        }
        await keepNwcUri(pubkey, candidate.uri, candidate.ciphertext);
        ensureNwcWalletInStore(pubkey, nwcState, candidate.uri, candidate.walletName);
        setWalletPreference(pubkey, "nwc");
        syncNwcStateToStore();
        restoredForPubkey = pubkey;
        return true;
      };

      const restoreSpark = async (candidate: SparkBackupEntry): Promise<boolean> => {
        // The user may have left or connected a wallet in the meantime.
        if (!canClaim()) return false;
        startLoading();
        const mnemonic = await restoreSparkBackup(pubkey, candidate);
        if (!canClaim()) return false;
        // Before opening it: if it doesn't start, it stays saved to try again.
        setWalletPreference(pubkey, "spark");
        await importSparkWallet(pubkey, mnemonic, getBreezApiKey(), candidate.content);
        if (!stillValid()) {
          if (userLeft()) {
            await disconnectSparkWallet().catch(() => {});
          }
          return false;
        }
        try {
          localStorage.setItem(`wwz_backup_confirmed_${pubkey}`, "true");
        } catch {
          // ignore
        }
        ensureSparkWalletInStore(pubkey);
        syncSparkStateToStore();
        restoredForPubkey = pubkey;
        restoreOpening = false;
        await refreshBalance(true);
        return true;
      };

      try {
        if (pref === "nwc") {
          startLoading();
          if (await restoreNwc(await locateNwcBackups(pubkey))) return true;
        } else if (pref === "spark" || pref === null) {
          if (pref === "spark") startLoading();
          const [sparkBackups, nwcBackups] = await Promise.all([
            // Never over a saved wallet: it may only be slow to start.
            getBreezApiKey() && !hasSparkMnemonic(pubkey)
              ? listSparkBackups(pubkey)
              : Promise.resolve([]),
            pref === null
              ? locateNwcBackups(pubkey, { ownOnly: true }).catch(() => [])
              : Promise.resolve([]),
          ]);
          const spark =
            sparkBackups.find((b) => b.client === "wordswithzaps") ||
            (pref === "spark" ? sparkBackups[0] : undefined);
          const nwcIsNewer =
            nwcBackups.length > 0 &&
            (!spark || nwcBackups[0].createdAt > spark.createdAt);

          if (nwcIsNewer) {
            const restored = await restoreNwc(nwcBackups);
            if (restored !== null) return restored;
          }
          // Only reached past an NWC backup if that one held no wallet.
          if (spark) return await restoreSpark(spark);
        }
      } catch (e) {
        // Superseded, declined, or the wallet didn't open. Don't quietly open
        // the other kind of wallet instead.
        if (!(e instanceof NwcConnectAbortedError || e instanceof SignerReadError)) {
          console.warn("[WalletManager] Restoring from an online backup failed:", e);
        }
        return false;
      }

      if (stillValid()) {
        restoredForPubkey = pubkey;
      }
      return false;
    } finally {
      if (setLoading) {
        setWalletLoading(false);
      }
    }
  })();

  restorePromise = thisRestore;

  try {
    const restored = await thisRestore;
    if (!restored && stillValid() && !isBitcoinConnectConnected()) {
      showUnreachableWallet(pubkey);
    }
    return restored;
  } finally {
    if (restorePromise === thisRestore) {
      restorePromise = null;
      restorePromisePubkey = null;
    }
  }
}

/**
 * Initialize wallet manager on app startup.
 * Sets up state bridges immediately; full per-user restore runs once a Nostr
 * user session is available (via restoreWalletForUser).
 */
export async function initializeWalletManager(): Promise<void> {
  ensureSparkStateBridge();

  const currentUser = getCurrentUser();
  if (currentUser?.pubkey) {
    await restoreWalletForUser(currentUser.pubkey);
    return;
  }

  // If Bitcoin Connect was enabled before login finishes, attach listeners early
  // without wiping any cached wallet balance while Nostr session is still restoring.
  if (isBitcoinConnectEnabled()) {
    await initBitcoinConnect();
  }
}

/**
 * Get a BOLT11 invoice from a Lightning address
 * Used when paying via Bitcoin Connect which only accepts invoices
 */
async function getInvoiceFromLightningAddress(
  address: string,
  amountSats: number,
  comment?: string,
): Promise<string> {
  const [username, domain] = address.trim().toLowerCase().split("@");
  const lnurlpUrl = `https://${domain}/.well-known/lnurlp/${username}`;

  const response = await fetch(lnurlpUrl);
  if (!response.ok) {
    throw new Error(`Failed to resolve Lightning address: ${response.status}`);
  }

  const data = await response.json();
  if (data.status === "ERROR") {
    throw new Error(data.reason || "Lightning address resolution failed");
  }

  const amountMsats = amountSats * 1000;
  const minSendable = data.minSendable || 1000;
  const maxSendable = data.maxSendable || 100000000000;

  if (amountMsats < minSendable) {
    throw new Error(
      `Amount too small. Minimum: ${Math.ceil(minSendable / 1000)} sats`,
    );
  }
  if (amountMsats > maxSendable) {
    throw new Error(
      `Amount too large. Maximum: ${Math.floor(maxSendable / 1000)} sats`,
    );
  }

  // Build callback URL
  let callbackUrl = `${data.callback}${data.callback.includes("?") ? "&" : "?"}amount=${amountMsats}`;

  // Add comment if allowed
  if (comment && data.commentAllowed) {
    const trimmedComment =
      comment.length > data.commentAllowed
        ? comment.substring(0, data.commentAllowed)
        : comment;
    callbackUrl += `&comment=${encodeURIComponent(trimmedComment)}`;
  }

  const invoiceResponse = await fetch(callbackUrl);
  if (!invoiceResponse.ok) {
    throw new Error(`Failed to fetch invoice: ${invoiceResponse.status}`);
  }

  const invoiceData = await invoiceResponse.json();
  if (invoiceData.status === "ERROR") {
    throw new Error(
      invoiceData.reason || "Failed to get invoice from Lightning address",
    );
  }
  if (!invoiceData.pr) {
    throw new Error("No invoice returned from Lightning address");
  }

  return invoiceData.pr;
}

/**
 * Decode bech32 LNURL to URL
 */
function decodeLnurl(lnurl: string): string {
  const ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

  const lnurlLower = lnurl.toLowerCase();
  if (!lnurlLower.startsWith("lnurl")) {
    throw new Error("Invalid LNURL");
  }

  const data = lnurlLower.slice(lnurlLower.indexOf("1") + 1);
  const bytes: number[] = [];

  for (const char of data) {
    const value = ALPHABET.indexOf(char);
    if (value === -1) break;
    bytes.push(value);
  }

  let bits = 0;
  let value = 0;
  const result: number[] = [];

  for (const b of bytes) {
    value = (value << 5) | b;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      result.push((value >> bits) & 0xff);
    }
  }

  return new TextDecoder().decode(new Uint8Array(result));
}

// Re-export useful functions
export { hasSparkMnemonic } from "./spark";
export { hasNwcUri } from "./nwc";

export default {
  connectWallet,
  connectNwc,
  disconnectWallet,
  forgetWallet,
  suspendWalletSession,
  restoreWalletForUser,
  getWalletPreference,
  setWalletPreference,
  refreshBalance,
  sendPayment,
  createInvoice,
  createUsdbInvoice,
  getSparkReceiveAddress,
  setStableBalance,
  zapUser,
  isWalletReady,
  getLightningAddress,
  initializeWalletManager,
  getWalletStoreState,
  subscribeToWalletStore,
};
