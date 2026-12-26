import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import NDK, { NDKPrivateKeySigner } from "@nostr-dev-kit/ndk";
import { generateSecretKey, getPublicKey, verifyEvent } from "nostr-tools";
import { bytesToHex } from "@noble/hashes/utils";

const sk = generateSecretKey();
const ndk = new NDK({ signer: new NDKPrivateKeySigner(bytesToHex(sk)) });
vi.mock("../../src/nostr/client", () => ({ getNDK: () => ndk }));

import {
  asciiJson,
  blossomUploadAuth,
  checkDescriptor,
  sha256Hex,
  uploadToBlossom,
} from "../../src/nostr/blossom";

const HASH_OF_ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

describe("Blossom uploads", () => {
  it("hashes the bytes it sends", async () => {
    expect(await sha256Hex(new TextEncoder().encode("abc").buffer as ArrayBuffer)).toBe(HASH_OF_ABC);
  });

  it("escapes non-ASCII so the signed text survives a byte-wise decode", () => {
    const value = { content: "ZAP ⚡ Tico 🇨🇷" };
    const json = asciiJson(value);
    expect(/^[\x20-\x7e]*$/.test(json)).toBe(true);
    expect(JSON.parse(json)).toEqual(value);
  });

  it("asks to upload exactly this blob, for a few minutes", () => {
    const auth = blossomUploadAuth(HASH_OF_ABC, "Upload image", 1000);
    expect(auth.kind).toBe(24242);
    expect(auth.tags).toEqual([
      ["t", "upload"],
      ["x", HASH_OF_ABC],
      ["expiration", "1300"],
    ]);
  });

  it("trusts a descriptor only for the blob that was sent", () => {
    expect(
      checkDescriptor({ url: "https://x.blossom.band/a.png", sha256: HASH_OF_ABC, size: 3 }, HASH_OF_ABC),
    ).toEqual({ url: "https://x.blossom.band/a.png", sha256: HASH_OF_ABC, size: 3, type: undefined });
    expect(() => checkDescriptor({ url: "https://x/a.png", sha256: "0".repeat(64) }, HASH_OF_ABC)).toThrow(
      /different file/,
    );
    expect(() => checkDescriptor({ url: "http://x/a.png" }, HASH_OF_ABC)).toThrow(/no link/);
    expect(() => checkDescriptor(null, HASH_OF_ABC)).toThrow();
  });

  describe("uploadToBlossom", () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
      fetchMock.mockReset();
      vi.stubGlobal("fetch", fetchMock);
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("PUTs the bytes to /upload with a signed authorization from the player's key", async () => {
      fetchMock.mockResolvedValue(
        new Response(
          JSON.stringify({ url: `https://npub.blossom.band/${HASH_OF_ABC}.png`, sha256: HASH_OF_ABC, size: 3, type: "image/png" }),
          { status: 200 },
        ),
      );
      const blob = new Blob([new TextEncoder().encode("abc")], { type: "image/png" });

      const result = await uploadToBlossom(blob, { description: "Words With Zaps: ZAP ⚡" });

      expect(result.url).toBe(`https://npub.blossom.band/${HASH_OF_ABC}.png`);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://blossom.band/upload");
      expect(init.method).toBe("PUT");
      expect(init.headers["X-SHA-256"]).toBe(HASH_OF_ABC);
      expect(init.headers["Content-Type"]).toBe("image/png");

      const encoded = (init.headers.Authorization as string).replace(/^Nostr /, "");
      // Read the way blossom.band reads it: base64 to single bytes, no UTF-8.
      const json = atob(encoded);
      expect(/^[\x20-\x7e]*$/.test(json)).toBe(true);
      const event = JSON.parse(json);
      expect(verifyEvent(event)).toBe(true);
      expect(event.pubkey).toBe(getPublicKey(sk));
      expect(event.kind).toBe(24242);
      expect(event.content).toBe("Words With Zaps: ZAP ⚡");
      expect(event.tags).toContainEqual(["x", HASH_OF_ABC]);
    });

    it("tries the same server again with the same signature when it's listed twice", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response("", { status: 503 }))
        .mockImplementation(async (_url: string, init: { headers: Record<string, string> }) =>
          new Response(JSON.stringify({ url: "https://a.example/x.png", sha256: init.headers["X-SHA-256"], size: 3 })),
        );
      vi.stubGlobal("fetch", fetchMock);
      const blob = await uploadToBlossom(new Blob(["abc"]), {
        servers: ["https://a.example", "https://a.example"],
      });
      expect(blob.url).toBe("https://a.example/x.png");
      const [first, second] = fetchMock.mock.calls.map(([, init]) => init.headers.Authorization);
      expect(second).toBe(first);
    });

    it("reports the server's reason when it refuses", async () => {
      fetchMock.mockResolvedValue(
        new Response("no", { status: 413, headers: { "X-Reason": "File too large" } }),
      );
      await expect(uploadToBlossom(new Blob(["abc"], { type: "image/png" }))).rejects.toThrow(
        "Upload failed: 413 (File too large)",
      );
    });
  });
});
