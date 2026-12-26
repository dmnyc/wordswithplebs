import { describe, expect, it, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  uploadToBlossom: vi.fn(),
}));
vi.mock("../../src/nostr/blossom", () => ({
  DEFAULT_BLOSSOM_SERVER: "https://blossom.band",
  uploadToBlossom: mocks.uploadToBlossom,
}));

import { imetaTag, uploadMoveCard, withMediaLine } from "../../src/nostr/moveCardPost";
import type { MoveCardData } from "../../src/utils/moveCard";

const DATA: MoveCardData = {
  word: "ZAP",
  points: 34,
  board: { "8,6": "Z", "8,7": "A", "8,8": "P" },
  placed: [{ x: 8, y: 6 }],
  playerName: "Daniel",
  opponentName: "Tico",
  playerScore: 61,
  opponentScore: 74,
};
const HASH = "a".repeat(64);

describe("move image on move posts", () => {
  beforeEach(() => {
    mocks.uploadToBlossom.mockReset();
  });

  it("puts the image above the game link, or at the end without one", () => {
    const text = "I just played ZAP for 34 points.\n\nIt's your turn!\n\nhttps://wordswithzaps.top/?gameId=1";
    expect(withMediaLine(text, "https://img/x.png", "https://wordswithzaps.top/?gameId=1")).toBe(
      "I just played ZAP for 34 points.\n\nIt's your turn!\n\nhttps://img/x.png\n\nhttps://wordswithzaps.top/?gameId=1",
    );
    expect(withMediaLine("gg\n", "https://img/x.png")).toBe("gg\n\nhttps://img/x.png");
  });

  it("describes the image with a NIP-92 imeta tag", () => {
    expect(
      imetaTag({ url: "https://img/x.png", sha256: HASH, size: 9, mime: "image/png", dim: "1200x630", alt: "Played ZAP" }),
    ).toEqual(["imeta", "url https://img/x.png", "m image/png", `x ${HASH}`, "size 9", "dim 1200x630", "alt Played ZAP"]);
  });

  it("adds the blurhash before the alt text when there is one", () => {
    expect(
      imetaTag({
        url: "https://img/x.png",
        sha256: HASH,
        size: 9,
        mime: "image/png",
        dim: "1200x630",
        alt: "Played ZAP",
        blurhash: "LFBWVn~pM|Mxt7t7WBIVD*RjoJt7",
      }),
    ).toEqual([
      "imeta",
      "url https://img/x.png",
      "m image/png",
      `x ${HASH}`,
      "size 9",
      "dim 1200x630",
      "blurhash LFBWVn~pM|Mxt7t7WBIVD*RjoJt7",
      "alt Played ZAP",
    ]);
  });

  it("returns the uploaded image with alt text", async () => {
    mocks.uploadToBlossom.mockResolvedValue({ url: "https://npub.blossom.band/a.png", sha256: HASH, size: 3 });

    const media = await uploadMoveCard(new Blob(["png"], { type: "image/png" }), DATA);

    expect(media).toEqual({
      url: "https://npub.blossom.band/a.png",
      sha256: HASH,
      size: 3,
      mime: "image/png",
      dim: "1200x630",
      alt: "Daniel played ZAP for 34 points in Words With Zaps. Score: Daniel 61, Tico 74.",
    });
  });

  it("throws when the upload fails or takes too long, so the post goes out without it", async () => {
    mocks.uploadToBlossom.mockRejectedValue(new Error("Upload failed: 401"));
    await expect(uploadMoveCard(new Blob(["png"]), DATA)).rejects.toThrow("Upload failed: 401");

    mocks.uploadToBlossom.mockImplementation(
      (_blob: Blob, opts: { signal: AbortSignal }) =>
        new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    await expect(uploadMoveCard(new Blob(["png"]), DATA, 20)).rejects.toThrow("timed out");
  });
});
