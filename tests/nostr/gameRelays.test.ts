import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { DummyNostrRelay } from "../helpers/dummyRelay";
import type { GameState } from "../../src/types/game";

const { defaults } = vi.hoisted(() => ({ defaults: [] as string[] }));
vi.mock("../../src/types/nostr", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/types/nostr")>()),
  DEFAULT_RELAYS: defaults,
  METADATA_RELAYS: ["wss://purplepag.es"],
}));

import {
  clearRelayCache,
  connectWithPrivateKey,
  disconnect,
  ensureNDK,
  initializeNDK,
} from "../../src/nostr/client";
import { getGameRelays, isRefusal, pickGameRelays } from "../../src/nostr/gameRelays";
import { NostrSync } from "../../src/nostr/NostrSync";
import { RELAY_LIST_KIND } from "../../src/types/nostr";

const list = (...urls: string[]) => ({ read: urls, write: urls, all: urls });
const D = ["wss://d1.example", "wss://d2.example", "wss://d3.example", "wss://d4.example", "wss://d5.example"];
const hex = (key: Uint8Array) => Array.from(key, (b) => b.toString(16).padStart(2, "0")).join("");

describe("picking a game's relays", () => {
  beforeEach(() => void defaults.splice(0, defaults.length, ...D));

  it("keeps long lists to nine: three defaults and three per player", () => {
    const many = (who: string) => list(...Array.from({ length: 23 }, (_, i) => `wss://${who}${i}.example`));
    const picked = pickGameRelays([many("a"), many("b")]);
    expect(picked).toHaveLength(9);
    expect(picked.slice(0, 3)).toEqual(D.slice(0, 3));
    expect(picked.filter((u) => u.startsWith("wss://a"))).toHaveLength(3);
  });

  it("picks the same relays whichever player works it out", () => {
    const a = list("wss://a1.example", "wss://shared.example", "wss://a2.example", "wss://a3.example");
    const b = list("wss://b1.example", "wss://b2.example", "wss://b3.example", "wss://shared.example");
    const picked = pickGameRelays([a, b]);
    expect([...picked].sort()).toEqual([...pickGameRelays([b, a])].sort());
    expect(picked).toContain("wss://shared.example");
  });

  it("skips profile, search and refusing relays, and uses the next one", () => {
    const a = list("wss://purplepag.es/", "wss://aggr.nostr.land", "wss://paid.example", "wss://ok1.example", "wss://ok2.example", "wss://ok3.example");
    expect(pickGameRelays([a], new Set(["wss://paid.example"])).slice(3)).toEqual([
      "wss://ok1.example", "wss://ok2.example", "wss://ok3.example",
    ]);
  });

  it("uses all the defaults when nobody has a relay list", () => {
    expect(pickGameRelays([list(), list()])).toEqual(D);
  });

  it("tells a refusal from a passing problem", () => {
    for (const reason of ["blocked: not on white-list", "restricted: members only", "pow: 28 bits needed", "payment required"]) {
      expect(isRefusal(reason)).toBe(true);
    }
    for (const reason of ["Timeout: 5000ms", "rate-limited: slow down", "error: database", "auth-required: sign in"]) {
      expect(isRefusal(reason)).toBe(false);
    }
  });
});

