// Wallet kind enum for multi-wallet support
export enum WalletKind {
  NWC = 1, // Nostr Wallet Connect (NIP-47)
  SPARK = 4, // Breez SDK Spark
}

export type WalletProviderType = "spark" | "nwc" | "bitcoin-connect" | "none";

// Wallet instance stored in wallet store
export interface Wallet {
  id: string;
  kind: WalletKind;
  name: string;
  active: boolean;
  data?: {
    // Spark: has local mnemonic
    hasMnemonic?: boolean;
    // Owner Nostr pubkey (hex)
    pubkey?: string;
    // NWC metadata
    walletPubkey?: string;
    relays?: string[];
    lud16?: string;
    alias?: string;
    capabilities?: {
      history: boolean;
      receive: boolean;
      balance: boolean;
      pay: boolean;
    };
  };
}

// Spark payment from SDK
export interface SparkPayment {
  id: string;
  type: "incoming" | "outgoing";
  amountSats: number;
  feesSats?: number;
  description?: string;
  invoice?: string;
  preimage?: string;
  paymentHash?: string;
  lnAddress?: string;
  /** On-chain transaction id, or a token transfer's transaction hash. */
  txId?: string;
  /** Where an on-chain withdrawal went. */
  onchainAddress?: string;
  createdAt: number;
  settledAt?: number;
  status: "pending" | "succeeded" | "failed";
  /** Asset type: BTC (sats) or Spark token (e.g. USDB) */
  asset?: "btc" | "token";
  /** Spark token bech32m identifier (e.g. USDB btkn1...) */
  tokenIdentifier?: string;
  /** Token ticker symbol (e.g. "USDB") */
  tokenTicker?: string;
  /** Token decimal places (6 for USDB) */
  tokenDecimals?: number;
  /** Raw integer base units as decimal string */
  tokenAmountRaw?: string;
  /** Human-readable token amount (e.g. "5.00") */
  tokenAmountFormatted?: string;
  /** Optional raw NIP-57 kind 9734 zap request JSON (from lnurlReceiveMetadata) */
  zapRequestJson?: string;
  /** Optional conversion note (e.g. "Converted via USDB") */
  /** A conversion step inside the wallet (sats to a token or back), not a payment. */
  isSwap?: boolean;
  conversionNote?: string;
}

export interface ZapParams {
  recipientPubkey: string;
  amountSats: number;
  gameId: string;
  moveDescription: string; // e.g. "Played QUIZ for 22 points"
  /** The game's address, tagged on the zap request so the zap names its game. */
  gameAddress?: string;
  /** A note being zapped (a game thread post), tagged with `e`. */
  eventId?: string;
}

export interface WalletProvider {
  type: WalletProviderType;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  getBalance(): Promise<number>;
  zapUser(params: ZapParams): Promise<string>; // returns preimage
}

export interface WalletState {
  connected: boolean;
  providerType: WalletProviderType;
  balance?: number;
  /** Raw USDB balance in base units (6 decimals) as a decimal string */
  usdbBalanceRaw?: string | null;
  /** Human-readable USDB balance (e.g. "12.50") */
  usdbBalanceFormatted?: string | null;
  /** Whether Breez Stable Balance (USDB auto-conversion) is enabled */
  stableBalanceActive?: boolean;
  error?: string;
  loading?: boolean;
  /** The active wallet couldn't be reached and its balance is unknown. */
  unreachable?: boolean;
  activeWallet?: Wallet | null;
  wallets?: Wallet[];
}

export interface LnurlPayResponse {
  callback: string;
  maxSendable: number;
  minSendable: number;
  metadata: string;
  allowsNostr?: boolean;
  nostrPubkey?: string;
}

// BitcoinConnect wallet info
export interface BitcoinConnectInfo {
  alias?: string;
  pubkey?: string;
  connected: boolean;
  balance?: number;
}

// Unified transaction type for display
export interface Transaction {
  id: string;
  type: "incoming" | "outgoing";
  amountSats: number;
  feesSats?: number;
  description?: string;
  invoice?: string;
  paymentHash?: string;
  preimage?: string;
  lnAddress?: string;
  /** On-chain transaction id, or a token transfer's transaction hash. */
  txId?: string;
  /** Where an on-chain withdrawal went. */
  onchainAddress?: string;
  timestamp: number; // Unix timestamp (seconds)
  status: "pending" | "succeeded" | "failed";
  zapPubkey?: string; // Sender (incoming) or recipient (outgoing) pubkey from NIP-57 zap request
  zapComment?: string; // Comment from the zap request content field
  /** The game the zap was sent from, when its zap request names one. */
  zapGameId?: string;
  asset?: "btc" | "token";
  tokenTicker?: string;
  tokenAmountFormatted?: string;
  /** Exact amount in the token's smallest unit, with its decimals. */
  tokenAmountRaw?: string;
  tokenDecimals?: number;
  /** A conversion step inside the wallet (sats to a token or back), not a payment. */
  isSwap?: boolean;
  conversionNote?: string;
}
