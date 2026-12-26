import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NDKUser } from "@nostr-dev-kit/ndk";
import { DummyNostrRelay } from "../helpers/dummyRelay";

const { defaults } = vi.hoisted(() => ({ defaults: [] as string[] }));
vi.mock("../../src/types/nostr", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/types/nostr")>()),
  DEFAULT_RELAYS: defaults,
  METADATA_RELAYS: [],
}));
vi.mock("../../src/nostr/relayPolicy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/nostr/relayPolicy")>()),
  starterRelaysFor: () => [...defaults],
}));

import { connectWithPrivateKey, disconnect, initializeNDK } from "../../src/nostr/client";
import {
  ANONYMOUS_ABOUT,
  adoptIfAnonymous,
  createAnonymousAccount,
  keepAnonymousAccount,
  publishAnonymousAccount,
  randomAnonymousName,
} from "../../src/nostr/anonymousAccount";
import { publishThreadReply } from "../../src/nostr/share";
import { publishQuotePost } from "../../src/nostr/threadEngagement";
import { getAnonymousAccount, isAnonymousPubkey } from "../../src/stores/anonymousStore";

const data = new Map<string, string>();
const storage = {
  get length() { return data.size; },
  clear: () => data.clear(),
  getItem: (k: string) => data.get(k) ?? null,
  key: (i: number) => Array.from(data.keys())[i] ?? null,
  removeItem: (k: string) => void data.delete(k),
  setItem: (k: string, v: string) => void data.set(k, v),
} as Storage;

describe("anonymous account", () => {
  const relays = [new DummyNostrRelay(), new DummyNostrRelay()];
  // By id, from both relays: publishing returns once the first one has it.
  const sent = (kind: number, pubkey: string) => [
    ...new Map(
      relays
        .flatMap((r) => r.events)
        .filter((e) => e.kind === kind && e.pubkey === pubkey)
        .map((e) => [e.id, e]),
    ).values(),
  ];

  beforeAll(async () => {
    vi.stubGlobal("localStorage", storage);
    for (const r of relays) defaults.push(await r.start());
    await initializeNDK({ relays: [...defaults] });
  });
  beforeEach(() => data.clear());
  afterAll(async () => {
    disconnect();
    await Promise.all(relays.map((r) => r.close()));
    vi.unstubAllGlobals();
  });

  it("makes a two-word name", () => {
    for (let i = 0; i < 50; i++) expect(randomAnonymousName()).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
  });

  it("publishes the fixed profile and a relay list, once", async () => {
    const account = createAnonymousAccount("Quiet Sonnet");
    expect(getAnonymousAccount()).toEqual({ ...account, published: false });
    await Promise.all([publishAnonymousAccount(account), publishAnonymousAccount(account)]);
    await publishAnonymousAccount(getAnonymousAccount()!);

    expect(getAnonymousAccount()?.published).toBe(true);
    expect(sent(10002, account.pubkey)).toHaveLength(1);
    const profiles = sent(0, account.pubkey);
    expect(profiles).toHaveLength(1);
    const content = JSON.parse(profiles[0].content);
    expect(content).toMatchObject({ name: "Quiet Sonnet", about: ANONYMOUS_ABOUT, wwz_anonymous: true });
    expect(content.lud16).toBeUndefined();
  });

  it("signs in without waiting on relays for its own profile", async () => {
    const account = createAnonymousAccount("Calm Stanza");
    const fetchProfile = vi
      .spyOn(NDKUser.prototype, "fetchProfile")
      .mockReturnValue(new Promise(() => {}));
    try {
      const user = await connectWithPrivateKey(account.secretKeyHex);
      expect(user.pubkey).toBe(account.pubkey);
      expect(fetchProfile).not.toHaveBeenCalled();
    } finally {
      fetchProfile.mockRestore();
    }
  });

  it("can't write replies or quotes", async () => {
    const account = createAnonymousAccount("Bold Haiku");
    await connectWithPrivateKey(account.secretKeyHex);
    const parent = { id: "1".repeat(64), pubkey: "2".repeat(64), tags: [] };
    await expect(publishThreadReply({ text: "hi", parent })).rejects.toThrow(/Anonymous players/);
    await expect(
      publishQuotePost({ text: "hi", target: { id: parent.id, pubkey: parent.pubkey } }),
    ).rejects.toThrow(/Anonymous players/);
    expect(sent(1, account.pubkey)).toHaveLength(0);
  });

  it("keeping it leaves only the chosen name, with the same key", async () => {
    const account = createAnonymousAccount("Sly Codex");
    // Never published (started offline): the relay list still has to go out.
    await keepAnonymousAccount(account, " Robin ");
    const profiles = sent(0, account.pubkey);
    expect(profiles).toHaveLength(1);
    expect(JSON.parse(profiles[0].content)).toEqual({ name: "Robin", display_name: "Robin" });
    expect(sent(10002, account.pubkey)).toHaveLength(1);
    expect(isAnonymousPubkey(account.pubkey)).toBe(false);
  });

  it("stays anonymous when recovered from a backup on another device", async () => {
    const account = createAnonymousAccount("Lost Stanza");
    await publishAnonymousAccount(account);
    data.clear(); // the other device
    await connectWithPrivateKey(account.secretKeyHex);
    expect(isAnonymousPubkey(account.pubkey)).toBe(false);
    expect(await adoptIfAnonymous(account.secretKeyHex)).toBe(true);
    expect(getAnonymousAccount()).toEqual({ ...account, published: true });
  });

  it("leaves a kept account, and another anonymous account's key, alone", async () => {
    const kept = createAnonymousAccount("Kept Couplet");
    await publishAnonymousAccount(kept);
    await keepAnonymousAccount(kept, "Robin");
    await connectWithPrivateKey(kept.secretKeyHex);
    expect(await adoptIfAnonymous(kept.secretKeyHex)).toBe(false);

    const other = createAnonymousAccount("Other Ode");
    expect(await adoptIfAnonymous(kept.secretKeyHex)).toBe(false);
    expect(getAnonymousAccount()?.pubkey).toBe(other.pubkey);
  });
});