describe("playing on the short list, over real sockets", () => {
  const relays = Array.from({ length: 7 }, () => new DummyNostrRelay());
  const [d1, d2, d3, d4, mine, theirs, outside] = relays;
  const meKey = generateSecretKey();
  const oppKey = generateSecretKey();
  const me = getPublicKey(meKey);
  const opp = getPublicKey(oppKey);
  const stateAt = (gameId: string, index: number) =>
    ({
      meta: { gameId, playerOne: me, playerTwo: opp, status: "active" },
      turn: { index, activePlayer: me, timestamp: 0, lastMoveHash: "" },
      board: {}, tileBag: [], scoring: { p1Score: 0, p2Score: 0, history: [] },
    }) as unknown as GameState;
  const relayList = (key: Uint8Array, urls: string[]) =>
    finalizeEvent(
      { kind: RELAY_LIST_KIND, created_at: 1_700_000_000, tags: urls.map((u) => ["r", u]), content: "" },
      key,
    );
  const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

  beforeAll(async () => {
    await Promise.all(relays.map((r) => r.start()));
    defaults.splice(0, defaults.length, d1.url, d2.url, d3.url, d4.url);
    await initializeNDK({ relays: [...defaults, outside.url], autoConnect: true });
    await ensureNDK();
  }, 15000);
  afterAll(async () => {
    disconnect();
    await Promise.all(relays.map((r) => r.close()));
  });
  beforeEach(async () => {
    for (const r of relays) {
      r.clear();
      r.refuseWith = null;
    }
    d1.events.push(relayList(meKey, [mine.url]), relayList(oppKey, [theirs.url]));
    clearRelayCache();
    await connectWithPrivateKey(hex(meKey));
  });

  it("sends a move only to the game's relays, and reads it back from there", async () => {
    const sync = new NostrSync("g1", opp);
    const id = await sync.publishGameState(stateAt("g1", 1));
    await settle();
    for (const r of [d1, d2, d3, mine, theirs]) expect(r.events.map((e) => e.id)).toContain(id);
    for (const r of [d4, outside]) expect(r.receivedEvents).toBe(0);

    outside.receivedRequests = [];
    expect((await sync.fetchLatestGameState())?.event.id).toBe(id);
    expect(outside.receivedRequests).toHaveLength(0);
  }, 20000);

  it("finds a game that is only on a relay outside the list", async () => {
    const sync = new NostrSync("g2", opp);
    const id = await sync.publishGameState(stateAt("g2", 3));
    await sync.savePlayerRack({ rack: ["A", "B"] });
    await settle();
    outside.events.push(...d2.events);
    for (const r of [d1, d2, d3, d4, mine, theirs]) r.events = r.events.filter((e) => e.kind === RELAY_LIST_KIND);

    const again = new NostrSync("g2", opp);
    expect((await again.fetchLatestGameState())?.event.id).toBe(id);
    expect((await again.fetchPlayerRack())?.rack).toEqual(["A", "B"]);
  }, 30000);

  it("goes wide when none of the game's relays take the move", async () => {
    for (const r of [d1, d2, d3, mine, theirs]) r.refuseWith = "error: read-only for now";
    const id = await new NostrSync("g3", opp).publishGameState(stateAt("g3", 1));
    expect(id).toBeTruthy();
    await settle();
    expect(outside.events.map((e) => e.id)).toContain(id);
  }, 20000);

  it("makes more copies when only one relay takes the move", async () => {
    for (const r of [d1, d2, d3, theirs]) r.refuseWith = "error: read-only for now";
    const id = await new NostrSync("g4", opp).publishGameState(stateAt("g4", 1));
    await settle(800);
    expect(mine.events.map((e) => e.id)).toContain(id);
    expect(outside.events.map((e) => e.id)).toContain(id);
  }, 20000);

  it("never replaces a rack with an older copy", async () => {
    const sync = new NostrSync("g5", opp);
    await sync.savePlayerRack({ rack: ["O", "L", "D"] });
    await settle(1100);
    const old = d1.events.filter((e) => e.kind !== RELAY_LIST_KIND);
    await sync.savePlayerRack({ rack: ["N", "E", "W"] });
    await settle();
    for (const r of relays) r.events = r.events.filter((e) => e.kind === RELAY_LIST_KIND);
    outside.events.push(...old);
    expect(await sync.fetchPlayerRack({ wide: true })).toBeNull();
  }, 20000);

  it("stops picking a relay that refuses the player's moves", async () => {
    theirs.refuseWith = "restricted: members only";
    expect(await getGameRelays([me, opp])).toContain(theirs.url);
    await new NostrSync("g6", opp).publishGameState(stateAt("g6", 1));
    await settle();
    expect(await getGameRelays([me, opp])).not.toContain(theirs.url);
  }, 20000);
});
