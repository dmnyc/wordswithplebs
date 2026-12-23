/**
 * The vendored nspam.js against the model's own reference cases (from
 * Sidecar's test/nspam.test.js): a port that drifts from the training
 * pipeline anywhere moves a score here.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import "../../src/vendor/nspam.js";
import { judgeNotes, judgeSpam, NSPAM_LABEL, type NspamApi } from "../../src/nostr/spam";
import type { Notification } from "../../src/stores/notificationStore";

const ROOT = join(__dirname, "..", "..");
const N = globalThis.SidecarNspam as NspamApi & {
  casefold(s: string): string;
  bucket(token: string): { index: number; sign: number };
  wordGrams(s: string): string[];
  charGrams(s: string): string[];
};
const bin = readFileSync(join(ROOT, "public", "models", "nspam.bin"));
const MODEL = N.load(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length) as ArrayBuffer);

interface ParityCase {
  label: number;
  notes: { content: string; tags?: string[][]; created_at?: number }[];
  expected_raw_score: number;
  expected_calibrated_score: number;
}
const lines = <T>(f: string): T[] =>
  readFileSync(join(__dirname, "..", "fixtures", "nspam", f), "utf8")
    .trim()
    .split("\n")
    .map((l: string) => JSON.parse(l) as T);

function buckets(grams: string[]) {
  const m = new Map<number, number>();
  for (const g of grams) {
    const { index, sign } = N.bucket(g);
    m.set(index, (m.get(index) ?? 0) + sign);
  }
  return [...m]
    .filter(([, v]) => v)
    .sort((a, b) => a[0] - b[0])
    .map(([index, value]) => ({ index, value }));
}

describe("nspam (vendored)", () => {
  it("is the model the vendor note records, byte for byte", () => {
    const sha = createHash("sha256").update(bin).digest("hex");
    expect(sha).toBe("67e3f69c5bcde9e5ec14d68382665aa3f5d72b6deed8d9235dd2d110e7b642c8");
    expect(readFileSync(join(ROOT, "src", "vendor", "README.md"), "utf8")).toContain(sha);
  });

  it("hashes every token to the buckets and signs scikit-learn gives it", () => {
    type HashCase = {
      token: string;
      word_buckets: { index: number; value: number }[];
      char_wb_buckets: { index: number; value: number }[];
    };
    const cases = lines<HashCase>("hash_fixtures.jsonl");
    expect(cases.length).toBeGreaterThanOrEqual(10);
    const sorted = (a: { index: number }[]) => a.slice().sort((x, y) => x.index - y.index);
    for (const c of cases) {
      expect(buckets(N.wordGrams(c.token)).slice(0, 32)).toEqual(sorted(c.word_buckets));
      expect(buckets(N.charGrams(c.token)).slice(0, 32)).toEqual(sorted(c.char_wb_buckets));
    }
  });

  it("scores every reference bundle as the trained model did", () => {
    const cases = lines<ParityCase>("parity_fixtures.jsonl");
    expect(cases).toHaveLength(50);
    for (const c of cases) {
      const r = N.score(MODEL, c.notes as never)!;
      expect(Math.abs(r.raw - c.expected_raw_score) / Math.max(1e-12, c.expected_raw_score)).toBeLessThan(1e-9);
      expect(Math.abs(r.score - c.expected_calibrated_score)).toBeLessThan(1e-9);
    }
  });

  it("folds case as Python does", () => {
    expect(N.casefold("Straße")).toBe("strasse");
    expect(N.casefold("GM")).toBe("gm");
  });
});

describe("judgeSpam", () => {
  const cases = lines<ParityCase>("parity_fixtures.jsonl");
  // Each reference bundle as one author's game-thread notifications.
  const asNotifications = (c: ParityCase, author: string): Notification[] =>
    c.notes.map((note, i) => ({
      id: `${author}-${i}`,
      type: "thread",
      fromPubkey: author,
      content: note.content,
      tags: note.tags?.length ? note.tags : [["e", "f".repeat(64)]],
      createdAt: note.created_at ?? 1_700_000_000 + i,
      read: false,
    }));
  const bot = cases.find((c) => c.label === 1 && c.expected_calibrated_score >= NSPAM_LABEL)!;
  const person = cases.find((c) => c.label === 0 && c.expected_calibrated_score < 0.1)!;

  it("marks a stranger the model is sure is a bot, and leaves people alone", () => {
    const notes = [...asNotifications(bot, "bot"), ...asNotifications(person, "person")];
    const spam = judgeSpam(notes, () => false, N, MODEL);
    expect(notes.filter((n) => n.fromPubkey === "bot").every((n) => spam.has(n.id))).toBe(true);
    expect(notes.some((n) => n.fromPubkey === "person" && spam.has(n.id))).toBe(false);
  });

  it("never judges vouched people (you, follows, opponents)", () => {
    const notes = asNotifications(bot, "opponent");
    expect(judgeSpam(notes, (pk) => pk === "opponent", N, MODEL).size).toBe(0);
  });

  it("fails open with no model, and never judges zaps", () => {
    expect(judgeSpam(asNotifications(bot, "bot"), () => false, null, null).size).toBe(0);
    const zaps = asNotifications(bot, "bot").map((n) => ({ ...n, type: "zap" as const }));
    expect(judgeSpam(zaps, () => false, N, MODEL).size).toBe(0);
  });

  it("catches spam seen in real game threads, and not a real reply", () => {
    const reply = (id: string, content: string) => ({
      id,
      pubkey: id,
      created_at: 1_766_000_000,
      kind: 1,
      tags: [["e", "f".repeat(64), "", "root"], ["p", "a".repeat(64)]],
      content,
    });
    const spam = judgeNotes(
      [
        reply("scam", "🚨 Wallet Snapshot Ready:\nVerify your on-chain activity to claim your allocation.\n\nParticipate:\nhttps://example.com/?ref=b9mhic"),
        reply("person", "I shall consider it"),
      ],
      N,
      MODEL,
    );
    expect([...spam]).toEqual(["scam"]);
  });
});
