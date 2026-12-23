import { describe, expect, it } from "vitest";
import {
  listGameZaps,
  summarizeGameZaps,
  zapLineComment,
  zapsOutsidePosts,
} from "../../src/nostr/gameZapTotals";
import type { LocalZapMeta } from "../../src/wallet/zapHistory";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

function receipt(
  id: string,
  sender: string,
  recipient: string,
  invoice: string,
  extraReqTags: string[][] = [],
) {
  return {
    id,
    tags: [
      ["p", recipient],
      ["bolt11", invoice],
      ["description", JSON.stringify({ pubkey: sender, tags: [["p", recipient], ...extraReqTags] })],
    ],
  };
}

describe("summarizeGameZaps", () => {
  it("totals zaps between the two players by sender", () => {
    const totals = summarizeGameZaps(
      [
        receipt("1", A, B, "lnbc21u1aaa"), // 2,100 sats
        receipt("2", A, B, "lnbc1u1bbb"), // 100 sats
        receipt("3", B, A, "lnbc5u1ccc"), // 500 sats
      ],
      [A, B],
    );
    expect(totals).toEqual({
      sats: 2700,
      count: 3,
      bySender: { [A]: { sats: 2200, count: 2 }, [B]: { sats: 500, count: 1 } },
    });
  });

  it("ignores outsiders, self-zaps, duplicates and unreadable receipts", () => {
    const totals = summarizeGameZaps(
      [
        receipt("1", A, B, "lnbc1u1aaa"),
        receipt("1", A, B, "lnbc1u1aaa"), // same id
        receipt("2", A, B, "lnbc1u1aaa"), // same invoice, other relay copy
        receipt("3", C, A, "lnbc1u1ddd"), // spectator
        receipt("4", A, A, "lnbc1u1eee"), // self
        receipt("5", A, C, "lnbc1u1fff"), // to someone else
        { id: "6", tags: [["description", "not json"]] },
      ],
      [A, B],
    );
    expect(totals.count).toBe(1);
    expect(totals.sats).toBe(100);
  });

  it("falls back to the zap request amount when the invoice has none", () => {
    const totals = summarizeGameZaps([receipt("1", B, A, "lnbc1zzz", [["amount", "21000"]])], [A, B]);
    expect(totals.sats).toBe(21);
  });

  it("adds my own zaps that have no public receipt, once", () => {
    const records: LocalZapMeta[] = [
      { type: "outgoing", pubkey: B, gameId: "g1", amountSats: 500, timestamp: 1, invoice: "lnbc5u1ggg" },
      // Already counted from its receipt.
      { type: "outgoing", pubkey: B, gameId: "g1", amountSats: 100, timestamp: 2, invoice: "lnbc1u1aaa" },
      // Another game, another person, and incoming: all skipped.
      { type: "outgoing", pubkey: B, gameId: "g2", amountSats: 900, timestamp: 3, invoice: "lnbc9u1hhh" },
      { type: "outgoing", pubkey: C, gameId: "g1", amountSats: 900, timestamp: 4, invoice: "lnbc9u1iii" },
      { type: "incoming", pubkey: B, gameId: "g1", amountSats: 900, timestamp: 5, invoice: "lnbc9u1jjj" },
    ];
    const totals = summarizeGameZaps([receipt("1", A, B, "lnbc1u1aaa")], [A, B], {
      me: A,
      records,
      gameId: "g1",
    });
    expect(totals.bySender[A]).toEqual({ sats: 600, count: 2 });
    expect(totals.count).toBe(2);
  });

  it("is empty when nobody zapped", () => {
    expect(summarizeGameZaps([], [A, B])).toEqual({ sats: 0, count: 0, bySender: {} });
  });
});

describe("zaps in the game thread", () => {
  const withRequest = (id: string, req: Record<string, unknown>, tags: string[][] = []) => ({
    id,
    created_at: 999,
    tags: [
      ["p", B],
      ["bolt11", `lnbc1u1${id}`],
      ["description", JSON.stringify({ pubkey: A, tags, ...req })],
    ],
  });

  it("lists zaps oldest first with message, time and post", () => {
    const zaps = listGameZaps(
      [
        withRequest("late", { created_at: 20, content: " Nice! " }, [["e", "post1"]]),
        withRequest("early", { created_at: 10 }),
        withRequest("undated", {}),
      ],
      [A, B],
    );
    expect(zaps.map((z) => z.id)).toEqual(["early", "late", "undated"]);
    expect(zaps[1]).toMatchObject({
      sender: A,
      recipient: B,
      sats: 100,
      comment: "Nice!",
      createdAt: 20,
      noteIds: ["post1"],
    });
    expect(zaps[2].createdAt).toBe(999);
  });

  it("gives a line only to zaps that aren't on a post shown in the thread", () => {
    const zaps = listGameZaps(
      [
        withRequest("onpost", { created_at: 1 }, [["e", "post1"]]),
        withRequest("elsewhere", { created_at: 2 }, [["e", "gone"]]),
        withRequest("profile", { created_at: 3 }),
      ],
      [A, B],
    );
    expect(zapsOutsidePosts(zaps, new Set(["post1"])).map((z) => z.id)).toEqual([
      "elsewhere",
      "profile",
    ]);
  });

  it("doesn't repeat my own receipt-less zaps that are on a post", () => {
    const rec = (n: number, extra: Partial<LocalZapMeta>): LocalZapMeta => ({
      type: "outgoing",
      pubkey: B,
      gameId: "g1",
      amountSats: 100 * n,
      timestamp: n,
      invoice: `lnbc${n}u1local${n}`,
      ...extra,
    });
    const zaps = listGameZaps([], [A, B], {
      me: A,
      gameId: "g1",
      records: [
        rec(1, { noteId: "post1" }), // on a post
        rec(2, { noteId: null }), // not on one
        rec(3, {}), // older record that matches a post I zapped
        rec(9, {}), // older record that doesn't
      ],
    });
    const lines = zapsOutsidePosts(zaps, new Set(["post1", "post2"]), { post2: 300, other: 900 });
    expect(lines.map((z) => z.sats)).toEqual([200, 900]);
  });

  it("drops the game link from a zap's message", () => {
    expect(zapLineComment("QUIZ for 48 points\n\nhttps://www.wordswithzaps.top/?gameId=x&p=y")).toBe(
      "QUIZ for 48 points",
    );
    expect(zapLineComment(undefined)).toBe("");
  });
});
