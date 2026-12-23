import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WalletKind } from "../../src/types/wallet";

// Mock browser localStorage for node test environment
const storageMap = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => storageMap.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storageMap.set(key, String(value));
  },
  removeItem: (key: string) => {
    storageMap.delete(key);
  },
  clear: () => {
    storageMap.clear();
  },
  get length() {
    return storageMap.size;
  },
  key: (index: number) => Array.from(storageMap.keys())[index] ?? null,
};

Object.defineProperty(globalThis, "localStorage", {
  value: localStorageMock,
  writable: true,
});

// Controllable mock state
const mockState = {
  currentPubkey: null as string | null,
  sparkInitialized: false,
  sparkMnemonics: new Set<string>(),
  sparkBalance: 1234,
  nostrBackups: [] as Array<{
    id: string;
    dTag: string;
    content: string;
    createdAt: number;
    encryptionMethod: "nip44" | "nip04";
    isLegacy: boolean;
    walletId?: string;
    client?: string;
  }>,
  hasEncryption: true,
  bcConnected: false,
  bcEnabled: false,
  bcConfigsByUser: new Map<string, boolean>(),
};

const nwcUris = new Map<string, string>();
const nwc = { connected: false, fails: false, lud16: "me@nwc.example" };
const emptyNwc = {
  connected: false,
  balance: null,
  relays: [] as string[],
  capabilities: { pay: true, balance: true, receive: true, history: true },
};
const nwcState = () =>
  nwc.connected ? { ...emptyNwc, connected: true, balance: 77, lightningAddress: nwc.lud16 } : emptyNwc;
vi.mock("../../src/wallet/nwc", () => ({
  connectNwcWallet: async () => {
    if (nwc.fails) throw new Error("wallet offline");
    nwc.connected = true;
    return nwcState();
  },
  disconnectNwcWallet: () => {
    nwc.connected = false;
  },
  NwcConnectAbortedError: class extends Error {},
  getNwcBalance: async () => 77,
  payNwcInvoice: vi.fn(),
  makeNwcInvoice: vi.fn(),
  listNwcTransactions: vi.fn(),
  isNwcConnected: () => nwc.connected,
  getNwcState: () => nwcState(),
  getNwcLightningAddress: () => (nwc.connected ? nwc.lud16 : null),
  subscribeToNwcState: () => () => {},
  parseNwcUri: (uri: string) => ({ rawUri: uri, walletPubkey: "f".repeat(64), relays: [] }),
  formatNwcWalletLabel: () => "NWC Wallet",
  saveNwcUri: async (pubkey: string, uri: string) => void nwcUris.set(pubkey, uri),
  loadNwcUri: async (pubkey: string) => nwcUris.get(pubkey) ?? null,
  hasNwcUri: (pubkey: string) => nwcUris.has(pubkey),
  deleteNwcUri: (pubkey: string) => void nwcUris.delete(pubkey),
  locateNwcBackups: async () => [],
  findNwcBackup: async () => null,
}));

const connectSparkMock = vi.fn(async (pubkey: string) => {
  if (!mockState.sparkMnemonics.has(pubkey)) return false;
  mockState.sparkInitialized = true;
  return true;
});

const importSparkMock = vi.fn(async (pubkey: string) => {
  mockState.sparkMnemonics.add(pubkey);
  mockState.sparkInitialized = true;
  return true;
});

const disconnectSparkMock = vi.fn(async () => {
  mockState.sparkInitialized = false;
});

const sparkBalanceMock = vi.fn(async () => mockState.sparkBalance);

const deleteSparkMnemonicMock = vi.fn((pubkey: string) => {
  mockState.sparkMnemonics.delete(pubkey);
});

const listSparkBackupsMock = vi.fn(async () => mockState.nostrBackups);
const restoreSparkBackupMock = vi.fn(
  async () =>
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
);

const restoreBcMock = vi.fn(async (pubkey: string) => {
  if (!mockState.bcConfigsByUser.get(pubkey)) return false;
  mockState.bcConnected = true;
  mockState.bcEnabled = true;
  return true;
});

const suspendBcMock = vi.fn(async () => {
  mockState.bcConnected = false;
  mockState.bcEnabled = false;
});

const detachForeignBcMock = vi.fn(async () => {});

vi.mock("../../src/nostr/client", () => ({
  getCurrentUser: () =>
    mockState.currentPubkey ? { pubkey: mockState.currentPubkey } : null,
  ensureNDK: vi.fn(async () => ({})),
  createEvent: vi.fn(),
  getNDK: vi.fn(),
}));

vi.mock("../../src/wallet/spark", () => ({
  connectWallet: (...args: unknown[]) =>
    connectSparkMock(args[0] as string),
  importAndConnectWallet: (...args: unknown[]) =>
    importSparkMock(args[0] as string),
  disconnectWallet: () => disconnectSparkMock(),
  getSparkBalance: () => sparkBalanceMock(),
  sendSparkPayment: vi.fn(),
  createSparkInvoice: vi.fn(),
  createSparkUsdbInvoice: vi.fn(),
  getSparkAddress: vi.fn(),
  setStableBalanceEnabled: vi.fn(),
  isSparkInitialized: () => mockState.sparkInitialized,
  getSparkLightningAddress: () => null,
  hasSparkMnemonic: (pubkey: string) => mockState.sparkMnemonics.has(pubkey),
  deleteSparkMnemonic: (pubkey: string) => deleteSparkMnemonicMock(pubkey),
  getSparkState: () => ({
    balance: mockState.sparkInitialized ? mockState.sparkBalance : null,
    usdbBalanceRaw: null,
    usdbBalanceFormatted: null,
    stableBalanceActive: false,
  }),
  listSparkPayments: vi.fn(async () => []),
  subscribeToSparkState: () => () => {},
  USDB_TOKEN_IDENTIFIER: "btkn1test",
  USDB_DECIMALS: 6,
  parseTokenAmount: vi.fn(),
}));

