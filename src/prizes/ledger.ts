/**
 * The prize tile ledger: a per-game tally of the player's own moves and how
 * each game ended, kept as games are played.
 *
 * Game state only keeps the most recent history entries, and game lists are
 * capped, so prize tiles can't be rebuilt from old games later. Each move is
 * keyed by its turn number, so seeing the same game again never counts a
 * move twice. Ledgers from different devices merge as a union, so nothing
 * that was counted (or earned) is ever taken away.
 */

import type { GameState } from "../types/game";
import { CORNER_SQUARES, bonusWordBase } from "./catalog";

export type GameSource = "people" | "practice";
export type PracticeDifficulty = "easy" | "medium" | "hard";

/**
 * How a game ended, from the player's side:
 * - `played-out`: played to the end (win, loss or tie)
 * - `opponent-resigned`: the opponent resigned (a win)
 * - `resigned`: the player resigned (a loss)
 * - `declared-abandoned`: declared abandoned after going idle (nobody wins)
 * - `deleted`: deleted while still active (counts for nothing)
 */
export type GameFinish =
  | "played-out"
  | "opponent-resigned"
  | "resigned"
  | "declared-abandoned"
  | "deleted";

export type GameOutcome = "won" | "lost" | "tied" | "none";

/** One of the player's own tile placements. Passes and swaps aren't moves. */
export interface LedgerMove {
  /** Tiles placed (7 = Zapathon). */
  placed: number;
  /** The move's recorded score, with every bonus. */
  score: number;
  /** Corner zap squares covered by tiles placed this move. */
  corners: number;
  /** Base words (see BITCOIN/NOSTR_WORD_GROUPS) formed this move, once each. */
  bonusWords: string[];
}

/**
 * What the rules need from a game's moves. Once a game ends its moves are
 * folded into these totals, so the ledger stays small enough to encrypt
 * (NIP-44 holds about 64 KB) however many games are played.
 */
export interface GameTotals {
  /** The player's placements. */
  moves: number;
  /** Placements using all 7 tiles. */
  sevens: number;
  /** The best single placement score. */
  best: number;
  /** Corner zap squares covered. */
  corners: number;
  /** Plays of each base bonus word. */
  words: Record<string, number>;
  /** Turns the player passed or swapped. */
  passOrSwaps: number;
}

export interface LedgerGame {
  source: GameSource;
  /** The opponent's pubkey (games against people). */
  opponent?: string;
  /** Practice difficulty. */
  difficulty?: PracticeDifficulty;
  /** The player's placements, keyed by turn number. */
  moves: Record<string, LedgerMove>;
  /** Turn numbers where the player passed or swapped. */
  passOrSwapTurns: number[];
  finish?: GameFinish;
  outcome?: GameOutcome;
  /** Unix seconds when the game ended (the ending event's created_at). */
  endedAt?: number;
  /**
   * Set once the game has ended. `moves` and `passOrSwapTurns` are then
   * empty, and the game is never tallied again.
   */
  totals?: GameTotals;
}

export interface PrizeLedger {
  v: 1;
  games: Record<string, LedgerGame>;
  /** Prize IDs earned, with the Unix seconds they were earned. Never revoked. */
  earned: Record<string, number>;
  /** Prize IDs already sent to Gamestr in a score event. */
  sent: string[];
  /** Prize IDs earned but not shown to the player yet. */
  unseen: string[];
}

export function emptyLedger(): PrizeLedger {
  return { v: 1, games: {}, earned: {}, sent: [], unseen: [] };
}

function finishOf(
  state: GameState,
  me: string,
): { finish: GameFinish; outcome: GameOutcome } | null {
  const { status, winner } = state.meta;
  const won = !!winner && winner.toLowerCase() === me;
  switch (status) {
    case "active":
      return null;
    case "completed":
      return { finish: "played-out", outcome: !winner ? "tied" : won ? "won" : "lost" };
    case "abandoned":
      if (!winner) return { finish: "declared-abandoned", outcome: "none" };
      return won
        ? { finish: "opponent-resigned", outcome: "won" }
        : { finish: "resigned", outcome: "lost" };
    case "deleted":
      return { finish: "deleted", outcome: "none" };
  }
}

/**
 * Tally a game into its ledger entry: adds the player's moves still in the
 * history window (each turn once) and records how the game ended the first
 * time it's seen ended. Returns a new entry; `prev` isn't changed.
 */
