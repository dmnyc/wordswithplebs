import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A new device knows nothing about a Spark wallet until its first sync. */
const sdk = vi.hoisted(() => ({
  sync: (async () => {}) as () => Promise<void>,
  syncs: 0,
  balance: 0,
  emit: null as null | ((event: { type: string; payment?: object }) => void),
  list: (async () => ({ payments: [] })) as () => Promise<{ payments: object[] }>,
}));

vi.mock("@breeztech/breez-sdk-spark/web", () => {
  const instance = {
    addEventListener: async (l: { onEvent: typeof sdk.emit }) => {
      sdk.emit = l.onEvent;
      return "id";
    },
    listPayments: () => sdk.list(),
    removeEventListener: async () => {},
    disconnect: async () => {},
    getInfo: async () => ({ balanceSats: sdk.balance, tokenBalances: new Map() }),
    getUserSettings: async () => ({}),
    getLightningAddress: async () => undefined,
    syncWallet: () => {
      sdk.syncs++;
      return sdk.sync();
    },
  };
  const builder = { withDefaultStorage: async () => builder, build: async () => instance };
  return {
    default: async () => {},
    defaultConfig: () => ({}),
    SdkBuilder: { new: () => builder },
  };
});

import {
  disconnectWallet,
  getSparkBalance,
  getSparkState,
  initializeSdk,
  listSparkPayments,
} from "../../src/wallet/spark";

const words =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

beforeEach(() => {
  vi.useFakeTimers();
  sdk.syncs = 0;
  sdk.balance = 0;
});
afterEach(async () => {
  await disconnectWallet();
  vi.useRealTimers();
});

describe("Spark's first sync", () => {
  it("shows an empty wallet as 0 once synced, even when that is slow", async () => {
    sdk.sync = () => new Promise((r) => setTimeout(r, 20_000));
    await initializeSdk("a".repeat(64), words, "k");
    await vi.advanceTimersByTimeAsync(12_000);
    expect(getSparkState()).toMatchObject({ balance: null, syncFailed: false });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(getSparkState()).toMatchObject({ balance: 0, syncFailed: false });
  });

  it("retries, then says it failed", async () => {
    sdk.sync = () => Promise.reject(new Error("offline"));
    await initializeSdk("a".repeat(64), words, "k");
    await vi.advanceTimersByTimeAsync(12_000);
    expect(sdk.syncs).toBe(3);
    expect(getSparkState()).toMatchObject({ balance: null, syncFailed: true });
  });

  it("says it failed when the sync never answers, and Try again starts a new one", async () => {
    sdk.sync = () => new Promise(() => {});
    await initializeSdk("a".repeat(64), words, "k");
    await vi.advanceTimersByTimeAsync(31_000);
    expect(getSparkState().syncFailed).toBe(true);

    sdk.sync = async () => {};
    sdk.balance = 21;
    expect(await getSparkBalance(true)).toBe(21);
    expect(getSparkState().syncFailed).toBe(false);
  });
});

describe("Spark's payment history", () => {
  const open = () => initializeSdk("a".repeat(64), words, "k");

  it("is still syncing when the SDK only says the wallet synced", async () => {
    // After a reload the SDK can say this with none of the payments saved.
    sdk.sync = () => new Promise((r) => setTimeout(r, 70_000));
    sdk.balance = 816;
    await open();
    sdk.emit?.({ type: "synced" });
    await vi.advanceTimersByTimeAsync(40_000);
    expect(getSparkState()).toMatchObject({ balance: 816, syncFailed: false, historySync: "syncing" });

    const { historyVersion } = getSparkState();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(getSparkState().historySync).toBe("synced");
    expect(getSparkState().historyVersion).toBeGreaterThan(historyVersion);
  });

  it("says it failed when only the balance came in, and a refresh tries again", async () => {
    sdk.sync = () => Promise.reject(new Error("offline"));
    await open();
    sdk.emit?.({ type: "synced" });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(getSparkState()).toMatchObject({ syncFailed: false, historySync: "failed" });

    sdk.sync = async () => {};
    await getSparkBalance(true);
    expect(getSparkState().historySync).toBe("synced");
  });

  it("gives up on a history sync that never ends", async () => {
    sdk.sync = () => new Promise(() => {});
    await open();
    sdk.emit?.({ type: "synced" });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(getSparkState().historySync).toBe("syncing");
    await vi.advanceTimersByTimeAsync(301_000);
    expect(getSparkState()).toMatchObject({ syncFailed: false, historySync: "failed" });
  });

  it("changes when a payment arrives", async () => {
    sdk.sync = async () => {};
    await open();
    await vi.advanceTimersByTimeAsync(0);
    const { historyVersion } = getSparkState();
    sdk.emit?.({
      type: "paymentPending",
      payment: { id: "p1", paymentType: "receive", status: "pending", amount: 21n, fees: 0n, timestamp: 1 },
    });
    expect(getSparkState().historyVersion).toBeGreaterThan(historyVersion);
  });

  it("doesn't pass off a failed read as an empty history", async () => {
    sdk.sync = async () => {};
    await open();
    sdk.list = () => Promise.reject(new Error("storage"));
    await expect(listSparkPayments()).rejects.toThrow("storage");
  });
});
