import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const map = vi.hoisted(() => {
  const m = new Map<string, string>();
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    },
  });
  return m;
});
const { decryptOwnList } = vi.hoisted(() => ({ decryptOwnList: vi.fn() }));
vi.mock("../../src/nostr/moderation", () => ({
  decryptOwnList,
  fetchLatestList: async (_pk: string, kind: number) =>
    kind === 10000 ? { id: "list1", tags: [["p", "c".repeat(64)]], content: "cipher" } : null,
}));

import {
  beginSignerCheck,
  endSignerCheck,
  getLateSignerAnswers,
  signerConfirmed,
  waitForSignerCheck,
} from "../../src/nostr/signerCheck";
import { getModeration, loadModeration } from "../../src/stores/moderationStore";

const ME = "a".repeat(64);
const OTHER = "b".repeat(64);

beforeEach(() => {
  map.clear();
  decryptOwnList.mockReset().mockResolvedValue([["p", "d".repeat(64)]]);
});
afterEach(() => endSignerCheck());

describe("signer check", () => {
  it("lets reads go ahead when no check is running", async () => {
    expect(await signerConfirmed(ME)).toBe(true);
    await expect(waitForSignerCheck()).resolves.toBeUndefined();
  });

  it("is false for the remembered account when the signer names another", async () => {
    const check = beginSignerCheck(ME);
    const waiting = signerConfirmed(ME);
    check.answer(OTHER);
    expect(await waiting).toBe(false);
    expect(await signerConfirmed(OTHER)).toBe(true);
  });

  it("fails what was waiting, then lets a read the person asks for through", async () => {
    const check = beginSignerCheck(ME);
    const read = waitForSignerCheck();
    check.fail();
    await expect(read).rejects.toThrow("hasn't confirmed");
    await expect(waitForSignerCheck()).resolves.toBeUndefined();
    expect(await signerConfirmed(ME)).toBe(false); // nothing automatic
  });

  it("counts a late yes for the same account only", async () => {
    const before = getLateSignerAnswers();
    const check = beginSignerCheck(ME);
    check.fail();
    check.answer(OTHER);
    expect(getLateSignerAnswers()).toBe(before);
    check.answer(ME);
    expect(getLateSignerAnswers()).toBe(before + 1);
    expect(await signerConfirmed(ME)).toBe(true);
  });

  it("ignores an answer from a session that has ended", async () => {
    const check = beginSignerCheck(ME);
    const waiting = signerConfirmed(ME);
    endSignerCheck();
    expect(await waiting).toBe(false);
    check.answer(OTHER);
    expect(await signerConfirmed(ME)).toBe(true);
  });
});

describe("private mutes", () => {
  it("applies the public half at once and reads the private half after the signer answers", async () => {
    const check = beginSignerCheck(ME);
    const load = loadModeration(ME);
    await vi.waitFor(() => expect(getModeration().mute.pubkeys.has("c".repeat(64))).toBe(true));
    expect(decryptOwnList).not.toHaveBeenCalled();
    check.answer(ME);
    await load;
    expect(decryptOwnList).toHaveBeenCalledTimes(1);
    expect(getModeration().mute.pubkeys.has("d".repeat(64))).toBe(true);
  });

  it("aren't read when the signer doesn't confirm, and are on the next load", async () => {
    beginSignerCheck(ME).fail();
    await loadModeration(ME);
    expect(decryptOwnList).not.toHaveBeenCalled();
    endSignerCheck();
    await loadModeration(ME);
    expect(decryptOwnList).toHaveBeenCalledTimes(1);
  });
});
