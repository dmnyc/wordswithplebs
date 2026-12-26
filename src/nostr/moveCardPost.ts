/**
 * The move image on a move post: drawn on the device when the turn editor
 * opens (so the player sees it before signing), uploaded to Blossom with the
 * player's key only when they confirm, and attached to the note as a link
 * plus a NIP-92 `imeta` tag.
 */
import {
  MOVE_CARD_HEIGHT,
  MOVE_CARD_WIDTH,
  moveCardAlt,
  type MoveCardData,
} from "../utils/moveCard";
import { encode as encodeBlurhash } from "blurhash";
import { DEFAULT_BLOSSOM_SERVER, uploadToBlossom } from "./blossom";

export interface MediaAttachment {
  url: string;
  sha256: string;
  size: number;
  mime: string;
  dim: string;
  alt: string;
  /** NIP-94 blurhash: a blurred placeholder clients show while the image loads. */
  blurhash?: string;
}

const UPLOAD_TIMEOUT_MS = 45000;

/**
 * Upload the move image the player already saw in the preview. Throws if the
 * upload fails or takes too long, so the caller can say so instead of
 * posting something other than what was previewed.
 */
export function uploadMoveCard(
  png: Blob,
  data: MoveCardData,
  timeoutMs: number = UPLOAD_TIMEOUT_MS,
): Promise<MediaAttachment> {
  return uploadSnapshot(png, { description: `Words With Zaps: ${data.word}`, alt: moveCardAlt(data) }, timeoutMs);
}

/**
 * Upload any snapshot (move, challenge or result card, all 1200×630) the
 * player already saw. A failed upload is tried once more with the same
 * signature. Throws if that fails too or it times out, like uploadMoveCard.
 */
export async function uploadSnapshot(
  png: Blob,
  info: { description: string; alt: string },
  timeoutMs: number = UPLOAD_TIMEOUT_MS,
): Promise<MediaAttachment> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const [blob, blurhash] = await Promise.all([
      uploadToBlossom(png, {
        servers: [DEFAULT_BLOSSOM_SERVER, DEFAULT_BLOSSOM_SERVER],
        description: info.description,
        signal: controller.signal,
      }),
      imageBlurhash(png),
    ]);
    return {
      url: blob.url,
      sha256: blob.sha256,
      size: blob.size || png.size,
      mime: "image/png",
      dim: `${MOVE_CARD_WIDTH}x${MOVE_CARD_HEIGHT}`,
      alt: info.alt,
      blurhash,
    };
  } catch (err) {
    if (controller.signal.aborted) throw new Error("the upload timed out");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Width of the image the blurhash is computed from (height keeps the ratio). */
const BLURHASH_SAMPLE_WIDTH = 64;

/**
 * Blurhash of an image (4×3 components, the common default). Encoding a
 * small copy is fast and gives the same result for a placeholder. Returns
 * undefined if the browser can't decode the image; the post goes out without it.
 */
export async function imageBlurhash(image: Blob): Promise<string | undefined> {
  try {
    const bitmap = await createImageBitmap(image);
    const w = BLURHASH_SAMPLE_WIDTH;
    const h = Math.max(1, Math.round((bitmap.height / bitmap.width) * w));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    return encodeBlurhash(ctx.getImageData(0, 0, w, h).data, w, h, 4, 3);
  } catch {
    return undefined;
  }
}

/** Stands in for the image link in a preview until the image is uploaded. */
export const MEDIA_SLOT = "wwz-media-slot://move-image";

/** NIP-92 media tag for an attached image. */
export function imetaTag(media: MediaAttachment): string[] {
  return [
    "imeta",
    `url ${media.url}`,
    `m ${media.mime}`,
    `x ${media.sha256}`,
    `size ${media.size}`,
    `dim ${media.dim}`,
    ...(media.blurhash ? [`blurhash ${media.blurhash}`] : []),
    ...(media.alt ? [`alt ${media.alt}`] : []),
  ];
}

/**
 * Put the image link on its own line above the game link, so clients that
 * show both lead with the move image. Without the game link in the text it
 * goes at the end.
 */
export function withMediaLine(text: string, mediaUrl: string, gameLink?: string): string {
  if (gameLink) {
    const at = text.lastIndexOf(gameLink);
    if (at >= 0) return `${text.slice(0, at)}${mediaUrl}\n\n${text.slice(at)}`;
  }
  return `${text.trimEnd()}\n\n${mediaUrl}`;
}
