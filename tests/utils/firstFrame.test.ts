import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchStillImage, firstGifFrame, isGif } from "../../src/utils/firstFrame";

const HEADER = [...new TextEncoder().encode("GIF89a"), 1, 0, 1, 0, 0x80, 0, 0];
const COLORS = [0, 0, 0, 255, 255, 255];
const LOOP = [0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0];
const TIMING = [0x21, 0xf9, 4, 0, 10, 0, 0, 0];
// A frame with its own 2-color table and pixel data containing 0x3b and 0x2c.
const frame = (n: number) => [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x80, ...COLORS, 2, 4, 0x3b, 0x2c, n, 0x21, 0];
const first = [...HEADER, ...COLORS, ...LOOP, ...TIMING, ...frame(1)];
const gif = Uint8Array.from([...first, ...TIMING, ...frame(2), 0x3b]);

describe("firstGifFrame", () => {
  it("cuts an animation down to its first frame", () => {
    expect([...firstGifFrame(gif)!]).toEqual([...first, 0x3b]);
  });

  it("waits until the whole frame has arrived", () => {
    for (let n = 0; n < first.length; n++) expect(firstGifFrame(gif.subarray(0, n))).toBeNull();
    expect(firstGifFrame(gif.subarray(0, first.length))).not.toBeNull();
  });

  it("leaves other pictures alone", () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, ...gif]);
    expect(isGif(png)).toBe(false);
    expect(firstGifFrame(png)).toBeNull();
  });
});

describe("fetchStillImage", () => {
  afterEach(() => vi.unstubAllGlobals());
  const serve = (chunks: Uint8Array[], onCancel = () => {}) => {
    let i = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull: (c) => (i < chunks.length ? c.enqueue(chunks[i++]) : c.close()),
        cancel: onCancel,
      },
      { highWaterMark: 0 },
    );
    vi.stubGlobal("fetch", async () => new Response(body, { headers: { "content-type": "image/png" } }));
    return () => i;
  };
  const signal = new AbortController().signal;

  it("stops downloading a GIF after the first frame", async () => {
    const cancel = vi.fn();
    const rest = Array.from({ length: 50 }, () => new Uint8Array(1000));
    const read = serve([gif.slice(0, 20), gif.slice(20), ...rest], cancel);
    const blob = await fetchStillImage("https://x.example/a.gif", signal);
    expect(blob.size).toBe(first.length + 1);
    expect(read()).toBe(2);
    expect(cancel).toHaveBeenCalled();
  });

  it("downloads any other picture whole", async () => {
    const parts = [1, 2, 3].map((n) => new Uint8Array(200_000).fill(n));
    serve(parts);
    const blob = await fetchStillImage("https://x.example/a.png", signal);
    expect(blob.size).toBe(600_000);
    expect(blob.type).toBe("image/png");
    expect(new Uint8Array(await blob.arrayBuffer())[599_999]).toBe(3);
  });
});
