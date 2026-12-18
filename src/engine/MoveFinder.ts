import type { BoardTile, TilePlacement } from "../types/game";
import type { PracticeDifficulty } from "../prizes/ledger";
import {
  BINGO_BONUS,
  BOARD_SIZE,
  BONUS_WORD_MULTIPLIER,
  CENTER_POSITION,
  LETTER_VALUES,
  RACK_SIZE,
  ZAP_BONUS_POINTS,
  getMultiplier,
  isBonusWord,
} from "./constants";
import { WordTrie } from "./WordTrie";

const CHAR_CODE_A = 65;
const ALPHABET_SIZE = 26;
const ALL_LETTERS_MASK = (1 << ALPHABET_SIZE) - 1;
const WORD_FLAG = 0x80;
const LETTER_MASK = 0x1f;

const MULT_NONE = 0;
const MULT_DL = 1;
const MULT_QL = 2;
const MULT_DW = 3;
const MULT_ZAP = 4;

const LETTER_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LETTER_VALUE_BY_IDX = new Uint8Array(ALPHABET_SIZE);
for (let i = 0; i < ALPHABET_SIZE; i++) {
  LETTER_VALUE_BY_IDX[i] = LETTER_VALUES[LETTER_CHARS[i]] ?? 0;
}

export interface FoundMove {
  placements: TilePlacement[];
  /** Primary word formed in the move's placement direction. */
  word: string;
  /** Exact total score under Words With Zaps rules (multipliers, ZAP, bonus words, Zapathon). */
  score: number;
  /** Number of rack tiles placed. */
  tilesUsed: number;
  /** Length of the primary word. */
  mainWordLength: number;
}

export type ComputerDecision =
  | { type: "move"; move: FoundMove }
  | { type: "exchange"; tiles: string[] }
  | { type: "pass" };

export interface DifficultyBandConfig {
  /** Inclusive lower percentile of moves sorted ascending by score (0..1). */
  minPercentile: number;
  /** Inclusive upper percentile of moves sorted ascending by score (0..1). */
  maxPercentile: number;
  /** When true, strongly weight selection toward shorter primary words inside the band. */
  favorShortWords?: boolean;
  /** Optional cap on how many top moves inside the band to sample from. */
  maxTopCandidates?: number;
  /** Optional floor relative to the highest-scoring move (e.g. 0.90 = within 90% of best). */
  minScoreRatioOfBest?: number;
}

/**
 * Practice difficulty tuning — kept in one place for easy adjustment.
 *
 * Moves are sorted ascending by score (ties broken by shorter word length).
 * - Easy: bottom 35% of valid moves, weighted toward shorter words.
 * - Medium: middle 40%–70% of valid moves.
 * - Hard: top 5% (at most top 3 moves) within 90% of the best available score.
 */
export const DIFFICULTY_CONFIG: Record<PracticeDifficulty, DifficultyBandConfig> = {
  easy: {
    minPercentile: 0,
    maxPercentile: 0.35,
    favorShortWords: true,
  },
  medium: {
    minPercentile: 0.4,
    maxPercentile: 0.7,
  },
  hard: {
    minPercentile: 0.95,
    maxPercentile: 1,
    maxTopCandidates: 3,
    minScoreRatioOfBest: 0.9,
  },
};

export interface FindMovesOptions {
  /**
   * Safety cap on search nodes visited per direction pass so degenerate racks
   * (e.g. 4 blanks on an open board) never stall the worker. Default: 250_000.
   */
  maxSearchNodes?: number;
}

type BoardMap = Record<string, string | BoardTile>;

function encodeMultiplier(x: number, y: number): number {
  const m = getMultiplier(x, y);
  switch (m) {
    case "DL":
      return MULT_DL;
    case "QL":
      return MULT_QL;
    case "DW":
      return MULT_DW;
    case "ZAP":
      return MULT_ZAP;
    default:
      return MULT_NONE;
  }
}

