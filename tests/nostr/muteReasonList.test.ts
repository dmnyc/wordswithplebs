import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from "nostr-tools";
import { bytesToHex } from "@noble/hashes/utils";
import { DummyNostrRelay } from "../helpers/dummyRelay";

const { defaults } = vi.hoisted(() => ({ defaults: [] as string[] }));
vi.mock("../../src/types/nostr", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/types/nostr")>()),
  DEFAULT_RELAYS: defaults,
  METADATA_RELAYS: [],
}));

import { connectWithPrivateKey, disconnect, initializeNDK, publishEvent } from "../../src/nostr/client";
import { NDKEvent } from "@nostr-dev-kit/ndk";
import { setMuted, setMuteReason } from "../../src/nostr/listEdits";
import { getModeration, loadModeration } from "../../src/stores/moderationStore";

const data = new Map<string, string>();
const storage = {
  get length() { return data.size; },
  clear: () => data.clear(),
  getItem: (k: string) => data.get(k) ?? null,
  key: (i: number) => Array.from(data.keys())[i] ?? null,
  removeItem: (k: string) => void data.delete(k),
  setItem: (k: string, v: string) => void data.set(k, v),
} as Storage;

const secret = generateSecretKey();
const me = getPublicKey(secret);
const selfKey = nip44.getConversationKey(secret, me);
const PUBLIC = "a".repeat(64);
const PRIVATE = "b".repeat(64);
const TARGET = "c".repeat(64);
const NOTE = "d".repeat(64);
const publicTags = [["p", PUBLIC], ["word", "gm"]];
const privateTags = [["p", PRIVATE, "scam", NOTE], ["t", "airdrop"]];

describe("a reason on the mute list", () => {
  const relay = new DummyNostrRelay();
  const newest = () =>
    relay.events
      .filter((e) => e.kind === 10000 && e.pubkey === me)
      .sort((a, b) => b.created_at - a.created_at)[0];
  const hidden = () => JSON.parse(nip44.decrypt(newest().content, selfKey));

  beforeAll(async () => {
    vi.stubGlobal("localStorage", storage);
    defaults.push(await relay.start());
    const ndk = await initializeNDK({ relays: [...defaults] });
    await connectWithPrivateKey(bytesToHex(secret));
    const now = Math.floor(Date.now() / 1000);
    for (const event of [
      finalizeEvent({ kind: 0, created_at: now - 9, tags: [], content: "{}" }, secret),
      finalizeEvent(
        { kind: 10000, created_at: now - 9, tags: publicTags, content: nip44.encrypt(JSON.stringify(privateTags), selfKey) },
        secret,
      ),
    ]) {
      await publishEvent(new NDKEvent(ndk, event));
    }
    await loadModeration(me);
  });
  afterAll(async () => {
    disconnect();
    await relay.close();
    vi.unstubAllGlobals();
  });

  it("adds, changes and clears it inside the encrypted part, leaving the rest alone", async () => {
    // Both at once: the reason waits its turn behind the mute.
    await Promise.all([setMuted(TARGET, true), setMuteReason(TARGET, "spam")]);
    expect(hidden()).toEqual([...privateTags, ["p", TARGET, "spam"]]);
    expect(newest().tags).toEqual(publicTags);
    expect(getModeration().privateMutes.get(TARGET)).toBe("spam");

    await setMuteReason(TARGET, "sore loser");
    expect(hidden()).toEqual([...privateTags, ["p", TARGET, "sore loser"]]);
    await setMuteReason(TARGET, "");
    expect(hidden()).toEqual([...privateTags, ["p", TARGET]]);
    expect(getModeration().privateMutes.get(TARGET)).toBe("");
  });

  it("refuses a reason for a public mute, which would show it to everyone", async () => {
    const before = newest().id;
    await expect(setMuteReason(PUBLIC, "spam")).rejects.toThrow(/Only a private mute/);
    expect(newest().id).toBe(before);
    expect(getModeration().privateMutes.has(PUBLIC)).toBe(false);
  });
});
