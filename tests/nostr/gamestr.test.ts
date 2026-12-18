import { beforeEach, describe, expect, it, vi } from "vitest";

const published: { kind: number; content: string; tags: string[][] }[] = [];

vi.mock("../../src/nostr/client", () => ({
  getCurrentUser: () => ({ pubkey: "a".repeat(64) }),
  createEvent: (kind: number, content: string, tags: string[][]) => ({ kind, content, tags, id: "evt" }),
  publishEvent: async (event: { kind: number; content: string; tags: string[][] }) => {
    published.push(event);
    return new Set(["wss://relay.example"]);
  },
}));

import { clearGamestrCache, updateGamestrAfterGame } from "../../src/nostr/gamestr";

const tag = (tags: string[][], name: string) => tags.find((t) => t[0] === name);

describe("updateGamestrAfterGame", () => {
  beforeEach(() => {
    published.length = 0;
    clearGamestrCache();
  });

  it("sends the i and k tags the Gamestr NIP requires", async () => {
    await updateGamestrAfterGame("g1", "win", 300, "zaps", 42);
    const { tags } = published[0];
    expect(tag(tags, "i")).toEqual(["i", "https://wordswithzaps.top"]);
    expect(tag(tags, "k")).toEqual(["k", "web"]);
    expect(tag(tags, "state")).toEqual(["state", "active"]);
  });

  it("puts prize IDs in the achievements tag", async () => {
    await updateGamestrAfterGame("g2", "win", 300, "zaps", 42, ["wordsmith-1", "challenger-1"]);
    expect(tag(published[0].tags, "achievements")).toEqual(["achievements", "wordsmith-1,challenger-1"]);
  });

  it("leaves out the achievements tag when there are none", async () => {
    await updateGamestrAfterGame("g3", "loss", 200, "word", 10);
    expect(tag(published[0].tags, "achievements")).toBeUndefined();
  });
});
