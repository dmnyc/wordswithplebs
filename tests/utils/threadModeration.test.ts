import { describe, expect, it } from "vitest";
import { collectMuteTags, emptyMuteSet } from "../../src/utils/mute";
import { withoutMuted } from "../../src/utils/threadModeration";

const post = (id: string, pubkey: string, content = "I just played ZAP") => ({
  id,
  pubkey,
  content,
  tags: [["t", "wordswithzaps"]],
});
const posts = [
  post("1", "me"),
  post("2", "opponent"),
  post("3", "stranger", "claim your airdrop"),
  post("4", "friend", "good game"),
];
const shown = (tags: string[][]) =>
  withoutMuted(posts, collectMuteTags(tags, emptyMuteSet()), "me", new Set(["me", "opponent"]))
    .map((p) => p.id)
    .join("");

describe("muting in a game thread", () => {
  it("shows everything with nothing muted", () => {
    expect(shown([])).toBe("1234");
  });
  it("hides people you muted, even an opponent, but never you", () => {
    expect(shown([["p", "stranger"], ["p", "opponent"], ["p", "me"]])).toBe("14");
  });
  it("hides strangers' posts with a muted word", () => {
    expect(shown([["word", "airdrop"]])).toBe("124");
  });
  it("keeps the players' moves when a word or hashtag in them is muted", () => {
    expect(shown([["t", "wordswithzaps"], ["word", "zap"]])).toBe("12");
  });
});
