import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { listsPubkey } from "../../src/hooks/useIsAnnouncer";

const KEY = "ab".repeat(32);

describe("listsPubkey", () => {
  it("finds a key under any name", () => {
    expect(listsPubkey({ names: { a: "c".repeat(64), b: KEY.toUpperCase() } }, KEY)).toBe(true);
    expect(listsPubkey({ names: { a: "c".repeat(64) } }, KEY)).toBe(false);
  });

  it("says no to anything unreadable", () => {
    for (const file of [null, undefined, "", {}, { names: null }, { names: { a: 1 } }]) {
      expect(listsPubkey(file, KEY)).toBe(false);
    }
  });

  it("the site's own file holds hex keys, not npubs", () => {
    const file = JSON.parse(readFileSync("public/.well-known/nostr.json", "utf8"));
    const keys = Object.values(file.names);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{64}$/);
  });
});
