import { describe, expect, it } from "vitest";
import type { GameState, MoveHistory } from "../../src/types/game";
import { BONUS_WORDS } from "../../src/engine/constants";
import {
  ALL_PRIZE_IDS,
  BITCOIN_WORD_GROUPS,
  NOSTR_WORD_GROUPS,
  PRIZE_FAMILIES,
  bonusWordBase,
  prizeById,
} from "../../src/prizes/catalog";
import {
  emptyLedger,
  mergeLedgers,
  tallyGame,
  type LedgerGame,
  type LedgerMove,
  type PrizeLedger,
} from "../../src/prizes/ledger";
import {
  awardPrizes,
  computeProgress,
  earnedLevels,
  gamestrPrizeIds,
  newlyEarned,
} from "../../src/prizes/rules";

const ME = "a".repeat(64);
const OPP = "b".repeat(64);
const LAUNCH = 1_000;

function move(player: string, coords: string[], extra: Partial<MoveHistory> = {}): MoveHistory {
  return { player, word: "WORD", score: 10, coords, ...extra };
}

function state(
  history: MoveHistory[],
  meta: Partial<GameState["meta"]> = {},
  turnIndex = history.length,
): GameState {
  return {
    meta: { gameId: "g", playerOne: ME, playerTwo: OPP, status: "active", ...meta },
    turn: { index: turnIndex, activePlayer: ME, timestamp: 0, lastMoveHash: "" },
    board: {},
    scoring: { p1Score: 0, p2Score: 0, history },
    tileBag: [],
  };
}

/** A finished ledger game with `n` ordinary moves. */
function game(n: number, over: Partial<LedgerGame> = {}, moveOver: Partial<LedgerMove> = {}): LedgerGame {
  const moves: Record<string, LedgerMove> = {};
  for (let i = 0; i < n; i++) {
    moves[i * 2] = { placed: 3, score: 10, corners: 0, bonusWords: [], ...moveOver };
  }
  return {
    source: "people",
    opponent: OPP,
    moves,
    passOrSwapTurns: [],
    finish: "played-out",
    outcome: "won",
    endedAt: LAUNCH + 1,
    ...over,
  };
}

function ledgerOf(games: LedgerGame[]): PrizeLedger {
  const l = emptyLedger();
  games.forEach((g, i) => (l.games[`g${i}`] = g));
  return l;
}

describe("catalog", () => {
  it("has unique IDs: 8 families of 4 plus 3 Get Good levels", () => {
    expect(ALL_PRIZE_IDS).toHaveLength(35);
    expect(new Set(ALL_PRIZE_IDS).size).toBe(35);
    expect(prizeById("genius")).toMatchObject({ family: { id: "get-good" }, level: 3 });
    expect(prizeById("rack-star-4")?.level).toBe(4);
  });

  it("groups every current bonus word: 17 Bitcoin and 12 Nostr words", () => {
    expect(Object.keys(BITCOIN_WORD_GROUPS)).toHaveLength(17);
    expect(Object.keys(NOSTR_WORD_GROUPS)).toHaveLength(12);
    for (const w of BONUS_WORDS) expect(bonusWordBase(w), w).not.toBeNull();
    expect(bonusWordBase("hodlers")).toEqual({ base: "HODL", group: "bitcoin" });
    expect(bonusWordBase("SATOSHI")).toEqual({ base: "SATOSHI", group: "bitcoin" });
    expect(bonusWordBase("ZAPPED")).toEqual({ base: "ZAP", group: "nostr" });
    expect(bonusWordBase("REPOSTING")).toEqual({ base: "REPOST", group: "nostr" });
    expect(bonusWordBase("PRIMAL")).toBeNull();
  });

  it("orders targets upward within each family", () => {
    for (const f of PRIZE_FAMILIES) {
      const t = f.levels.map((l) => l.target);
      if (f.id === "purple-pilled") continue; // IV counts plays
      expect([...t].sort((a, b) => a - b), f.id).toEqual(t);
    }
  });
});

