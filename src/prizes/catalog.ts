/**
 * The prize tile catalog: every family, its levels, what earns each level,
 * and the IDs sent to Gamestr. Called "prize tiles", never "badges".
 *
 * Levels unlock strictly in order. Colors and materials are in
 * docs/STYLE_GUIDE.md ("Prize tiles (2.0)").
 */

import type { PrizeSymbolKey } from "./symbols";

export type PrizeFamilyId =
  | "wordsmith"
  | "challenger"
  | "zapathon"
  | "big-if-true"
  | "cornered"
  | "orange-pilled"
  | "purple-pilled"
  | "get-good"
  | "rack-star";

export interface PrizeLevel {
  /** Gamestr achievement ID, e.g. "wordsmith-1" or "genius". */
  id: string;
  /** The level's full name: "Wordsmith Level 2", "Shuffler". */
  name: string;
  /** What earns it, one short sentence. */
  goal: string;
  /** The family's progress value needed (see `progressValue` in rules.ts). */
  target: number;
  /** Get Good draws a different symbol per level. */
  symbol?: PrizeSymbolKey;
}

export interface PrizeFamily {
  id: PrizeFamilyId;
  name: string;
  /** One line about the family, for the prize tiles page. */
  blurb: string;
  symbol: PrizeSymbolKey;
  /** Family color, light and accent (STYLE_GUIDE "2.0 family colors"). */
  color: { c: string; a: string; b: string };
  levels: PrizeLevel[];
  /** Earned only from Practice; never sent to Gamestr. */
  practiceOnly?: boolean;
}

function tiered(
  family: string,
  name: string,
  goals: [number, string][],
): PrizeLevel[] {
  return goals.map(([target, goal], i) => ({
    id: `${family}-${i + 1}`,
    name: `${name} Level ${i + 1}`,
    goal,
    target,
  }));
}

// Word groups, frozen here on purpose: adding words to BONUS_WORDS later
// must not move the top levels. Forms of a word count as that word (plurals,
// and HODLER for HODL). SATOSHI is its own word, separate from SAT.
export const BITCOIN_WORD_GROUPS: Record<string, string[]> = {
  BIP: ["BIP", "BIPS"],
  BITCOIN: ["BITCOIN", "BITCOINS"],
  BOLT: ["BOLT", "BOLTS"],
  FOMO: ["FOMO"],
  HALVING: ["HALVING", "HALVINGS"],
  HASH: ["HASH"],
  HODL: ["HODL", "HODLER", "HODLERS"],
  LIGHTNING: ["LIGHTNING"],
  MAXI: ["MAXI", "MAXIS"],
  MEME: ["MEME", "MEMES"],
  MEMPOOL: ["MEMPOOL", "MEMPOOLS"],
  NODE: ["NODE", "NODES"],
  NONCE: ["NONCE", "NONCES"],
  PLEB: ["PLEB", "PLEBS"],
  SAT: ["SAT", "SATS"],
  SATOSHI: ["SATOSHI"],
  YOLO: ["YOLO"],
};

export const NOSTR_WORD_GROUPS: Record<string, string[]> = {
  BLOSSOM: ["BLOSSOM", "BLOSSOMS"],
  BUNKER: ["BUNKER", "BUNKERS"],
  NIP: ["NIP", "NIPS"],
  NOSTR: ["NOSTR"],
  NOSTRICH: ["NOSTRICH", "NOSTRICHES"],
  NYM: ["NYM", "NYMS"],
  OUTBOX: ["OUTBOX", "OUTBOXES"],
  PUBKEY: ["PUBKEY", "PUBKEYS"],
  RELAY: ["RELAY", "RELAYED", "RELAYING", "RELAYS"],
  REPOST: ["REPOST", "REPOSTED", "REPOSTING", "REPOSTS"],
  SIGNER: ["SIGNER", "SIGNERS"],
  ZAP: ["ZAP", "ZAPPED", "ZAPPER", "ZAPPERS", "ZAPPING", "ZAPS"],
};

const BITCOIN_WORD_COUNT = Object.keys(BITCOIN_WORD_GROUPS).length;

/**
 * Challenger levels 2–4 also need this many different opponents, so one second
 * account can't farm it. Index = level - 1.
 */
export const CHALLENGER_MIN_OPPONENTS = [1, 3, 5, 10];

/** A finished game counts toward Wordsmith and Challenger only with this many moves. */
export const MIN_MOVES_FOR_FINISHED_GAME = 5;

/** The corner Zap squares. The center doesn't count for Cornered. */
export const CORNER_SQUARES = new Set(["0,0", "14,0", "0,14", "14,14"]);

