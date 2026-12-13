import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameState, MoveHistory } from "../../src/types/game";

const ME = "a".repeat(64);
const OPP = "b".repeat(64);

const relay: { events: { created_at: number; content: string }[] } = { events: [] };
const published: { created_at?: number; content: string; tags: string[][] }[] = [];

vi.mock("../../src/nostr/client", () => ({
  getCurrentUser: () => ({ pubkey: ME }),
  fetchOwnEvents: async () => relay.events,
  createEvent: (kind: number, content: string, tags: string[][]) => ({ kind, content, tags }),
  publishEvent: async (event: { created_at?: number; content: string; tags: string[][] }) => {
    published.push(event);
    return new Set();
  },
}));
// "Encryption" is the identity here, so the relay copy can be read back.
vi.mock("../../src/nostr/encryption", () => ({
  hasNip44Support: () => true,
  encryptMessage: async (_pk: string, text: string) => text,
  decryptMessage: async (_pk: string, text: string) => text,
}));

// A plain in-memory localStorage (tests run in Node).
const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => void memory.set(k, String(v)),
    removeItem: (k: string) => void memory.delete(k),
    clear: () => memory.clear(),
  },
});

const store = await import("../../src/prizes/prizeStore");
const { encodeLedger } = await import("../../src/prizes/ledgerCodec");
const { emptyLedger } = await import("../../src/prizes/ledger");

function move(player: string, coords: string[], extra: Partial<MoveHistory> = {}): MoveHistory {
  return { player, word: "WORD", score: 10, coords, ...extra };
}

function game(history: MoveHistory[], meta: Partial<GameState["meta"]> = {}, gameId = "g1"): GameState {
  return {
    meta: { gameId, playerOne: ME, playerTwo: OPP, status: "active", ...meta },
    turn: { index: history.length, activePlayer: ME, timestamp: 0, lastMoveHash: "" },
    board: {},
    scoring: { p1Score: 0, p2Score: 0, history },
    tileBag: [],
  };
}

/** Runs any due publish to completion (compression uses real async work). */
async function settle() {
  await vi.advanceTimersByTimeAsync(5000);
  await new Promise((r) => queueMicrotask(() => r(undefined)));
  await new Promise((r) => queueMicrotask(() => r(undefined)));
}

/** Five of my moves, with the opponent's in between. */
const fiveMoves = Array.from({ length: 10 }, (_, i) =>
  i % 2 === 0 ? move(ME, [`${i},7`]) : move(OPP, [`${i},8`]),
);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  localStorage.clear();
  relay.events = [];
  published.length = 0;
  await store.startPrizeLedger(ME);
});

afterEach(() => {
  store.stopPrizeLedger();
  vi.useRealTimers();
});

describe("prize store", () => {
  it("counts each turn once and keeps the ledger on the device", () => {
    store.recordGameState(game(fiveMoves.slice(0, 4)));
    store.recordGameState(game(fiveMoves.slice(0, 4)));
    const g = store.getPrizeLedger().games.g1;
    expect(Object.keys(g.moves)).toEqual(["0", "2"]);
    expect(localStorage.getItem(`wwz_prize_ledger_dev_${ME}`)).toContain('"g1"');
  });

  it("ignores games I'm not in", () => {
    store.recordGameState(game(fiveMoves, { playerOne: OPP, playerTwo: "c".repeat(64) }));
    expect(store.getPrizeLedger().games).toEqual({});
  });

  it("publishes when a game ends, not after every move, and awards levels", async () => {
    store.recordGameState(game(fiveMoves.slice(0, 6)));
    await settle();
    expect(published).toHaveLength(0);

    const awarded = store.recordGameState(game(fiveMoves, { status: "completed", winner: ME }), {
      createdAt: 1_900_000_000,
    });
    expect(awarded).toEqual(expect.arrayContaining(["wordsmith-1", "challenger-1", "rack-star-1"]));
    expect(store.getPrizeLedger().unseen).toEqual(expect.arrayContaining(awarded));

    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(published).toHaveLength(1));
    expect(published[0].tags).toEqual([
      ["d", "wordswithzaps/prizes-dev"],
      ["encryption", "nip44"],
    ]);
  });

  it("merges the relay copy at start, and publishes only if the relay was behind", async () => {
    store.stopPrizeLedger();
    const remote = emptyLedger();
    remote.earned = { "zapathon-1": 1_800_000_000 };
    relay.events = [{ created_at: 1_800_000_000, content: await encodeLedger(remote) }];
    await store.startPrizeLedger(ME);
    expect(store.getPrizeLedger().earned).toEqual({ "zapathon-1": 1_800_000_000 });
    await settle();
    expect(published).toHaveLength(0);
  });

  it("leaves an unreadable relay copy alone", async () => {
    store.stopPrizeLedger();
    localStorage.setItem(`wwz_prize_ledger_dev_${ME}`, JSON.stringify({ ...emptyLedger(), earned: { "wordsmith-1": 5 } }));
    relay.events = [{ created_at: 1_800_000_000, content: '{"v":2,"games":{}}' }];
    await store.startPrizeLedger(ME);
    await settle();
    expect(published).toHaveLength(0);
    expect(store.getPrizeLedger().earned).toEqual({ "wordsmith-1": 5 });
  });
});
