import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useWallet } from "../hooks/useWallet";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import AmountInput from "./AmountInput";
import UserAvatar from "./UserAvatar";
import ProfileOverlay from "./ProfileOverlay";
import { PaymentMessage, TransactionFields } from "./TransactionDetails";
import { WalletKind, type Transaction } from "../types/wallet";
import type { NostrProfile } from "../types/nostr";
import {
  backupSparkToNostr,
  listSparkBackups,
  restoreSparkBackup,
  deleteSparkBackupFromNostr,
  type SparkBackupEntry,
} from "../wallet/spark/backup";
import {
  backupNwcToNostr,
  listNwcBackups,
  checkOwnNwcBackupStatus,
  deleteNwcBackupFromNostr,
  loadNwcUri,
  isValidNwcUri,
  getActiveNwcUri,
  type NwcBackupItem,
} from "../wallet/nwc";
import {
  getSparkLightningAddress,
  getSparkState,
  isSparkInitialized,
  subscribeToSparkState,
  checkLightningAddressAvailable,
  registerLightningAddress,
  deleteLightningAddress,
  refreshSparkLightningAddress,
  formatTokenAmount,
  parseTokenAmount,
  parseSparkPaymentInput,
  USDB_DECIMALS,
  type ParsedSparkInputSummary,
} from "../wallet/spark";
import { loadMnemonic } from "../wallet/spark/storage";
import {
  getLightningAddress,
  getTransactionHistory,
  getWalletStoreState,
} from "../wallet/walletManager";
import {
  enrichTransactionsWithZapReceipts,
  formatWalletCounterparty,
  sanitizeDescription,
} from "../wallet/zapHistory";
import {
  getActiveWalletIdentity,
  getStoredWalletIdentity,
} from "../wallet/walletIdentity";
import { getCurrentUser } from "../nostr/client";
import {
  fetchProfile,
  getCachedProfile,
  updateProfileLightningAddress,
} from "../nostr/profiles";
import {
  getBalanceHidden,
  setBalanceHidden,
  subscribeAppSettings,
} from "../settings/appSettings";
import {
  SparkLogo,
  NwcLogo,
  BitcoinConnectLogo,
} from "./icons/WalletIcons";
import { QRCodeSVG } from "qrcode.react";
import {
  TbArrowDownLeft,
  TbArrowLeft,
  TbArrowUpRight,
  TbCheck,
  TbCopy,
  TbEye,
  TbEyeOff,
  TbRefresh,
  TbSettings,
  TbShieldCheck,
  TbX,
} from "react-icons/tb";
import {
  sendPayment,
  createInvoice,
  createUsdbInvoice,
  getSparkReceiveAddress,
} from "../wallet/walletManager";
import "./WalletSettings.css";
import Shimmer from "./motion/Shimmer";
import ZapKindBadge from "./ZapKindBadge";
import { opponentsOf, zapKindOf } from "../utils/zapKind";

/** How often the list is read again while a first sync is bringing payments in. */
const HISTORY_POLL_MS = 3000;
const readSparkHistorySync = () => getSparkState().historySync;
const readSparkHistoryVersion = () => getSparkState().historyVersion;

interface WalletSettingsProps {
  onClose: () => void;
  onToast?: (message: string, tone?: "success" | "error" | "info") => void;
}

type ViewState =
  | "main"
  | "settings"
  | "receive"
  | "send"
  | "spark-options"
  | "spark-restore-phrase"
  | "nwc-options"
  | "backup"
  | "lightning-address";

interface WalletOptionCardProps {
  icon: React.ReactNode;
  iconClass: string;
  title: string;
  subtitle: string;
  /** A short tag beside the title, e.g. "Best for new users". */
  badge?: string;
  onClick: () => void;
  disabled?: boolean;
}

/** The signer declined to encrypt the connection string for this browser. */
const NWC_NOT_SAVED =
  "NWC wallet connected for this session only. Your signer didn't encrypt it, so it wasn't saved in this browser.";

function WalletOptionCard({
  icon,
  iconClass,
  title,
  subtitle,
  badge,
  onClick,
  disabled,
}: WalletOptionCardProps) {
  return (
    <button
      className={`wallet-option${badge ? " featured" : ""}`}
      onClick={onClick}
      disabled={disabled}
      type="button"
    >
      <div className={`wallet-option-icon ${iconClass}`}>{icon}</div>
      <div className="wallet-option-text">
        <span className="wallet-option-title">
          {title}
          {badge && <span className="wallet-option-badge">{badge}</span>}
        </span>
        <span className="wallet-option-subtitle">{subtitle}</span>
      </div>
    </button>
  );
}