interface PassGrid {
  /** -1 for empty, 0..25 for A..Z. Indexed as y * BOARD_SIZE + x. */
  letters: Int8Array;
  /** 1 if the board tile at y * BOARD_SIZE + x is a blank (0 points). */
  isBlank: Uint8Array;
  /** Encoded multiplier at y * BOARD_SIZE + x. */
  mult: Uint8Array;
  empty: boolean;
}

function buildGrid(board: BoardMap, transposed: boolean): PassGrid {
  const size = BOARD_SIZE * BOARD_SIZE;
  const letters = new Int8Array(size).fill(-1);
  const isBlank = new Uint8Array(size);
  const mult = new Uint8Array(size);
  let empty = true;

  for (let y = 0; y < BOARD_SIZE; y++) {
    for (let x = 0; x < BOARD_SIZE; x++) {
      const origX = transposed ? y : x;
      const origY = transposed ? x : y;
      const cellIdx = y * BOARD_SIZE + x;
      mult[cellIdx] = encodeMultiplier(origX, origY);

      const tile = board[`${origX},${origY}`];
      if (!tile) continue;
      const ch = typeof tile === "string" ? tile : tile.letter;
      if (!ch) continue;
      const code = ch.toUpperCase().charCodeAt(0) - CHAR_CODE_A;
      if (code < 0 || code >= ALPHABET_SIZE) continue;

      letters[cellIdx] = code;
      if (typeof tile !== "string" && tile.isBlank) {
        isBlank[cellIdx] = 1;
      }
      empty = false;
    }
  }

  return { letters, isBlank, mult, empty };
}

/**
 * Find all legal moves for `rack` on `board` using Appel-Jacobson anchor squares
 * and vertical cross-checks over `trie`.
 *
 * Returns moves sorted ascending by score (ties broken by shorter primary word,
 * then deterministically by word and coordinates).
 */
