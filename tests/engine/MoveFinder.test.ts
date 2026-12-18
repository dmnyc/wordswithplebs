import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BoardTile, GameState } from "../../src/types/game";
import {
  BINGO_BONUS,
  BOARD_SIZE,
  RACK_SIZE,
  ZAP_BONUS_POINTS,
} from "../../src/engine/constants";
import { calculateMoveScore } from "../../src/engine/Board";
import { getDictionary, resetDictionary } from "../../src/engine/Dictionary";
import { GameEngine } from "../../src/engine/GameEngine";
import { WordTrie } from "../../src/engine/WordTrie";
import {
  DIFFICULTY_CONFIG,
  chooseComputerDecision,
  findAllMoves,
  getDifficultyBand,
  pickMoveForDifficulty,
  type FoundMove,
} from "../../src/engine/MoveFinder";

function makeState(board: Record<string, string | BoardTile>): GameState {
  return {
    meta: {
      gameId: "test-practice-game",
      playerOne: "human",
      playerTwo: "practice:computer:easy",
      status: "active",
    },
    turn: {
      index: Object.keys(board).length === 0 ? 0 : 4,
      activePlayer: "practice:computer:easy",
      timestamp: Date.now(),
      lastMoveHash: "",
    },
    board,
    scoring: { p1Score: 0, p2Score: 0, history: [] },
    tileBag: Array(20).fill("E"),
  };
}

function placeWord(
  board: Record<string, string | BoardTile>,
  word: string,
  startX: number,
  startY: number,
  dir: "horizontal" | "vertical",
  blankIndices: Set<number> = new Set(),
): void {
  for (let i = 0; i < word.length; i++) {
    const x = dir === "horizontal" ? startX + i : startX;
    const y = dir === "vertical" ? startY + i : startY;
    const letter = word[i].toUpperCase();
    board[`${x},${y}`] = blankIndices.has(i) ? { letter, isBlank: true } : letter;
  }
}

function placementKey(move: FoundMove): string {
  return move.placements
    .map((p) => `${p.x},${p.y}:${p.letter}:${p.isBlank ? 1 : 0}`)
    .sort()
    .join("|");
}