describe("tallyGame", () => {
  it("records only my placements, keyed by turn, with corners and bonus words", () => {
    const g = tallyGame(undefined, {
      me: ME,
      source: "people",
      state: state([
        move(ME, ["7,7", "8,7"], { bonusWords: ["ZAPS", "ZAP", "SATS"] }),
        move(OPP, ["9,7"]),
        move(ME, ["0,0", "1,0", "2,0", "3,0", "4,0", "5,0", "6,0"], { score: 90 }),
        move(OPP, [], { word: "(PASS)" }),
        move(ME, [], { word: "(EXCHANGE 3)" }),
      ]),
    });
    expect(g.opponent).toBe(OPP);
    expect(g.moves).toEqual({
      0: { placed: 2, score: 10, corners: 0, bonusWords: ["SAT", "ZAP"] },
      2: { placed: 7, score: 90, corners: 1, bonusWords: [] },
    });
    expect(g.passOrSwapTurns).toEqual([4]);
    expect(g.finish).toBeUndefined();
  });

  it("uses the turn number, so a shifted history window never double counts", () => {
    const first = tallyGame(undefined, {
      me: ME,
      source: "people",
      state: state([move(ME, ["1,1"]), move(OPP, ["2,2"])]),
    });
    // Later: the window dropped turn 0 and gained turns 2 and 3.
    const later = tallyGame(first, {
      me: ME,
      source: "people",
      state: state([move(OPP, ["2,2"]), move(ME, ["3,3"], { score: 40 }), move(OPP, ["4,4"])], {}, 4),
    });
    expect(Object.keys(later.moves).sort()).toEqual(["0", "2"]);
    expect(later.moves[2].score).toBe(40);
  });

  it("records how the game ended, and a later delete doesn't undo it", () => {
    const won = tallyGame(undefined, {
      me: ME,
      source: "people",
      state: state([move(ME, ["1,1"])], { status: "completed", winner: ME }),
      endedAt: 5000,
    });
    expect(won).toMatchObject({ finish: "played-out", outcome: "won", endedAt: 5000 });
    const deleted = tallyGame(won, {
      me: ME,
      source: "people",
      state: state([move(ME, ["1,1"])], { status: "deleted" }),
      endedAt: 9000,
    });
    expect(deleted).toMatchObject({ finish: "played-out", outcome: "won", endedAt: 5000 });

    const cases: [Partial<GameState["meta"]>, string, string][] = [
      [{ status: "completed" }, "played-out", "tied"],
      [{ status: "completed", winner: OPP }, "played-out", "lost"],
      [{ status: "abandoned", winner: ME }, "opponent-resigned", "won"],
      [{ status: "abandoned", winner: OPP }, "resigned", "lost"],
      [{ status: "abandoned" }, "declared-abandoned", "none"],
    ];
    for (const [meta, finish, outcome] of cases) {
      expect(tallyGame(undefined, { me: ME, source: "people", state: state([], meta) })).toMatchObject({
        finish,
        outcome,
      });
    }
  });

  it("settles an ended game into totals and never tallies it again", () => {
    const ended = tallyGame(undefined, {
      me: ME,
      source: "people",
      state: state(
        [
          move(ME, ["0,0", "1,0"], { score: 22, bonusWords: ["ZAPPED", "SATS"] }),
          move(OPP, ["5,5"]),
          move(ME, [], { word: "(PASS)" }),
        ],
        { status: "completed", winner: ME },
      ),
      endedAt: 5000,
    });
    expect(ended.moves).toEqual({});
    expect(ended.passOrSwapTurns).toEqual([]);
    expect(ended.totals).toEqual({
      moves: 1,
      sevens: 0,
      best: 22,
      corners: 1,
      words: { SAT: 1, ZAP: 1 },
      passOrSwaps: 1,
    });
    const again = tallyGame(ended, {
      me: ME,
      source: "people",
      state: state([move(ME, ["3,3"], { score: 99 })], { status: "completed", winner: ME }, 9),
    });
    expect(again).toBe(ended);
  });
});

