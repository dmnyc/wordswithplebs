import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  nip44,
} from "nostr-tools";
import { bytesToHex } from "@noble/hashes/utils";
import { DummyNostrRelay } from "../helpers/dummyRelay";

/**
 * How many times the app asks the signer to read or encrypt something while it
 * restores a wallet. A signer set to "ask every time" shows a card for each.
 */
const { relays, connected, connectCalls } = vi.hoisted(() => ({
  relays: [] as string[],
  connected: { uri: null as string | null, fails: false },
  connectCalls: vi.fn(),
}));

const store = vi.hoisted(() => {
  const map = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
  Object.assign(globalThis, { localStorage });
  return map;
});

vi.mock("../../src/types/nostr", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/types/nostr")>()),
  DEFAULT_RELAYS: relays,
  METADATA_RELAYS: relays,
}));

// The wallet itself isn't under test: any connection string "works".
vi.mock("../../src/wallet/nwc/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/wallet/nwc/client")>();
  const state = () => ({
    ...actual.getNwcState(),
    connected: connected.uri !== null,
    balance: connected.uri ? 77 : null,
  });
  return {
    ...actual,
    connectNwcWallet: async (uri: string, options?: { shouldCommit?: () => boolean }) => {
      connectCalls(uri);
      if (connected.fails) throw new Error("wallet offline");
      if (options?.shouldCommit && !options.shouldCommit()) {
        throw new actual.NwcConnectAbortedError();
      }
      connected.uri = uri;
      return state();
    },
    disconnectNwcWallet: () => {
      connected.uri = null;
    },
    isNwcConnected: () => connected.uri !== null,
    getActiveNwcUri: () => connected.uri,
    getNwcState: state,
    getNwcBalance: async () => 77,
  };
});

const importSpark = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
const connectSpark = vi.hoisted(() => vi.fn(async () => false));
vi.mock("../../src/wallet/spark", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/wallet/spark")>()),
  importAndConnectWallet: importSpark,
  connectWallet: connectSpark,
}));

import {
  connectNwc,
  getWalletStoreState,
  refreshBalance,
  restoreWalletForUser,
  setWalletPreference,
  suspendWalletSession,
} from "../../src/wallet/walletManager";
import { loadNwcUri } from "../../src/wallet/nwc";
import { WalletKind } from "../../src/types/wallet";
import {
  connectWithNip07,
  disconnect,
  ensureNDK,
  getNDK,
  initializeNDK,
  setCurrentUser,
} from "../../src/nostr/client";

import { beginSignerCheck } from "../../src/nostr/signerCheck";

const OWN = "wordswithzaps-nwc-backup";
const OTHERS = [
  "sidecar:nwc-backup",
  "zapcooking-nwc-backup",
  "amethyst-nwc-backup",
  "nwc-wallet-backup",
];

const relay = new DummyNostrRelay();
let relayUrl = "";
let sk: Uint8Array;
let pubkey: string;

/** A stand-in for window.nostr that counts what it is asked. */
const signer = {
  decrypts: 0,
  encrypts: 0,
  refuseDecrypt: false,
  refuseEncrypt: false,
  publicKey: () => Promise.resolve(pubkey),
};
const selfKey = () => nip44.v2.utils.getConversationKey(sk, pubkey);