export const PRIZE_FAMILIES: PrizeFamily[] = [
  {
    id: "wordsmith",
    name: "Wordsmith",
    blurb: "Finish games.",
    symbol: "quill",
    color: { c: "#3b82f6", a: "#79b4ff", b: "#8a6cff" },
    levels: tiered("wordsmith", "Wordsmith", [
      [1, "Finish 1 game."],
      [10, "Finish 10 games."],
      [25, "Finish 25 games."],
      [100, "Finish 100 games."],
    ]),
  },
  {
    id: "challenger",
    name: "Challenger",
    blurb: "Finish games against people.",
    symbol: "glove",
    color: { c: "#e5486b", a: "#ff7aa0", b: "#ffad6b" },
    levels: tiered("challenger", "Challenger", [
      [1, "Finish 1 game against a person."],
      [10, "Finish 10 games against 3 or more people."],
      [25, "Finish 25 games against 5 or more people."],
      [50, "Finish 50 games against 10 or more people."],
    ]),
  },
  {
    id: "zapathon",
    name: "Zapathon",
    blurb: "Play all 7 tiles in one move.",
    symbol: "bolt",
    color: { c: "#f2b500", a: "#ffe27a", b: "#ffb347" },
    levels: tiered("zapathon", "Zapathon", [
      [1, "Play 1 Zapathon."],
      [5, "Play 5 Zapathons."],
      [15, "Play 15 Zapathons."],
      [42, "Play 42 Zapathons."],
    ]),
  },
  {
    id: "big-if-true",
    name: "Big if True",
    blurb: "Score big in one move.",
    symbol: "star",
    color: { c: "#14b88a", a: "#5ff2c8", b: "#3aa8ff" },
    levels: tiered("big-if-true", "Big if True", [
      // Set from real games: a typical move scores about 23, 40+ is about
      // 1 move in 7, and 80+ is a big all-7-tiles move.
      [40, "Score 40 or more in one move."],
      [50, "Score 50 or more in one move."],
      [65, "Score 65 or more in one move."],
      [80, "Score 80 or more in one move."],
    ]),
  },
  {
    id: "cornered",
    name: "Cornered",
    blurb: "Cover the corner zap squares.",
    symbol: "corners",
    color: { c: "#f5e663", a: "#fff6a8", b: "#d8f27a" },
    levels: tiered("cornered", "Cornered", [
      [1, "Cover a corner zap square."],
      [5, "Cover 5 corner zap squares."],
      [15, "Cover 15 corner zap squares."],
      [30, "Cover 30 corner zap squares."],
    ]),
  },
  {
    id: "orange-pilled",
    name: "Orange Pilled",
    blurb: "Find Bitcoin bonus words.",
    symbol: "btc",
    color: { c: "#f7931a", a: "#ffb347", b: "#ff6a00" },
    levels: tiered("orange-pilled", "Orange Pilled", [
      [1, "Find a Bitcoin word."],
      [5, "Find 5 different Bitcoin words."],
      [10, "Find 10 different Bitcoin words."],
      [BITCOIN_WORD_COUNT, `Find all ${BITCOIN_WORD_COUNT} Bitcoin words.`],
    ]),
  },
  {
    id: "purple-pilled",
    name: "Purple Pilled",
    blurb: "Find Nostr bonus words.",
    symbol: "ostrich",
    color: { c: "#8a5cf6", a: "#c39bff", b: "#5b7cff" },
    levels: tiered("purple-pilled", "Purple Pilled", [
      [1, "Find a Nostr word."],
      [3, "Find 3 different Nostr words."],
      [8, "Find 8 different Nostr words."],
      // Level 4 counts plays, not different words (see rules.ts).
      [25, "Play Nostr words 25 times."],
    ]),
  },
  {
    id: "get-good",
    name: "Get Good",
    blurb: "Beat the computer in Practice.",
    symbol: "sneaker",
    color: { c: "#22b8cf", a: "#7ee8f5", b: "#5b7cff" },
    practiceOnly: true,
    levels: [
      { id: "shuffler", name: "Shuffler", goal: "Beat the computer on Easy.", target: 1, symbol: "sneaker" },
      { id: "word-nerd", name: "Word Nerd", goal: "Beat the computer on Medium.", target: 2, symbol: "glasses" },
      { id: "genius", name: "Genius", goal: "Beat the computer on Hard.", target: 3, symbol: "brain" },
    ],
  },
  {
    id: "rack-star",
    name: "Rack Star",
    blurb: "Win against people without passing or swapping.",
    symbol: "metal",
    color: { c: "#84cc16", a: "#c6f56b", b: "#3ad6a0" },
    levels: tiered("rack-star", "Rack Star", [
      [1, "Win a game without passing or swapping."],
      [5, "Win 5 games without passing or swapping."],
      [10, "Win 10 games without passing or swapping."],
      [25, "Win 25 games without passing or swapping."],
    ]),
  },
];

export const PRIZE_FAMILY_BY_ID = Object.fromEntries(
  PRIZE_FAMILIES.map((f) => [f.id, f]),
) as Record<PrizeFamilyId, PrizeFamily>;

/** Every level ID, in catalog order. */
export const ALL_PRIZE_IDS = PRIZE_FAMILIES.flatMap((f) => f.levels.map((l) => l.id));

/** Family and 1-based level for a prize ID. */
export function prizeById(id: string): { family: PrizeFamily; level: number } | null {
  for (const family of PRIZE_FAMILIES) {
    const i = family.levels.findIndex((l) => l.id === id);
    if (i >= 0) return { family, level: i + 1 };
  }
  return null;
}

/**
 * The level's label under the family name: "Level 2", or for Get Good,
 * whose levels have their own names, "Shuffler · Level 1".
 */
export function levelLabel(family: PrizeFamily, level: number): string {
  const lvl = family.levels[level - 1];
  return lvl.name.startsWith(family.name) ? `Level ${level}` : `${lvl.name} · Level ${level}`;
}

/** The base word a bonus word counts as, and its group, or null. */
export function bonusWordBase(word: string): { base: string; group: "bitcoin" | "nostr" } | null {
  const w = word.toUpperCase();
  for (const [base, forms] of Object.entries(BITCOIN_WORD_GROUPS)) {
    if (forms.includes(w)) return { base, group: "bitcoin" };
  }
  for (const [base, forms] of Object.entries(NOSTR_WORD_GROUPS)) {
    if (forms.includes(w)) return { base, group: "nostr" };
  }
  return null;
}