export function findAllMoves(
  board: BoardMap,
  rack: string[],
  trie: WordTrie,
  options: FindMovesOptions = {},
): FoundMove[] {
  const rackCounts = new Int8Array(ALPHABET_SIZE);
  let blanks = 0;
  let totalRack = 0;

  for (const tile of rack) {
    const upper = tile.toUpperCase();
    if (upper === "BLANK") {
      blanks++;
      totalRack++;
    } else if (upper.length === 1) {
      const idx = upper.charCodeAt(0) - CHAR_CODE_A;
      if (idx >= 0 && idx < ALPHABET_SIZE) {
        rackCounts[idx]++;
        totalRack++;
      }
    }
  }

  if (totalRack === 0) return [];

  const maxSearchNodes = options.maxSearchNodes ?? 250_000;
  const results: FoundMove[] = [];
  // 1-tile placements can be discovered in both horizontal and vertical passes.
  const seenSingleTile = new Set<string>();

  const runPass = (transposed: boolean) => {
    const grid = buildGrid(board, transposed);
    const { letters, isBlank, mult, empty } = grid;
    const { nodeMeta, childMask, firstChild, nextSibling, rootChildren } = trie;

    const crossMask = new Int32Array(BOARD_SIZE);
    const crossBaseSum = new Int32Array(BOARD_SIZE);
    const crossBonusMask = new Int32Array(BOARD_SIZE);
    const hasCross = new Uint8Array(BOARD_SIZE);
    const isAnchor = new Uint8Array(BOARD_SIZE);

    // Scratch buffers reused across the entire pass to avoid per-step allocations.
    const wordBuf = new Uint8Array(BOARD_SIZE);
    const placedX = new Int8Array(RACK_SIZE);
    const placedL = new Int8Array(RACK_SIZE);
    const placedBlank = new Uint8Array(RACK_SIZE);

    let nodesVisited = 0;

    // On an empty board, only row CENTER_POSITION.y has an anchor (at CENTER_POSITION.x).
    const startRow = empty ? CENTER_POSITION.y : 0;
    const endRow = empty ? CENTER_POSITION.y : BOARD_SIZE - 1;

    for (let y = startRow; y <= endRow; y++) {
      if (nodesVisited >= maxSearchNodes) break;
      const rowOffset = y * BOARD_SIZE;

      // 1. Identify anchors and compute vertical cross-checks for every empty square in row `y`.
      for (let x = 0; x < BOARD_SIZE; x++) {
        const idx = rowOffset + x;
        if (letters[idx] !== -1) {
          isAnchor[x] = 0;
          hasCross[x] = 0;
          crossMask[x] = 0;
          continue;
        }

        if (empty) {
          isAnchor[x] = x === CENTER_POSITION.x && y === CENTER_POSITION.y ? 1 : 0;
          hasCross[x] = 0;
          crossMask[x] = ALL_LETTERS_MASK;
          crossBaseSum[x] = 0;
          crossBonusMask[x] = 0;
          continue;
        }

        // Empty square is an anchor if adjacent to any occupied tile.
        const adj =
          (x > 0 && letters[idx - 1] !== -1) ||
          (x + 1 < BOARD_SIZE && letters[idx + 1] !== -1) ||
          (y > 0 && letters[idx - BOARD_SIZE] !== -1) ||
          (y + 1 < BOARD_SIZE && letters[idx + BOARD_SIZE] !== -1);
        isAnchor[x] = adj ? 1 : 0;

        // Vertical neighbors above and below (x, y).
        let top = y;
        while (top > 0 && letters[(top - 1) * BOARD_SIZE + x] !== -1) top--;
        let bottom = y;
        while (bottom + 1 < BOARD_SIZE && letters[(bottom + 1) * BOARD_SIZE + x] !== -1) bottom++;

        if (top === y && bottom === y) {
          hasCross[x] = 0;
          crossMask[x] = ALL_LETTERS_MASK;
          crossBaseSum[x] = 0;
          crossBonusMask[x] = 0;
          continue;
        }

        hasCross[x] = 1;
        let baseSum = 0;
        let prefixStr = "";
        let prefixNode = 0;
        let prefixValid = true;

        for (let r = top; r < y; r++) {
          const cell = r * BOARD_SIZE + x;
          const l = letters[cell];
          if (!isBlank[cell]) baseSum += LETTER_VALUE_BY_IDX[l];
          prefixStr += LETTER_CHARS[l];
          prefixNode = trie.getChild(prefixNode, l);
          if (prefixNode === 0) {
            prefixValid = false;
            break;
          }
        }

        let suffixStr = "";
        for (let r = y + 1; r <= bottom; r++) {
          const cell = r * BOARD_SIZE + x;
          const l = letters[cell];
          if (!isBlank[cell]) baseSum += LETTER_VALUE_BY_IDX[l];
          suffixStr += LETTER_CHARS[l];
        }

        crossBaseSum[x] = baseSum;
        let validMask = 0;
        let bonusMask = 0;

        if (prefixValid) {
          // Test every child letter `l` of `prefixNode`.
          const availableChildren = childMask[prefixNode];
          if (availableChildren !== 0) {
            let child = firstChild[prefixNode];
            while (child !== 0) {
              const l = nodeMeta[child] & LETTER_MASK;
              let curr = child;
              for (let r = y + 1; r <= bottom; r++) {
                curr = trie.getChild(curr, letters[r * BOARD_SIZE + x]);
                if (curr === 0) break;
              }
              if (curr !== 0 && (nodeMeta[curr] & WORD_FLAG) !== 0) {
                const bit = 1 << l;
                validMask |= bit;
                if (isBonusWord(prefixStr + LETTER_CHARS[l] + suffixStr)) {
                  bonusMask |= bit;
                }
              }
              child = nextSibling[child];
            }
          }
        }

        crossMask[x] = validMask;
        crossBonusMask[x] = bonusMask;
      }

      // Recursive right extension starting at column `cx`.
      const extendRight = (
        cx: number,
        node: number,
        anchorX: number,
        wordLen: number,
        placedCount: number,
        mainSum: number,
        mainWordMult: number,
        mainZapBonus: number,
        crossTotal: number,
      ) => {
        if (++nodesVisited > maxSearchNodes) return;

        // If we are past the anchor and at an empty square (or off-board),
        // check whether the accumulated letters form a complete word.
        if (cx === BOARD_SIZE || letters[rowOffset + cx] === -1) {
          if (placedCount > 0 && cx > anchorX && (nodeMeta[node] & WORD_FLAG) !== 0) {
            let word = "";
            for (let i = 0; i < wordLen; i++) {
              word += LETTER_CHARS[wordBuf[i]];
            }

            let mainScore = mainSum * mainWordMult + mainZapBonus;
            if (isBonusWord(word)) {
              mainScore *= BONUS_WORD_MULTIPLIER;
            }
            const totalScore =
              mainScore + crossTotal + (placedCount === RACK_SIZE ? BINGO_BONUS : 0);

            if (placedCount === 1) {
              const ox = transposed ? y : placedX[0];
              const oy = transposed ? placedX[0] : y;
              const key = `${ox},${oy},${placedL[0]},${placedBlank[0]}`;
              if (seenSingleTile.has(key)) {
                // Already recorded by the other orientation pass.
              } else {
                seenSingleTile.add(key);
                results.push({
                  placements: [
                    {
                      letter: LETTER_CHARS[placedL[0]],
                      x: ox,
                      y: oy,
                      isBlank: placedBlank[0] === 1,
                    },
                  ],
                  word,
                  score: totalScore,
                  tilesUsed: 1,
                  mainWordLength: wordLen,
                });
              }
            } else {
              const placements: TilePlacement[] = new Array(placedCount);
              for (let i = 0; i < placedCount; i++) {
                placements[i] = {
                  letter: LETTER_CHARS[placedL[i]],
                  x: transposed ? y : placedX[i],
                  y: transposed ? placedX[i] : y,
                  isBlank: placedBlank[i] === 1,
                };
              }
              results.push({
                placements,
                word,
                score: totalScore,
                tilesUsed: placedCount,
                mainWordLength: wordLen,
              });
            }
          }

          if (cx === BOARD_SIZE) return;
          // No more tiles left in rack to place on this empty square.
          if (placedCount === totalRack) return;

          const allowed = crossMask[cx] & childMask[node];
          if (allowed === 0) return;

          const cellMult = mult[rowOffset + cx];
          const nextWordMult = cellMult === MULT_DW ? mainWordMult * 2 : mainWordMult;
          const nextZap =
            cellMult === MULT_ZAP ? mainZapBonus + ZAP_BONUS_POINTS : mainZapBonus;
          const squareHasCross = hasCross[cx] === 1;
          const cBaseSum = crossBaseSum[cx];
          const cBonusMask = crossBonusMask[cx];
          const crossWordMult = cellMult === MULT_DW ? 2 : 1;
          const crossZap = cellMult === MULT_ZAP ? ZAP_BONUS_POINTS : 0;

          // Iterate trie children of `node` that satisfy the cross-check mask.
          const tryChild = (child: number, l: number) => {
            const hasReal = rackCounts[l] > 0;
            if (!hasReal && blanks === 0) return;

            const useBlank = !hasReal;
            const rawVal = useBlank ? 0 : LETTER_VALUE_BY_IDX[l];
            const tileScore =
              cellMult === MULT_DL
                ? rawVal * 2
                : cellMult === MULT_QL
                  ? rawVal * 4
                  : rawVal;

            let nextCrossTotal = crossTotal;
            if (squareHasCross) {
              let cScore = (cBaseSum + tileScore) * crossWordMult + crossZap;
              if ((cBonusMask & (1 << l)) !== 0) {
                cScore *= BONUS_WORD_MULTIPLIER;
              }
              nextCrossTotal += cScore;
            }

            if (useBlank) {
              blanks--;
            } else {
              rackCounts[l]--;
            }

            wordBuf[wordLen] = l;
            placedX[placedCount] = cx;
            placedL[placedCount] = l;
            placedBlank[placedCount] = useBlank ? 1 : 0;

            extendRight(
              cx + 1,
              child,
              anchorX,
              wordLen + 1,
              placedCount + 1,
              mainSum + tileScore,
              nextWordMult,
              nextZap,
              nextCrossTotal,
            );

            if (useBlank) {
              blanks++;
            } else {
              rackCounts[l]++;
            }
          };

          if (node === 0) {
            for (let l = 0; l < ALPHABET_SIZE; l++) {
              if ((allowed & (1 << l)) === 0) continue;
              const child = rootChildren[l];
              if (child !== 0) tryChild(child, l);
            }
          } else {
            let child = firstChild[node];
            while (child !== 0) {
              const l = nodeMeta[child] & LETTER_MASK;
              if ((allowed & (1 << l)) !== 0) {
                tryChild(child, l);
              }
              child = nextSibling[child];
            }
          }
          return;
        }

        // Occupied square at (cx, y): must follow the existing board letter.
        const cellIdx = rowOffset + cx;
        const existingLetter = letters[cellIdx];
        const nextNode = trie.getChild(node, existingLetter);
        if (nextNode === 0) return;

        wordBuf[wordLen] = existingLetter;
        const existingVal = isBlank[cellIdx] ? 0 : LETTER_VALUE_BY_IDX[existingLetter];

        extendRight(
          cx + 1,
          nextNode,
          anchorX,
          wordLen + 1,
          placedCount,
          mainSum + existingVal,
          mainWordMult,
          mainZapBonus,
          crossTotal,
        );
      };

      // 2. Generate moves for every anchor in row `y`.
      for (let ax = 0; ax < BOARD_SIZE; ax++) {
        if (isAnchor[ax] === 0) continue;
        if (nodesVisited >= maxSearchNodes) break;

        if (ax > 0 && letters[rowOffset + ax - 1] !== -1) {
          // Case A: Existing tile(s) immediately left of anchor.
          let leftStart = ax - 1;
          while (leftStart > 0 && letters[rowOffset + leftStart - 1] !== -1) {
            leftStart--;
          }

          let node = 0;
          let sum = 0;
          let len = 0;
          let ok = true;
          for (let x = leftStart; x < ax; x++) {
            const cellIdx = rowOffset + x;
            const l = letters[cellIdx];
            node = trie.getChild(node, l);
            if (node === 0) {
              ok = false;
              break;
            }
            wordBuf[len++] = l;
            if (!isBlank[cellIdx]) sum += LETTER_VALUE_BY_IDX[l];
          }

          if (ok) {
            extendRight(ax, node, ax, len, 0, sum, 1, 0, 0);
          }
        } else {
          // Case B: Empty square(s) left of anchor.
          // Count empty non-anchor squares immediately to the left that can accept a tile.
          let limit = 0;
          const maxLeft = Math.min(ax, totalRack - 1);
          while (limit < maxLeft) {
            const lx = ax - 1 - limit;
            if (letters[rowOffset + lx] !== -1 || isAnchor[lx] === 1 || crossMask[lx] === 0) {
              break;
            }
            limit++;
          }

          // Start a new word at every legal `startX` from `ax - limit` to `ax`.
          for (let startX = ax - limit; startX <= ax; startX++) {
            extendRight(startX, 0, ax, 0, 0, 0, 1, 0, 0);
          }
        }
      }
    }
  };

  runPass(false); // Horizontal
  runPass(true); // Vertical

  // Sort ascending by score, then shorter primary word, then lexicographically for stability.
  results.sort(
    (a, b) =>
      a.score - b.score ||
      a.mainWordLength - b.mainWordLength ||
      a.word.localeCompare(b.word) ||
      a.placements[0].y - b.placements[0].y ||
      a.placements[0].x - b.placements[0].x,
  );

  return results;
}

