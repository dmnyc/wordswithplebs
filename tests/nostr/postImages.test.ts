import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetchOwnEvents: vi.fn(), sign: vi.fn(async () => {}), pubkey: "" }));
vi.mock("@nostr-dev-kit/ndk", () => ({
  NDKEvent: class {
    sign = mocks.sign;
    rawEvent = () => ({ id: "auth" });
  },
}));
vi.mock("../../src/nostr/client", () => ({
  getNDK: () => ({ signer: {} }),
  getCurrentUser: () => ({ pubkey: mocks.pubkey }),
  fetchOwnEvents: mocks.fetchOwnEvents,
}));

import { getStagedImages, removeStagedImages, stageImage, updateStagedImage, withImageLinks, cleanAlt } from "../../src/composer/stagedImages";
import { serversFromList, uploadStagedImage, uploadStagedImages, withImageExtension } from "../../src/nostr/postImages";
import { imetaTag } from "../../src/nostr/moveCardPost";
import { imageAlts } from "../../src/utils/noteContent";
import { parentOf } from "../../src/nostr/threadReply";

const fetchMock = vi.fn();
let uploads: string[] = [];
const picture = (body = "gif") => ({ blob: new Blob([body], { type: "image/gif" }), name: "spock.gif", width: 320, height: 240 });
let player = 0;

beforeEach(() => {
  // A new player each time: server lists are remembered per player.
  mocks.pubkey = String(++player).padStart(64, "0");
  mocks.fetchOwnEvents.mockReset().mockResolvedValue([]);
  mocks.sign.mockClear();
  uploads = [];
  fetchMock.mockReset().mockImplementation(async (url: string, init: { headers: Record<string, string> }) => {
    uploads.push(url);
    const sha256 = init.headers["X-SHA-256"];
    return new Response(JSON.stringify({ url: `${new URL(url).origin}/${sha256}`, sha256, size: 3 }));
  });
  vi.stubGlobal("fetch", fetchMock);
  removeStagedImages("d", getStagedImages("d").map((i) => i.id));
});

