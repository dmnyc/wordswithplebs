/**
 * Prize tile rules: progress for each family from the ledger, the level
 * reached (strictly in order), and which levels are newly earned.
 */

import {
  BITCOIN_WORD_GROUPS,
  CHALLENGER_MIN_OPPONENTS,
  MIN_MOVES_FOR_FINISHED_GAME,
  NOSTR_WORD_GROUPS,
  PRIZE_FAMILIES,
  type PrizeFamilyId,
} from "./catalog";
import { gameTotals, type LedgerGame, type PrizeLedger } from "./ledger";

/**
 * Games that ended before this (Unix seconds) don't count. It's 0: games
 * played before prize tiles existed count too, as far back as the app can
 * still load them.
 */
export const PRIZE_TILES_LAUNCH_AT = 0;

export interface FamilyProgress {
  family: PrizeFamilyId;
  /** The family's progress value, compared with each level's target. */
  value: number;
  /** Levels reached, 0–4, counting up from 1 with none skipped. */
  level: number;
  /** Challenger: different opponents among counted games. */
  opponents?: number;
  /** Orange and Purple Pilled: base words found so far. */
  words?: string[];
}

/** Games whose moves count: ended after launch, not deleted while active. */
function countsMoves(g: LedgerGame, launchAt: number): boolean {
  return !!g.finish && g.finish !== "deleted" && (g.endedAt ?? -Infinity) >= launchAt;
}

/** A "finished" game for Wordsmith and Challenger. */
function isFinished(g: LedgerGame, launchAt: number): boolean {
  return (
    countsMoves(g, launchAt) &&
    (g.finish === "played-out" || g.finish === "opponent-resigned") &&
    gameTotals(g).moves >= MIN_MOVES_FOR_FINISHED_GAME
  );
}

/** Progress for every family, from the ledger. */
export function computeProgress(
  ledger: PrizeLedger,
  launchAt: number = PRIZE_TILES_LAUNCH_AT,
): Record<PrizeFamilyId, FamilyProgress> {
  const games = Object.values(ledger.games);
  const counted = games.filter((g) => countsMoves(g, launchAt));
  // The skill tiles (words, corners, Zapathons, best move) skip Practice on
  // Easy, where the computer leaves the board open for them.
  const totals = counted
    .filter((g) => !(g.source === "practice" && g.difficulty === "easy"))
    .map(gameTotals);

  const finished = games.filter((g) => isFinished(g, launchAt));
  const peopleFinished = finished.filter((g) => g.source === "people");
  const opponents = new Set(peopleFinished.map((g) => g.opponent).filter(Boolean));

  const btc = new Set<string>();
  const nostr = new Set<string>();
  let nostrPlays = 0;
  for (const t of totals) {
    for (const [w, plays] of Object.entries(t.words)) {
      if (w in BITCOIN_WORD_GROUPS) btc.add(w);
      if (w in NOSTR_WORD_GROUPS) {
        nostr.add(w);
        nostrPlays += plays;
      }
    }
  }

  // Practice wins: played to the end with more points than the computer.
  const practiceWins = new Set(
    counted
      .filter((g) => g.source === "practice" && g.finish === "played-out" && g.outcome === "won")
      .map((g) => g.difficulty),
  );

  const rackStarWins = counted.filter(
    (g) =>
      g.source === "people" &&
      g.finish === "played-out" &&
      g.outcome === "won" &&
      gameTotals(g).passOrSwaps === 0,
  ).length;

  const values: Record<PrizeFamilyId, number> = {
    wordsmith: finished.length,
    challenger: peopleFinished.length,
    zapathon: totals.reduce((sum, t) => sum + t.sevens, 0),
    "big-if-true": totals.reduce((best, t) => Math.max(best, t.best), 0),
    cornered: totals.reduce((sum, t) => sum + t.corners, 0),
    "orange-pilled": btc.size,
    "purple-pilled": nostr.size,
    // 1 = beat Easy, 2 = beat Medium, 3 = beat Hard.
    "get-good": practiceWins.has("hard") ? 3 : practiceWins.has("medium") ? 2 : practiceWins.has("easy") ? 1 : 0,
    "rack-star": rackStarWins,
  };

  const out = {} as Record<PrizeFamilyId, FamilyProgress>;
  for (const family of PRIZE_FAMILIES) {
    const value = values[family.id];
    let level = 0;
    for (const [i, lvl] of family.levels.entries()) {
      let met = value >= lvl.target;
      if (family.id === "challenger") met &&= opponents.size >= CHALLENGER_MIN_OPPONENTS[i];
      // Purple Pilled level 4 counts plays, once level 3 (8 different Nostr words) is met.
      if (family.id === "purple-pilled" && i === 3) met = nostrPlays >= lvl.target;
      if (!met) break;
      level = i + 1;
    }
    out[family.id] = {
      family: family.id,
      value: family.id === "purple-pilled" && level >= 3 ? nostrPlays : value,
      level,
      ...(family.id === "challenger" ? { opponents: opponents.size } : {}),
      ...(family.id === "orange-pilled" ? { words: [...btc].sort() } : {}),
      ...(family.id === "purple-pilled" ? { words: [...nostr].sort() } : {}),
    };
  }
  return out;
}

/**
 * Levels the progress has reached that aren't in `earned` yet, in catalog
 * order. Earned levels are never taken back, so this only ever adds.
 */
export function newlyEarned(
  progress: Record<PrizeFamilyId, FamilyProgress>,
  earned: Record<string, number>,
): string[] {
  const ids: string[] = [];
  for (const family of PRIZE_FAMILIES) {
    const reached = progress[family.id].level;
    for (const lvl of family.levels.slice(0, reached)) {
      if (!(lvl.id in earned)) ids.push(lvl.id);
    }
  }
  return ids;
}

/**
 * Record newly reached levels as earned (at `at`, Unix seconds) and unseen.
 * Returns the updated ledger and the new IDs.
 */
export function awardPrizes(
  ledger: PrizeLedger,
  at: number,
  launchAt: number = PRIZE_TILES_LAUNCH_AT,
): { ledger: PrizeLedger; awarded: string[] } {
  const awarded = newlyEarned(computeProgress(ledger, launchAt), ledger.earned);
  if (awarded.length === 0) return { ledger, awarded };
  const earned = { ...ledger.earned };
  for (const id of awarded) earned[id] = at;
  return {
    ledger: { ...ledger, earned, unseen: [...ledger.unseen, ...awarded] },
    awarded,
  };
}

/** The highest earned level per family (0 = none), from `earned`. */
export function earnedLevels(earned: Record<string, number>): Record<PrizeFamilyId, number> {
  const out = {} as Record<PrizeFamilyId, number>;
  for (const family of PRIZE_FAMILIES) {
    let level = 0;
    for (const [i, lvl] of family.levels.entries()) {
      if (!(lvl.id in earned)) break;
      level = i + 1;
    }
    out[family.id] = level;
  }
  return out;
}

/**
 * Prize IDs to attach to a Gamestr score: everything earned and not sent
 * yet, except Practice-only prize tiles, which never go to Gamestr.
 */
export function gamestrPrizeIds(ledger: PrizeLedger): string[] {
  const practiceOnly = new Set(
    PRIZE_FAMILIES.filter((f) => f.practiceOnly).flatMap((f) => f.levels.map((l) => l.id)),
  );
  return Object.keys(ledger.earned).filter((id) => !practiceOnly.has(id) && !ledger.sent.includes(id));
}
