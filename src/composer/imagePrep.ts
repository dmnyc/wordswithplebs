/**
 * What happens to a picture before it can leave the device, ported from
 * Sidecar's composer: private metadata comes out (a phone photo carries where
 * it was taken), and a photo larger than a note needs is redrawn smaller.
 * Removing metadata fails closed: a file that can't be cleaned isn't sent.
 */
import { canvasReadbackWorks } from "../utils/canvasReadback";

export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const MAX_EDGE = 2048;
const MAX_PIXELS = 100_000_000; // past this a decode isn't safe to try
const RECOMPRESS_MIN_BYTES = 300 * 1024;
const JPEG_QUALITY = 0.85;
/** A PNG becomes a JPEG only if that saves at least this much. */
const RECOMPRESS_KEEP_RATIO = 0.7;

const EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};
export const extensionFor = (mime: string): string => EXT[mime] ?? "jpg";

const four = (b: Uint8Array, at: number) =>
  String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"]);

/** What the bytes are, whatever the file is called or claims to be. */
export function sniffImageType(b: Uint8Array): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x89 && four(b, 0).slice(1) === "PNG") return "image/png";
  if (four(b, 0) === "GIF8") return "image/gif";
  if (four(b, 0) === "RIFF" && four(b, 8) === "WEBP") return "image/webp";
  if (four(b, 4) === "ftyp") {
    for (let at = 8; at + 4 <= Math.min(b.length, 64); at += 4) {
      if (HEIC_BRANDS.has(four(b, at))) return "image/heic";
    }
  }
  return null;
}

interface JpegSegment {
  marker: number;
  start: number;
  end: number;
}

function jpegSegments(b: Uint8Array): JpegSegment[] | null {
  const segs: JpegSegment[] = [];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0xda) {
      segs.push({ marker, start: i, end: b.length }); // image data, to the end
      return segs;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      segs.push({ marker, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) return null;
    segs.push({ marker, start: i, end: i + 2 + len });
    i += 2 + len;
  }
  return null;
}

/** EXIF orientation from an APP1 segment, or 1 (upright) when there is none. */
function exifOrientation(seg: Uint8Array): number {
  if (seg.length < 18 || four(seg, 4) !== "Exif") return 1;
  const t = new DataView(seg.buffer, seg.byteOffset + 10, seg.length - 10);
  const le = t.getUint8(0) === 0x49;
  try {
    const ifd = t.getUint32(4, le);
    const count = t.getUint16(ifd, le);
    for (let k = 0; k < count; k++) {
      const at = ifd + 2 + k * 12;
      if (t.getUint16(at, le) !== 0x0112) continue;
      const value = t.getUint16(at + 8, le);
      return value >= 1 && value <= 8 ? value : 1;
    }
  } catch {
    // cut-off EXIF
  }
  return 1;
}

/** An EXIF block that says which way up the photo is, and nothing else. */
function orientationSegment(orientation: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // APP1, length 34, "Exif"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, first IFD at 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ]);
}

const JPEG_PRIVATE = new Set([0xe1, 0xed, 0xfe]); // APP1 (EXIF, XMP), APP13 (IPTC), comments

function stripJpeg(b: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const segs = jpegSegments(b);
  if (!segs) return null;
  let orientation = 1;
  for (const s of segs) {
    if (s.marker === 0xe1 && orientation === 1) {
      orientation = exifOrientation(b.subarray(s.start, s.end));
    }
  }
  return join([
    b.subarray(0, 2),
    ...(orientation !== 1 ? [orientationSegment(orientation)] : []),
    ...segs.filter((s) => !JPEG_PRIVATE.has(s.marker)).map((s) => b.subarray(s.start, s.end)),
  ]);
}

const PNG_PRIVATE = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function stripPng(b: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  const parts = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const end = i + 12 + view.getUint32(i);
    if (end > b.length) return null;
    const type = four(b, i + 4);
    if (!PNG_PRIVATE.has(type)) parts.push(b.subarray(i, end));
    if (type === "IEND") return join(parts);
    i = end;
  }
  return null;
}