const uriFor = (host: string) =>
  `nostr+walletconnect://${getPublicKey(generateSecretKey())}?relay=${encodeURIComponent(
    `wss://${host}.example`,
  )}&secret=${bytesToHex(generateSecretKey())}`;

async function publishBackup(dTag: string, plaintext: string, createdAt = 1_700_000_000) {
  const event = finalizeEvent(
    {
      kind: 30078,
      created_at: createdAt,
      tags: [["d", dTag], ["encryption", "nip44"]],
      content: nip44.v2.encrypt(plaintext, selfKey()),
    },
    sk,
  );
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(relayUrl);
    ws.onopen = () => ws.send(JSON.stringify(["EVENT", event]));
    ws.onmessage = () => {
      ws.close();
      resolve();
    };
    ws.onerror = () => reject(new Error("relay"));
  });
  return event;
}

const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  relayUrl = await relay.start();
  relays.splice(0, relays.length, relayUrl);
  Object.assign(globalThis, { window: globalThis });
  Object.assign(globalThis, {
    nostr: {
      getPublicKey: () => signer.publicKey(),
      signEvent: async (e: Parameters<typeof finalizeEvent>[0]) => finalizeEvent({ ...e }, sk),
      nip44: {
        encrypt: async (_peer: string, text: string) => {
          signer.encrypts++;
          if (signer.refuseEncrypt) throw new Error("User rejected");
          return nip44.v2.encrypt(text, selfKey());
        },
        decrypt: async (_peer: string, text: string) => {
          signer.decrypts++;
          if (signer.refuseDecrypt) throw new Error("User rejected");
          return nip44.v2.decrypt(text, selfKey());
        },
      },
    },
  });
  await initializeNDK({ relays: [relayUrl], autoConnect: true });
  await ensureNDK();
}, 15_000);

afterAll(async () => {
  disconnect();
  await relay.close();
});

beforeEach(async () => {
  await suspendWalletSession();
  store.clear();
  connected.uri = null;
  connected.fails = false;
  sk = generateSecretKey(); // a new person each time, so old backups don't count
  pubkey = getPublicKey(sk);
  signer.refuseDecrypt = false;
  signer.refuseEncrypt = false;
  signer.publicKey = () => Promise.resolve(pubkey);
  await connectWithNip07();
  signer.decrypts = 0;
  signer.encrypts = 0;
  vi.clearAllMocks();
}, 20_000);

describe("signer requests while restoring a wallet", () => {
  it("reads only its own backup when no wallet was chosen here before", async () => {
    const own = uriFor("own");
    await publishBackup(OWN, own);
    for (const d of OTHERS) await publishBackup(d, uriFor("other"), 1_700_000_500);

    expect(await restoreWalletForUser(pubkey)).toBe(true);
    expect(connected.uri).toBe(own);
    expect(signer.decrypts).toBe(1);
  }, 30_000);

  it("reads nothing when only other apps have a backup", async () => {
    for (const d of OTHERS) await publishBackup(d, uriFor("other"));
    expect(await restoreWalletForUser(pubkey)).toBe(false);
    expect(signer.decrypts).toBe(0);
  }, 30_000);

  it("reads its own backup first when the person uses NWC", async () => {
    setWalletPreference(pubkey, "nwc");
    const own = uriFor("own");
    await publishBackup(OWN, own);
    for (const d of OTHERS) await publishBackup(d, uriFor("other"), 1_700_000_500);
    expect(await restoreWalletForUser(pubkey)).toBe(true);
    expect(connected.uri).toBe(own);
    expect(signer.decrypts).toBe(1);
  }, 30_000);

  it("stops at the first usable backup from another app", async () => {
    setWalletPreference(pubkey, "nwc");
    const good = uriFor("good");
    await publishBackup(OTHERS[0], "not a wallet", 1_700_000_900);
    await publishBackup(OTHERS[1], good, 1_700_000_800);
    await publishBackup(OTHERS[2], uriFor("later"), 1_700_000_700);
    expect(await restoreWalletForUser(pubkey)).toBe(true);
    expect(connected.uri).toBe(good);
    expect(signer.decrypts).toBe(2);
  }, 30_000);

  it("doesn't ask again after a refusal", async () => {
    setWalletPreference(pubkey, "nwc");
    signer.refuseDecrypt = true;
    await publishBackup(OWN, uriFor("own"));
    for (const d of OTHERS) await publishBackup(d, uriFor("other"));
    expect(await restoreWalletForUser(pubkey)).toBe(false);
    expect(signer.decrypts).toBe(1);
  }, 30_000);

  it("doesn't go on to online backups when the saved wallet is refused", async () => {
    await connectNwc(uriFor("saved"));
    await suspendWalletSession();
    await publishBackup(OWN, uriFor("own"));
    signer.decrypts = 0;
    signer.refuseDecrypt = true;
    expect(await restoreWalletForUser(pubkey)).toBe(false);
    expect(signer.decrypts).toBe(1);
  }, 30_000);

  it("saves its own backup without asking to encrypt it again", async () => {
    const own = uriFor("own");
    await publishBackup(OWN, own);
    expect(await restoreWalletForUser(pubkey)).toBe(true);
    expect(signer.encrypts).toBe(0);
    expect(await loadNwcUri(pubkey)).toBe(own);
  }, 30_000);

  it("asks once when several screens need the saved wallet together", async () => {
    await connectNwc(uriFor("saved"));
    connected.uri = null;
    signer.decrypts = 0;
    await Promise.all([refreshBalance(), refreshBalance(), refreshBalance()]);
    expect(signer.decrypts).toBe(1);
  }, 30_000);
});

describe("a declined encrypt", () => {
  it("connects for now and never stores the connection string as plain text", async () => {
    signer.refuseEncrypt = true;
    const uri = uriFor("mine");
    const result = await connectNwc(uri);
    expect(result).toMatchObject({ success: true, saved: false });
    expect(getWalletStoreState().activeWallet).not.toBeNull();
    expect([...store.values()].join()).not.toContain(uri);
    expect([...store.values()].join()).not.toContain(new URL(uri).searchParams.get("secret"));

    // Still usable for the rest of the session.
    connected.uri = null;
    expect(await refreshBalance()).toBe(77);
    expect(connected.uri).toBe(uri);
  }, 30_000);
});

describe("a session picked up after a reload", () => {
  const reload = () => {
    disconnect();
    setCurrentUser(getNDK().getUser({ pubkey }));
    return connectWithNip07({ restoring: pubkey });
  };

  it("reads nothing until the signer confirms the account", async () => {
    await publishBackup(OWN, uriFor("own"));
    let answer!: (pk: string) => void;
    signer.publicKey = () => new Promise((r) => (answer = r));
    const check = reload();
    const restore = restoreWalletForUser(pubkey);
    await settle(1500);
    expect(signer.decrypts).toBe(0);
    answer(pubkey);
    await check;
    expect(await restore).toBe(true);
    expect(signer.decrypts).toBe(1);
  }, 30_000);

  it("reads nothing when the signer refuses or is on another account", async () => {
    await publishBackup(OWN, uriFor("own"));
    const refused = beginSignerCheck(pubkey);
    const restore = restoreWalletForUser(pubkey);
    refused.fail();
    expect(await restore).toBe(false);
    expect(await restoreWalletForUser(pubkey)).toBe(false);

    signer.publicKey = () => Promise.resolve(getPublicKey(generateSecretKey()));
    const other = reload();
    expect(await restoreWalletForUser(pubkey)).toBe(false);
    await other;
    expect(signer.decrypts).toBe(0);
  }, 30_000);
});

describe("Spark", () => {
  const words =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  async function publishSparkBackup(createdAt = 1_700_000_000) {
    const event = finalizeEvent(
      {
        kind: 30078,
        created_at: createdAt,
        tags: [["d", "spark-wallet-backup:abc123"], ["client", "wordswithzaps"], ["encryption", "nip44"]],
        content: nip44.v2.encrypt(words, selfKey()),
      },
      sk,
    );
    await getNDK().pool.getRelay(relayUrl)?.connect().catch(() => {});
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(relayUrl);
      ws.onopen = () => ws.send(JSON.stringify(["EVENT", event]));
      ws.onmessage = () => {
        ws.close();
        resolve();
      };
    });
    return event;
  }

  it("doesn't move on to the NWC backup after a refusal", async () => {
    vi.stubEnv("VITE_BREEZ_SPARK_API_KEY", "k");
    await publishSparkBackup();
    await publishBackup(OWN, uriFor("own"));
    signer.refuseDecrypt = true;
    expect(await restoreWalletForUser(pubkey)).toBe(false);
    expect(signer.decrypts).toBe(1);
    vi.unstubAllEnvs();
  }, 30_000);

  it("leaves a saved wallet alone when it doesn't start, instead of replacing it from a backup", async () => {
    vi.stubEnv("VITE_BREEZ_SPARK_API_KEY", "k");
    await publishSparkBackup();
    setWalletPreference(pubkey, "spark");
    const saved = JSON.stringify({ version: 2, ciphertext: "x" });
    store.set(`spark_wallet_${pubkey}`, saved);
    connectSpark.mockRejectedValueOnce(new Error("SDK connect timed out after 15s"));
    expect(await restoreWalletForUser(pubkey)).toBe(false);
    expect(importSpark).not.toHaveBeenCalled();
    expect(store.get(`spark_wallet_${pubkey}`)).toBe(saved);
    vi.unstubAllEnvs();
  }, 30_000);

  it("finishes even if the wallet drops while the restore reads its balance", async () => {
    vi.stubEnv("VITE_BREEZ_SPARK_API_KEY", "k");
    await publishSparkBackup();
    // The stand-in never counts as connected, so the balance read reconnects.
    expect(await restoreWalletForUser(pubkey)).toBe(true);
    expect(importSpark).toHaveBeenCalledTimes(1);
    expect(signer.decrypts).toBe(1);
    vi.unstubAllEnvs();
  }, 10_000);

  it("restores whichever wallet was backed up last, with one request", async () => {
    vi.stubEnv("VITE_BREEZ_SPARK_API_KEY", "k");
    const own = uriFor("own");
    await publishSparkBackup(1_700_000_000);
    await publishBackup(OWN, own, 1_700_000_500);
    expect(await restoreWalletForUser(pubkey)).toBe(true);
    expect(connected.uri).toBe(own);
    expect(importSpark).not.toHaveBeenCalled();
    expect(signer.decrypts).toBe(1);
    vi.unstubAllEnvs();
  }, 30_000);

  it("restores Spark when that backup is the newer one", async () => {
    vi.stubEnv("VITE_BREEZ_SPARK_API_KEY", "k");
    await publishBackup(OWN, uriFor("own"), 1_700_000_000);
    await publishSparkBackup(1_700_000_500);
    expect(await restoreWalletForUser(pubkey)).toBe(true);
    expect(importSpark).toHaveBeenCalledTimes(1);
    expect(connected.uri).toBeNull();
    expect(signer.decrypts).toBe(1);
    vi.unstubAllEnvs();
  }, 30_000);

  it("keeps the newer NWC wallet when it can't be reached, instead of opening Spark", async () => {
    vi.stubEnv("VITE_BREEZ_SPARK_API_KEY", "k");
    const own = uriFor("own");
    await publishSparkBackup(1_700_000_000);
    await publishBackup(OWN, own, 1_700_000_500);
    connected.fails = true;
    expect(await restoreWalletForUser(pubkey)).toBe(false);
    expect(importSpark).not.toHaveBeenCalled();
    expect(getWalletStoreState()).toMatchObject({
      unreachable: true,
      activeWallet: { kind: WalletKind.NWC },
    });

    connected.fails = false; // Try again
    expect(await refreshBalance(true)).toBe(77);
    expect(connected.uri).toBe(own);
    expect(getWalletStoreState().unreachable).toBe(false);
    vi.unstubAllEnvs();
  }, 30_000);

  it("shows a saved wallet that doesn't start as unreachable", async () => {
    vi.stubEnv("VITE_BREEZ_SPARK_API_KEY", "k");
    setWalletPreference(pubkey, "spark");
    store.set(`spark_wallet_${pubkey}`, JSON.stringify({ version: 2, ciphertext: "x" }));
    connectSpark.mockRejectedValueOnce(new Error("SDK connect timed out after 15s"));
    expect(await restoreWalletForUser(pubkey)).toBe(false);
    expect(getWalletStoreState()).toMatchObject({
      unreachable: true,
      activeWallet: { kind: WalletKind.SPARK },
    });
    vi.unstubAllEnvs();
  }, 30_000);
});