export function tallyGame(
  prev: LedgerGame | undefined,
  input: {
    state: GameState;
    me: string;
    source: GameSource;
    difficulty?: PracticeDifficulty;
    /** When the event that ended the game was created (Unix seconds). */
    endedAt?: number;
  },
): LedgerGame {
  // An ended game is settled: seeing it again adds nothing.
  if (prev?.totals) return prev;
  const me = input.me.toLowerCase();
  const { state } = input;
  const history = state.scoring.history;
  // Each history entry is one turn; the window holds the latest ones.
  const firstTurn = state.turn.index - history.length;

  const moves: Record<string, LedgerMove> = { ...(prev?.moves ?? {}) };
  const passOrSwap = new Set(prev?.passOrSwapTurns ?? []);

  history.forEach((entry, i) => {
    if (entry.player.toLowerCase() !== me) return;
    const turn = firstTurn + i;
    if (turn < 0) return;
    if (entry.word.startsWith("(")) {
      // "(PASS)" or "(EXCHANGE n)"
      passOrSwap.add(turn);
      return;
    }
    if (entry.coords.length === 0 || moves[turn]) return;
    const bases = new Set<string>();
    for (const w of entry.bonusWords ?? []) {
      const b = bonusWordBase(w);
      if (b) bases.add(b.base);
    }
    moves[turn] = {
      placed: entry.coords.length,
      score: entry.score,
      corners: entry.coords.filter((c) => CORNER_SQUARES.has(c)).length,
      bonusWords: [...bases].sort(),
    };
  });

  const opponent =
    input.source === "people"
      ? [state.meta.playerOne, state.meta.playerTwo]
          .map((p) => p?.toLowerCase())
          .find((p) => p && p !== me)
      : undefined;

  const next: LedgerGame = {
    source: prev?.source ?? input.source,
    ...(opponent || prev?.opponent ? { opponent: prev?.opponent ?? opponent } : {}),
    ...(input.difficulty || prev?.difficulty
      ? { difficulty: prev?.difficulty ?? input.difficulty }
      : {}),
    moves,
    passOrSwapTurns: [...passOrSwap].sort((a, b) => a - b),
  };

  // The first ending seen sticks: deleting a finished game later doesn't undo it.
  const ended = finishOf(state, me);
  if (prev?.finish && prev.finish !== "deleted") {
    next.finish = prev.finish;
    next.outcome = prev.outcome;
    next.endedAt = prev.endedAt;
  } else if (ended) {
    next.finish = ended.finish;
    next.outcome = ended.outcome;
    const at = prev?.endedAt ?? input.endedAt;
    if (at !== undefined) next.endedAt = at;
  }
  return next.finish ? settle(next) : next;
}

/** A game's totals: stored once it has ended, worked out from moves before. */
export function gameTotals(g: LedgerGame): GameTotals {
  if (g.totals) return g.totals;
  const moves = Object.values(g.moves);
  const words: Record<string, number> = {};
  for (const m of moves) for (const w of m.bonusWords) words[w] = (words[w] ?? 0) + 1;
  return {
    moves: moves.length,
    sevens: moves.filter((m) => m.placed === 7).length,
    best: moves.reduce((best, m) => Math.max(best, m.score), 0),
    corners: moves.reduce((sum, m) => sum + m.corners, 0),
    words,
    passOrSwaps: g.passOrSwapTurns.length,
  };
}

/** Folds an ended game's moves into its totals. */
function settle(g: LedgerGame, totals: GameTotals = gameTotals(g)): LedgerGame {
  return { ...g, moves: {}, passOrSwapTurns: [], totals };
}

const FINISH_RANK: Record<GameFinish, number> = {
  "played-out": 4,
  "opponent-resigned": 3,
  resigned: 3,
  "declared-abandoned": 2,
  deleted: 1,
};

function mergeGame(a: LedgerGame, b: LedgerGame): LedgerGame {
  const moves = { ...b.moves, ...a.moves };
  const out: LedgerGame = {
    source: a.source,
    ...(a.opponent || b.opponent ? { opponent: a.opponent ?? b.opponent } : {}),
    ...(a.difficulty || b.difficulty ? { difficulty: a.difficulty ?? b.difficulty } : {}),
    moves,
    passOrSwapTurns: [...new Set([...a.passOrSwapTurns, ...b.passOrSwapTurns])].sort(
      (x, y) => x - y,
    ),
  };
  // Prefer a real ending over "deleted", then the earlier one.
  const pick =
    !a.finish
      ? b
      : !b.finish
        ? a
        : FINISH_RANK[a.finish] !== FINISH_RANK[b.finish]
          ? FINISH_RANK[a.finish] > FINISH_RANK[b.finish]
            ? a
            : b
          : (a.endedAt ?? Infinity) <= (b.endedAt ?? Infinity)
            ? a
            : b;
  if (pick.finish) {
    out.finish = pick.finish;
    out.outcome = pick.outcome;
    if (pick.endedAt !== undefined) out.endedAt = pick.endedAt;
  }
  if (a.totals || b.totals) {
    // Settled moves can't be unioned turn by turn: keep the fuller count.
    const ta = gameTotals(a);
    const tb = gameTotals(b);
    return settle(out, ta.moves >= tb.moves ? ta : tb);
  }
  return out.finish ? settle(out) : out;
}

/** Union of two ledgers (from different devices). Order doesn't matter. */
export function mergeLedgers(a: PrizeLedger, b: PrizeLedger): PrizeLedger {
  const games: Record<string, LedgerGame> = { ...a.games };
  for (const [id, g] of Object.entries(b.games)) {
    games[id] = games[id] ? mergeGame(games[id], g) : g;
  }
  const earned: Record<string, number> = { ...a.earned };
  for (const [id, at] of Object.entries(b.earned)) {
    earned[id] = earned[id] === undefined ? at : Math.min(earned[id], at);
  }
  const sent = [...new Set([...a.sent, ...b.sent])];
  // Seen on either device means seen.
  const seenSomewhere = (id: string) =>
    (id in a.earned && !a.unseen.includes(id)) || (id in b.earned && !b.unseen.includes(id));
  const unseen = [...new Set([...a.unseen, ...b.unseen])].filter((id) => !seenSomewhere(id));
  return { v: 1, games, earned, sent, unseen };
}
