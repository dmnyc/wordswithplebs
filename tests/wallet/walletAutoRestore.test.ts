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
  getSparkBalance: vi.fn(async () => mockState.sparkBalance),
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
  restoreWalletForUser,
  suspendWalletSession,
  disconnectWallet,
  getWalletPreference,
  setWalletPreference,
  getWalletStoreState,
} from "../../src/wallet/walletManager";
import { addWallet, clearAllWallets } from "../../src/wallet/walletStore";

const PUBKEY_A = "a".repeat(64);
const PUBKEY_B = "b".repeat(64);

describe("wallet auto-restore lifecycle", () => {
  beforeEach(async () => {
    vi.stubEnv("VITE_BREEZ_SPARK_API_KEY", "test-api-key");
    storageMap.clear();
    clearAllWallets();
    mockState.currentPubkey = null;
    mockState.sparkInitialized = false;
    mockState.sparkMnemonics.clear();
    mockState.sparkBalance = 1234;
    mockState.nostrBackups = [];
    mockState.hasEncryption = true;
    mockState.bcConnected = false;
    mockState.bcEnabled = false;
    mockState.bcConfigsByUser.clear();
    vi.clearAllMocks();
    await suspendWalletSession();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("auto-restores a locally stored Spark wallet on login/reload", async () => {
    mockState.currentPubkey = PUBKEY_A;
    mockState.sparkMnemonics.add(PUBKEY_A);

    const restored = await restoreWalletForUser(PUBKEY_A);

    expect(restored).toBe(true);
    expect(connectSparkMock).toHaveBeenCalledWith(PUBKEY_A);
    expect(getWalletPreference(PUBKEY_A)).toBe("spark");
    const store = getWalletStoreState();
    expect(store.activeWallet?.kind).toBe(WalletKind.SPARK);
    expect(store.activeWallet?.data?.pubkey).toBe(PUBKEY_A);
    expect(store.balance).toBe(1234);
  });

  it("preserves Spark credentials across logout (suspendWalletSession) and restores on re-login", async () => {
    mockState.currentPubkey = PUBKEY_A;
    mockState.sparkMnemonics.add(PUBKEY_A);

    await restoreWalletForUser(PUBKEY_A);
    expect(getWalletStoreState().activeWallet).not.toBeNull();

    // User logs out
    await suspendWalletSession(PUBKEY_A);
    mockState.currentPubkey = null;

    expect(disconnectSparkMock).toHaveBeenCalled();
    expect(deleteSparkMnemonicMock).not.toHaveBeenCalled();
    expect(getWalletStoreState().wallets).toHaveLength(0);
    expect(getWalletPreference(PUBKEY_A)).toBe("spark");

    // User logs back in
    vi.clearAllMocks();
    mockState.currentPubkey = PUBKEY_A;
    const restored = await restoreWalletForUser(PUBKEY_A);

    expect(restored).toBe(true);
    expect(connectSparkMock).toHaveBeenCalledWith(PUBKEY_A);
    expect(getWalletStoreState().activeWallet?.kind).toBe(WalletKind.SPARK);
  });

  it("respects explicit disconnect and does not auto-restore afterward", async () => {
    mockState.currentPubkey = PUBKEY_A;
    mockState.sparkMnemonics.add(PUBKEY_A);
    await restoreWalletForUser(PUBKEY_A);

    const activeId = getWalletStoreState().activeWallet!.id;
    await disconnectWallet(activeId, { clearFromBrowser: false });

    expect(deleteSparkMnemonicMock).not.toHaveBeenCalled();
    expect(getWalletPreference(PUBKEY_A)).toBe("none");
    expect(getWalletStoreState().wallets).toHaveLength(0);

    // Even though mnemonic is still in browser, explicit disconnect prevents auto-restore
    vi.clearAllMocks();
    const restored = await restoreWalletForUser(PUBKEY_A);
    expect(restored).toBe(false);
    expect(connectSparkMock).not.toHaveBeenCalled();
    expect(listSparkBackupsMock).not.toHaveBeenCalled();
  });

  it("deletes local mnemonic when explicit disconnect sets clearFromBrowser=true", async () => {
    mockState.currentPubkey = PUBKEY_A;
    mockState.sparkMnemonics.add(PUBKEY_A);
    await restoreWalletForUser(PUBKEY_A);

    const activeId = getWalletStoreState().activeWallet!.id;
    await disconnectWallet(activeId, { clearFromBrowser: true });

    expect(deleteSparkMnemonicMock).toHaveBeenCalledWith(PUBKEY_A);
    expect(getWalletPreference(PUBKEY_A)).toBe("none");
  });

  it("isolates accounts when another pubkey logs in with stale Spark wallet in store", async () => {
    // Stale Spark wallet belonging to Account A left in store
    addWallet(WalletKind.SPARK, "Spark Wallet", {
      hasMnemonic: true,
      pubkey: PUBKEY_A,
    });
    mockState.currentPubkey = PUBKEY_B;

    const restored = await restoreWalletForUser(PUBKEY_B);

    expect(restored).toBe(false);
    expect(detachForeignBcMock).toHaveBeenCalled();
    expect(getWalletStoreState().wallets).toHaveLength(0);
  });

  it("auto-restores a previously connected Bitcoin Connect wallet", async () => {
    mockState.currentPubkey = PUBKEY_A;
    mockState.bcConfigsByUser.set(PUBKEY_A, true);

    const restored = await restoreWalletForUser(PUBKEY_A);

    expect(restored).toBe(true);
    expect(restoreBcMock).toHaveBeenCalledWith(PUBKEY_A);
    expect(getWalletPreference(PUBKEY_A)).toBe("bitcoin-connect");
  });

  it("auto-restores a Words With Zaps NIP-44 Spark backup from Nostr on a fresh browser", async () => {
    mockState.currentPubkey = PUBKEY_A;
    mockState.nostrBackups = [
      {
        id: "evt-1",
        dTag: "spark-wallet-backup:abc123",
        content: "nip44-ciphertext",
        createdAt: 1700000000,
        encryptionMethod: "nip44",
        isLegacy: false,
        walletId: "abc123",
        client: "wordswithzaps",
      },
    ];

    const restored = await restoreWalletForUser(PUBKEY_A);

    expect(restored).toBe(true);
    expect(listSparkBackupsMock).toHaveBeenCalledTimes(1);
    expect(restoreSparkBackupMock).toHaveBeenCalledTimes(1);
    expect(importSparkMock).toHaveBeenCalledWith(PUBKEY_A);
    expect(getWalletStoreState().activeWallet?.kind).toBe(WalletKind.SPARK);
    expect(localStorage.getItem(`wwz_backup_confirmed_${PUBKEY_A}`)).toBe(
      "true",
    );
  });

  it("does not auto-restore a backup from another app when user never connected Spark in WWZ", async () => {
    mockState.currentPubkey = PUBKEY_A;
    mockState.nostrBackups = [
      {
        id: "evt-other",
        dTag: "spark-wallet-backup:xyz",
        content: "nip44-ciphertext",
        createdAt: 1700000000,
        encryptionMethod: "nip44",
        isLegacy: false,
        walletId: "xyz",
        client: "zapcooking",
      },
    ];

    const restored = await restoreWalletForUser(PUBKEY_A);

    expect(restored).toBe(false);
    expect(listSparkBackupsMock).toHaveBeenCalledTimes(1);
    expect(restoreSparkBackupMock).not.toHaveBeenCalled();
    expect(importSparkMock).not.toHaveBeenCalled();
  });

  it("auto-restores any NIP-44 Spark backup when user preference explicitly indicates spark", async () => {
    mockState.currentPubkey = PUBKEY_A;
    setWalletPreference(PUBKEY_A, "spark");
    mockState.nostrBackups = [
      {
        id: "evt-other",
        dTag: "spark-wallet-backup:xyz",
        content: "nip44-ciphertext",
        createdAt: 1700000000,
        encryptionMethod: "nip44",
        isLegacy: false,
        walletId: "xyz",
        client: "zapcooking",
      },
    ];

    const restored = await restoreWalletForUser(PUBKEY_A);

    expect(restored).toBe(true);
    expect(restoreSparkBackupMock).toHaveBeenCalledTimes(1);
    expect(importSparkMock).toHaveBeenCalledWith(PUBKEY_A);
  });
});
