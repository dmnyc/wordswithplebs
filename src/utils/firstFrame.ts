/**
 * Reading only the first picture of an animated GIF. Some profile pictures
 * are GIFs of many megabytes, but a card needs one frame, and that is usually
 * the first few dozen kilobytes of the file.
 */

const GIF_TRAILER = 0x3b;
const EXTENSION = 0x21;
const IMAGE = 0x2c;

export function isGif(bytes: Uint8Array): boolean {
  // "GIF8", then "7a" or "9a".
  return bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38;
}

/**
 * A GIF holding just the first frame of `bytes`, or null when that frame
 * isn't all there yet (or this isn't a GIF we can read).
 */
export function firstGifFrame(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  if (!isGif(bytes) || bytes.length < 13) return null;
  const colorTable = (flags: number) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);
  let at = 13 + colorTable(bytes[10]);

  // Data comes in blocks led by their length; an empty one ends the run.
  const skipBlocks = (): boolean => {
    while (at < bytes.length) {
      const size = bytes[at];
      at += size + 1;
      if (size === 0) return true;
    }
    return false;
  };

  while (at < bytes.length) {
    if (bytes[at] === EXTENSION) {
      at += 2;
      if (!skipBlocks()) return null;
    } else if (bytes[at] === IMAGE) {
      if (at + 10 > bytes.length) return null;
      // The frame's own colors, then one byte of code size, then its pixels.
      at += 10 + colorTable(bytes[at + 9]) + 1;
      if (!skipBlocks()) return null;
      const frame = new Uint8Array(at + 1);
      frame.set(bytes.subarray(0, at));
      frame[at] = GIF_TRAILER;
      return frame;
    } else {
      return null;
    }
  }
  return null;
}

/**
 * Download a picture, stopping as soon as a GIF's first frame has arrived.
 * Any other picture is downloaded whole.
 */
export async function fetchStillImage(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, {
    mode: "cors",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (!response.ok) throw new Error(`Picture request failed: ${response.status}`);
  const type = response.headers.get("content-type") ?? "";
  if (!response.body) return response.blob();

  const reader = response.body.getReader();
  let bytes = new Uint8Array(256 * 1024);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > bytes.length) {
      const larger = new Uint8Array(Math.max(bytes.length * 2, length + value.length));
      larger.set(bytes.subarray(0, length));
      bytes = larger;
    }
    bytes.set(value, length);
    length += value.length;
    const frame = firstGifFrame(bytes.subarray(0, length));
    if (frame) {
      void reader.cancel().catch(() => undefined);
      return new Blob([frame], { type: "image/gif" });
    }
  }
  return new Blob([bytes.subarray(0, length)], { type });
}
