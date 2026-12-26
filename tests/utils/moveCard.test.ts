import { describe, expect, it } from "vitest";
import {
  bonusCells,
  bonusKind,
  bonusRunsOnBoard,
  challengeCardAlt,
  moveCardAlt,
  wordTiles,
  type MoveCardData,
} from "../../src/utils/moveCard";

const base: MoveCardData = {
  word: "KITE",
  points: 12,
  board: {
    "4,7": "K",
    "5,7": { letter: "I", isBlank: true },
    "6,7": "T",
    "7,7": "E",
    "5,8": "S",
  },
  placed: [{ x: 5, y: 7 }],
  playerName: "Daniel",
  opponentName: "Tico",
  playerScore: 1,
  opponentScore: 0,
};

describe("move card", () => {
  it("reads the word's tiles off the board, so blanks show as blanks", () => {
    expect(wordTiles(base)).toEqual([
      { letter: "K", isBlank: false },
      { letter: "I", isBlank: true },
      { letter: "T", isBlank: false },
      { letter: "E", isBlank: false },
    ]);
  });

  it("follows a single tile down a column when that is the word", () => {
    const d = { ...base, word: "IS", placed: [{ x: 5, y: 8 }] };
    expect(wordTiles(d).map((t) => t.letter).join("")).toBe("IS");
    expect(wordTiles(d)[0].isBlank).toBe(true);
  });

  it("falls back to the plain letters when the board does not spell the word", () => {
    expect(wordTiles({ ...base, word: "ZAP" })).toEqual([
      { letter: "Z", isBlank: false },
      { letter: "A", isBlank: false },
      { letter: "P", isBlank: false },
    ]);
  });

  it("says what happened in the alt text", () => {
    expect(moveCardAlt({ ...base, points: 1 })).toBe(
      "Daniel played KITE for 1 point in Words With Zaps. Score: Daniel 1, Tico 0.",
    );
  });

  it("names achievements in the alt text", () => {
    expect(moveCardAlt({ ...base, bingo: true })).toContain(
      "played KITE for 12 points with a Zapathon bonus of 42 in Words With Zaps.",
    );
    expect(moveCardAlt({ ...base, bingo: true, zapBonus: 21, bonusWords: ["sats"] })).toContain(
      "with a Zapathon bonus of 42, a zap square bonus of 21 and the bonus word SATS in Words With Zaps.",
    );
    const opening = { kind: "move" as const, word: "kite", points: 60 };
    const players = { challenger: { name: "Daniel" }, opponent: { name: "Tico" } };
    expect(challengeCardAlt({ ...players, opening })).toMatch(/opened with KITE for 60 points\.$/);
    expect(challengeCardAlt({ ...players, opening: { ...opening, bingo: true } })).toMatch(
      /opened with KITE for 60 points with a Zapathon bonus of 42\.$/,
    );
  });

  it("keeps previously played bonus words highlighted on subsequent turns' move snapshots", () => {
    // Earlier moves played HODL (8,6..8,9) and NONCE (1,10..5,10).
    // Subsequent move plays MOAT vertically across the O of NONCE: M(2,9), A(2,11), T(2,12).
    const card: MoveCardData = {
      word: "MOAT",
      points: 22,
      board: {
        "8,6": "H",
        "8,7": "O",
        "8,8": "D",
        "8,9": "L",
        "1,10": "N",
        "2,10": "O",
        "3,10": "N",
        "4,10": "C",
        "5,10": "E",
        "2,9": "M",
        "2,11": "A",
        "2,12": "T",
      },
      placed: [
        { x: 2, y: 9 },
        { x: 2, y: 11 },
        { x: 2, y: 12 },
      ],
      playerName: "Tommy",
      opponentName: "Daniel",
      playerScore: 157,
      opponentScore: 269,
      bonusWords: [],
      boardBonusMoves: [
        { bonusWords: ["HODL"], bonusWordCoords: ["8,6", "8,7", "8,8", "8,9"] },
        {
          bonusWords: ["NONCE"],
          bonusWordCoords: ["1,10", "2,10", "3,10", "4,10", "5,10"],
        },
      ],
    };

    const cells = bonusCells(card);
    // All NONCE tiles stay Bitcoin orange with their full horizontal run
    for (const c of ["1,10", "2,10", "3,10", "4,10", "5,10"]) {
      expect(cells.get(c)).toEqual({
        kind: "bitcoin",
        x0: 1,
        y0: 10,
        x1: 5,
        y1: 10,
      });
    }
    // All HODL tiles stay Bitcoin orange with their full vertical run
    for (const c of ["8,6", "8,7", "8,8", "8,9"]) {
      expect(cells.get(c)).toEqual({
        kind: "bitcoin",
        x0: 8,
        y0: 6,
        x1: 8,
        y1: 9,
      });
    }
    // Newly placed MOAT tiles are NOT bonus tiles (so they render yellow as the active move)
    expect(cells.has("2,9")).toBe(false);
    expect(cells.has("2,11")).toBe(false);
    expect(cells.has("2,12")).toBe(false);
  });

  it("preserves prior bonus runs when a word has since been extended and mixes Bitcoin + Nostr families", () => {
    const board: MoveCardData["board"] = {
      "7,7": "R",
      "8,7": "E",
      "9,7": "L",
      "10,7": "A",
      "11,7": "Y",
      "12,7": "S",
      "8,6": "H",
      "8,8": "D",
      "8,9": "L",
    };
    // Suppose RELAY was played earlier and later extended with S (so the board run is RELAYS, not RELAY)
    const runs = bonusRunsOnBoard(board, [
      {
        bonusWords: ["RELAY"],
        bonusWordCoords: ["7,7", "8,7", "9,7", "10,7", "11,7"],
      },
    ]);
    expect(runs.get("7,7")).toEqual({
      kind: "nostr",
      x0: 7,
      y0: 7,
      x1: 11,
      y1: 7,
    });
    expect(runs.has("12,7")).toBe(false);
  });
});

describe("bonusKind", () => {
  it("colors NIP purple (Nostr) and BIP orange (Bitcoin)", () => {
    expect(bonusKind("nip")).toBe("nostr");
    expect(bonusKind("NIPS")).toBe("nostr");
    expect(bonusKind("BIP")).toBe("bitcoin");
    expect(bonusKind("bips")).toBe("bitcoin");
  });
});