function assertAllMovesValidAndExact(
  board: Record<string, string | BoardTile>,
  rack: string[],
  moves: FoundMove[],
): void {
  const state = makeState(board);
  const keys = new Set<string>();
  for (const move of moves) {
    const key = placementKey(move);
    expect(keys.has(key), `Duplicate move generated: ${move.word} (${key})`).toBe(false);
    keys.add(key);

    const validation = GameEngine.validateMove(state, move.placements, rack);
    expect(validation.valid, `Invalid move ${move.word}: ${validation.error}`).toBe(true);

    const engineScore = calculateMoveScore(board, move.placements);
    expect(move.score, `Score mismatch for ${move.word}`).toBe(engineScore);
    expect(validation.score, `Validation score mismatch for ${move.word}`).toBe(move.score);
  }
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe("WordTrie", () => {
  it("indexes words of length 2..BOARD_SIZE and rejects invalid entries", () => {
    const trie = WordTrie.fromWords([
      "a",
      "cat",
      "CATS",
      "cat",
      "zapped",
      "123",
      "hello-world",
      "A".repeat(BOARD_SIZE + 1),
    ]);

    expect(trie.wordCount).toBe(3);
    expect(trie.hasWord("A")).toBe(false);
    expect(trie.hasWord("CAT")).toBe(true);
    expect(trie.hasWord("cats")).toBe(true);
    expect(trie.hasWord("ZAPPED")).toBe(true);
    expect(trie.hasWord("CA")).toBe(false);
    expect(trie.hasWord("A".repeat(BOARD_SIZE + 1))).toBe(false);
  });
});

describe("MoveFinder on fixture boards", () => {
  afterEach(() => {
    resetDictionary();
  });

  const fixtureWords = [
    "AT",
    "TA",
    "TO",
    "ON",
    "NO",
    "AN",
    "AS",
    "IS",
    "IT",
    "IN",
    "CAT",
    "CATS",
    "CAR",
    "CARS",
    "CART",
    "CARTS",
    "ART",
    "ARTS",
    "RAT",
    "RATS",
    "TAR",
    "TARS",
    "STAR",
    "STARS",
    "START",
    "SAT",
    "SATS",
    "ZAP",
    "ZAPS",
    "NOSTR",
    "BITCOIN",
    "QUIZ",
    "PA",
    "ZA",
    "AX",
    "OX",
    "XI",
    "QI",
    "TRAIN",
    "TRAINS",
    "STRAIN",
    "STRAINS",
    "RAIN",
    "RAINS",
    "AIR",
    "AIRS",
    "STAIR",
    "STAIRS",
    "SIN",
    "TIN",
    "TAN",
    "RAN",
    "ANT",
    "ANTS",
    "NASTIER",
    "RETAINS",
    "RETINAS",
    "STAINER",
  ];

  function setupFixtureDict(): WordTrie {
    resetDictionary();
    const dict = getDictionary();
    dict.loadWords(fixtureWords);
    return WordTrie.fromWords(fixtureWords);
  }

  it("finds valid opening moves covering center (7,7) with exact ZAP and bonus scoring", () => {
    const trie = setupFixtureDict();
    const board: Record<string, string | BoardTile> = {};
    const rack = ["Z", "A", "P", "S", "C", "T", "R"];

    const moves = findAllMoves(board, rack, trie);
    expect(moves.length).toBeGreaterThan(0);

    // Every move must cover center (7,7), validate through GameEngine, and match calculateMoveScore.
    for (const move of moves) {
      expect(move.placements.some((p) => p.x === 7 && p.y === 7)).toBe(true);
    }
    assertAllMovesValidAndExact(board, rack, moves);

    // Known bonus word ZAPS covering center ZAP square:
    // Z(11) + A(1) + P(4) + S(1) = 17, +21 ZAP = 38, x2 bonus word = 76
    const zapsMove = moves.find((m) => m.word === "ZAPS");
    expect(zapsMove).toBeDefined();
    expect(zapsMove!.score).toBe((11 + 1 + 4 + 1 + ZAP_BONUS_POINTS) * 2);
  });

  it("finds hooks, cross-words, and parallel plays on a small fixture board", () => {
    const trie = setupFixtureDict();
    const board: Record<string, string | BoardTile> = {};
    placeWord(board, "CAT", 7, 7, "horizontal"); // (7,7)=C, (8,7)=A, (9,7)=T

    const rack = ["S", "R", "A", "T", "N", "I", "O"];
    const moves = findAllMoves(board, rack, trie);
    expect(moves.length).toBeGreaterThan(0);
    assertAllMovesValidAndExact(board, rack, moves);

    // Extending CAT -> CATS by placing S at (10,7)
    const catsHook = moves.find(
      (m) =>
        m.word === "CATS" &&
        m.placements.length === 1 &&
        m.placements[0].x === 10 &&
        m.placements[0].y === 7 &&
        m.placements[0].letter === "S",
    );
    expect(catsHook).toBeDefined();

    // Vertical word starting from existing T at (9,7): TRAIN
    const verticalTrain = moves.find(
      (m) =>
        m.word === "TRAIN" &&
        m.placements.every((p) => p.x === 9) &&
        m.placements.length === 4,
    );
    expect(verticalTrain).toBeDefined();
  });

  it("handles blank tiles in rack and on the board with exact 0-point scoring", () => {
    const trie = setupFixtureDict();
    const board: Record<string, string | BoardTile> = {};
    // Place CAT with C as a blank (0 pts)
    placeWord(board, "CAT", 7, 7, "horizontal", new Set([0]));

    const rack = ["BLANK", "Z", "P", "S"];
    const moves = findAllMoves(board, rack, trie);
    expect(moves.length).toBeGreaterThan(0);
    assertAllMovesValidAndExact(board, rack, moves);

    // Rack has Z, P, S, BLANK (no A) -> should find ZAP using BLANK as A!
    const zapWithBlank = moves.find(
      (m) =>
        m.word === "ZAP" &&
        m.placements.some((p) => p.letter === "A" && p.isBlank === true),
    );
    expect(zapWithBlank).toBeDefined();

    // Extending CAT(blank C) -> CATS: C(0) + A(1) + T(1) + S(1) = 3, with QL at (10,7) -> S*4 = 4 => 6
    const catsMove = moves.find(
      (m) =>
        m.word === "CATS" &&
        m.placements.length === 1 &&
        m.placements[0].x === 10 &&
        m.placements[0].y === 7,
    );
    expect(catsMove).toBeDefined();
    expect(catsMove!.score).toBe(0 + 1 + 1 + 1 * 4);
  });

  it("scores corner ZAP squares (+21 per word) and Zapathon (+42 bingo) accurately", () => {
    const trie = setupFixtureDict();

    // Test 1: Corner ZAP at (0,0) with both horizontal and vertical words
    const cornerBoard: Record<string, string | BoardTile> = {};
    placeWord(cornerBoard, "AT", 1, 0, "horizontal"); // (1,0)=A, (2,0)=T
    placeWord(cornerBoard, "AT", 0, 1, "vertical"); // (0,1)=A, (0,2)=T
    const cornerRack = ["S"];
    const cornerMoves = findAllMoves(cornerBoard, cornerRack, trie);
    assertAllMovesValidAndExact(cornerBoard, cornerRack, cornerMoves);

    // Placing S at (0,0) forms SAT horizontally AND SAT vertically, both bonus words AND both hitting ZAP (0,0)!
    // Each SAT: (S:1 + A:1 + T:1 + 21 ZAP) * 2 bonus = 48. Total = 96.
    const cornerMove = cornerMoves.find(
      (m) => m.placements.length === 1 && m.placements[0].x === 0 && m.placements[0].y === 0,
    );
    expect(cornerMove).toBeDefined();
    expect(cornerMove!.score).toBe(96);

    // Test 2: Zapathon (+42 for using all 7 rack tiles)
    const bingoBoard: Record<string, string | BoardTile> = {};
    const bingoRack = ["R", "E", "T", "A", "I", "N", "S"];
    const bingoMoves = findAllMoves(bingoBoard, bingoRack, trie);
    assertAllMovesValidAndExact(bingoBoard, bingoRack, bingoMoves);

    const zapathon = bingoMoves.find((m) => m.tilesUsed === RACK_SIZE);
    expect(zapathon).toBeDefined();
    expect(zapathon!.score).toBeGreaterThanOrEqual(BINGO_BONUS + ZAP_BONUS_POINTS);
  });

  it("swaps when no valid move exists and bag has >= 7 tiles, and passes when bag < 7", () => {
    const trie = setupFixtureDict();
    const board: Record<string, string | BoardTile> = {};
    placeWord(board, "QUIZ", 7, 7, "horizontal");

    // Rack of letters that cannot form any word in fixtureWords
    const deadRack = ["V", "V", "W", "W", "J", "K", "Y"];

    const swapDecision = chooseComputerDecision(board, deadRack, 12, "medium", trie);
    expect(swapDecision.type).toBe("exchange");
    if (swapDecision.type === "exchange") {
      expect(swapDecision.tiles.length).toBeGreaterThan(0);
      expect(swapDecision.tiles.length).toBeLessThanOrEqual(deadRack.length);
    }

    const passDecision = chooseComputerDecision(board, deadRack, 6, "medium", trie);
    expect(passDecision).toEqual({ type: "pass" });
  });
});

describe("Difficulty bands", () => {
  function makeSyntheticMoves(count: number): FoundMove[] {
    const moves: FoundMove[] = [];
    for (let i = 0; i < count; i++) {
      // Mix short and long words across scores
      const len = 2 + (i % 6);
      moves.push({
        placements: [{ letter: "A", x: i % 15, y: Math.floor(i / 15), isBlank: false }],
        word: "A".repeat(len),
        score: 5 + i,
        tilesUsed: Math.min(len, 7),
        mainWordLength: len,
      });
    }
    return moves;
  }

  it("keeps Easy, Medium, and Hard picks strictly within their configured bands", () => {
    const moves = makeSyntheticMoves(100);
    const rng = createSeededRng(42);

    const easyBand = getDifficultyBand(moves, "easy");
    const mediumBand = getDifficultyBand(moves, "medium");
    const hardBand = getDifficultyBand(moves, "hard");

    const easyScores = new Set(easyBand.map((m) => m.score));
    const mediumScores = new Set(mediumBand.map((m) => m.score));
    const hardScores = new Set(hardBand.map((m) => m.score));

    // Bands are strictly ordered: Easy < Medium < Hard
    expect(easyBand[easyBand.length - 1].score).toBeLessThan(mediumBand[0].score);
    expect(mediumBand[mediumBand.length - 1].score).toBeLessThan(hardBand[0].score);
    expect(hardBand.length).toBeLessThanOrEqual(DIFFICULTY_CONFIG.hard.maxTopCandidates ?? 3);

    const easyLengths: number[] = [];
    for (let i = 0; i < 200; i++) {
      const e = pickMoveForDifficulty(moves, "easy", rng)!;
      const m = pickMoveForDifficulty(moves, "medium", rng)!;
      const h = pickMoveForDifficulty(moves, "hard", rng)!;

      expect(easyScores.has(e.score)).toBe(true);
      expect(mediumScores.has(m.score)).toBe(true);
      expect(hardScores.has(h.score)).toBe(true);
      easyLengths.push(e.mainWordLength);
    }

    // Easy favors shorter words compared to the unweighted average length of its band
    const uniformAvgLen =
      easyBand.reduce((sum, m) => sum + m.mainWordLength, 0) / easyBand.length;
    const easyAvgLen = easyLengths.reduce((sum, l) => sum + l, 0) / easyLengths.length;
    expect(easyAvgLen).toBeLessThan(uniformAvgLen);
  });

  it("makes Hard pick a dominant outlier (e.g. Zapathon) instead of weaker moves", () => {
    const moves = makeSyntheticMoves(40);
    // Add one dominant 95-point Zapathon
    moves.push({
      placements: [{ letter: "Z", x: 0, y: 0, isBlank: false }],
      word: "ZAPATHO",
      score: 95,
      tilesUsed: 7,
      mainWordLength: 7,
    });

    const hardBand = getDifficultyBand(moves, "hard");
    expect(hardBand).toHaveLength(1);
    expect(hardBand[0].score).toBe(95);
  });
});

describe("MoveFinder with full wwzwords1.txt dictionary", () => {
  afterEach(() => {
    resetDictionary();
  });

  it("validates every move and runs fast on a realistic mid-game board", () => {
    const dictPath = join(__dirname, "../../public/dictionaries/wwzwords1.txt");
    const text = readFileSync(dictPath, "utf8");

    const dict = getDictionary();
    dict.loadFromText(text);

    const trieStart = performance.now();
    const trie = WordTrie.fromWords(dict.getWords());
    const trieMs = performance.now() - trieStart;

    // Realistic mid-game board (10 connected words across the board)
    const board: Record<string, string | BoardTile> = {};
    placeWord(board, "QUARTZ", 5, 7, "horizontal");
    placeWord(board, "ZAPS", 10, 7, "vertical");
    placeWord(board, "PLAY", 10, 9, "horizontal");
    placeWord(board, "LIGHT", 11, 5, "vertical");
    placeWord(board, "NODE", 7, 5, "horizontal");
    placeWord(board, "ORANGE", 7, 5, "vertical");
    placeWord(board, "GAME", 4, 10, "horizontal");
    placeWord(board, "MINT", 6, 10, "vertical");
    placeWord(board, "HASH", 3, 7, "vertical");
    placeWord(board, "SAT", 3, 9, "horizontal");

    const normalRack = ["E", "R", "S", "T", "A", "N", "D"];
    const startNormal = performance.now();
    const normalMoves = findAllMoves(board, normalRack, trie);
    const normalMs = performance.now() - startNormal;

    expect(normalMoves.length).toBeGreaterThan(50);
    assertAllMovesValidAndExact(board, normalRack, normalMoves);

    // Also test with 1 blank in rack
    const blankRack = ["E", "R", "S", "T", "A", "N", "BLANK"];
    const startBlank = performance.now();
    const blankMoves = findAllMoves(board, blankRack, trie);
    const blankMs = performance.now() - startBlank;

    expect(blankMoves.length).toBeGreaterThan(normalMoves.length);
    // Verify zero duplicates across the entire blankMoves set
    const allBlankKeys = new Set(blankMoves.map(placementKey));
    expect(allBlankKeys.size).toBe(blankMoves.length);

    // Validate a large unique sample (top 100 + bottom 100 + every 25th in between)
    const sampleIndices = new Set<number>();
    for (let i = 0; i < Math.min(100, blankMoves.length); i++) sampleIndices.add(i);
    for (let i = Math.max(0, blankMoves.length - 100); i < blankMoves.length; i++) sampleIndices.add(i);
    for (let i = 0; i < blankMoves.length; i += 25) sampleIndices.add(i);
    const sample = Array.from(sampleIndices).map((i) => blankMoves[i]);
    assertAllMovesValidAndExact(board, blankRack, sample);

    // Worst-case multi-blank racks (WWZ has 4 blanks in the bag)
    const twoBlankRack = ["E", "R", "S", "T", "A", "BLANK", "BLANK"];
    const startTwoBlank = performance.now();
    const twoBlankMoves = findAllMoves(board, twoBlankRack, trie);
    const twoBlankMs = performance.now() - startTwoBlank;
    expect(twoBlankMoves.length).toBeGreaterThan(0);
    assertAllMovesValidAndExact(board, twoBlankRack, [
      ...twoBlankMoves.slice(0, 30),
      ...twoBlankMoves.slice(-30),
    ]);

    const fourBlankRack = ["E", "R", "S", "BLANK", "BLANK", "BLANK", "BLANK"];
    const startFourBlank = performance.now();
    const fourBlankMoves = findAllMoves(board, fourBlankRack, trie);
    const fourBlankMs = performance.now() - startFourBlank;
    expect(fourBlankMoves.length).toBeGreaterThan(0);
    assertAllMovesValidAndExact(board, fourBlankRack, [
      ...fourBlankMoves.slice(0, 30),
      ...fourBlankMoves.slice(-30),
    ]);

    // Should be very fast — well under 500ms even on loaded CI machines
    expect(normalMs).toBeLessThan(500);
    expect(blankMs).toBeLessThan(1000);
    expect(twoBlankMs).toBeLessThan(1000);
    expect(fourBlankMs).toBeLessThan(1000);

    // Log benchmark metrics so they are visible in test output
    console.info(
      `[MoveFinder benchmark] trie=${trieMs.toFixed(1)}ms (${trie.nodeCount} nodes, ${trie.wordCount} words) | normal=${normalMs.toFixed(1)}ms (${normalMoves.length} moves) | 1-blank=${blankMs.toFixed(1)}ms (${blankMoves.length} moves) | 2-blank=${twoBlankMs.toFixed(1)}ms (${twoBlankMoves.length} moves) | 4-blank=${fourBlankMs.toFixed(1)}ms (${fourBlankMoves.length} moves)`,
    );
  });
});
