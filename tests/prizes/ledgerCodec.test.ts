import { describe, expect, it } from "vitest";
import { MAX_ENCODED_LEDGER, decodeLedger, encodeLedger } from "../../src/prizes/ledgerCodec";
import { emptyLedger, type PrizeLedger } from "../../src/prizes/ledger";

const hex = (n: number) => n.toString(16).padStart(64, "0");

/** A ledger of `count` settled games against 40 different opponents. */
function bigLedger(count: number): PrizeLedger {
  const l = emptyLedger();
  for (let i = 0; i < count; i++) {
    l.games[crypto.randomUUID()] = {
      source: "people",
      opponent: hex(i % 40),
      moves: {},
      passOrSwapTurns: [],
      finish: "played-out",
      outcome: i % 2 ? "won" : "lost",
      endedAt: 1_800_000_000 + i * 3600,
      totals: { moves: 12, sevens: i % 5 ? 0 : 1, best: 40 + (i % 60), corners: i % 3, words: { ZAP: 1 }, passOrSwaps: i % 4 },
    };
  }
  l.earned = { "wordsmith-1": 1_800_000_000, "zapathon-1": 1_800_000_100 };
  return l;
}

describe("ledger codec", () => {
  it("round-trips a ledger", async () => {
    const l = bigLedger(3);
    l.unseen = ["zapathon-1"];
    const text = await encodeLedger(l);
    expect(text.startsWith("gz:")).toBe(true);
    expect(await decodeLedger(text)).toEqual(l);
  });

  it("reads plain JSON, and refuses garbage or newer versions", async () => {
    const l = bigLedger(1);
    expect(await decodeLedger(JSON.stringify(l))).toEqual(l);
    expect(await decodeLedger("gz:not base64!")).toBeNull();
    expect(await decodeLedger('{"v":2,"games":{}}')).toBeNull();
  });

  it("fits 1,000 finished games under the NIP-44 limit", async () => {
    const text = await encodeLedger(bigLedger(1000));
    expect(text.length).toBeLessThan(MAX_ENCODED_LEDGER);
  });
});