describe("computeProgress", () => {
  it("ignores games that ended before launch, or never ended", () => {
    const p = computeProgress(
      ledgerOf([
        game(5, { endedAt: LAUNCH - 1 }),
        game(5, { finish: undefined, outcome: undefined, endedAt: undefined }),
      ]),
      LAUNCH,
    );
    expect(p.wordsmith.value).toBe(0);
    expect(p.zapathon.value).toBe(0);
  });

  it("counts a finished game only with 5 moves, and not when I resigned", () => {
    const p = computeProgress(
      ledgerOf([game(5), game(4), game(6, { finish: "resigned", outcome: "lost" }), game(5, { finish: "opponent-resigned" })]),
      LAUNCH,
    );
    expect(p.wordsmith.value).toBe(2);
    expect(p.wordsmith.level).toBe(1);
  });

  it("needs different opponents for Challenger II and up", () => {
    const sameOpponent = Array.from({ length: 10 }, () => game(5));
    expect(computeProgress(ledgerOf(sameOpponent), LAUNCH).challenger).toMatchObject({
      value: 10,
      level: 1,
      opponents: 1,
    });
    const three = sameOpponent.map((g, i) => ({ ...g, opponent: `opp${i % 3}` }));
    expect(computeProgress(ledgerOf(three), LAUNCH).challenger.level).toBe(2);
  });

  it("keeps practice out of Challenger and Rack Star but in Wordsmith and skills", () => {
    const practice = game(5, { source: "practice", opponent: undefined, difficulty: "medium" }, { placed: 7, score: 85, corners: 1 });
    const p = computeProgress(ledgerOf([practice]), LAUNCH);
    expect(p.wordsmith.level).toBe(1);
    expect(p.challenger.level).toBe(0);
    expect(p["rack-star"].level).toBe(0);
    expect(p.zapathon.value).toBe(5);
    expect(p["big-if-true"]).toMatchObject({ value: 85, level: 4 });
    expect(p.cornered).toMatchObject({ value: 5, level: 2 });
    expect(p["get-good"].level).toBe(2);
  });

  it("counts Practice on Easy for Wordsmith and Get Good only", () => {
    const easy = game(
      5,
      { source: "practice", opponent: undefined, difficulty: "easy" },
      { placed: 7, score: 85, corners: 1, bonusWords: ["BITCOIN", "ZAP"] },
    );
    const p = computeProgress(ledgerOf([easy]), LAUNCH);
    expect(p.wordsmith.level).toBe(1);
    expect(p["get-good"].level).toBe(1);
    for (const id of ["zapathon", "big-if-true", "cornered", "orange-pilled", "purple-pilled"] as const) {
      expect(p[id].level).toBe(0);
    }
  });

  it("counts moves even in games I resigned or that went idle", () => {
    const p = computeProgress(
      ledgerOf([game(1, { finish: "resigned", outcome: "lost" }, { placed: 7 }), game(1, { finish: "declared-abandoned", outcome: "none" }, { placed: 7 })]),
      LAUNCH,
    );
    expect(p.zapathon.value).toBe(2);
  });

  it("counts different bonus words, and Nostr plays for Purple Pilled IV", () => {
    const eightNostr = ["NIP", "NOSTR", "NYM", "PUBKEY", "RELAY", "ZAP", "BLOSSOM", "SIGNER"];
    const g = game(25, {}, { bonusWords: ["ZAP"] });
    g.moves[100] = { placed: 3, score: 1, corners: 0, bonusWords: eightNostr };
    const p = computeProgress(ledgerOf([g, game(1, {}, { bonusWords: ["BITCOIN", "SAT"] })]), LAUNCH);
    expect(p["orange-pilled"]).toMatchObject({ value: 2, level: 1, words: ["BITCOIN", "SAT"] });
    expect(p["purple-pilled"].level).toBe(4);
    expect(p["purple-pilled"].value).toBe(33); // 25 ZAP plays + 8 words in one move

    // 25 plays of one word isn't level IV: III (8 different words) comes first.
    const oneWord = computeProgress(ledgerOf([game(30, {}, { bonusWords: ["ZAP"] })]), LAUNCH);
    expect(oneWord["purple-pilled"].level).toBe(1);
  });

  it("gives Rack Star only for wins played out with no passes or swaps", () => {
    const p = computeProgress(
      ledgerOf([
        game(5),
        game(5, { passOrSwapTurns: [3] }),
        game(5, { finish: "opponent-resigned" }),
        game(5, { outcome: "lost" }),
      ]),
      LAUNCH,
    );
    expect(p["rack-star"].value).toBe(1);
  });

  it("maps practice wins by difficulty to Get Good levels", () => {
    const win = (difficulty: "easy" | "medium" | "hard", over: Partial<LedgerGame> = {}) =>
      game(5, { source: "practice", opponent: undefined, difficulty, ...over });
    expect(computeProgress(ledgerOf([win("easy"), win("medium")]), LAUNCH)["get-good"].level).toBe(2);
    expect(
      computeProgress(ledgerOf([win("easy"), win("medium", { outcome: "tied" })]), LAUNCH)["get-good"].level,
    ).toBe(1);
  });
});