vi.mock("../../src/wallet/spark/backup", () => ({
  listSparkBackups: () => listSparkBackupsMock(),
  restoreSparkBackup: () => restoreSparkBackupMock(),
  hasEncryptionSupport: () => mockState.hasEncryption,
}));

vi.mock("../../src/wallet/bitcoinConnect", () => ({
  isBitcoinConnectEnabled: () => mockState.bcEnabled,
  isBitcoinConnectConnected: () => mockState.bcConnected,
  payWithBitcoinConnect: vi.fn(),
  makeBitcoinConnectInvoice: vi.fn(),
  listBitcoinConnectTransactions: vi.fn(),
  getBitcoinConnectCapabilities: () => ({ history: false, receive: false }),
  initBitcoinConnect: vi.fn(async () => {}),
  restoreBitcoinConnectForUser: (pubkey: string) => restoreBcMock(pubkey),
  suspendBitcoinConnectSession: () => suspendBcMock(),
  detachForeignBitcoinConnect: () => detachForeignBcMock(),
  hasBitcoinConnectConfigForUser: (pubkey: string) =>
    Boolean(mockState.bcConfigsByUser.get(pubkey)),
}));

import {
  connectNwc,
  connectWallet,
  disconnectWallet,
  forgetWallet,
  getLightningAddress,
  getWalletPreference,
  getWalletStoreState,
  refreshBalance,
  restoreWalletForUser,
  suspendWalletSession,
} from "../../src/wallet/walletManager";
import { clearAllWallets } from "../../src/wallet/walletStore";

const ME = "a".repeat(64);
const active = () => getWalletStoreState().activeWallet?.kind;

describe("one Spark and one NWC wallet", () => {
  beforeEach(async () => {
    vi.stubEnv("VITE_BREEZ_SPARK_API_KEY", "test-api-key");
    storageMap.clear();
    nwcUris.clear();
    nwc.fails = false;
    mockState.sparkMnemonics.clear();
    mockState.nostrBackups = [];
    mockState.currentPubkey = ME;
    await suspendWalletSession(ME);
    clearAllWallets();
    // Spark first, then an NWC wallet added next to it.
    mockState.sparkMnemonics.add(ME);
    await connectWallet(WalletKind.SPARK);
    await connectNwc("nostr+walletconnect://x");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("keeps the first wallet when the second is added, and uses the new one", () => {
    expect(getWalletStoreState().wallets.map((w) => w.kind)).toEqual([
      WalletKind.SPARK,
      WalletKind.NWC,
    ]);
    expect(new Set(getWalletStoreState().wallets.map((w) => w.id)).size).toBe(2);
    expect(active()).toBe(WalletKind.NWC);
    expect(getLightningAddress()).toBe("me@nwc.example");
    expect(mockState.sparkMnemonics.has(ME)).toBe(true);
  });

  it("switches, shows the right balance, and remembers the choice after signing in again", async () => {
    expect(getWalletStoreState().balance).toBe(77);
    await connectWallet(WalletKind.SPARK);
    expect(active()).toBe(WalletKind.SPARK);
    expect(getWalletStoreState().balance).toBe(1234);
    await suspendWalletSession(ME);
    await restoreWalletForUser(ME);
    expect(active()).toBe(WalletKind.SPARK);
    expect(nwcUris.has(ME)).toBe(true);
  });

  it("stays on the current wallet when the other one can't connect", async () => {
    await connectWallet(WalletKind.SPARK);
    nwc.fails = true;
    expect((await connectWallet(WalletKind.NWC)).success).toBe(false);
    expect(active()).toBe(WalletKind.SPARK);
    expect(getWalletPreference(ME)).toBe("spark");
  });

  it("never shows one wallet's balance as the other's", async () => {
    await connectWallet(WalletKind.SPARK);
    let answer = (_sats: number) => {};
    sparkBalanceMock.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const late = refreshBalance();
    await vi.waitFor(() => expect(sparkBalanceMock).toHaveBeenCalled());
    await connectWallet(WalletKind.NWC);
    answer(999_999);
    await late;
    expect(getWalletStoreState().balance).toBe(77);
  });

  it("switches to the other wallet when the one in use is removed", async () => {
    await disconnectWallet();
    expect(nwcUris.has(ME)).toBe(false);
    expect(active()).toBe(WalletKind.SPARK);
    expect(getWalletPreference(ME)).toBe("spark");
    expect(mockState.sparkMnemonics.has(ME)).toBe(true);
  });

  it("leaves the wallet in use alone when the other is removed", async () => {
    await forgetWallet(WalletKind.SPARK);
    expect(active()).toBe(WalletKind.NWC);
    expect(getWalletPreference(ME)).toBe("nwc");
    expect(mockState.sparkMnemonics.has(ME)).toBe(false);
  });

  it("removes a saved wallet that wasn't opened since signing in", async () => {
    await suspendWalletSession(ME);
    await restoreWalletForUser(ME);
    expect(getWalletStoreState().wallets.map((w) => w.kind)).toEqual([WalletKind.NWC]);
    await forgetWallet(WalletKind.SPARK);
    expect(mockState.sparkMnemonics.has(ME)).toBe(false);
    expect(active()).toBe(WalletKind.NWC);
  });

  it("ends with no wallet once both are removed", async () => {
    await disconnectWallet();
    await disconnectWallet();
    expect(getWalletStoreState().wallets).toEqual([]);
    expect(getWalletPreference(ME)).toBe("none");
  });
});
