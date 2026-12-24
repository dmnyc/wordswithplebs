import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A new device knows nothing about a Spark wallet until its first sync. */
const sdk = vi.hoisted(() => ({
  sync: (async () => {}) as () => Promise<void>,
  syncs: 0,
  balance: 0,
}));

vi.mock("@breeztech/breez-sdk-spark/web", () => {
  const instance = {
    addEventListener: async () => "id",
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