describe("images in a reply", () => {
  it("uploads to your own server first and describes the picture", async () => {
    mocks.fetchOwnEvents.mockResolvedValue([{ created_at: 1, tags: [["server", "https://mine.example/"]] }]);
    stageImage("d", picture());
    updateStagedImage("d", getStagedImages("d")[0].id, { alt: "  Spock, unimpressed \n" });
    const [media] = await uploadStagedImages("d");
    expect(uploads).toEqual(["https://mine.example/upload"]);
    expect(media.url).toMatch(/^https:\/\/mine\.example\/[0-9a-f]{64}\.gif$/);
    const tag = imetaTag(media);
    expect(tag).toContain("dim 320x240");
    expect(tag[tag.length - 1]).toBe("alt Spock, unimpressed");
    expect(imageAlts([tag]).get(media.url)).toBe("Spock, unimpressed");
  });

  it("falls back to blossom.band with one signature, and leaves out an empty description", async () => {
    mocks.fetchOwnEvents.mockResolvedValue([{ created_at: 1, tags: [["server", "https://full.example"]] }]);
    fetchMock.mockImplementationOnce(async (url: string) => {
      uploads.push(url);
      return new Response("", { status: 413 });
    });
    stageImage("d", picture());
    const [media] = await uploadStagedImages("d");
    expect(uploads).toEqual(["https://full.example/upload", "https://blossom.band/upload"]);
    expect(mocks.sign).toHaveBeenCalledTimes(1);
    expect(imetaTag(media).some((v) => v.startsWith("alt"))).toBe(false);
  });

  it("stops the post when a picture fails, and doesn't upload the first one twice", async () => {
    stageImage("d", picture("one"));
    stageImage("d", picture("two"));
    const works = fetchMock.getMockImplementation()!;
    let calls = 0;
    fetchMock.mockImplementation(async (...args: unknown[]) => {
      if (++calls === 2) return new Response("", { status: 500, headers: { "x-reason": "busy" } });
      return works(...args);
    });
    await expect(uploadStagedImages("d")).rejects.toThrow("Upload failed: 500 (busy)");
    expect(getStagedImages("d")).toHaveLength(2);
    expect(await uploadStagedImages("d")).toHaveLength(2);
    expect(calls).toBe(3);
  });

  it("uploads one picture early, and Post uses that link", async () => {
    stageImage("d", picture("one"));
    stageImage("d", picture("two"));
    const [first] = getStagedImages("d");
    await uploadStagedImage("d", first.id);
    const [now, later] = getStagedImages("d");
    expect(now.uploaded?.url).toMatch(/\.gif$/);
    expect(now.uploading).toBe(false);
    expect(later.uploaded).toBeUndefined();
    const media = await uploadStagedImages("d");
    expect(media[0].url).toBe(now.uploaded?.url);
    expect(uploads).toHaveLength(2);
  });

  it("waits for an early upload still under way instead of sending it twice", async () => {
    stageImage("d", picture());
    const early = uploadStagedImage("d", getStagedImages("d")[0].id);
    expect(getStagedImages("d")[0].uploading).toBe(true);
    const [media] = await Promise.all([uploadStagedImages("d"), early]);
    expect(media).toHaveLength(1);
    expect(uploads).toHaveLength(1);
  });

  it("keeps a picture whose early upload failed, ready to try again", async () => {
    stageImage("d", picture());
    const { id } = getStagedImages("d")[0];
    fetchMock.mockImplementationOnce(async () => new Response("", { status: 500 }));
    await expect(uploadStagedImage("d", id)).rejects.toThrow("Upload failed: 500");
    expect(getStagedImages("d")[0]).toMatchObject({ id, uploading: false });
    await uploadStagedImage("d", id);
    expect(getStagedImages("d")[0].uploaded).toBeDefined();
  });

  it("allows four pictures and keeps each draft's own", () => {
    for (let i = 0; i < 4; i++) expect(stageImage("d", picture())).toBe(true);
    expect(stageImage("d", picture())).toBe(false);
    expect(getStagedImages("other")).toHaveLength(0);
  });

  it("puts links after the words, and works with no words", () => {
    expect(withImageLinks("gg", ["https://a/1.png", "https://a/2.png"])).toBe("gg\n\nhttps://a/1.png\nhttps://a/2.png");
    expect(withImageLinks("", ["https://a/1.png"])).toBe("https://a/1.png");
    expect(withImageLinks("gg", [])).toBe("gg");
  });

  it("only uses https servers, once each, and gives links an image ending", () => {
    expect(
      serversFromList([["server", "https://a.example/"], ["server", "http://b.example"], ["server", "https://a.example"], ["server", "nope"]]),
    ).toEqual(["https://a.example"]);
    expect(withImageExtension("https://a/x.webp", "image/webp")).toBe("https://a/x.webp");
    expect(withImageExtension("https://a/x", "image/jpeg")).toBe("https://a/x.jpg");
  });

  it("never cuts a description through an emoji", () => {
    expect(cleanAlt("🖖".repeat(2001))).toBe("🖖".repeat(2000));
  });
});

describe("parentOf", () => {
  const id = (c: string) => c.repeat(64);
  it("reads the reply, then the root, then the older unmarked style", () => {
    const root = ["e", id("a"), "", "root", id("1")];
    expect(parentOf([root, ["e", id("b"), "", "reply", id("2")]])).toEqual({ id: id("b"), pubkey: id("2") });
    expect(parentOf([root])).toEqual({ id: id("a"), pubkey: id("1") });
    expect(parentOf([["e", id("a")], ["e", id("c")], ["e", id("d"), "", "mention"]])).toEqual({ id: id("c"), pubkey: undefined });
    expect(parentOf([["p", id("1")], ["e", "junk"]])).toBeNull();
  });
});