function stripWebp(b: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const view = new DataView(b.buffer, b.byteOffset, b.length);
  const parts = [b.subarray(0, 12)];
  let i = 12;
  while (i + 8 <= b.length) {
    const size = view.getUint32(i + 4, true);
    if (i + 8 + size > b.length) return null;
    const end = Math.min(b.length, i + 8 + size + (size % 2));
    const type = four(b, i);
    if (type === "VP8X") {
      const chunk = b.slice(i, end);
      chunk[8] &= ~0x0c; // no longer has EXIF or XMP
      parts.push(chunk);
    } else if (type !== "EXIF" && type !== "XMP ") {
      parts.push(b.subarray(i, end));
    }
    i = end;
  }
  const out = join(parts);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

/** The same picture without its private metadata, or null if it can't be read. */
export function stripMetadata(b: Uint8Array, type: string): Uint8Array<ArrayBuffer> | null {
  if (type === "image/jpeg") return stripJpeg(b);
  if (type === "image/png") return stripPng(b);
  if (type === "image/webp") return stripWebp(b);
  return join([b]);
}

/** The size to redraw a picture at, or null when it already fits. */
export function fitWithin(width: number, height: number, maxEdge = MAX_EDGE) {
  const edge = Math.max(width, height);
  if (edge <= maxEdge) return null;
  const scale = maxEdge / edge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/**
 * A smaller version of a still picture: past 2048 px it's redrawn at that
 * size, and a large opaque PNG (a pasted photo) becomes a JPEG when that
 * saves enough. Null when it's better left alone, which includes GIFs: a
 * canvas would keep only their first frame. WebP can be animated too.
 */
async function shrink(blob: Blob, bitmap: ImageBitmap): Promise<Blob | null> {
  const { width, height } = bitmap;
  if (blob.type !== "image/jpeg" && blob.type !== "image/png") return null;
  if (width * height > MAX_PIXELS || !canvasReadbackWorks()) return null;
  const size = fitWithin(width, height);
  if (!size && (blob.type !== "image/png" || blob.size < RECOMPRESS_MIN_BYTES)) return null;

  const canvas = document.createElement("canvas");
  canvas.width = size?.width ?? width;
  canvas.height = size?.height ?? height;
  const ctx =
    canvas.getContext("2d", { colorSpace: "display-p3" }) ?? canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

  if (blob.type === "image/png") {
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let clear = false;
    for (let i = 3; i < px.length && !clear; i += 4) clear = px[i] !== 255;
    const jpeg = clear ? null : await toBlob(canvas, "image/jpeg", JPEG_QUALITY);
    if (jpeg && jpeg.size <= blob.size * RECOMPRESS_KEEP_RATIO) return jpeg;
    const png = size && (await toBlob(canvas, "image/png"));
    return png && png.size < blob.size ? png : null;
  }
  const jpeg = await toBlob(canvas, "image/jpeg", JPEG_QUALITY);
  return jpeg && jpeg.size < blob.size ? jpeg : null;
}

export interface PreparedImage {
  blob: Blob;
  /** The chosen file's name, ending as the prepared picture does. */
  name: string;
  width: number;
  height: number;
}

/** A file's name for the picture made from it: a PNG saved as a JPEG ends in .jpg. */
export function imageFileName(name: string, mime: string): string {
  const ext = extensionFor(mime);
  const [, stem, was] = /^(.*?)(?:\.([a-z0-9]{2,5}))?$/is.exec(name.trim()) ?? [];
  if (!stem) return `image.${ext}`;
  const same = was && (was.toLowerCase() === ext || (ext === "jpg" && /^jpe?g$/i.test(was)));
  return same ? name.trim() : `${stem}.${ext}`;
}

/** Check, clean and shrink a chosen picture. Throws a message for the player. */
export async function prepareImage(file: Blob): Promise<PreparedImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImageType(bytes);
  if (type === "image/heic") {
    throw new Error("HEIC photos aren't supported. Try copying and pasting the photo instead.");
  }
  if (!type) throw new Error("Choose a JPEG, PNG, GIF or WebP image.");
  const clean = stripMetadata(bytes, type);
  if (!clean) throw new Error("That image couldn't be read, so it wasn't added.");
  let blob = new Blob([clean], { type });

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error("That image couldn't be read, so it wasn't added.");
  }
  let { width, height } = bitmap;
  try {
    const smaller = await shrink(blob, bitmap).catch(() => null);
    if (smaller) {
      blob = smaller;
      const size = fitWithin(width, height);
      if (size) ({ width, height } = size);
    }
  } finally {
    bitmap.close();
  }
  if (blob.size > MAX_IMAGE_BYTES) throw new Error("That image is too large (20 MB at most).");
  const name = imageFileName(file instanceof File ? file.name : "", blob.type);
  return { blob, name, width, height };
}