describe("awarding", () => {
  it("awards levels in order, once, and marks them unseen", () => {
    const l = ledgerOf(Array.from({ length: 10 }, (_, i) => game(5, { opponent: `o${i}` })));
    const first = awardPrizes(l, 2000, LAUNCH);
    expect(first.awarded).toEqual(expect.arrayContaining(["wordsmith-1", "wordsmith-2", "challenger-1", "challenger-2"]));
    expect(first.awarded).not.toContain("wordsmith-3");
    expect(first.ledger.unseen).toEqual(first.awarded);
    expect(awardPrizes(first.ledger, 3000, LAUNCH).awarded).toEqual([]);
    expect(earnedLevels(first.ledger.earned).wordsmith).toBe(2);
  });

  it("never revokes: earned stays even if progress drops", () => {
    const l = { ...emptyLedger(), earned: { "zapathon-1": 10 } };
    expect(newlyEarned(computeProgress(l, LAUNCH), l.earned)).toEqual([]);
    expect(earnedLevels(l.earned).zapathon).toBe(1);
  });

  it("sends unsent IDs to Gamestr, never Practice-only ones", () => {
    const l = { ...emptyLedger(), earned: { shuffler: 1, "wordsmith-1": 1, "zapathon-1": 1 }, sent: ["zapathon-1"] };
    expect(gamestrPrizeIds(l)).toEqual(["wordsmith-1"]);
  });
});

describe("mergeLedgers", () => {
  it("unions games, moves, earned and sent; seen anywhere is seen", () => {
    const a: PrizeLedger = {
      v: 1,
      games: { g: game(1) },
      earned: { "wordsmith-1": 50, "zapathon-1": 70 },
      sent: ["wordsmith-1"],
      unseen: ["zapathon-1"],
    };
    const bGame = game(0);
    bGame.moves[9] = { placed: 7, score: 70, corners: 0, bonusWords: [] };
    const b: PrizeLedger = {
      v: 1,
      games: { g: bGame, h: game(2) },
      earned: { "wordsmith-1": 40, "zapathon-1": 80 },
      sent: [],
      unseen: [],
    };
    const m = mergeLedgers(a, b);
    expect(Object.keys(m.games).sort()).toEqual(["g", "h"]);
    // Both ended, so the union of moves is settled into totals.
    expect(m.games.g.moves).toEqual({});
    expect(m.games.g.totals).toMatchObject({ moves: 2, sevens: 1, best: 70 });
    expect(m.earned).toEqual({ "wordsmith-1": 40, "zapathon-1": 70 });
    expect(m.sent).toEqual(["wordsmith-1"]);
    expect(m.unseen).toEqual([]);
    expect(mergeLedgers(b, a)).toEqual({ ...m, sent: m.sent });
  });

  it("keeps the fuller totals when a device already settled the game", () => {
    const settledA = { ...game(0), totals: { moves: 6, sevens: 1, best: 50, corners: 0, words: {}, passOrSwaps: 0 } };
    const a = { ...emptyLedger(), games: { g: settledA } };
    const b = { ...emptyLedger(), games: { g: game(4) } };
    expect(mergeLedgers(a, b).games.g.totals?.moves).toBe(6);
    expect(mergeLedgers(b, a).games.g.totals?.moves).toBe(6);
  });

  it("prefers a real ending over a delete", () => {
    const a = { ...emptyLedger(), games: { g: game(1, { finish: "deleted", outcome: "none" }) } };
    const b = { ...emptyLedger(), games: { g: game(1) } };
    expect(mergeLedgers(a, b).games.g.finish).toBe("played-out");
  });
});
