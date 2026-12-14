import { describe, expect, it } from "vitest";
import { revealTiles } from "../../src/components/PrizeReveal";

describe("prize reveal", () => {
  it("shows the highest new level per family, in catalog order", () => {
    const tiles = revealTiles(["zapathon-1", "wordsmith-1", "wordsmith-2", "nope-9"]);
    expect(tiles.map((t) => [t.family.id, t.level, t.info.name])).toEqual([
      ["wordsmith", 2, "Wordsmith Level 2"],
      ["zapathon", 1, "Zapathon Level 1"],
    ]);
  });

  it("shows nothing when there's nothing new", () => {
    expect(revealTiles([])).toEqual([]);
  });
});
