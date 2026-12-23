import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  verifyEvent,
  type Event,
} from "nostr-tools";
import { FakeNetwork } from "../helpers/fakeRelays";

const session = vi.hoisted(() => ({
  pubkey: "",
  sign: null as null | ((event: unknown) => Promise<string>),
}));
const applyFollowList = vi.hoisted(() => vi.fn());

vi.mock("../../src/nostr/client", async (original) => ({
  ...(await original<typeof import("../../src/nostr/client")>()),
  getCurrentUser: () => ({ pubkey: session.pubkey }),
  getNDK: () => ({
    signer: session.sign && { sign: session.sign },
  }),
}));
vi.mock("../../src/stores/moderationStore", async (original) => ({
  ...(await original<typeof import("../../src/stores/moderationStore")>()),
  applyFollowList,
}));

import {
  restoreVersion,
  scanOlderVersions,
  scanVersions,
  THIS_DEVICE,
} from "../../src/nostr/lazarus/recovery";
import {
  normalizeLazarusRelayUrl,
  setLazarusSocketFactory,
} from "../../src/nostr/lazarus/relays";
import { listSavedVersions, saveVersion } from "../../src/nostr/lazarus/savedVersions";
import {
  buildLazarusRecoveryDraft,
  checkLazarusCurrent,
  computeFollowChanges,
  computeLazarusProfileChanges,
  fitsRemoteSigner,
  listableVersions,
  rankLazarusVersions,
} from "../../src/nostr/lazarus/versions";
import { DEFAULT_RELAYS } from "../../src/types/nostr";

const key = generateSecretKey();
const me = getPublicKey(key);
const DAY = 86400;
const T = 1_700_000_000;
const MINE = "wss://mine.example";
const ARCHIVE = "wss://nostr.mom";

const make = (
  kind: number,
  created_at: number,
  { content = "", tags = [] as string[][], by = key } = {},
) => finalizeEvent({ kind, created_at, content, tags }, by);
const person = (i: number) => i.toString(16).padStart(64, "0");
const follows = (count: number, at: number) =>
  make(3, at, { tags: Array.from({ length: count }, (_, i) => ["p", person(i)]) });
const profile = (fields: Record<string, string>, at: number) =>
  make(0, at, { content: JSON.stringify(fields) });
const tag = (events: Event[]) => events.map((event) => ({ event, relayUrl: MINE }));

let net: FakeNetwork;

/** Your own relay holds `current`; an archive relay holds `older`. */
function network(current: Event[], older: Event[]) {
  net = new FakeNetwork();
  const relayList = make(10002, T - 900 * DAY, { tags: [["r", MINE]] });
  net.set(MINE, { events: [relayList, ...current], publish: "accept" });
  net.set(ARCHIVE, { events: [relayList, ...older, ...current], publish: "accept" });
  setLazarusSocketFactory(net.factory);
}

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  session.pubkey = me;
  session.sign = async (event) =>
    finalizeEvent(event as Parameters<typeof finalizeEvent>[0], key).sig;
  applyFollowList.mockClear();
});
afterEach(() => {
  setLazarusSocketFactory();
  vi.unstubAllGlobals();
});

describe("picking the version to suggest", () => {
  it("suggests the follow list from before a sudden drop", () => {
    const events = [follows(300, T), follows(305, T + DAY), follows(3, T + 2 * DAY)];
    const { current, recommended } = rankLazarusVersions(3, tag(events));
    expect(current?.size).toBe(3);
    expect(recommended?.size).toBe(305);
  });

  it("suggests nothing when follows shrank gradually", () => {
    const events = [100, 97, 94, 91].map((n, i) => follows(n, T + i * DAY));
    expect(rankLazarusVersions(3, tag(events)).recommended).toBeUndefined();
  });

  it("suggests nothing while the current version is unconfirmed", () => {
    const events = [follows(300, T), follows(3, T + DAY)];
    expect(rankLazarusVersions(3, tag(events), false).recommended).toBeUndefined();
  });

  it("orders profiles by date and never suggests one", () => {
    const events = [profile({ name: "old" }, T), profile({ name: "new" }, T + DAY)];
    const ranked = rankLazarusVersions(0, tag(events));
    expect(ranked.candidates.map((c) => c.event.id)).toEqual([events[1].id, events[0].id]);
    expect(ranked.recommended).toBeUndefined();
  });

  it("lists neither past empty versions nor exact repeats, but always the current one", () => {
    const events = [
      profile({ name: "a" }, T),
      profile({ name: "a" }, T + 1),
      profile({}, T + 2),
      profile({}, T + 3),
    ];
    const { candidates } = rankLazarusVersions(0, tag(events));
    expect(listableVersions(candidates).map((c) => c.event.id)).toEqual([
      events[3].id,
      events[1].id,
    ]);
  });
});

