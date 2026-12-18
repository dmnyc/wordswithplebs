import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/nostr/client", () => ({ createEvent: vi.fn(), publishEvent: vi.fn() }));

import { prizePostTags } from "../../src/nostr/prizeShare";
import { PRIZE_FAMILY_BY_ID } from "../../src/prizes/catalog";
import { prizeFullName, prizeShareText } from "../../src/utils/prizeCard";

describe("prize tile posts", () => {
  it("starts with the tile's full name, its goal and the link", () => {
    const text = prizeShareText({ family: "challenger", level: 2 }, "https://wordswithzaps.top");
    expect(text).toBe(
      "I earned the Challenger Level 2 prize tile in #WordsWithZaps.\n\n" +
        "Finish 10 games against 3 or more people.\n\nhttps://wordswithzaps.top",
    );
  });

  it("names Get Good levels by their own name and the family level", () => {
    expect(prizeFullName(PRIZE_FAMILY_BY_ID["get-good"], 2)).toBe("Word Nerd (Get Good Level 2)");
  });

  it("tags the app hashtag once, other hashtags, the image and the client", () => {
    const media = { url: "https://b.example/x.png", sha256: "ab", size: 1, mime: "image/png", dim: "1200x630", alt: "a" };
    const tags = prizePostTags("Look #WordsWithZaps #nostr", media);
    expect(tags.filter((t) => t[0] === "t")).toEqual([["t", "wordswithzaps"], ["t", "nostr"]]);
    expect(tags.some((t) => t[0] === "imeta" && t[1] === "url https://b.example/x.png")).toBe(true);
    expect(tags[tags.length - 1]).toEqual(["client", "Words With Zaps"]);
  });
});
