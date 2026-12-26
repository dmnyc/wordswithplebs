/**
 * Pictures added to a reply but not posted yet. Nothing uploads until Post
 * (or its own upload button), so a picture you remove or never send leaves no
 * file on a server. They're
 * kept per draft for this visit, so closing the thread or answering someone
 * else doesn't lose them; a reload does.
 */
import type { MediaAttachment } from "../nostr/moveCardPost";

export const MAX_IMAGES = 4;
export const ALT_MAX = 2000;

export interface StagedImage {
  id: string;
  blob: Blob;
  /** The file's name, shown in the list of attachments. */
  name: string;
  /** Object URL for the thumbnail. */
  preview: string;
  width: number;
  height: number;
  alt: string;
  /** Set once uploaded, so trying a failed post again doesn't upload twice. */
  uploaded?: Omit<MediaAttachment, "alt">;
  /** Going up now, from its own button or from Post. */
  uploading?: boolean;
}

const NONE: StagedImage[] = [];
const staged = new Map<string, StagedImage[]>();
const listeners = new Set<() => void>();
let nextId = 0;

function set(key: string, images: StagedImage[]) {
  if (images.length) staged.set(key, images);
  else staged.delete(key);
  listeners.forEach((l) => l());
}

export function subscribeStagedImages(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getStagedImages = (key: string): StagedImage[] => staged.get(key) ?? NONE;

/** Adds a picture, or returns false when the draft already has the most allowed. */
export function stageImage(
  key: string,
  image: { blob: Blob; name: string; width: number; height: number },
): boolean {
  const images = getStagedImages(key);
  if (images.length >= MAX_IMAGES) return false;
  const preview = URL.createObjectURL(image.blob);
  set(key, [...images, { ...image, id: `img${++nextId}`, preview, alt: "" }]);
  return true;
}

export function updateStagedImage(
  key: string,
  id: string,
  change: Partial<Pick<StagedImage, "alt" | "uploaded" | "uploading">>,
): void {
  set(key, getStagedImages(key).map((i) => (i.id === id ? { ...i, ...change } : i)));
}

export function removeStagedImages(key: string, ids: string[]): void {
  const gone = new Set(ids);
  const images = getStagedImages(key);
  for (const i of images) if (gone.has(i.id)) URL.revokeObjectURL(i.preview);
  set(key, images.filter((i) => !gone.has(i.id)));
}

/** Alt text as published: tidy line breaks, and never cut through an emoji. */
export function cleanAlt(text: string): string {
  const tidy = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return Array.from(tidy).slice(0, ALT_MAX).join("");
}

/** The note as published: the words, then each picture's link on its own line. */
export function withImageLinks(text: string, urls: string[]): string {
  return [text, urls.join("\n")].filter(Boolean).join("\n\n");
}