describe("what a restore changes", () => {
  it("lists who is followed again and who is unfollowed", () => {
    const chosen = make(3, T, { tags: [["p", person(1), "wss://a"], ["p", person(2)]] });
    const current = make(3, T + 1, { tags: [["p", person(1), "wss://b"], ["p", person(9)]] });
    expect(computeFollowChanges(chosen, current)).toEqual({
      added: [person(2)],
      removed: [person(9)],
    });
  });

  it("covers profile fields this app doesn't edit", () => {
    const changes = computeLazarusProfileChanges(
      profile({ name: "a", pronouns: "they/them" }, T),
      profile({ name: "a", website: "https://x.y" }, T + 1),
    );
    expect(changes).toEqual([
      { field: "website", from: "https://x.y", to: undefined },
      { field: "pronouns", from: undefined, to: "they/them" },
    ]);
  });

  it("dates the copy after the version it replaces, even one from the future", () => {
    const chosen = follows(2, T);
    const draft = buildLazarusRecoveryDraft(chosen, { current: follows(1, T + 500), now: T + 10 });
    expect(draft).toMatchObject({ created_at: T + 501, tags: chosen.tags });
  });

  it("needs a write relay to answer before replacing anything", () => {
    const current = follows(3, T);
    expect(checkLazarusCurrent(current, undefined, [{ events: [], answered: false }]).status).toBe(
      "unconfirmed",
    );
  });

  it("knows when a follow list is too big for a remote signer", () => {
    expect(fitsRemoteSigner(follows(100, T))).toBe(true);
    expect(fitsRemoteSigner(follows(2000, T))).toBe(false);
  });
});

describe("scanning relays", () => {
  it("finds versions your own relays dropped, and ignores forged ones", async () => {
    const current = follows(3, T + DAY);
    const older = follows(300, T);
    const forged = { ...follows(500, T + 2 * DAY), tags: [["p", person(1)]] };
    const foreign = make(3, T + 3 * DAY, { by: generateSecretKey() });
    network([current], [older, forged as Event, foreign]);
    const scan = await scanVersions(3, me);
    expect(scan.candidates.map((c) => c.event.id)).toEqual([current.id, older.id]);
    expect(scan.recommended?.event.id).toBe(older.id);
    expect(scan.writeRelays).toEqual([MINE]);
    expect(scan.currentConfirmed).toBe(true);
  });

  it("fails when no relay answers instead of reporting an empty history", async () => {
    net = new FakeNetwork();
    setLazarusSocketFactory(net.factory);
    await expect(scanVersions(0, me)).rejects.toThrow("No relay answered");
  });

  it("pages back through a relay that filled a page", async () => {
    const all = Array.from({ length: 60 }, (_, i) => profile({ name: `v${i}` }, T + i));
    network([all[59]], all.slice(0, 59));
    const first = await scanVersions(0, me);
    expect(first.candidates).toHaveLength(50);
    const second = await scanOlderVersions(first);
    expect(second.candidates).toHaveLength(60);
    expect(second.olderCursors).toEqual({});
  });

  it("keeps the case of a relay's path", () => {
    expect(normalizeLazarusRelayUrl("WSS://Relay.Example/Inbox/")).toBe(
      "wss://relay.example/Inbox",
    );
    expect(normalizeLazarusRelayUrl("https://relay.example")).toBeNull();
  });
});