/**
 * Compute the candidate slice of `sortedMoves` (ascending by score) that a
 * given difficulty may pick from. Exported for unit tests and tuning inspection.
 */
export function getDifficultyBand(
  sortedMoves: FoundMove[],
  difficulty: PracticeDifficulty,
): FoundMove[] {
  const n = sortedMoves.length;
  if (n === 0) return [];
  if (n === 1) return [sortedMoves[0]];

  const cfg = DIFFICULTY_CONFIG[difficulty];
  let start = Math.floor(cfg.minPercentile * (n - 1));
  let end = Math.floor(cfg.maxPercentile * (n - 1));
  if (end < start) end = start;

  let band = sortedMoves.slice(start, end + 1);

  if (cfg.maxTopCandidates !== undefined && band.length > cfg.maxTopCandidates) {
    band = band.slice(band.length - cfg.maxTopCandidates);
  }

  if (cfg.minScoreRatioOfBest !== undefined) {
    const bestScore = sortedMoves[n - 1].score;
    const minScore = bestScore * cfg.minScoreRatioOfBest;
    const filtered = band.filter((m) => m.score >= minScore);
    if (filtered.length > 0) {
      band = filtered;
    } else {
      band = [sortedMoves[n - 1]];
    }
  }

  return band;
}

/**
 * Pick one move from `sortedMoves` (ascending by score) for `difficulty`.
 */
