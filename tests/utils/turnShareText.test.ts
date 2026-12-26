import { describe, expect, it } from "vitest";
import {
  buildThreadReplyZapComment,
  buildTurnShareText,
  buildTurnZapMessage,
  formatTurnZapComment,
} from "../../src/utils/turnShareText";

const LINK = "https://www.wordswithzaps.top/?gameId=1";
const NPUB = "npub1424242424242424242424242424242424242424242424242424qamrcaj";

describe("turn post text", () => {
  it("mentions the opponent by npub on a regular move", () => {
    expect(
      buildTurnShareText(
        { word: "ZAP", points: 34, isFirstMove: false, kind: "move" },
        { opponentNpub: NPUB, opponentLabel: "Tico", gameLink: LINK },
      ),
    ).toBe(`I just played ZAP for 34 points in #WordsWithZaps.\n\nIt's your turn, nostr:${NPUB}!\n\n${LINK}`);
  });

  it("challenges on the first move and says point for one point", () => {
    expect(
      buildTurnShareText(
        { word: "A", points: 1, isFirstMove: true, kind: "move" },
        { opponentLabel: "Tico", gameLink: LINK },
      ),
    ).toBe(
      `I'm challenging @Tico to play #WordsWithZaps.\n\nI just played A for 1 point.\n\nJoin or start a new game here:\n\n${LINK}`,
    );
  });

  it("announces the move's biggest achievement", () => {
    const first = (extra: object, isFirstMove = false) =>
      buildTurnShareText(
        { word: "SATS", points: 58, isFirstMove, kind: "move", ...extra },
        { opponentNpub: NPUB, gameLink: LINK },
      ).split("\n\n")[isFirstMove ? 1 : 0];

    expect(first({ bingo: true, zapBonus: 21, bonusWords: ["SATS"] })).toBe(
      "⚡️ ZAPATHON! I just played SATS for 58 points in #WordsWithZaps, using all 7 tiles for a +42 bonus.",
    );
    expect(first({ zapBonus: 21, bonusWords: ["sats"] })).toBe(
      "I just played SATS for 58 points in #WordsWithZaps, a bonus word worth double.",
    );
    expect(first({ bonusWords: ["HODL"] })).toBe(
      "I just played SATS for 58 points in #WordsWithZaps, with the bonus word HODL worth double.",
    );
    expect(first({ zapBonus: 21 })).toBe("I just played SATS for 58 points in #WordsWithZaps and hit a zap square for +21.");
    expect(first({ zapBonus: 42 })).toBe("I just played SATS for 58 points in #WordsWithZaps and hit 2 zap squares for +42.");
    expect(first({ bingo: false, zapBonus: 0, bonusWords: [] })).toBe("I just played SATS for 58 points in #WordsWithZaps.");
    expect(first({ bingo: true }, true)).toBe("⚡️ ZAPATHON! I just played SATS for 58 points, using all 7 tiles for a +42 bonus.");
  });

  it("keeps the phrase the move history reads times from", () => {
    for (const extra of [{ bingo: true }, { zapBonus: 21 }, { bonusWords: ["SATS"] }]) {
      const text = buildTurnShareText(
        { word: "SATS", points: 58, isFirstMove: false, kind: "move", ...extra },
        { gameLink: LINK },
      );
      expect(text).toContain("played SATS for 58 points");
    }
  });

  it("covers passes and swaps", () => {
    expect(
      buildTurnShareText(
        { word: "", points: 0, isFirstMove: false, kind: "skip", skipReason: "swap" },
        { opponentNpub: NPUB, gameLink: LINK },
      ),
    ).toBe(`I just swapped tiles in #WordsWithZaps.\n\nOver to you, nostr:${NPUB}!\n\n${LINK}`);
    expect(
      buildTurnShareText(
        { word: "", points: 0, isFirstMove: true, kind: "skip", skipReason: "pass" },
        { gameLink: LINK },
      ),
    ).toContain("I passed, you move first!");
  });
});

describe("turn zap memo", () => {
  it("builds a concise move memo with word and points", () => {
    expect(
      buildTurnZapMessage({ word: "OCEAN", points: 18, isFirstMove: false, kind: "move" }),
    ).toBe("Played OCEAN for 18 points in #WordsWithZaps — your turn!");
    expect(
      buildTurnZapMessage({ word: "A", points: 1, isFirstMove: true, kind: "move" }),
    ).toBe("Challenged you to #WordsWithZaps! Played A for 1 point.");
  });

  it("covers swaps and passes", () => {
    expect(
      buildTurnZapMessage({ word: "", points: 0, isFirstMove: false, kind: "skip", skipReason: "swap" }),
    ).toBe("Swapped tiles in #WordsWithZaps — over to you!");
    expect(
      buildTurnZapMessage({ word: "", points: 0, isFirstMove: false, kind: "skip", skipReason: "pass" }),
    ).toBe("Passed my turn in #WordsWithZaps — over to you!");
    expect(
      buildTurnZapMessage({ word: "", points: 0, isFirstMove: true, kind: "skip", skipReason: "swap" }),
    ).toBe("Challenged you to #WordsWithZaps! Swapped tiles — you move first.");
  });

  it("appends the game link on a single line without duplicating it", () => {
    expect(formatTurnZapComment("Played OCEAN\n\nfor 18 points!", LINK)).toBe(
      `Played OCEAN for 18 points! ${LINK}`,
    );
    expect(formatTurnZapComment(`Open ${LINK}`, LINK)).toBe(`Open ${LINK}`);
    expect(formatTurnZapComment("   ", LINK)).toBe(LINK);
    expect(formatTurnZapComment(buildThreadReplyZapComment("move"), LINK)).toBe(
      `Your turn in #WordsWithZaps! ${LINK}`,
    );
  });

  it("falls back to the site URL when there is no game link", () => {
    expect(formatTurnZapComment("Played OCEAN for 18 points!")).toBe(
      "Played OCEAN for 18 points! https://wordswithzaps.top",
    );
    expect(formatTurnZapComment("Played OCEAN\n\nfor 18 points!")).toBe(
      "Played OCEAN for 18 points! https://wordswithzaps.top",
    );
    expect(formatTurnZapComment("   ")).toBe("https://wordswithzaps.top");
    expect(formatTurnZapComment("See https://wordswithzaps.top")).toBe(
      "See https://wordswithzaps.top",
    );
  });

  it("builds a short non-duplicating zap comment when paired with a thread reply", () => {
    expect(buildThreadReplyZapComment("move")).toBe("Your turn in #WordsWithZaps!");
    expect(buildThreadReplyZapComment("skip")).toBe("Over to you in #WordsWithZaps!");
  });
});