describe("restoring", () => {
  const publishedTo = (url: string) =>
    net.published.filter((p) => p.url === url).map((p) => p.event);

  it("publishes an exact copy, dated newest, and keeps the replaced version", async () => {
    const current = follows(3, T + DAY);
    const older = follows(300, T);
    network([current], [older]);
    const scan = await scanVersions(3, me);
    const result = await restoreVersion(scan, older, current);
    if (result.status !== "restored") throw new Error(result.status);
    // Shown as current right away, whatever relays serve in the meantime.
    expect(result.scan.current?.event.id).toBe(result.event.id);
    expect(result.scan.recommended).toBeUndefined();
    const [event] = publishedTo(MINE);
    expect(verifyEvent(event)).toBe(true);
    expect(event.tags).toEqual(older.tags);
    expect(event.created_at).toBeGreaterThan(current.created_at);
    expect(applyFollowList).toHaveBeenCalledWith(me, older.tags);
    expect(listSavedVersions(me, 3).map((e) => e.id)).toEqual([current.id]);

    // The replaced version is offered again even if relays drop it.
    network([event], []);
    const again = await scanVersions(3, me);
    const kept = again.candidates.find((c) => c.event.id === current.id);
    expect(kept?.foundOn).toEqual([THIS_DEVICE]);
  });

  it("doesn't add tags for hashtags in a restored bio", async () => {
    const current = profile({ name: "wiped" }, T + DAY);
    const older = profile({ name: "me", about: "I like #bitcoin" }, T);
    network([current], [older]);
    await restoreVersion(await scanVersions(0, me), older, current);
    expect(publishedTo(MINE)[0]).toMatchObject({ content: older.content, tags: [] });
  });

  it("signs nothing when a newer version appeared since the review", async () => {
    const reviewed = follows(3, T + DAY);
    const older = follows(300, T);
    network([reviewed], [older]);
    const scan = await scanVersions(3, me);
    const newer = follows(4, T + 2 * DAY);
    net.relays.get(MINE)!.events!.push(newer);
    const sign = vi.fn(session.sign!);
    session.sign = sign;
    const result = await restoreVersion(scan, older, reviewed);
    expect(result).toMatchObject({ status: "changed", current: { id: newer.id } });
    expect(sign).not.toHaveBeenCalled();
    expect(net.published).toEqual([]);
  });

  it("signs nothing when your relays stop answering", async () => {
    const current = follows(3, T + DAY);
    const older = follows(300, T);
    network([current], [older]);
    const scan = await scanVersions(3, me);
    net.set(MINE, { mode: "refuse" });
    expect((await restoreVersion(scan, older, current)).status).toBe("unconfirmed");
    expect(net.published).toEqual([]);
  });

  it("says so, and changes nothing here, when your relays reject it", async () => {
    const current = follows(3, T + DAY);
    const older = follows(300, T);
    network([current], [older]);
    const scan = await scanVersions(3, me);
    net.relays.get(MINE)!.publish = "reject";
    await expect(restoreVersion(scan, older, current)).rejects.toThrow("nothing changed");
    expect(applyFollowList).not.toHaveBeenCalled();
    // Relays that aren't yours never get it on their own.
    expect(publishedTo(ARCHIVE)).toEqual([]);
  });

  it("refuses after switching accounts", async () => {
    const current = follows(3, T + DAY);
    network([current], []);
    const scan = await scanVersions(3, me);
    session.pubkey = getPublicKey(generateSecretKey());
    await expect(restoreVersion(scan, current, current)).rejects.toThrow("another account");
  });

  it("uses the default relays when the account has no relay list", async () => {
    const current = profile({ name: "now" }, T + DAY);
    net = new FakeNetwork();
    net.set(DEFAULT_RELAYS[0], { events: [current, profile({ name: "old" }, T)] });
    setLazarusSocketFactory(net.factory);
    const scan = await scanVersions(0, me);
    expect(scan.writeRelays).toEqual(DEFAULT_RELAYS);
  });
});

describe("versions kept on this device", () => {
  it("keeps the last five of each kind", () => {
    for (let i = 0; i < 7; i++) saveVersion(follows(i + 1, T + i));
    saveVersion(profile({ name: "p" }, T));
    expect(listSavedVersions(me, 3).map((e) => e.created_at - T)).toEqual([6, 5, 4, 3, 2]);
    expect(listSavedVersions(me, 0)).toHaveLength(1);
  });
});