export function pickMoveForDifficulty(
  sortedMoves: FoundMove[],
  difficulty: PracticeDifficulty,
  rng: () => number = Math.random,
): FoundMove | null {
  const band = getDifficultyBand(sortedMoves, difficulty);
  if (band.length === 0) return null;
  if (band.length === 1) return band[0];

  const cfg = DIFFICULTY_CONFIG[difficulty];
  if (cfg.favorShortWords) {
    // Strongly favor shorter words (e.g. 2-4 letters) inside Easy's lower band.
    const weights = band.map((m) => {
      const effectiveLen = Math.max(2, m.mainWordLength);
      return 1 / Math.pow(effectiveLen - 1, 2);
    });
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    let target = rng() * totalWeight;
    for (let i = 0; i < band.length; i++) {
      target -= weights[i];
      if (target <= 0) return band[i];
    }
    return band[band.length - 1];
  }

  const idx = Math.min(band.length - 1, Math.floor(rng() * band.length));
  return band[idx];
}

/**
 * Choose which tiles to swap when the computer has no playable move.
 * Follows the exact same rule as a person: swapping requires at least RACK_SIZE
 * tiles remaining in the bag.
 */
export function chooseExchangeTiles(rack: string[], tileBagLength: number): string[] {
  if (tileBagLength < RACK_SIZE || rack.length === 0) return [];
  const nonBlanks = rack.filter((t) => t.toUpperCase() !== "BLANK");
  const pool = nonBlanks.length > 0 ? nonBlanks : rack;
  return pool.slice(0, Math.min(pool.length, tileBagLength));
}

/**
 * Decide the computer's complete turn: play a move in its difficulty band,
 * or swap/pass when no valid move exists.
 */
export function chooseComputerDecision(
  board: BoardMap,
  rack: string[],
  tileBagLength: number,
  difficulty: PracticeDifficulty,
  trie: WordTrie,
  rng: () => number = Math.random,
  options?: FindMovesOptions,
): ComputerDecision {
  const moves = findAllMoves(board, rack, trie, options);
  const picked = pickMoveForDifficulty(moves, difficulty, rng);
  if (picked) {
    return { type: "move", move: picked };
  }

  const tilesToSwap = chooseExchangeTiles(rack, tileBagLength);
  if (tilesToSwap.length > 0) {
    return { type: "exchange", tiles: tilesToSwap };
  }

  return { type: "pass" };
}