/** "Dec 8, 4:08 PM", with the year only when it isn't this year. */
function formatTxTime(timestamp: number): string {
  const when = new Date(timestamp * 1000);
  return when.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(when.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * A token amount for the list: USDB in dollars and cents ("$1.96"), other
 * tokens as formatted. The exact amount goes in the tooltip.
 */
function formatTokenTx(tx: {
  tokenTicker?: string;
  tokenAmountRaw?: string;
  tokenDecimals?: number;
  tokenAmountFormatted?: string;
}): string {
  if (tx.tokenTicker === "USDB" && tx.tokenAmountRaw && tx.tokenDecimals !== undefined) {
    const value = Math.abs(Number(tx.tokenAmountRaw)) / 10 ** tx.tokenDecimals;
    if (value > 0 && value < 0.005) return "<$0.01";
    return value.toLocaleString(undefined, {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  return tx.tokenAmountFormatted ?? "";
}

/** Shown while the relays are searched for a wallet backup. */
function BackupSearchStatus({ detail }: { detail: string }) {
  return (
    <div className="backup-search" role="status">
      <span className="backup-search-spinner" aria-hidden="true" />
      <span className="backup-search-text">
        <span className="backup-search-title">Looking for a saved wallet…</span>
        <span className="backup-search-detail">{detail}</span>
      </span>
    </div>
  );
}

type FundsSubView = "main" | "receive" | "send";
type ReceiveAssetTab = "btc" | "usdb";
type SendAssetChoice = "btc" | "usdb";

const RECEIVE_PRESET_AMOUNTS = [1000, 5000, 10000, 21000];
const RECEIVE_USDB_PRESETS = ["1", "5", "10", "25"];

function hasPositiveRawAmount(raw?: string | null): boolean {
  if (!raw || !/^-?\d+$/.test(raw)) return false;
  try {
    return BigInt(raw) > 0n;
  } catch {
    return false;
  }
}

interface FundsViewProps {
  balance?: number;
  usdbBalanceFormatted?: string | null;
  usdbBalanceRaw?: string | null;
  stableBalanceActive?: boolean;
  isSparkWallet?: boolean;
  lightningAddress?: string | null;
  initialSubView?: FundsSubView;
  hideSend?: boolean;
  hideReceive?: boolean;
  title?: string;
  onBack: () => void;
  onBalanceChange?: () => void;
  onToast?: (message: string, tone?: "success" | "error" | "info") => void;
}

function FundsView({
  balance,
  usdbBalanceFormatted,
  usdbBalanceRaw,
  stableBalanceActive = false,
  isSparkWallet = false,
  lightningAddress,
  initialSubView = "main",
  hideSend = false,
  hideReceive = false,
  title = "Manage Funds",
  onBack,
  onBalanceChange,
  onToast,
}: FundsViewProps) {
  const [subView, setSubView] = useState<FundsSubView>(initialSubView);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Receive state
  const [receiveAsset, setReceiveAsset] = useState<ReceiveAssetTab>("btc");
  const [receiveAmount, setReceiveAmount] = useState("");
  const [selectedPreset, setSelectedPreset] = useState<
    number | "custom" | null
  >(null);
  const [receiveUsdbAmount, setReceiveUsdbAmount] = useState("");
  const [selectedUsdbPreset, setSelectedUsdbPreset] = useState<string | null>(
    null,
  );
  const [receiveDescription, setReceiveDescription] = useState("");
  const [invoice, setInvoice] = useState<string | null>(null);
  const [invoiceLabel, setInvoiceLabel] = useState<string>("");
  const [sparkAddress, setSparkAddress] = useState<string | null>(null);
  const [sparkAddressLoading, setSparkAddressLoading] = useState(false);
  const [sparkAddressError, setSparkAddressError] = useState<string | null>(
    null,
  );
  const sparkAddressAttemptedRef = useRef(false);
  const [sparkAddressCopied, setSparkAddressCopied] = useState(false);
  const [copied, setCopied] = useState(false);
  const [addressCopied, setAddressCopied] = useState(false);

  // Send state
  const [sendInput, setSendInput] = useState("");
  const [sendAmount, setSendAmount] = useState("");
  const [sendAsset, setSendAsset] = useState<SendAssetChoice>("btc");
  const [parsedSend, setParsedSend] = useState<ParsedSparkInputSummary | null>(
    null,
  );

  const hasUsdb = hasPositiveRawAmount(usdbBalanceRaw);
  const showUsdbRow = isSparkWallet && (stableBalanceActive || hasUsdb);

  const loadSparkAddress = useCallback(() => {
    setSparkAddressLoading(true);
    setSparkAddressError(null);
    getSparkReceiveAddress()
      .then((addr) => {
        setSparkAddress(addr);
      })
      .catch((err) => {
        console.warn("[FundsView] Failed to load Spark address:", err);
        setSparkAddressError("Spark address unavailable.");
      })
      .finally(() => setSparkAddressLoading(false));
  }, []);

  // Load Spark address once when switching to USDB receive tab (no retry loop on failure)
  useEffect(() => {
    if (
      subView === "receive" &&
      receiveAsset === "usdb" &&
      isSparkWallet &&
      !sparkAddress &&
      !sparkAddressAttemptedRef.current
    ) {
      sparkAddressAttemptedRef.current = true;
      loadSparkAddress();
    }
  }, [subView, receiveAsset, isSparkWallet, sparkAddress, loadSparkAddress]);

  // Parse pasted destination via Breez SDK so Spark invoices (spark1... with embedded amount/token)
  // are accurately distinguished from plain Spark addresses.
  const trimmedSend = sendInput.trim();
  useEffect(() => {
    if (!isSparkWallet || !trimmedSend || subView !== "send") {
      setParsedSend(null);
      return;
    }

    let canceled = false;
    const timer = setTimeout(() => {
      parseSparkPaymentInput(trimmedSend)
        .then((res) => {
          if (!canceled) {
            setParsedSend(res);
          }
        })
        .catch(() => {
          if (!canceled) {
            setParsedSend(null);
          }
        });
    }, 150);

    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, [isSparkWallet, trimmedSend, subView]);

  // Detect destination type for Send form
  const isLightningAddress =
    parsedSend?.type === "lightningAddress" ||
    parsedSend?.type === "lnurlPay" ||
    (parsedSend === null &&
      trimmedSend.length > 0 &&
      !trimmedSend.toLowerCase().startsWith("lnbc") &&
      trimmedSend.includes("@"));
  const isSparkAddress =
    isSparkWallet &&
    trimmedSend.length > 0 &&
    parsedSend?.type === "sparkAddress";
  const isAmountlessSparkInvoice =
    isSparkWallet &&
    parsedSend?.type === "sparkInvoice" &&
    !parsedSend.hasEmbeddedAmount;
  const needsAmount =
    isLightningAddress || isSparkAddress || isAmountlessSparkInvoice;
  // What the typed amount is in. An open-amount USDB invoice is paid in USDB.
  const amountIsUsdb =
    (isSparkAddress && sendAsset === "usdb") ||
    (isAmountlessSparkInvoice && Boolean(parsedSend?.isUsdb));

  const handleCreateInvoice = async () => {
    const amount = parseInt(receiveAmount, 10);
    if (isNaN(amount) || amount <= 0) {
      setError("Please enter a valid amount");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const result = await createInvoice(
        amount,
        receiveDescription || undefined,
      );
      setInvoice(result.invoice);
      setInvoiceLabel(`${amount.toLocaleString()} sats`);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to create invoice";
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateUsdbInvoice = async () => {
    const cleaned = receiveUsdbAmount.trim();
    let exactLabel: string;
    try {
      const units = parseTokenAmount(cleaned, USDB_DECIMALS);
      exactLabel = `$${formatTokenAmount(units, USDB_DECIMALS, 2)} USDB`;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Please enter a valid USDB amount",
      );
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const result = await createUsdbInvoice(
        cleaned,
        receiveDescription || undefined,
      );
      setInvoice(result.invoice);
      setInvoiceLabel(exactLabel);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to create USDB invoice";
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const handleCopyInvoice = async () => {
    if (!invoice) return;

    try {
      await navigator.clipboard.writeText(invoice);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Failed to copy to clipboard");
    }
  };

  const handleCopySparkAddress = async () => {
    if (!sparkAddress) return;
    try {
      await navigator.clipboard.writeText(sparkAddress);
      setSparkAddressCopied(true);
      setTimeout(() => setSparkAddressCopied(false), 2000);
    } catch {
      setError("Failed to copy to clipboard");
    }
  };

  const handleSendPayment = async () => {
    if (!trimmedSend) {
      setError("Please enter an invoice, Lightning address, or Spark address");
      return;
    }

    if (isLightningAddress) {
      const amount = parseInt(sendAmount, 10);
      if (isNaN(amount) || amount <= 0) {
        setError("Please enter an amount to send");
        return;
      }
    } else if (isSparkAddress || isAmountlessSparkInvoice) {
      if (amountIsUsdb) {
        try {
          parseTokenAmount(sendAmount.trim(), USDB_DECIMALS);
        } catch (err) {
          setError(
            err instanceof Error
              ? err.message
              : "Please enter a valid USDB amount to send",
          );
          return;
        }
      } else {
        const amount = parseInt(sendAmount, 10);
        if (isNaN(amount) || amount <= 0) {
          setError("Please enter an amount in sats to send");
          return;
        }
      }
    }

    setLoading(true);
    setError(null);

    try {
      const metadata = isLightningAddress
        ? { amount: parseInt(sendAmount, 10) }
        : isSparkAddress || isAmountlessSparkInvoice
          ? amountIsUsdb
            ? { usdbAmount: sendAmount.trim() }
            : { amount: parseInt(sendAmount, 10) }
          : undefined;
      const result = await sendPayment(trimmedSend, metadata);
      if (result.success) {
        onToast?.("Payment sent!", "success");
        onBalanceChange?.();
        onBack();
      } else {
        setError(result.error || "Payment failed");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Payment failed";
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const handleSubBack = () => {
    if (initialSubView !== "main") {
      onBack();
      return;
    }
    setSubView("main");
    setError(null);
    setInvoice(null);
    setInvoiceLabel("");
    setReceiveAmount("");
    setSelectedPreset(null);
    setReceiveUsdbAmount("");
    setSelectedUsdbPreset(null);
    setReceiveDescription("");
    setSendInput("");
    setSendAmount("");
    setSendAsset("btc");
    setParsedSend(null);
  };

  const handleCopyAddress = async () => {
    if (!lightningAddress) return;
    try {
      await navigator.clipboard.writeText(lightningAddress);
      setAddressCopied(true);
      setTimeout(() => setAddressCopied(false), 2000);
    } catch {
      setError("Failed to copy to clipboard");
    }
  };

  const handleSelectPreset = (amount: number) => {
    setSelectedPreset(amount);
    setReceiveAmount(String(amount));
  };

  const handleCustomAmount = () => {
    setSelectedPreset("custom");
    setReceiveAmount("");
  };

  const handleSelectUsdbPreset = (amount: string) => {
    setSelectedUsdbPreset(amount);
    setReceiveUsdbAmount(amount);
  };

  return (
    <>
      {subView === "main" && (
        <>
          <h2>{title}</h2>
          {error && <div className="wallet-error">{error}</div>}

          <div className="funds-balance-display">
            <span className="funds-balance-label">Balance</span>
            <span className="funds-balance-amount">
              <img
                src="/assets/bolt-yellow.svg"
                alt=""
                className="balance-bolt"
              />
              {balance !== undefined ? balance.toLocaleString() : "—"}
              <span className="funds-balance-unit">sats</span>
            </span>
            {showUsdbRow && (
              <div className="usdb-balance-pill">
                <span className="usdb-symbol">$</span>
                <span className="usdb-amount">
                  {usdbBalanceFormatted ?? "0.00"}
                </span>
                <span className="usdb-unit">USDB</span>
                {stableBalanceActive && (
                  <span className="usdb-auto-badge">Auto</span>
                )}
              </div>
            )}
          </div>

          <div className="funds-action-buttons">
            {!hideReceive && (
              <button
                className="funds-action-btn receive"
                onClick={() => setSubView("receive")}
              >
                <span className="funds-action-icon">↓</span>
                Receive
              </button>
            )}
            {!hideSend && (
              <button
                className="funds-action-btn send"
                onClick={() => setSubView("send")}
              >
                <span className="funds-action-icon">↑</span>
                Send
              </button>
            )}
          </div>
        </>
      )}

      {subView === "receive" && (
        <>
          <h2>{receiveAsset === "usdb" ? "Receive USDB" : "Receive Sats"}</h2>
          {error && <div className="wallet-error">{error}</div>}

          {!invoice && isSparkWallet && (
            <div className="asset-tab-row">
              <button
                type="button"
                className={`asset-tab-btn ${receiveAsset === "btc" ? "active" : ""}`}
                onClick={() => {
                  setReceiveAsset("btc");
                  setError(null);
                }}
              >
                Lightning (Sats)
              </button>
              <button
                type="button"
                className={`asset-tab-btn usdb ${receiveAsset === "usdb" ? "active" : ""}`}
                onClick={() => {
                  setReceiveAsset("usdb");
                  setError(null);
                }}
              >
                USDB (Spark)
              </button>
            </div>
          )}

          {!invoice ? (
            receiveAsset === "btc" ? (
              <>
                {stableBalanceActive && (
                  <p className="wallet-hint usdb-receive-note">
                    Stable Balance is ON — incoming sats automatically convert
                    to USDB.
                  </p>
                )}

                {/* Lightning Address section */}
                {lightningAddress && (
                  <div className="receive-section">
                    <div className="receive-section-header">
                      <span className="receive-section-title">
                        Lightning Address
                      </span>
                      <span className="receive-section-hint">
                        For any amount
                      </span>
                    </div>
                    <div className="receive-qr-container">
                      <QRCodeSVG
                        value={`lightning:${lightningAddress}`}
                        size={160}
                        level="M"
                        bgColor="#ffffff"
                        fgColor="#000000"
                        imageSettings={{
                          src: "/favicon.svg",
                          height: 32,
                          width: 32,
                          excavate: true,
                        }}
                      />
                    </div>
                    <div className="receive-address-display">
                      <code className="receive-address-text">
                        {lightningAddress}
                      </code>
                      <button
                        className="wallet-btn-small"
                        onClick={handleCopyAddress}
                      >
                        {addressCopied ? "Copied!" : "Copy"}
                      </button>
                    </div>
                  </div>
                )}

                {/* Invoice section */}
                <div className="receive-section">
                  <div className="receive-section-header">
                    <span className="receive-section-title">
                      {lightningAddress
                        ? "Or create invoice"
                        : "Create Invoice"}
                    </span>
                    <span className="receive-section-hint">
                      For specific amount
                    </span>
                  </div>

                  {/* Preset amounts */}
                  <div className="receive-presets">
                    {RECEIVE_PRESET_AMOUNTS.map((amount) => (
                      <button
                        key={amount}
                        className={`receive-preset-btn ${selectedPreset === amount ? "active" : ""}`}
                        onClick={() => handleSelectPreset(amount)}
                        disabled={loading}
                      >
                        {amount.toLocaleString()}
                      </button>
                    ))}
                    <button
                      className={`receive-preset-btn ${selectedPreset === "custom" ? "active" : ""}`}
                      onClick={handleCustomAmount}
                      disabled={loading}
                    >
                      Custom
                    </button>
                  </div>

                  {/* Custom amount input */}
                  {selectedPreset === "custom" && (
                    <div className="receive-custom-input">
                      <AmountInput
                        className="wallet-input"
                        placeholder="Enter amount in sats"
                        aria-label="Amount in sats"
                        value={receiveAmount}
                        onValueChange={setReceiveAmount}
                        disabled={loading}
                        maxLength={6}
                        autoFocus
                      />
                    </div>
                  )}

                  <button
                    className="wallet-btn primary receive-create-btn"
                    onClick={handleCreateInvoice}
                    disabled={loading || !receiveAmount}
                  >
                    {loading ? "Creating..." : "Create Invoice"}
                  </button>
                </div>
              </>
            ) : (
              <>
                {/* Spark Address section (receives USDB & BTC directly) */}
                <div className="receive-section">
                  <div className="receive-section-header">
                    <span className="receive-section-title">Spark Address</span>
                    <span className="receive-section-hint">
                      USDB or BTC · 0 fee
                    </span>
                  </div>
                  {sparkAddressLoading ? (
                    <p className="wallet-hint">
                      <Shimmer text="Loading Spark address..." />
                    </p>
                  ) : sparkAddress ? (
                    <>
                      <div className="receive-qr-container">
                        <QRCodeSVG
                          value={sparkAddress}
                          size={160}
                          level="M"
                          bgColor="#ffffff"
                          fgColor="#000000"
                          imageSettings={{
                            src: "/favicon.svg",
                            height: 32,
                            width: 32,
                            excavate: true,
                          }}
                        />
                      </div>
                      <div className="receive-address-display">
                        <code className="receive-address-text">
                          {sparkAddress.length > 22
                            ? `${sparkAddress.slice(0, 12)}…${sparkAddress.slice(-8)}`
                            : sparkAddress}
                        </code>
                        <button
                          className="wallet-btn-small"
                          onClick={handleCopySparkAddress}
                        >
                          {sparkAddressCopied ? "Copied!" : "Copy"}
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="receive-address-display">
                      <span className="wallet-hint">
                        {sparkAddressError || "Spark address unavailable."}
                      </span>
                      <button
                        type="button"
                        className="wallet-btn-small"
                        onClick={loadSparkAddress}
                      >
                        Retry
                      </button>
                    </div>
                  )}
                </div>

                {/* USDB Spark Invoice section */}
                <div className="receive-section">
                  <div className="receive-section-header">
                    <span className="receive-section-title">
                      Create USDB Invoice
                    </span>
                    <span className="receive-section-hint">
                      For specific USD amount
                    </span>
                  </div>

                  <div className="receive-presets">
                    {RECEIVE_USDB_PRESETS.map((amount) => (
                      <button
                        key={amount}
                        className={`receive-preset-btn ${selectedUsdbPreset === amount ? "active" : ""}`}
                        onClick={() => handleSelectUsdbPreset(amount)}
                        disabled={loading}
                      >
                        ${amount}
                      </button>
                    ))}
                    <button
                      className={`receive-preset-btn ${selectedUsdbPreset === "custom" ? "active" : ""}`}
                      onClick={() => {
                        setSelectedUsdbPreset("custom");
                        setReceiveUsdbAmount("");
                      }}
                      disabled={loading}
                    >
                      Custom
                    </button>
                  </div>

                  {selectedUsdbPreset === "custom" && (
                    <div className="receive-custom-input">
                      <AmountInput
                        decimal
                        className="wallet-input"
                        placeholder="Enter amount in USDB (e.g. 2.50)"
                        aria-label="Amount in USDB"
                        value={receiveUsdbAmount}
                        onValueChange={setReceiveUsdbAmount}
                        disabled={loading}
                        maxLength={12}
                        autoFocus
                      />
                    </div>
                  )}

                  <button
                    className="wallet-btn primary receive-create-btn"
                    onClick={handleCreateUsdbInvoice}
                    disabled={loading || !receiveUsdbAmount}
                  >
                    {loading ? "Creating..." : "Create USDB Invoice"}
                  </button>
                </div>
              </>
            )
          ) : (
            <>
              <div className="receive-qr-container">
                <QRCodeSVG
                  value={invoice}
                  size={180}
                  level="M"
                  bgColor="#ffffff"
                  fgColor="#000000"
                  imageSettings={{
                    src: "/favicon.svg",
                    height: 36,
                    width: 36,
                    excavate: true,
                  }}
                />
              </div>

              <div className="receive-invoice-container">
                <div className="receive-invoice-row">
                  <code className="receive-invoice-text">
                    {invoice.substring(0, 12)}…
                    {invoice.substring(invoice.length - 8)}
                  </code>
                  <button
                    className="wallet-btn-small"
                    onClick={handleCopyInvoice}
                  >
                    {copied ? "Copied!" : "Copy"}
                  </button>
                </div>

                <p className="receive-invoice-hint">
                  Scan QR code or copy invoice to receive {invoiceLabel}
                </p>
              </div>
              <button
                type="button"
                className="wallet-btn-small wallet-history-retry"
                style={{ width: "100%", marginTop: "12px" }}
                onClick={() => {
                  setInvoice(null);
                  setInvoiceLabel("");
                  setError(null);
                }}
              >
                Create Another Invoice
              </button>
            </>
          )}
        </>
      )}

      {subView === "send" && (
        <>
          <h2>Send Funds</h2>
          {error && <div className="wallet-error">{error}</div>}

          <div className="wallet-section">
            <label className="wallet-input-label">
              {isSparkWallet
                ? "Invoice, Lightning Address, or Spark Address"
                : "Invoice or Lightning Address"}
            </label>
            <textarea
              className="wallet-input"
              placeholder={
                isSparkWallet
                  ? "lnbc..., user@wallet.com, or spark1..."
                  : "lnbc... or user@wallet.com"
              }
              value={sendInput}
              onChange={(e) => setSendInput(e.target.value)}
              disabled={loading}
              rows={3}
            />
            {!needsAmount && !parsedSend?.formattedAmount && (
              <p className="wallet-hint wallet-input-hint">
                {isSparkWallet
                  ? "Paste a Lightning invoice (lnbc...), Lightning address, or Spark address/invoice (BTC or USDB)."
                  : "Paste a Lightning invoice (lnbc...) or enter a Lightning address (user@domain.com)"}
              </p>
            )}
            {parsedSend?.formattedAmount && (
              <p className="wallet-hint" style={{ marginTop: "6px" }}>
                Detected{" "}
                {parsedSend.type === "sparkInvoice"
                  ? parsedSend.isUsdb
                    ? "USDB Spark invoice"
                    : "Spark invoice"
                  : "Lightning invoice"}
                : <strong>{parsedSend.formattedAmount}</strong>
              </p>
            )}
          </div>

          {isSparkAddress && (
            <div className="asset-tab-row" style={{ marginBottom: "14px" }}>
              <button
                type="button"
                className={`asset-tab-btn ${sendAsset === "btc" ? "active" : ""}`}
                onClick={() => {
                  setSendAsset("btc");
                  setSendAmount("");
                }}
              >
                Send Sats
              </button>
              <button
                type="button"
                className={`asset-tab-btn usdb ${sendAsset === "usdb" ? "active" : ""}`}
                onClick={() => {
                  setSendAsset("usdb");
                  setSendAmount("");
                }}
              >
                Send USDB
              </button>
            </div>
          )}

          {/* Show amount input for lightning addresses or Spark addresses */}
          {needsAmount && (
            <div className="wallet-section">
              <label className="wallet-input-label">
                {amountIsUsdb
                  ? "Amount (USDB)"
                  : "Amount (sats)"}
              </label>
              <AmountInput
                decimal={amountIsUsdb}
                className="wallet-input"
                placeholder={
                  amountIsUsdb
                    ? "Enter amount in USDB (e.g. 5.00)"
                    : "Enter amount in sats"
                }
                value={sendAmount}
                onValueChange={setSendAmount}
                maxLength={12}
                disabled={loading}
              />
            </div>
          )}

          <div className="wallet-actions">
            <button
              className="wallet-btn-small wallet-history-retry"
              onClick={handleSubBack}
              disabled={loading}
            >
              Back
            </button>
            <button
              className="wallet-btn primary"
              onClick={handleSendPayment}
              disabled={
                loading ||
                !trimmedSend ||
                (needsAmount ? !sendAmount.trim() : false)
              }
            >
              {loading ? "Sending..." : "Send Payment"}
            </button>
          </div>
        </>
      )}
    </>
  );
}

export function WalletSettings({ onClose, onToast }: WalletSettingsProps) {
  useBodyScrollLock(true);
  const {
    wallets,
    activeWallet,
    createSparkWallet,
    importSparkWallet,
    reconnectSparkWallet,
    hasSparkWallet,
    sparkLightningAddress,
    setStableBalance,
    connectNwcWallet,
    reconnectNwcWallet,
    hasNwcWallet,
    nwcCapabilities,
    nwcLightningAddress,
    bitcoinConnectConnected,
    bitcoinConnectCapabilities,
    bitcoinConnectLightningAddress,
    connectBitcoinConnect,
    disconnectBitcoinConnect,
    disconnect,
    forgetWallet,
    refreshBalance,
    state,
  } = useWallet();

  const [view, setView] = useState<ViewState>("main");
  const [sparkMnemonic, setSparkMnemonic] = useState("");
  const [nwcUriInput, setNwcUriInput] = useState("");
  const [backupConfirmed, setBackupConfirmed] = useState(() => {
    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) return false;
    return (
      localStorage.getItem(`wwz_backup_confirmed_${currentUser.pubkey}`) ===
      "true"
    );
  });
  const [backupStatusChecked, setBackupStatusChecked] = useState(() => {
    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) return false;
    const stored = localStorage.getItem(
      `wwz_backup_confirmed_${currentUser.pubkey}`,
    );
    return stored === "true" || stored === "false";
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [togglingStableBalance, setTogglingStableBalance] = useState(false);
  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [checkingBackup, setCheckingBackup] = useState(false);
  const [sparkBackupsChecked, setSparkBackupsChecked] = useState(false);
  const [sparkBackups, setSparkBackups] = useState<SparkBackupEntry[]>([]);
  const [checkingNwcBackups, setCheckingNwcBackups] = useState(false);
  const [nwcBackups, setNwcBackups] = useState<NwcBackupItem[]>([]);
  const [ownNwcBackupStatus, setOwnNwcBackupStatus] = useState<{
    checked: boolean;
    exists: boolean;
    createdAt?: number;
  }>({ checked: false, exists: false });

  const handleToggleStableBalance = async () => {
    const nextEnabled = !state.stableBalanceActive;
    try {
      setTogglingStableBalance(true);
      setError(null);
      const isActive = await setStableBalance(nextEnabled);
      onToast?.(
        isActive
          ? "USDB Stable Balance enabled"
          : "USDB Stable Balance disabled (converting to sats)",
        "success",
      );
    } catch (e) {
      const message =
        e instanceof Error ? e.message : "Failed to update Stable Balance";
      setError(message);
      onToast?.(message, "error");
    } finally {
      setTogglingStableBalance(false);
    }
  };

  // Transaction history state
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [loadingTransactions, setLoadingTransactions] = useState(false);
  const [enrichingZaps, setEnrichingZaps] = useState(false);
  const [hasMoreTransactions, setHasMoreTransactions] = useState(false);
  const [expandedTxId, setExpandedTxId] = useState<string | null>(null);
  const [zapProfiles, setZapProfiles] = useState<Map<string, NostrProfile>>(
    new Map(),
  );
  const [profileFor, setProfileFor] = useState<string | null>(null);
  const [hideBalance, setHideBalance] = useState(getBalanceHidden);
  const [isHistoryScrolled, setIsHistoryScrolled] = useState(false);
  const [backupCalloutDismissed, setBackupCalloutDismissed] = useState(false);
  const [refreshingWallet, setRefreshingWallet] = useState(false);
  const loadingTxRef = useRef<string | null>(null);
  /** The payments changed during a load, so load once more after it. */
  const reloadOwedRef = useRef(false);
  const refreshHistoryRef = useRef<() => Promise<void>>(async () => {});
  /** Payments are on screen that haven't been matched to zaps yet. */
  const enrichOwedRef = useRef(false);
  const transactionsRef = useRef(transactions);
  transactionsRef.current = transactions;
  const sparkHistorySync = useSyncExternalStore(subscribeToSparkState, readSparkHistorySync);
  const sparkHistoryVersion = useSyncExternalStore(subscribeToSparkState, readSparkHistoryVersion);
  const enrichmentGenRef = useRef(0);
  const inFlightProfilesRef = useRef<Set<string>>(new Set());
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  // People you have played, for the "From an opponent" zap label.
  const opponents = useMemo(
    () => opponentsOf(getCurrentUser()?.pubkey),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [transactions],
  );
  const TRANSACTIONS_PER_PAGE = 30;

  useEffect(() => {
    return subscribeAppSettings(() => {
      setHideBalance(getBalanceHidden());
    });
  }, []);

  // Wallet removal confirmation state
  const [walletToRemove, setWalletToRemove] = useState<{
    id: string;
    name: string;
    kind: WalletKind;
  } | null>(null);
  const [clearFromBrowser, setClearFromBrowser] = useState(true);
  // After a switch: the profile still names another Lightning address.
  const [addressOffer, setAddressOffer] = useState<{
    from: string | null;
    to: string;
  } | null>(null);

  // Backup deletion confirmation state
  const [backupToDelete, setBackupToDelete] = useState<"spark" | "nwc" | null>(
    null,
  );

  // View credentials state
  const [showMnemonic, setShowMnemonic] = useState(false);
  const [viewMnemonic, setViewMnemonic] = useState<string | null>(null);
  const [showNwcUri, setShowNwcUri] = useState(false);
  const [viewNwcUri, setViewNwcUri] = useState<string | null>(null);
  const [nwcUriCopied, setNwcUriCopied] = useState(false);
  const [headerAddressCopied, setHeaderAddressCopied] = useState(false);
  const headerCopyTimerRef = useRef<number | null>(null);
  // Lightning address state (stays synced with reactive Spark SDK state)
  const [sparkLnAddress, setSparkLnAddress] = useState<string | null>(
    () => sparkLightningAddress ?? getSparkLightningAddress(),
  );
  const [sparkLnAddressLoading, setSparkLnAddressLoading] = useState(false);
  const [profileLnAddress, setProfileLnAddress] = useState<string | null>(null);
  const [newUsername, setNewUsername] = useState("");
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(
    null,
  );
  const [checkingUsername, setCheckingUsername] = useState(false);
  const [lnAddressToDelete, setLnAddressToDelete] = useState(false);
  const balanceKnown = state.balance !== undefined && state.balance !== null;
  const walletUnreachable = !balanceKnown && Boolean(state.unreachable);
  // Some NWC connections can't tell their balance; those aren't waiting on it.
  const walletSyncing =
    !balanceKnown &&
    !walletUnreachable &&
    (activeWallet?.kind === WalletKind.SPARK ||
      (activeWallet?.kind === WalletKind.NWC && nwcCapabilities.balance));

  useEffect(() => {
    setSparkLnAddress(sparkLightningAddress);
  }, [sparkLightningAddress]);

  useEffect(() => {
    return () => {
      if (headerCopyTimerRef.current !== null) {
        window.clearTimeout(headerCopyTimerRef.current);
      }
    };
  }, []);

  const handleCopyHeaderAddress = useCallback(
    async (address: string) => {
      try {
        await navigator.clipboard.writeText(address);
        setHeaderAddressCopied(true);
        if (headerCopyTimerRef.current !== null) {
          window.clearTimeout(headerCopyTimerRef.current);
        }
        headerCopyTimerRef.current = window.setTimeout(() => {
          setHeaderAddressCopied(false);
          headerCopyTimerRef.current = null;
        }, 1800);
        onToast?.("Lightning address copied", "success");
      } catch {
        onToast?.("Failed to copy address", "error");
      }
    },
    [onToast],
  );

  const isBCActive = !activeWallet && bitcoinConnectConnected;
  const isNwcActive = activeWallet?.kind === WalletKind.NWC;
  const isSparkActive = activeWallet?.kind === WalletKind.SPARK;
  const historySyncing = isSparkActive && sparkHistorySync === "syncing";
  const historySyncFailed = isSparkActive && sparkHistorySync === "failed";
  const hasConnectedWallet = Boolean(activeWallet || bitcoinConnectConnected);
  const canShowHistory =
    isSparkActive ||
    (isNwcActive && nwcCapabilities.history) ||
    (isBCActive && bitcoinConnectCapabilities.history);
  const canReceive =
    isSparkActive ||
    (isNwcActive && nwcCapabilities.receive) ||
    (isBCActive && bitcoinConnectCapabilities.receive);
  const canSend =
    isSparkActive || (isNwcActive && nwcCapabilities.pay) || isBCActive;

  const activeWalletKey = activeWallet?.id || (bitcoinConnectConnected ? "bc" : "");
  const activeWalletKeyRef = useRef(activeWalletKey);
  activeWalletKeyRef.current = activeWalletKey;

  // Match payments to kind 9735 zap receipts from relays in the background, so
  // history renders immediately and pfps/handles/messages fill in live.
  const enrichFromRelays = useCallback((list: Transaction[], forceRefresh: boolean) => {
    const myPubkey = getCurrentUser()?.pubkey;
    if (!myPubkey || list.length === 0) return;
    enrichOwedRef.current = false;
    const gen = ++enrichmentGenRef.current;
    setEnrichingZaps(true);
    enrichTransactionsWithZapReceipts(myPubkey, list, { forceRefresh })
      .then((enriched) => {
        if (gen !== enrichmentGenRef.current) return;
        const byId = new Map(enriched.map((t) => [t.id, t]));
        setTransactions((prev) =>
          prev.map((tx) => {
            const next = byId.get(tx.id);
            if (!next) return tx;
            return {
              ...tx,
              zapPubkey: tx.zapPubkey || next.zapPubkey,
              zapComment: tx.zapComment || next.zapComment,
              zapGameId: tx.zapGameId || next.zapGameId,
            };
          }),
        );
      })
      .catch(() => {})
      .finally(() => {
        if (gen === enrichmentGenRef.current) setEnrichingZaps(false);
      });
  }, []);

  // Load transactions (and progressively enrich with Nostr kind 9735 zap receipts)
  const loadTransactions = useCallback(
    async (reset = false, forceRefreshReceipts = false) => {
      // One load at a time per wallet. After a switch, the new wallet loads
      // right away and the old wallet's late answer is dropped.
      const walletKey = activeWalletKeyRef.current;
      if (loadingTxRef.current === walletKey) return;
      loadingTxRef.current = walletKey;
      const stale = () => activeWalletKeyRef.current !== walletKey;
      setLoadingTransactions(true);
      try {
        const offset = reset ? 0 : transactions.length;
        const result = await getTransactionHistory({
          limit: TRANSACTIONS_PER_PAGE,
          offset,
        });
        if (stale()) return;
        setHistoryFailed(Boolean(result.failed));
        if (result.failed) return; // keep what's already shown
        if (reset) {
          setTransactions(result.transactions);
        } else {
          setTransactions((prev) => {
            const seen = new Set(prev.map((t) => t.id));
            const added = result.transactions.filter((t) => !seen.has(t.id));
            return [...prev, ...added];
          });
        }
        setHasMoreTransactions(result.hasMore);

        enrichFromRelays(result.transactions, forceRefreshReceipts);
      } catch (e) {
        console.error("Failed to load transactions:", e);
      } finally {
        if (loadingTxRef.current === walletKey) {
          loadingTxRef.current = null;
          setLoadingTransactions(false);
          if (reloadOwedRef.current) void refreshHistoryRef.current();
        }
      }
    },
    [transactions.length, enrichFromRelays],
  );

  // Read the history again in place: everything already listed stays, with its
  // zap details, and new payments join it. Only for a Spark wallet that is
  // already open: this runs by itself, so it must never reconnect one, which
  // can put a request in front of the player's signer.
  const refreshHistory = useCallback(async () => {
    const walletKey = activeWalletKeyRef.current;
    if (loadingTxRef.current === walletKey) {
      reloadOwedRef.current = true;
      return;
    }
    loadingTxRef.current = walletKey;
    try {
      do {
        reloadOwedRef.current = false;
        if (!isSparkInitialized()) return;
        const shown = transactionsRef.current;
        const result = await getTransactionHistory({
          limit: Math.max(TRANSACTIONS_PER_PAGE, shown.length),
        });
        if (activeWalletKeyRef.current !== walletKey) return;
        if (result.failed) return; // keep what's already shown
        setHistoryFailed(false);
        const before = new Map(transactionsRef.current.map((t) => [t.id, t]));
        const next = result.transactions.map((tx) => {
          const old = before.get(tx.id);
          if (!old) return tx;
          return {
            ...tx,
            zapPubkey: tx.zapPubkey || old.zapPubkey,
            zapComment: tx.zapComment || old.zapComment,
            zapGameId: tx.zapGameId || old.zapGameId,
          };
        });
        if (next.some((tx) => !before.has(tx.id))) enrichOwedRef.current = true;
        setTransactions(next);
        setHasMoreTransactions(result.hasMore);
        // Match zaps once the payments are all in, not on every page of them.
        if (enrichOwedRef.current && getSparkState().historySync !== "syncing") {
          enrichFromRelays(next, false);
        }
      } while (reloadOwedRef.current);
    } catch (e) {
      console.error("Failed to refresh transactions:", e);
    } finally {
      if (loadingTxRef.current === walletKey) loadingTxRef.current = null;
    }
  }, [enrichFromRelays]);
  refreshHistoryRef.current = refreshHistory;

  // Auto-load history whenever the wallet home view is active with a connected wallet
  const shownWalletKeyRef = useRef(activeWalletKey);
  useEffect(() => {
    if (shownWalletKeyRef.current !== activeWalletKey) {
      shownWalletKeyRef.current = activeWalletKey;
      enrichmentGenRef.current++;
      setEnrichingZaps(false);
      setHistoryFailed(false);
      setTransactions([]);
      setHasMoreTransactions(false);
      setExpandedTxId(null);
    }
    setIsHistoryScrolled(false);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
    if (view === "main" && hasConnectedWallet && canShowHistory) {
      void loadTransactions(true);
    } else if (!hasConnectedWallet) {
      setTransactions([]);
      setHasMoreTransactions(false);
    }
  }, [view, activeWalletKey, canShowHistory]); // eslint-disable-line react-hooks/exhaustive-deps

  // Spark downloads its payments after it opens, and new ones arrive while
  // this is open. Follow both.
  const followSparkHistory = isSparkActive && view === "main";
  useEffect(() => {
    if (followSparkHistory) void refreshHistory();
  }, [followSparkHistory, sparkHistoryVersion, sparkHistorySync, refreshHistory]);
  useEffect(() => {
    if (!followSparkHistory || !historySyncing) return;
    const timer = window.setInterval(() => void refreshHistory(), HISTORY_POLL_MS);
    return () => window.clearInterval(timer);
  }, [followSparkHistory, historySyncing, refreshHistory]);

  // Hydrate cached profiles immediately, then fetch missing profiles for zap transactions
  useEffect(() => {
    const missing = new Set<string>();
    const cachedHits: Array<[string, NostrProfile]> = [];

    for (const tx of transactions) {
      const pk = tx.zapPubkey;
      if (!pk || zapProfiles.has(pk)) continue;
      const cached = getCachedProfile(pk);
      if (cached) {
        cachedHits.push([pk, cached]);
      } else if (!inFlightProfilesRef.current.has(pk)) {
        missing.add(pk);
      }
    }

    if (cachedHits.length > 0) {
      setZapProfiles((prev) => {
        const next = new Map(prev);
        for (const [pk, profile] of cachedHits) next.set(pk, profile);
        return next;
      });
    }

    if (missing.size === 0) return;

    let canceled = false;
    for (const pubkey of missing) {
      inFlightProfilesRef.current.add(pubkey);
      fetchProfile(pubkey)
        .then((profile) => {
          if (canceled || !profile) return;
          setZapProfiles((prev) => {
            const next = new Map(prev);
            next.set(pubkey, profile);
            return next;
          });
        })
        .catch(() => {
          // Ignore — fallback short npub + default avatar will render
        })
        .finally(() => {
          inFlightProfilesRef.current.delete(pubkey);
        });
    }
    return () => {
      canceled = true;
    };
  }, [transactions]); // eslint-disable-line react-hooks/exhaustive-deps

  // Check for Nostr backups when entering spark-options view
  const scanSparkBackups = useCallback(() => {
    const currentUser = getCurrentUser();
    setSparkBackupsChecked(false);
    if (!currentUser?.pubkey) {
      setSparkBackups([]);
      setCheckingBackup(false);
      return;
    }
    setCheckingBackup(true);
    setSparkBackups([]);
    listSparkBackups(currentUser.pubkey)
      .then((backups) => setSparkBackups(backups))
      .catch(() => setSparkBackups([]))
      .finally(() => {
        setCheckingBackup(false);
        setSparkBackupsChecked(true);
      });
  }, []);

  useEffect(() => {
    if (view === "spark-options") scanSparkBackups();
  }, [view, scanSparkBackups]);

  // Keep backup confirmation synced when Spark auto-restores while the modal
  // is open, and silently verify against Nostr backups if localStorage has no
  // recorded confirmation state yet.
  useEffect(() => {
    if (!isSparkActive) return;
    const pubkey = getCurrentUser()?.pubkey;
    if (!pubkey) return;

    const stored = localStorage.getItem(`wwz_backup_confirmed_${pubkey}`);
    if (stored === "true") {
      setBackupConfirmed(true);
      setBackupStatusChecked(true);
      return;
    }
    if (stored === "false") {
      setBackupConfirmed(false);
      setBackupStatusChecked(true);
      return;
    }

    let canceled = false;
    listSparkBackups(pubkey)
      .then((backups) => {
        if (canceled) return;
        if (backups.length > 0) {
          try {
            localStorage.setItem(`wwz_backup_confirmed_${pubkey}`, "true");
          } catch {
            // ignore
          }
          setBackupConfirmed(true);
        }
      })
      .catch(() => {
        // Relay lookup failed — fall back to showing the reminder
      })
      .finally(() => {
        if (!canceled) {
          setBackupStatusChecked(true);
        }
      });

    return () => {
      canceled = true;
    };
  }, [isSparkActive, activeWallet?.id]);

  const scanNwcBackups = useCallback(async () => {
    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) {
      setNwcBackups([]);
      setCheckingNwcBackups(false);
      return;
    }
    setCheckingNwcBackups(true);
    setNwcBackups([]);
    try {
      const backups = await listNwcBackups(currentUser.pubkey);
      setNwcBackups(backups);
    } catch {
      setNwcBackups([]);
    } finally {
      setCheckingNwcBackups(false);
    }
  }, []);

  // Check for compatible NWC backups (Words With Zaps, Sidecar, zap.cooking, Amethyst, Wisp)
  useEffect(() => {
    if (view === "nwc-options") {
      void scanNwcBackups();
    }
  }, [view, scanNwcBackups]);

  // Check Words With Zaps' own NWC backup status when entering Manage Backups
  useEffect(() => {
    if (
      view === "backup" &&
      (hasNwcWallet || activeWallet?.kind === WalletKind.NWC)
    ) {
      const currentUser = getCurrentUser();
      if (currentUser?.pubkey) {
        checkOwnNwcBackupStatus(currentUser.pubkey)
          .then((res) =>
            setOwnNwcBackupStatus({
              checked: true,
              exists: res.exists,
              createdAt: res.createdAt,
            }),
          )
          .catch(() => setOwnNwcBackupStatus({ checked: true, exists: false }));
      }
    }
  }, [view, hasNwcWallet, activeWallet?.kind]);

  // Load lightning addresses when needed (main/settings for status dot, receive, lightning-address)
  useEffect(() => {
    if (
      view === "lightning-address" ||
      view === "receive" ||
      view === "settings" ||
      view === "main"
    ) {
      // Get Spark lightning address - first check cached, then refresh from SDK
      const cachedSparkAddr = getSparkLightningAddress();
      if (cachedSparkAddr) {
        setSparkLnAddress(cachedSparkAddr);
      }

      if (hasSparkWallet || isSparkActive) {
        // If no cached address, show loading while we fetch from SDK
        if (!cachedSparkAddr && view === "lightning-address") {
          setSparkLnAddressLoading(true);
        }
        refreshSparkLightningAddress()
          .then((addr) => {
            setSparkLnAddress(addr);
          })
          .catch(() => {
            // Keep cached value if refresh fails
          })
          .finally(() => {
            setSparkLnAddressLoading(false);
          });
      }

      // Only load profile and reset form for lightning-address view
      if (view === "lightning-address") {
        // Get profile lightning address
        const currentUser = getCurrentUser();
        if (currentUser?.pubkey) {
          fetchProfile(currentUser.pubkey)
            .then((profile) => {
              setProfileLnAddress(profile?.lud16 || null);
            })
            .catch(() => setProfileLnAddress(null));
        }

        // Reset form state
        setNewUsername("");
        setUsernameAvailable(null);
        setLnAddressToDelete(false);
      }
    }
  }, [view, hasSparkWallet, isSparkActive]);

  // Back navigation destination for sub-views
  const handleBack = useCallback(() => {
    setError(null);
    setBackupStatus(null);
    if (view === "spark-restore-phrase") {
      setView("spark-options");
    } else if (
      view === "lightning-address" ||
      ((view === "backup" ||
        view === "spark-options" ||
        view === "nwc-options") &&
        hasConnectedWallet)
    ) {
      setView("settings");
    } else {
      setView("main");
    }
  }, [view, hasConnectedWallet]);

  // Escape closes profile overlay or nested dialogs first, then backs out of sub-views or closes modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector("[data-wwz-overlay]")) return;
      if (walletToRemove || backupToDelete) return;
      if (addressOffer) {
        setAddressOffer(null);
        setError(null);
        return;
      }
      if (showMnemonic) {
        setShowMnemonic(false);
        setViewMnemonic(null);
        return;
      }
      if (showNwcUri) {
        setShowNwcUri(false);
        setViewNwcUri(null);
        setNwcUriCopied(false);
        return;
      }
      if (lnAddressToDelete) {
        setLnAddressToDelete(false);
        return;
      }
      if (view === "main") {
        onClose();
      } else {
        handleBack();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    view,
    walletToRemove,
    backupToDelete,
    addressOffer,
    showMnemonic,
    showNwcUri,
    lnAddressToDelete,
    onClose,
    handleBack,
  ]);

  // Debounced username availability check
  useEffect(() => {
    if (!newUsername.trim() || view !== "lightning-address") {
      setUsernameAvailable(null);
      return;
    }

    const timer = setTimeout(async () => {
      setCheckingUsername(true);
      try {
        const available = await checkLightningAddressAvailable(
          newUsername.trim(),
        );
        setUsernameAvailable(available);
      } catch {
        setUsernameAvailable(null);
      } finally {
        setCheckingUsername(false);
      }
    }, 500);

    return () => clearTimeout(timer);
  }, [newUsername, view]);

  // One wallet of each kind can be saved; one is in use at a time.
  const isKindSaved = (kind: WalletKind) =>
    wallets.some((w) => w.kind === kind) ||
    (kind === WalletKind.SPARK ? hasSparkWallet : hasNwcWallet);
  const kindLabel = (kind: WalletKind) =>
    kind === WalletKind.SPARK ? "Spark wallet" : "NWC wallet";

  /**
   * After changing wallets, offer to point the profile's Lightning address at
   * the new one. Without that, zaps keep going to the previous wallet.
   */
  const offerAddressUpdate = async (kind: WalletKind) => {
    const pubkey = getCurrentUser()?.pubkey;
    if (!pubkey) return;
    const [profile] = await Promise.all([
      fetchProfile(pubkey, { fresh: true }).catch(() => null),
      kind === WalletKind.SPARK
        ? refreshSparkLightningAddress().catch(() => null)
        : null,
    ]);
    // Without the profile there's nothing to compare, or to safely change.
    if (!profile || getCurrentUser()?.pubkey !== pubkey) return;
    const to = getLightningAddress()?.trim();
    const from = profile.lud16?.trim() || null;
    if (!to) {
      if (from) {
        onToast?.(
          `This wallet has no Lightning address, so zaps still go to ${from}`,
          "info",
        );
      }
      return;
    }
    if (from?.toLowerCase() !== to.toLowerCase()) setAddressOffer({ from, to });
  };

  const handleSwitchWallet = async (kind: WalletKind) => {
    try {
      setLoading(true);
      setLoadingAction(`switching:${kind}`);
      setError(null);
      setBackupStatus(null);
      await (kind === WalletKind.SPARK
        ? reconnectSparkWallet()
        : reconnectNwcWallet());
      onToast?.(`Switched to your ${kindLabel(kind)}`, "success");
      setView("main");
      void offerAddressUpdate(kind);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't switch wallets");
    } finally {
      setLoading(false);
      setLoadingAction(null);
    }
  };

  const handleAcceptAddressOffer = async () => {
    if (!addressOffer) return;
    try {
      setLoading(true);
      setError(null);
      await updateProfileLightningAddress(addressOffer.to);
      setProfileLnAddress(addressOffer.to);
      setAddressOffer(null);
      onToast?.("Profile updated", "success");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update profile");
    } finally {
      setLoading(false);
    }
  };

  const handleCreateSpark = async () => {
    const addingSecond = Boolean(activeWallet);
    try {
      setLoading(true);
      setLoadingAction("creating");
      setError(null);
      await createSparkWallet();
      const currentUser = getCurrentUser();
      if (currentUser?.pubkey) {
        try {
          localStorage.setItem(
            `wwz_backup_confirmed_${currentUser.pubkey}`,
            "false",
          );
        } catch {
          // ignore
        }
      }
      setBackupConfirmed(false);
      setBackupStatusChecked(true);
      // Skip mnemonic screen — callout & glow on "Manage Backups" nudge backup
      setView("main");
      if (addingSecond) void offerAddressUpdate(WalletKind.SPARK);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create wallet");
    } finally {
      setLoading(false);
      setLoadingAction(null);
    }
  };

  const handleImportSpark = async () => {
    const addingSecond = Boolean(activeWallet);
    try {
      setLoading(true);
      setError(null);
      await importSparkWallet(sparkMnemonic.trim());
      markBackupConfirmed();
      setSparkMnemonic("");
      setView("main");
      if (addingSecond) void offerAddressUpdate(WalletKind.SPARK);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to import wallet");
    } finally {
      setLoading(false);
    }
  };

  const handleBackupSpark = async () => {
    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) {
      setError("Must be logged in to backup");
      return;
    }

    try {
      setLoading(true);
      setError(null);
      await backupSparkToNostr(currentUser.pubkey);
      setBackupStatus("Spark backup saved to Nostr");
      markBackupConfirmed();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backup failed");
    } finally {
      setLoading(false);
    }
  };

  const handleBackupNwc = async () => {
    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) {
      setError("Must be logged in to backup");
      return;
    }

    try {
      setLoading(true);
      setError(null);
      const evt = await backupNwcToNostr(currentUser.pubkey);
      setOwnNwcBackupStatus({
        checked: true,
        exists: true,
        createdAt: evt.created_at || Math.floor(Date.now() / 1000),
      });
      setBackupStatus(
        "NWC backup saved to Nostr (encrypted with NIP-44)",
      );
      onToast?.("NWC backup saved to Nostr", "success");
    } catch (e) {
      setError(e instanceof Error ? e.message : "NWC backup failed");
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmDeleteBackup = async () => {
    if (!backupToDelete) return;

    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) {
      setError("Must be logged in to delete backup");
      setBackupToDelete(null);
      return;
    }

    try {
      setLoading(true);
      setError(null);
      if (backupToDelete === "spark") {
        await deleteSparkBackupFromNostr(currentUser.pubkey);
        setBackupStatus("Spark backup deleted from Nostr");
      } else if (backupToDelete === "nwc") {
        await deleteNwcBackupFromNostr(currentUser.pubkey);
        setOwnNwcBackupStatus({ checked: true, exists: false });
        setBackupStatus("Words With Zaps NWC backup deleted from Nostr");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setLoading(false);
      setBackupToDelete(null);
    }
  };

  const handleRestoreSparkBackup = async (backup: SparkBackupEntry) => {
    const addingSecond = Boolean(activeWallet);
    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) {
      setError("Must be logged in to restore");
      return;
    }

    try {
      setLoading(true);
      setLoadingAction(`restoring:${backup.id}`);
      const mnemonic = await restoreSparkBackup(currentUser.pubkey, backup);
      await importSparkWallet(mnemonic);
      markBackupConfirmed();
      // Force sync and refresh balance after restore
      await refreshBalance(true);
      setBackupStatus("Spark wallet restored from Nostr");
      setView("main");
      if (addingSecond) void offerAddressUpdate(WalletKind.SPARK);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Restore failed");
    } finally {
      setLoading(false);
      setLoadingAction(null);
    }
  };

  const handleReconnectSpark = async () => {
    try {
      setLoading(true);
      setError(null);
      await reconnectSparkWallet();
      setView("main");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to reconnect Spark wallet",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleConnectNwcUri = async () => {
    const trimmed = nwcUriInput.trim();
    if (!trimmed) return;
    const addingSecond = Boolean(activeWallet);

    try {
      setLoading(true);
      setLoadingAction("connecting-nwc");
      setError(null);
      const { saved } = await connectNwcWallet(trimmed);
      setNwcUriInput("");
      setBackupStatus(saved ? "NWC wallet connected" : NWC_NOT_SAVED);
      onToast?.("NWC wallet connected", "success");
      setView("main");
      if (addingSecond) void offerAddressUpdate(WalletKind.NWC);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to connect NWC wallet",
      );
    } finally {
      setLoading(false);
      setLoadingAction(null);
    }
  };

  const handleRestoreNwcBackup = async (backup: NwcBackupItem) => {
    const addingSecond = Boolean(activeWallet);
    try {
      setLoading(true);
      setLoadingAction(`restoring-nwc:${backup.id}`);
      setError(null);
      const { saved } = await connectNwcWallet(backup.uri, {
        name: backup.walletName,
        ciphertext: backup.ciphertext,
      });
      setBackupStatus(
        saved ? `NWC wallet restored from ${backup.sourceApp}` : NWC_NOT_SAVED,
      );
      onToast?.(`Restored NWC wallet from ${backup.sourceApp}`, "success");
      setView("main");
      if (addingSecond) void offerAddressUpdate(WalletKind.NWC);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to restore NWC wallet",
      );
    } finally {
      setLoading(false);
      setLoadingAction(null);
    }
  };

  const handleReconnectNwc = async () => {
    try {
      setLoading(true);
      setLoadingAction("reconnecting-nwc");
      setError(null);
      await reconnectNwcWallet();
      onToast?.("NWC wallet reconnected", "success");
      setView("main");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to reconnect NWC wallet",
      );
    } finally {
      setLoading(false);
      setLoadingAction(null);
    }
  };

  const handleConfirmRemoveWallet = async () => {
    if (!walletToRemove) return;
    const { kind } = walletToRemove;
    const next = kind === WalletKind.SPARK ? WalletKind.NWC : WalletKind.SPARK;
    const switchesTo =
      walletToRemove.id !== "bitcoin-connect" &&
      activeWallet?.kind === kind &&
      isKindSaved(next)
        ? next
        : null;

    try {
      setLoading(true);

      // Handle external wallets
      if (walletToRemove.id === "bitcoin-connect") {
        await disconnectBitcoinConnect();
      } else if (isKindSaved(next)) {
        await forgetWallet(kind);
      } else {
        await disconnect(walletToRemove.id, { clearFromBrowser });
      }

      setWalletToRemove(null);
      setClearFromBrowser(true);
      setView("main");
      if (switchesTo !== null) {
        onToast?.(`Switched to your ${kindLabel(switchesTo)}`, "success");
        void offerAddressUpdate(switchesTo);
      }
    } catch (e) {
      setWalletToRemove(null);
      setClearFromBrowser(true);
      setError(e instanceof Error ? e.message : "Failed to remove wallet");
    } finally {
      setLoading(false);
    }
  };

  const handleRefreshAll = async () => {
    if (refreshingWallet) return;
    setRefreshingWallet(true);
    try {
      const [balance] = await Promise.all([
        refreshBalance(true),
        canShowHistory ? loadTransactions(true, true) : Promise.resolve(),
      ]);
      if (balance !== null) {
        onToast?.("Wallet synced", "success");
      } else if (getWalletStoreState().unreachable) {
        onToast?.("Couldn't reach your wallet", "error");
      } else {
        onToast?.("Still syncing your wallet", "info");
      }
    } finally {
      setRefreshingWallet(false);
    }
  };

  const markBackupConfirmed = () => {
    const currentUser = getCurrentUser();
    if (currentUser?.pubkey) {
      try {
        localStorage.setItem(
          `wwz_backup_confirmed_${currentUser.pubkey}`,
          "true",
        );
      } catch {
        // ignore
      }
    }
    setBackupConfirmed(true);
    setBackupStatusChecked(true);
  };


  // View credentials handlers
  const handleViewMnemonic = async () => {
    const currentUser = getCurrentUser();
    if (!currentUser?.pubkey) return;

    try {
      const mnemonic = await loadMnemonic(currentUser.pubkey);
      if (mnemonic) {
        setViewMnemonic(mnemonic);
        setShowMnemonic(true);
      } else {
        setError("Could not load recovery phrase");
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to load recovery phrase",
      );
    }
  };

  const handleViewNwcUri = async () => {
    const currentUser = getCurrentUser();
    try {
      const uri =
        getActiveNwcUri() ||
        (currentUser?.pubkey ? await loadNwcUri(currentUser.pubkey) : null);
      if (uri) {
        setViewNwcUri(uri);
        setNwcUriCopied(false);
        setShowNwcUri(true);
      } else {
        setError("Could not load NWC connection string");
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Failed to load NWC connection string",
      );
    }
  };

  const handleCopyNwcUri = async () => {
    if (!viewNwcUri) return;
    try {
      await navigator.clipboard.writeText(viewNwcUri);
      setNwcUriCopied(true);
      setTimeout(() => setNwcUriCopied(false), 2000);
    } catch {
      setError("Failed to copy to clipboard");
    }
  };

  // Lightning address handlers
  const handleRegisterLightningAddress = async () => {
    if (!newUsername.trim() || !usernameAvailable) return;

    try {
      setLoading(true);
      setError(null);
      const address = await registerLightningAddress(newUsername.trim());
      setSparkLnAddress(address);
      setNewUsername("");
      setUsernameAvailable(null);
      setBackupStatus(`Lightning address ${address} registered!`);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to register lightning address",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteLightningAddress = async () => {
    try {
      setLoading(true);
      setError(null);
      await deleteLightningAddress();
      setSparkLnAddress(null);
      setLnAddressToDelete(false);
      setBackupStatus("Lightning address deleted");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Failed to delete lightning address",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateProfileLightningAddress = async (newAddress: string) => {
    try {
      setLoading(true);
      setError(null);
      await updateProfileLightningAddress(newAddress);
      setProfileLnAddress(newAddress);
      setBackupStatus("Profile lightning address updated!");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update profile");
    } finally {
      setLoading(false);
    }
  };

  // Get the active wallet's lightning address
  const getActiveWalletLightningAddress = (): string | null => {
    if (isBCActive) return bitcoinConnectLightningAddress;
    if (!activeWallet) return null;
    if (activeWallet.kind === WalletKind.SPARK) return sparkLnAddress;
    if (activeWallet.kind === WalletKind.NWC) {
      return nwcLightningAddress || activeWallet.data?.lud16 || null;
    }
    return null;
  };


  // Wallet removal confirmation modal
  if (walletToRemove) {
    const isExternalWallet = walletToRemove.id === "bitcoin-connect";
    const isSpark = walletToRemove.kind === WalletKind.SPARK;
    const next = isSpark ? WalletKind.NWC : WalletKind.SPARK;
    // With another wallet saved, removing always forgets this one: switching
    // is how you stop using it and keep it.
    const hasOther = !isExternalWallet && isKindSaved(next);
    const switches = hasOther && activeWallet?.kind === walletToRemove.kind;
    const mayLackBackup =
      !isExternalWallet && isSpark && clearFromBrowser && !backupConfirmed;

    return (
      <div className="wallet-settings-overlay t-overlay-in">
        <div className="wallet-settings-modal t-overlay-panel-in">
          <h2>Disconnect Wallet</h2>
          <p className="wallet-hint" style={{ marginBottom: "16px" }}>
            Are you sure you want to disconnect{" "}
            <strong>{walletToRemove.name}</strong>?
          </p>

          {!isExternalWallet &&
            !hasOther &&
            (walletToRemove.kind === WalletKind.SPARK ||
              walletToRemove.kind === WalletKind.NWC) && (
            <label className="wallet-checkbox-label">
              <input
                type="checkbox"
                checked={clearFromBrowser}
                onChange={(e) => setClearFromBrowser(e.target.checked)}
              />
              <span>Also clear wallet from this browser</span>
            </label>
          )}

          <p
            className="wallet-hint"
            style={{ marginTop: "12px", fontSize: "11px" }}
          >
            {isExternalWallet
              ? "You can reconnect anytime."
              : !clearFromBrowser
                ? "Wallet will stay in browser storage for quick reconnection."
                : isSpark
                  ? "It will be cleared from this browser. If you backed it up, you can restore it later."
                  : "It will be cleared from this browser. You can connect it again with its connection string or a backup."}
            {switches && ` You'll switch to your ${kindLabel(next)}.`}
          </p>
          {mayLackBackup && (
            <div className="wallet-error" style={{ marginTop: "12px" }}>
              This wallet may not be backed up. Save its recovery phrase first,
              or you could lose its sats.
            </div>
          )}

          <div className="wallet-actions" style={{ marginTop: "20px" }}>
            <button
              className="wallet-btn-small wallet-history-retry"
              onClick={() => {
                setWalletToRemove(null);
                setClearFromBrowser(true);
              }}
            >
              Cancel
            </button>
            <button
              className="wallet-btn danger"
              onClick={handleConfirmRemoveWallet}
              disabled={loading}
            >
              {loading ? "Disconnecting..." : "Disconnect"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (addressOffer) {
    return (
      <div className="wallet-settings-overlay t-overlay-in">
        <div className="wallet-settings-modal t-overlay-panel-in">
          <h2>Update your Lightning address?</h2>
          <p className="wallet-hint" style={{ marginBottom: "16px" }}>
            {addressOffer.from
              ? "Your profile still has a different address, so zaps won't go to the wallet you're using now."
              : "Your profile has no Lightning address, so people can't zap you."}
          </p>
          <dl className="address-offer">
            <dt>On your profile</dt>
            <dd>{addressOffer.from ?? "None"}</dd>
            <dt>This wallet</dt>
            <dd>{addressOffer.to}</dd>
          </dl>
          {error && <div className="wallet-error">{error}</div>}
          <div className="wallet-actions" style={{ marginTop: "20px" }}>
            <button
              className="wallet-btn-small wallet-history-retry"
              onClick={() => {
                setAddressOffer(null);
                setError(null);
              }}
              disabled={loading}
            >
              {addressOffer.from ? "Keep it" : "Not now"}
            </button>
            <button
              className="wallet-btn primary"
              onClick={handleAcceptAddressOffer}
              disabled={loading}
            >
              {loading ? "Updating..." : "Update profile"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const showPinnedBalanceFrame =
    hasConnectedWallet &&
    (view === "main" ||
      view === "receive" ||
      view === "send" ||
      view === "settings" ||
      view === "lightning-address" ||
      view === "backup");
  const isSettingsGroup =
    view === "settings" || view === "lightning-address" || view === "backup";
  const needsBackupReminder =
    isSparkActive && backupStatusChecked && !backupConfirmed;
  const settingsNeedsAttention =
    isSparkActive && (!sparkLnAddress || needsBackupReminder);
  const activeIdentity = getActiveWalletIdentity(activeWallet, {
    isBitcoinConnect: isBCActive,
    sparkLightningAddress: sparkLnAddress,
    nwcLightningAddress,
    bitcoinConnectLightningAddress,
  });
  const subviewBackLabel =
    view === "lightning-address" || (view === "backup" && hasConnectedWallet)
      ? "Settings"
      : "Activity";

  return (
    <div
      className="wallet-settings-overlay t-overlay-in"
      onClick={(e) => {
        if (
          e.target === e.currentTarget &&
          !document.querySelector("[data-wwz-overlay]")
        ) {
          onClose();
        }
      }}
    >
      <div
        className={`wallet-settings-modal t-overlay-panel-in${showPinnedBalanceFrame ? " wallet-home-modal" : ""}`}
      >
        {/* Top bar when disconnected */}
        {!showPinnedBalanceFrame && (
          <div className="wallet-subview-header">
            {view !== "main" ? (
              <button
                type="button"
                className="wallet-back-btn"
                onClick={handleBack}
              >
                <TbArrowLeft />
                <span>Back</span>
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              className="wallet-icon-btn"
              onClick={onClose}
              aria-label="Close wallet"
              title="Close"
            >
              <TbX />
            </button>
          </div>
        )}

        {/* Consolidated pinned balance frame: prominent top-left balance + full-width wallet identity bar */}
        {showPinnedBalanceFrame && (
          <div
            className={`wallet-balance-frame${view === "main" && isHistoryScrolled ? " compact" : ""}`}
          >
            <div className="wallet-frame-top">
              <div className="wallet-hero-balance">
                {hideBalance ? (
                  <div className="wallet-hero-primary">
                    <span className="wallet-hero-amount masked">
                      &bull;&bull;&bull;&bull;
                    </span>
                    <span className="wallet-hero-unit">
                      {isSparkActive && state.stableBalanceActive
                        ? "USDB"
                        : "sats"}
                    </span>
                  </div>
                ) : isSparkActive && state.stableBalanceActive ? (
                  <div className="wallet-hero-primary">
                    <span className="wallet-hero-amount usdb">
                      ${state.usdbBalanceFormatted ?? "0.00"}
                    </span>
                    <span className="wallet-hero-unit usdb">USDB</span>
                    <span className="usdb-auto-badge">Auto</span>
                  </div>
                ) : (
                  <div className="wallet-hero-primary">
                    <img
                      src="/assets/bolt-yellow.svg"
                      alt=""
                      className="wallet-hero-bolt"
                    />
                    <span className="wallet-hero-amount">
                      {balanceKnown
                        ? (state.balance ?? 0).toLocaleString()
                        : "..."}
                    </span>
                    <span className="wallet-hero-unit">sats</span>
                  </div>
                )}

                {!hideBalance &&
                  isSparkActive &&
                  state.stableBalanceActive &&
                  balanceKnown &&
                  (state.balance ?? 0) > 0 && (
                    <span className="wallet-hero-secondary">
                      <img
                        src="/assets/bolt-yellow.svg"
                        alt=""
                        className="wallet-hero-sub-bolt"
                      />
                      <span>{(state.balance ?? 0).toLocaleString()} sats</span>
                    </span>
                  )}

                {!hideBalance &&
                  isSparkActive &&
                  !state.stableBalanceActive &&
                  hasPositiveRawAmount(state.usdbBalanceRaw) && (
                    <span className="wallet-hero-secondary usdb">
                      <span>${state.usdbBalanceFormatted ?? "0.00"} USDB</span>
                    </span>
                  )}
              </div>

              <div className="wallet-frame-actions">
                <button
                  type="button"
                  className="wallet-icon-btn"
                  onClick={() => setBalanceHidden(!hideBalance)}
                  aria-label={hideBalance ? "Show balance" : "Hide balance"}
                  title={hideBalance ? "Show balance" : "Hide balance"}
                >
                  {hideBalance ? <TbEyeOff /> : <TbEye />}
                </button>
                <button
                  type="button"
                  className={`wallet-icon-btn${refreshingWallet || loadingTransactions ? " is-spinning" : ""}`}
                  onClick={handleRefreshAll}
                  disabled={refreshingWallet}
                  aria-label="Refresh balance and activity"
                  title="Refresh balance and activity"
                >
                  <TbRefresh />
                </button>
                <button
                  type="button"
                  className={`wallet-icon-btn${isSettingsGroup ? " active" : ""}${settingsNeedsAttention ? " has-attention" : ""}`}
                  onClick={() => {
                    setError(null);
                    setBackupStatus(null);
                    setView(isSettingsGroup ? "main" : "settings");
                  }}
                  aria-label={
                    isSettingsGroup ? "Back to Activity" : "Wallet settings"
                  }
                  title={
                    isSettingsGroup ? "Back to Activity" : "Wallet settings"
                  }
                >
                  <TbSettings />
                </button>
                <button
                  type="button"
                  className="wallet-icon-btn"
                  onClick={onClose}
                  aria-label="Close wallet"
                  title="Close"
                >
                  <TbX />
                </button>
              </div>
            </div>

            <div className="wallet-provider-bar">
              <button
                type="button"
                className={`wallet-provider-chip${isSettingsGroup ? " active" : ""}`}
                onClick={() => {
                  setError(null);
                  setBackupStatus(null);
                  setView(isSettingsGroup ? "main" : "settings");
                }}
                title={`${activeIdentity.fullLabel} — ${isSettingsGroup ? "Back to Activity" : "Wallet settings"}`}
              >
                <span
                  className={`wallet-provider-icon ${
                    isBCActive
                      ? "bitcoin-connect"
                      : isNwcActive
                        ? "nwc"
                        : "spark"
                  }`}
                >
                  {isBCActive ? (
                    <BitcoinConnectLogo />
                  ) : isNwcActive ? (
                    <NwcLogo />
                  ) : (
                    <SparkLogo />
                  )}
                </span>
                <span className="wallet-provider-type">
                  {activeIdentity.chipPrimary}
                </span>
                {activeIdentity.chipDetail && (
                  <>
                    <span className="wallet-provider-sep" aria-hidden="true">
                      &middot;
                    </span>
                    <span className="wallet-provider-detail">
                      {activeIdentity.chipDetail}
                    </span>
                  </>
                )}
              </button>

              {activeIdentity.lightningAddress && (
                <button
                  type="button"
                  className={`wallet-address-copy-btn${headerAddressCopied ? " copied" : ""}`}
                  onClick={() =>
                    void handleCopyHeaderAddress(
                      activeIdentity.lightningAddress!,
                    )
                  }
                  title={`Copy ${activeIdentity.lightningAddress}`}
                  aria-label={`Copy lightning address ${activeIdentity.lightningAddress}`}
                >
                  <span className="wallet-address-text">
                    {activeIdentity.lightningAddress}
                  </span>
                  <span className="wallet-address-copy-icon" aria-hidden="true">
                    {headerAddressCopied ? <TbCheck /> : <TbCopy />}
                  </span>
                </button>
              )}
            </div>

            {(canReceive || canSend) &&
              (view === "main" || view === "receive" || view === "send") && (
                <div className="wallet-quick-actions">
                  {canReceive && (
                    <button
                      type="button"
                      className={`wallet-quick-btn receive${view === "receive" ? " active" : ""}`}
                      onClick={() => {
                        setError(null);
                        setBackupStatus(null);
                        setView(view === "receive" ? "main" : "receive");
                      }}
                    >
                      <TbArrowDownLeft className="wallet-quick-icon" />
                      <span>Receive</span>
                    </button>
                  )}
                  {canSend && (
                    <button
                      type="button"
                      className={`wallet-quick-btn send${view === "send" ? " active" : ""}`}
                      onClick={() => {
                        setError(null);
                        setBackupStatus(null);
                        setView(view === "send" ? "main" : "send");
                      }}
                    >
                      <TbArrowUpRight className="wallet-quick-icon" />
                      <span>Send</span>
                    </button>
                  )}
                </div>
              )}
          </div>
        )}

        <div
          ref={scrollContainerRef}
          className={
            showPinnedBalanceFrame ? "wallet-scroll" : "wallet-disconnected-body"
          }
          onScroll={
            showPinnedBalanceFrame
              ? (e) => setIsHistoryScrolled(e.currentTarget.scrollTop > 20)
              : undefined
          }
        >
          {showPinnedBalanceFrame && view !== "main" && (
            <div className="wallet-inline-nav">
              <button
                type="button"
                className="wallet-inline-back"
                onClick={handleBack}
              >
                <TbArrowLeft />
                <span>{subviewBackLabel}</span>
              </button>
            </div>
          )}

          {/* Connected Wallet Home: Activity */}
          {view === "main" && hasConnectedWallet && (
            <>
              {error && <div className="wallet-error">{error}</div>}
              {backupStatus && (
                <div className="wallet-success">{backupStatus}</div>
              )}

              {needsBackupReminder && !backupCalloutDismissed && (
                <div className="wallet-backup-callout">
                  <div className="wallet-backup-callout-icon">
                    <TbShieldCheck />
                  </div>
                  <div className="wallet-backup-callout-text">
                    <span className="wallet-backup-callout-title">
                      Back up your wallet
                    </span>
                    <span className="wallet-backup-callout-sub">
                      Save your recovery phrase or back up to Nostr
                    </span>
                  </div>
                  <button
                    type="button"
                    className="wallet-btn-small primary wallet-backup-callout-action"
                    onClick={() => setView("backup")}
                  >
                    Back up
                  </button>
                  <button
                    type="button"
                    className="wallet-callout-dismiss"
                    onClick={() => setBackupCalloutDismissed(true)}
                    aria-label="Dismiss backup reminder"
                    title="Dismiss"
                  >
                    <TbX />
                  </button>
                </div>
              )}

              {walletUnreachable ? (
                <div className="wallet-unreachable" role="alert">
                  <p className="wallet-unreachable-title">
                    Couldn&apos;t reach your wallet
                  </p>
                  <p>Check your connection and try again.</p>
                  <div className="wallet-unreachable-actions">
                    <button
                      type="button"
                      className="wallet-btn-small primary"
                      onClick={() => void handleRefreshAll()}
                      disabled={refreshingWallet}
                    >
                      {refreshingWallet ? "Trying…" : "Try again"}
                    </button>
                    <button
                      type="button"
                      className="wallet-btn-small"
                      onClick={() => setView("settings")}
                    >
                      Switch wallet
                    </button>
                  </div>
                </div>
              ) : (
                walletSyncing && (
                  <p className="wallet-empty" role="status">
                    <Shimmer text="Syncing your wallet..." />
                  </p>
                )
              )}

              {/* Nothing is known about activity until the wallet answers. */}
              {(transactions.length > 0 || (!walletUnreachable && !walletSyncing)) && (
                <div className="wallet-activity-section">
                  <div className="wallet-activity-header">
                    <h3>Activity</h3>
                    {transactions.length > 0 && historySyncing ? (
                      <span className="wallet-activity-syncing" role="status">
                        Syncing history, oldest first&hellip;
                      </span>
                    ) : transactions.length > 0 && historySyncFailed ? (
                      <span className="wallet-activity-syncing" role="status">
                        Some activity may be missing
                      </span>
                    ) : enrichingZaps ? (
                      <span className="wallet-activity-syncing">
                        Syncing zaps&hellip;
                      </span>
                    ) : null}
                  </div>
  
                  {!canShowHistory ? (
                    <p className="wallet-empty">
                      Transaction history isn&apos;t available for this wallet
                      connection.
                    </p>
                  ) : transactions.length === 0 && (loadingTransactions || (historySyncing && !historyFailed)) ? (
                    <p className="wallet-empty">
                      <Shimmer text="Loading activity..." />
                    </p>
                  ) : transactions.length === 0 && (historyFailed || historySyncFailed) ? (
                    <div className="wallet-empty" role="alert">
                      <p>Couldn&apos;t load your activity.</p>
                      <button
                        type="button"
                        className="wallet-btn-small wallet-history-retry"
                        onClick={() => void handleRefreshAll()}
                        disabled={refreshingWallet}
                      >
                        {refreshingWallet ? "Trying…" : "Try again"}
                      </button>
                    </div>
                  ) : transactions.length === 0 ? (
                    <p className="wallet-empty">No transactions yet</p>
                  ) : (
                    <div className="transactions-list">
                      {transactions.map((tx) => {
                        const zapProfile = tx.zapPubkey
                          ? zapProfiles.get(tx.zapPubkey)
                          : undefined;
                        const counterparty = tx.zapPubkey
                          ? formatWalletCounterparty(zapProfile, tx.zapPubkey)
                          : null;
                        // An auto-converted token leg is a swap inside your own
                        // wallet (sats to USDB or back), not money in or out.
                        const isSwap = Boolean(tx.isSwap);
                        const unit =
                          tx.asset === "token"
                            ? tx.tokenTicker || "token"
                            : "sats";
                        const swapTitle = isSwap
                          ? tx.type === "incoming"
                            ? `Swapped to ${unit}`
                            : `Swapped from ${unit}`
                          : undefined;
                        const tokenTitle =
                          tx.asset === "token"
                            ? `${tx.tokenTicker || "Token"} ${tx.type === "incoming" ? "received" : "sent"}`
                            : undefined;
                        const rawComment = tx.zapComment?.trim() || "";
                        const rawDesc = sanitizeDescription(tx.description) || "";
                        const messageText =
                          rawComment ||
                          (rawDesc && rawDesc !== tx.lnAddress ? rawDesc : "");
                        const zapKind = tx.zapGameId
                          ? "game"
                          : tx.zapPubkey && tx.type === "incoming"
                            ? zapKindOf(
                                { gameId: tx.zapGameId, pubkey: tx.zapPubkey },
                                opponents,
                              )
                            : "other";
                        const isExpanded = expandedTxId === tx.id;
                        const fallbackTitle =
                          tx.lnAddress ||
                          swapTitle ||
                          tokenTitle ||
                          (tx.type === "incoming" ? "Received" : "Sent");
  
                        return (
                          <div
                            key={tx.id}
                            className={`transaction-item${isExpanded ? " expanded" : ""}`}
                            onClick={() =>
                              setExpandedTxId(isExpanded ? null : tx.id)
                            }
                          >
                            <div className="transaction-row-main">
                              <div className="transaction-icon">
                                {tx.zapPubkey ? (
                                  <button
                                    type="button"
                                    className="tx-avatar-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setProfileFor(tx.zapPubkey!);
                                    }}
                                    title={`View ${counterparty?.primary || "profile"}`}
                                    aria-label={`View ${counterparty?.primary || "profile"}`}
                                  >
                                    <UserAvatar
                                      src={zapProfile?.picture}
                                      alt={counterparty?.primary || ""}
                                      className="tx-avatar"
                                    />
                                    <span
                                      className={`tx-dir-badge ${tx.type === "incoming" ? "in" : "out"}`}
                                      aria-hidden="true"
                                    >
                                      {tx.type === "incoming" ? (
                                        <TbArrowDownLeft />
                                      ) : (
                                        <TbArrowUpRight />
                                      )}
                                    </span>
                                  </button>
                                ) : isSwap ? (
                                  <span className="tx-swap" aria-label="Swap">
                                    ⇄
                                  </span>
                                ) : tx.type === "incoming" ? (
                                  <span
                                    className="tx-incoming"
                                    aria-label="Received"
                                  >
                                    <TbArrowDownLeft />
                                  </span>
                                ) : (
                                  <span
                                    className="tx-outgoing"
                                    aria-label="Sent"
                                  >
                                    <TbArrowUpRight />
                                  </span>
                                )}
                              </div>
  
                              <div className="transaction-info">
                                <div className="transaction-header-line">
                                  {tx.zapPubkey && counterparty ? (
                                    <>
                                      <button
                                        type="button"
                                        className="transaction-name-btn"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setProfileFor(tx.zapPubkey!);
                                        }}
                                      >
                                        {counterparty.primary}
                                      </button>
                                      {counterparty.handle && (
                                        <span
                                          className="transaction-handle"
                                          title={counterparty.handle}
                                        >
                                          {counterparty.handle}
                                        </span>
                                      )}
                                    </>
                                  ) : (
                                    <span className="transaction-title">
                                      {fallbackTitle}
                                    </span>
                                  )}
                                </div>
  
                                {messageText ? (
                                  <span
                                    className={`transaction-zap-message${rawComment ? " is-zap-comment" : ""}${isExpanded ? " is-expanded" : ""}`}
                                  >
                                    <PaymentMessage
                                      text={messageText}
                                      links={isExpanded}
                                    />
                                  </span>
                                ) : tx.zapPubkey ? (
                                  <span className="transaction-zap-fallback">
                                    {tx.type === "incoming"
                                      ? "Zapped you"
                                      : "You zapped"}
                                  </span>
                                ) : null}
  
                                <span className="transaction-date">
                                  <span>{formatTxTime(tx.timestamp)}</span>
                                  <ZapKindBadge kind={zapKind} />
                                  {tx.conversionNote && (
                                    <span
                                      className={`transaction-conversion-badge${isSwap ? " swap" : ""}`}
                                    >
                                      {tx.conversionNote}
                                    </span>
                                  )}
                                </span>
                              </div>
  
                              <div className="transaction-amount">
                                <span
                                  className={
                                    isSwap
                                      ? "amount-swap"
                                      : tx.type === "incoming"
                                        ? "amount-incoming"
                                        : "amount-outgoing"
                                  }
                                >
                                  {hideBalance
                                    ? "•••"
                                    : `${isSwap ? "" : tx.type === "incoming" ? "+" : "-"}${
                                        tx.asset === "token" &&
                                        tx.tokenAmountFormatted
                                          ? formatTokenTx(tx)
                                          : `${tx.amountSats.toLocaleString()} sats`
                                      }`}
                                </span>
                                {!hideBalance &&
                                  tx.asset === "token" &&
                                  tx.tokenAmountFormatted && (
                                    <span
                                      className="transaction-unit"
                                      title={`${tx.tokenAmountFormatted} ${tx.tokenTicker || ""}`.trim()}
                                    >
                                      {tx.tokenTicker || "Token"}
                                    </span>
                                  )}
                                {!hideBalance &&
                                  tx.feesSats !== undefined &&
                                  tx.feesSats > 0 && (
                                    <span className="transaction-fee">
                                      Fee: {tx.feesSats} sats
                                    </span>
                                  )}
                              </div>
                            </div>
  
                            {isExpanded && (
                              <div className="transaction-details">
                                <div className="transaction-detail-meta">
                                  <span>
                                    {new Date(
                                      tx.timestamp * 1000,
                                    ).toLocaleString()}
                                  </span>
                                  {!hideBalance &&
                                    tx.feesSats !== undefined &&
                                    tx.feesSats > 0 && (
                                      <span>Fee: {tx.feesSats} sats</span>
                                    )}
                                </div>
                                <TransactionFields tx={tx} />
                                {tx.zapPubkey && (
                                  <div className="transaction-detail-actions">
                                    <button
                                      type="button"
                                      className="wallet-btn-small"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setProfileFor(tx.zapPubkey!);
                                      }}
                                    >
                                      View Profile
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {hasMoreTransactions && (
                        <button
                          type="button"
                          className="wallet-btn secondary load-more-btn"
                          onClick={() => loadTransactions(false)}
                          disabled={loadingTransactions}
                        >
                          {loadingTransactions ? "Loading..." : "Load More"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

        {/* Disconnected Home: Connect a Wallet */}
        {view === "main" && !hasConnectedWallet && (
          <>
            <h2>Connect a Wallet</h2>

            {error && <div className="wallet-error">{error}</div>}
            {backupStatus && (
              <div className="wallet-success">{backupStatus}</div>
            )}

            <div className="wallet-section">
              <div className="wallet-options">
                <WalletOptionCard
                  icon={<SparkLogo />}
                  iconClass="spark"
                  title={
                    hasSparkWallet
                      ? "Reconnect Non-Custodial Wallet"
                      : "Non-Custodial Wallet"
                  }
                  subtitle={
                    hasSparkWallet
                      ? "Saved in browser (Spark)"
                      : "Breez SDK + Spark"
                  }
                  badge={hasSparkWallet ? undefined : "Best for new users"}
                  onClick={
                    hasSparkWallet
                      ? handleReconnectSpark
                      : () => setView("spark-options")
                  }
                />
                <WalletOptionCard
                  icon={<NwcLogo />}
                  iconClass="nwc"
                  title="Nostr Wallet Connect"
                  subtitle="Paste or restore a saved wallet string"
                  onClick={() => {
                    setError(null);
                    setBackupStatus(null);
                    setView("nwc-options");
                  }}
                />
                <WalletOptionCard
                  icon={<BitcoinConnectLogo />}
                  iconClass="bitcoin-connect"
                  title="Bitcoin Connect"
                  subtitle="Link an external wallet"
                  onClick={connectBitcoinConnect}
                />
              </div>
            </div>

            <div className="wallet-section">
              <h3>Backup &amp; Restore</h3>
              <div className="wallet-add-options">
                <button
                  type="button"
                  className="wallet-btn-small wallet-history-retry"
                  onClick={() => setView("backup")}
                >
                  Manage Backups
                </button>
              </div>
            </div>

            <p className="wallet-disclaimer">
              <strong>IMPORTANT:</strong> Words With Zaps never holds user
              funds. You manage your own wallet and are responsible for securing
              it properly.
            </p>
          </>
        )}

        {/* Settings sub-view */}
        {view === "settings" && (
          <>
            <h2>Wallet Settings</h2>

            {error && <div className="wallet-error">{error}</div>}
            {backupStatus && (
              <div className="wallet-success">{backupStatus}</div>
            )}

            {/* Your wallets: one of each kind, one in use */}
            {(wallets.length > 0 || bitcoinConnectConnected) && (
              <div className="wallet-section">
                <h3>Your Wallets</h3>
                <div className="wallet-list">
                  {[WalletKind.SPARK, WalletKind.NWC].map((kind) => {
                    const wallet = wallets.find((w) => w.kind === kind);
                    if (!wallet && (bitcoinConnectConnected || !isKindSaved(kind)))
                      return null;
                    const isNwc = kind === WalletKind.NWC;
                    // Not opened since signing in: only its kind is known.
                    const identity = wallet
                      ? getStoredWalletIdentity(wallet, {
                          sparkLightningAddress: sparkLnAddress,
                          nwcLightningAddress,
                        })
                      : {
                          title: isNwc ? "NWC Wallet" : "Spark Wallet",
                          typeBadge: null,
                          subtitle: "Saved in this browser",
                          fullLabel: isNwc ? "NWC Wallet" : "Spark Wallet",
                        };
                    const switching = loadingAction === `switching:${kind}`;
                    return (
                      <div
                        key={kind}
                        className={`wallet-item ${wallet?.active ? "active" : ""}`}
                      >
                        <div
                          className={`wallet-item-icon ${isNwc ? "nwc" : "spark"}`}
                        >
                          {isNwc ? <NwcLogo /> : <SparkLogo />}
                        </div>
                        <div className="wallet-item-info">
                          <div className="wallet-item-title-row">
                            <span className="wallet-item-name">
                              {identity.title}
                            </span>
                            {identity.typeBadge && (
                              <span className="wallet-type-tag">
                                {identity.typeBadge}
                              </span>
                            )}
                          </div>
                          <span
                            className="wallet-item-type"
                            title={identity.subtitle}
                          >
                            {identity.subtitle}
                          </span>
                        </div>
                        <div className="wallet-item-actions">
                          {!wallet?.active && !bitcoinConnectConnected && (
                            <button
                              type="button"
                              className="wallet-btn-small primary"
                              onClick={() => handleSwitchWallet(kind)}
                              disabled={loading}
                            >
                              {switching ? "Switching..." : "Switch"}
                            </button>
                          )}
                          <button
                            type="button"
                            className="wallet-btn-small danger"
                            onClick={() =>
                              setWalletToRemove({
                                id: wallet?.id ?? "saved",
                                name: identity.fullLabel,
                                kind,
                              })
                            }
                            disabled={loading}
                            title="Remove wallet"
                          >
                            <span className="btn-label">Remove</span>
                            <span className="btn-icon">&times;</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {bitcoinConnectConnected &&
                    (() => {
                      const bcIdentity = getActiveWalletIdentity(null, {
                        isBitcoinConnect: true,
                        bitcoinConnectLightningAddress,
                      });
                      return (
                        <div className="wallet-item active">
                          <div className="wallet-item-icon bitcoin-connect">
                            <BitcoinConnectLogo />
                          </div>
                          <div className="wallet-item-info">
                            <div className="wallet-item-title-row">
                              <span className="wallet-item-name">
                                {bcIdentity.title}
                              </span>
                            </div>
                            <span
                              className="wallet-item-type"
                              title={bcIdentity.subtitle}
                            >
                              {bcIdentity.subtitle}
                            </span>
                          </div>
                          <div className="wallet-item-actions">
                            <button
                              type="button"
                              className="wallet-btn-small danger"
                              onClick={() =>
                                setWalletToRemove({
                                  id: "bitcoin-connect",
                                  name: bcIdentity.fullLabel,
                                  kind: WalletKind.SPARK,
                                })
                              }
                              title="Remove wallet"
                            >
                              <span className="btn-label">Remove</span>
                              <span className="btn-icon">&times;</span>
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                </div>
                {!bitcoinConnectConnected &&
                  [WalletKind.SPARK, WalletKind.NWC]
                    .filter((kind) => !isKindSaved(kind))
                    .map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        className="wallet-btn secondary wallet-add-second"
                        disabled={loading}
                        onClick={() => {
                          setError(null);
                          setBackupStatus(null);
                          setView(
                            kind === WalletKind.SPARK
                              ? "spark-options"
                              : "nwc-options",
                          );
                        }}
                      >
                        {kind === WalletKind.SPARK
                          ? "Add a Spark wallet"
                          : "Add an NWC wallet"}
                      </button>
                    ))}
              </div>
            )}

            {/* Stable Balance (USDB) - Spark only */}
            {isSparkActive && !bitcoinConnectConnected && (
              <div className="wallet-section">
                <h3>Stable Balance (USDB)</h3>
                <div className="stable-balance-card">
                  <div className="stable-balance-info">
                    <span className="stable-balance-title">
                      Auto-convert to USDB
                    </span>
                    <span className="stable-balance-desc">
                      Hold incoming payments as USD-pegged USDB on Spark. Zaps
                      convert back to sats automatically.
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(state.stableBalanceActive)}
                    className={`stable-toggle-switch ${state.stableBalanceActive ? "active" : ""}`}
                    onClick={handleToggleStableBalance}
                    disabled={togglingStableBalance || loading}
                    title={
                      state.stableBalanceActive
                        ? "Disable USDB Stable Balance"
                        : "Enable USDB Stable Balance"
                    }
                  >
                    <span className="stable-toggle-knob" />
                  </button>
                </div>
              </div>
            )}

            {/* Lightning Address - Spark only */}
            {isSparkActive && !bitcoinConnectConnected && (
              <div className="wallet-section">
                <h3>Lightning Address</h3>
                <button
                  type="button"
                  className={`wallet-btn secondary${!sparkLnAddress ? " glow-pulse" : ""}`}
                  onClick={() => setView("lightning-address")}
                  style={{ width: "100%" }}
                >
                  {sparkLnAddress
                    ? `Manage (${sparkLnAddress})`
                    : "Set Up Lightning Address"}
                </button>
              </div>
            )}

            {/* Backup & Restore */}
            {!bitcoinConnectConnected && (
              <div className="wallet-section">
                <h3>Backup &amp; Restore</h3>
                <div className="wallet-add-options">
                  <button
                    type="button"
                    className={`wallet-btn secondary${hasSparkWallet && backupStatusChecked && !backupConfirmed ? " glow-pulse" : ""}`}
                    onClick={() => setView("backup")}
                  >
                    Manage Backups
                  </button>
                </div>
              </div>
            )}

            <p className="wallet-disclaimer">
              <strong>IMPORTANT:</strong> Words With Zaps never holds user
              funds. You manage your own wallet and are responsible for securing
              it properly.
            </p>
          </>
        )}

        {/* Receive / Send direct sub-views */}
        {(view === "receive" || view === "send") && (
          <FundsView
            key={view}
            balance={state.balance}
            usdbBalanceFormatted={state.usdbBalanceFormatted}
            usdbBalanceRaw={state.usdbBalanceRaw}
            stableBalanceActive={Boolean(state.stableBalanceActive)}
            isSparkWallet={isSparkActive}
            lightningAddress={
              isBCActive
                ? bitcoinConnectLightningAddress
                : getActiveWalletLightningAddress()
            }
            initialSubView={view}
            hideSend={!canSend}
            hideReceive={!canReceive}
            title={view === "receive" ? "Receive" : "Send"}
            onBack={() => {
              setView("main");
              if (canShowHistory) {
                void loadTransactions(true, true);
              }
            }}
            onBalanceChange={() => {
              void refreshBalance(true);
              if (canShowHistory) {
                void loadTransactions(true, true);
              }
            }}
            onToast={onToast}
          />
        )}

        {view === "spark-options" && (
          <>
            <h2>Non-Custodial Wallet</h2>
            {error && <div className="wallet-error">{error}</div>}
            <p className="wallet-hint">
              Create a new Lightning wallet or restore an existing one.
            </p>

            <div className="spark-options-list">
              {!checkingBackup && sparkBackups.length > 0 && (
                <>
                  <p className="wallet-section-label">Restore from Nostr</p>
                  {sparkBackups.map((backup) => (
                    <button
                      key={backup.id}
                      className="spark-option-btn highlight"
                      onClick={() => handleRestoreSparkBackup(backup)}
                      disabled={loading}
                    >
                      {loadingAction === `restoring:${backup.id}`
                        ? "Restoring..."
                        : backup.isLegacy
                          ? "Spark Wallet"
                          : `Wallet ${backup.walletId?.slice(0, 8)}`}
                      <span className="backup-found-badge">
                        {new Date(backup.createdAt * 1000).toLocaleDateString()}
                      </span>
                    </button>
                  ))}
                  <div className="wallet-section-divider">
                    <span>or</span>
                  </div>
                </>
              )}
              {checkingBackup && (
                <BackupSearchStatus detail="Checking your relays for a wallet you backed up before. This can take a few seconds." />
              )}
              {!checkingBackup &&
                sparkBackupsChecked &&
                sparkBackups.length === 0 && (
                  <div className="nwc-no-backups-row">
                    <span className="wallet-hint" style={{ margin: 0 }}>
                      No saved wallet found on your relays.
                    </span>
                    <button
                      type="button"
                      className="nwc-recheck-link"
                      onClick={scanSparkBackups}
                      disabled={loading}
                    >
                      Check again
                    </button>
                  </div>
                )}
              <button
                className={`spark-option-btn${sparkBackups.length === 0 && !checkingBackup ? " primary" : ""}`}
                onClick={handleCreateSpark}
                disabled={loading || checkingBackup}
              >
                {loadingAction === "creating"
                  ? "Creating..."
                  : "Create New Wallet"}
              </button>
              <button
                className="spark-option-btn"
                onClick={() => setView("spark-restore-phrase")}
                disabled={loading || checkingBackup}
              >
                Restore from Recovery Phrase
              </button>
            </div>
          </>
        )}

        {view === "spark-restore-phrase" && (
          <>
            <h2>Restore Wallet</h2>
            {error && <div className="wallet-error">{error}</div>}
            <p className="wallet-hint">
              Enter your 12-word recovery phrase to restore your wallet.
            </p>
            <textarea
              className="wallet-input"
              placeholder="word1 word2 word3 ..."
              value={sparkMnemonic}
              onChange={(e) => setSparkMnemonic(e.target.value)}
              rows={3}
            />
            <div className="wallet-actions">
              <button
                className="wallet-btn-small wallet-history-retry"
                onClick={() => {
                  setView("spark-options");
                  setError(null);
                  setSparkMnemonic("");
                }}
              >
                Back
              </button>
              <button
                className="wallet-btn primary"
                onClick={handleImportSpark}
                disabled={!sparkMnemonic.trim() || loading}
              >
                {loading ? "Importing..." : "Import Wallet"}
              </button>
            </div>
          </>
        )}

        {view === "nwc-options" && (
          <>
            <h2 className="nwc-heading">
              <span className="nwc-heading-icon">
                <NwcLogo />
              </span>
              Nostr Wallet Connect
            </h2>
            {error && <div className="wallet-error">{error}</div>}
            <p className="wallet-hint" style={{ marginBottom: "14px" }}>
              Connect any Nostr Wallet Connect (NIP-47) wallet, or restore a
              compatible Nostr backup saved by Words With Zaps, Sidecar,
              zap.cooking, Amethyst, or Wisp.
            </p>

            <div className="spark-options-list">
              {hasNwcWallet && (
                <>
                  <button
                    className="spark-option-btn primary"
                    onClick={handleReconnectNwc}
                    disabled={loading}
                  >
                    {loadingAction === "reconnecting-nwc"
                      ? "Reconnecting..."
                      : "Reconnect Saved NWC Wallet"}
                  </button>
                  <div className="wallet-section-divider">
                    <span>or</span>
                  </div>
                </>
              )}

              {checkingNwcBackups && (
                <BackupSearchStatus detail="Checking your relays for a saved NWC connection. This can take a few seconds." />
              )}

              {!checkingNwcBackups && nwcBackups.length > 0 && (
                <>
                  <div className="nwc-backup-header-row">
                    <p className="wallet-section-label">Restore from Nostr</p>
                    <button
                      type="button"
                      className="nwc-recheck-link"
                      onClick={() => void scanNwcBackups()}
                      disabled={loading}
                    >
                      Refresh
                    </button>
                  </div>
                  {nwcBackups.map((backup) => {
                    const isRestoring =
                      loadingAction === `restoring-nwc:${backup.id}`;
                    const appBadge =
                      backup.alsoInApps.length > 0
                        ? `${backup.sourceApp} +${backup.alsoInApps.length}`
                        : backup.sourceApp;
                    return (
                      <button
                        key={backup.id}
                        className="spark-option-btn highlight nwc-backup-option"
                        onClick={() => handleRestoreNwcBackup(backup)}
                        disabled={loading}
                      >
                        <span className="nwc-backup-option-main">
                          <span className="nwc-backup-option-name">
                            {isRestoring ? "Connecting..." : backup.walletName}
                          </span>
                          <span className="nwc-backup-option-meta">
                            {backup.relayHost &&
                            backup.relayHost !== backup.walletName
                              ? `${backup.relayHost} · `
                              : ""}
                            {new Date(
                              backup.createdAt * 1000,
                            ).toLocaleDateString()}
                          </span>
                        </span>
                        <span className="nwc-source-badge">{appBadge}</span>
                      </button>
                    );
                  })}
                  <div className="wallet-section-divider">
                    <span>or paste connection string</span>
                  </div>
                </>
              )}

              {!checkingNwcBackups && nwcBackups.length === 0 && (
                <div className="nwc-no-backups-row">
                  <span className="wallet-hint" style={{ margin: 0 }}>
                    No compatible NWC backups found on your relays.
                  </span>
                  <button
                    type="button"
                    className="nwc-recheck-link"
                    onClick={() => void scanNwcBackups()}
                    disabled={loading}
                  >
                    Check again
                  </button>
                </div>
              )}
            </div>

            <div className="wallet-section" style={{ marginBottom: "16px" }}>
              <label className="wallet-input-label">
                NWC Connection String
              </label>
              <textarea
                className="wallet-input nwc-uri-input"
                placeholder="nostr+walletconnect://..."
                value={nwcUriInput}
                onChange={(e) => {
                  setNwcUriInput(e.target.value);
                  if (error) setError(null);
                }}
                rows={3}
                disabled={loading}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="off"
              />
              {nwcUriInput.trim().length > 0 &&
                !isValidNwcUri(nwcUriInput) && (
                  <p className="nwc-uri-invalid">
                    Must be a valid nostr+walletconnect:// URI with pubkey,
                    relay, and secret.
                  </p>
                )}
            </div>

            <div className="wallet-actions">
              <button
                className="wallet-btn-small wallet-history-retry"
                onClick={() => {
                  handleBack();
                  setNwcUriInput("");
                }}
                disabled={loading}
              >
                Back
              </button>
              <button
                className="wallet-btn primary"
                onClick={handleConnectNwcUri}
                disabled={
                  !nwcUriInput.trim() || !isValidNwcUri(nwcUriInput) || loading
                }
              >
                {loadingAction === "connecting-nwc"
                  ? "Connecting..."
                  : "Connect Wallet"}
              </button>
            </div>
          </>
        )}

        {view === "backup" && (
          <>
            <h2>Manage Backups</h2>
            {error && <div className="wallet-error">{error}</div>}
            {backupStatus && (
              <div className="wallet-success">{backupStatus}</div>
            )}

            <p className="wallet-hint" style={{ marginBottom: "16px" }}>
              Backups are encrypted with your Nostr key (NIP-44) and stored on
              relays.
            </p>

            {hasSparkWallet && (
              <div className="wallet-section">
                <h3>Spark Wallet</h3>
                <div className="backup-actions-column">
                  <button
                    className="wallet-btn-small wallet-history-retry"
                    onClick={handleViewMnemonic}
                    disabled={loading}
                  >
                    View Recovery Phrase
                  </button>
                  <div className="backup-actions">
                    <button
                      className="wallet-btn-small wallet-history-retry"
                      onClick={handleBackupSpark}
                      disabled={loading}
                    >
                      Backup to Nostr
                    </button>
                    <button
                      className="wallet-btn danger"
                      onClick={() => setBackupToDelete("spark")}
                      disabled={loading}
                    >
                      Delete Backup
                    </button>
                  </div>
                </div>
              </div>
            )}

            {(hasNwcWallet || activeWallet?.kind === WalletKind.NWC) && (
              <div className="wallet-section">
                <h3>NWC Wallet</h3>
                {ownNwcBackupStatus.checked && ownNwcBackupStatus.exists && (
                  <p className="nwc-backup-status-note">
                    ✓ Backed up to Nostr
                    {ownNwcBackupStatus.createdAt
                      ? ` on ${new Date(ownNwcBackupStatus.createdAt * 1000).toLocaleDateString()}`
                      : ""}
                  </p>
                )}
                <div className="backup-actions-column">
                  <button
                    className="wallet-btn-small wallet-history-retry"
                    onClick={handleViewNwcUri}
                    disabled={loading}
                  >
                    View Connection String
                  </button>
                  <div className="backup-actions">
                    <button
                      className="wallet-btn-small wallet-history-retry"
                      onClick={handleBackupNwc}
                      disabled={loading}
                    >
                      {loading ? "Saving..." : "Backup to Nostr"}
                    </button>
                    <button
                      className="wallet-btn danger"
                      onClick={() => setBackupToDelete("nwc")}
                      disabled={
                        loading ||
                        (ownNwcBackupStatus.checked &&
                          !ownNwcBackupStatus.exists)
                      }
                    >
                      Delete Backup
                    </button>
                  </div>
                </div>
                <p className="wallet-hint" style={{ marginTop: "10px" }}>
                  Saved under Words With Zaps&apos; NIP-78 tag so it never
                  overwrites backups from Sidecar, zap.cooking, or Amethyst.
                </p>
              </div>
            )}

            {!hasSparkWallet &&
              !hasNwcWallet &&
              activeWallet?.kind !== WalletKind.NWC && (
                <div className="backup-actions-column">
                  <p className="wallet-hint" style={{ marginBottom: "8px" }}>
                    No local wallet connected yet. You can restore a compatible
                    wallet backup from Nostr relays:
                  </p>
                  <button
                    className="wallet-btn-small wallet-history-retry"
                    onClick={() => {
                      setError(null);
                      setBackupStatus(null);
                      setView("nwc-options");
                    }}
                  >
                    Restore NWC Backup from Nostr
                  </button>
                </div>
              )}
          </>
        )}

        {view === "lightning-address" && (
          <>
            <h2>Lightning Address</h2>
            {error && <div className="wallet-error">{error}</div>}
            {backupStatus && (
              <div className="wallet-success">{backupStatus}</div>
            )}

            <div className="wallet-section">
              <h3>Wallet Addresses</h3>

              {hasSparkWallet && (
                <div className="ln-address-item">
                  <div className="ln-address-wallet">
                    <div className="wallet-item-icon spark">
                      <SparkLogo />
                    </div>
                    <span>Spark Wallet</span>
                  </div>
                  {sparkLnAddressLoading ? (
                    <p className="wallet-hint" style={{ margin: "8px 0 0" }}>
                      Loading...
                    </p>
                  ) : sparkLnAddress ? (
                    <div className="ln-address-value">
                      <span className="ln-address-text">{sparkLnAddress}</span>
                      {sparkLnAddress.endsWith("@breez.tips") && (
                        <button
                          className="wallet-btn-small danger"
                          onClick={() => setLnAddressToDelete(true)}
                          disabled={loading}
                          title="Delete address"
                          aria-label="Delete address"
                        >
                          <span className="btn-label">Delete</span>
                          <span className="btn-icon" aria-hidden="true">
                            &times;
                          </span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="ln-address-setup">
                      <div className="ln-address-input-row">
                        <input
                          type="text"
                          className="ln-address-input"
                          placeholder="username"
                          value={newUsername}
                          onChange={(e) =>
                            setNewUsername(
                              e.target.value
                                .toLowerCase()
                                .replace(/[^a-z0-9]/g, ""),
                            )
                          }
                          disabled={loading}
                        />
                        <span className="ln-address-domain">@breez.tips</span>
                      </div>
                      {checkingUsername && (
                        <span className="ln-address-status checking">
                          Checking...
                        </span>
                      )}
                      {!checkingUsername &&
                        usernameAvailable === true &&
                        newUsername && (
                          <span className="ln-address-status available">
                            Available!
                          </span>
                        )}
                      {!checkingUsername &&
                        usernameAvailable === false &&
                        newUsername && (
                          <span className="ln-address-status taken">
                            Already taken
                          </span>
                        )}
                      <button
                        className="wallet-btn primary"
                        onClick={handleRegisterLightningAddress}
                        disabled={
                          loading || !newUsername.trim() || !usernameAvailable
                        }
                        style={{ marginTop: "8px" }}
                      >
                        {loading ? "Registering..." : "Register Address"}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="wallet-section">
              <h3>Nostr Profile Address</h3>
              <p className="wallet-hint" style={{ marginBottom: "12px" }}>
                This is the lightning address shown on your Nostr profile for
                receiving zaps.
              </p>

              {(() => {
                const activeAddr = getActiveWalletLightningAddress();
                const needsUpdate =
                  activeAddr && activeAddr !== profileLnAddress;

                if (needsUpdate) {
                  return (
                    <div className="ln-address-update">
                      <button
                        className="wallet-btn primary"
                        onClick={() =>
                          handleUpdateProfileLightningAddress(activeAddr)
                        }
                        disabled={loading}
                        style={{ width: "100%" }}
                      >
                        {loading ? "Updating..." : "Update Profile"}
                      </button>
                    </div>
                  );
                }

                if (!profileLnAddress && !activeAddr) {
                  return (
                    <p className="wallet-hint">
                      Set up a lightning address above to update your profile.
                    </p>
                  );
                }

                if (profileLnAddress === activeAddr) {
                  return (
                    <p className="ln-address-match">
                      ✓ Profile matches your active wallet
                    </p>
                  );
                }

                return null;
              })()}
            </div>
          </>
        )}
        </div>
      </div>

      {backupToDelete && (
        <div
          className="backup-confirm-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget && !loading) {
              setBackupToDelete(null);
            }
          }}
        >
          <div className="backup-confirm-modal">
            <p>
              {backupToDelete === "nwc"
                ? "Delete Words With Zaps NWC backup from Nostr relays?"
                : "Delete Spark wallet backup from Nostr relays?"}
            </p>
            <p className="wallet-hint">
              {backupToDelete === "nwc"
                ? "Only Words With Zaps' backup will be removed. Backups created by Sidecar, zap.cooking, or Amethyst are untouched."
                : "You can create a new backup anytime."}
            </p>
            <div className="wallet-actions" style={{ marginTop: "16px" }}>
              <button
                className="wallet-btn-small wallet-history-retry"
                onClick={() => setBackupToDelete(null)}
                disabled={loading}
              >
                Cancel
              </button>
              <button
                className="wallet-btn danger"
                onClick={handleConfirmDeleteBackup}
                disabled={loading}
              >
                {loading ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {showNwcUri && viewNwcUri && (
        <div
          className="backup-confirm-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowNwcUri(false);
              setViewNwcUri(null);
              setNwcUriCopied(false);
            }
          }}
        >
          <div className="mnemonic-modal">
            <h2>NWC Connection String</h2>
            <div className="nwc-uri-display">{viewNwcUri}</div>
            <div className="mnemonic-warnings">
              <p>Keep this connection string secret.</p>
              <p>Anyone with this URI can spend from this NWC wallet.</p>
            </div>
            <div
              className="wallet-actions stretch"
              style={{ marginTop: "12px" }}
            >
              <button
                className="wallet-btn-small wallet-history-retry"
                onClick={handleCopyNwcUri}
              >
                {nwcUriCopied ? "Copied!" : "Copy URI"}
              </button>
              <button
                className="wallet-btn primary"
                onClick={() => {
                  setShowNwcUri(false);
                  setViewNwcUri(null);
                  setNwcUriCopied(false);
                }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {showMnemonic && viewMnemonic && (
        <div
          className="backup-confirm-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowMnemonic(false);
              setViewMnemonic(null);
            }
          }}
        >
          <div className="mnemonic-modal">
            <h2>Recovery Phrase</h2>
            <div className="mnemonic-grid">
              {viewMnemonic.split(" ").map((word, i) => (
                <div key={i} className="mnemonic-word">
                  <span className="mnemonic-num">{i + 1}.</span>
                  <span className="mnemonic-word-text">{word}</span>
                </div>
              ))}
            </div>
            <div className="mnemonic-warnings">
              <p>Keep this phrase safe and secret.</p>
              <p>Anyone with these words can access your funds.</p>
            </div>
            {!backupConfirmed && (
              <label className="wallet-checkbox-label mnemonic-confirm-checkbox">
                <input
                  type="checkbox"
                  onChange={(e) => {
                    if (e.target.checked) markBackupConfirmed();
                  }}
                />
                <span>I have saved my recovery phrase</span>
              </label>
            )}
            <button
              className="wallet-btn primary"
              onClick={() => {
                setShowMnemonic(false);
                setViewMnemonic(null);
              }}
              style={{ width: "100%" }}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {lnAddressToDelete && (
        <div
          className="backup-confirm-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget && !loading) {
              setLnAddressToDelete(false);
            }
          }}
        >
          <div className="backup-confirm-modal">
            <p>Delete your @breez.tips lightning address?</p>
            <p className="wallet-hint">
              You can register a new one anytime.
            </p>
            <div className="wallet-actions" style={{ marginTop: "16px" }}>
              <button
                className="wallet-btn-small wallet-history-retry"
                onClick={() => setLnAddressToDelete(false)}
                disabled={loading}
              >
                Cancel
              </button>
              <button
                className="wallet-btn danger"
                onClick={handleDeleteLightningAddress}
                disabled={loading}
              >
                {loading ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {profileFor && (
        <ProfileOverlay
          pubkey={profileFor}
          profile={zapProfiles.get(profileFor) ?? null}
          onClose={() => setProfileFor(null)}
        />
      )}
    </div>
  );
}

export default WalletSettings;
