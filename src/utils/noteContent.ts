import { nip19 } from "nostr-tools";
import { gameIdOfLink } from "./shareUrl";

export type NoteSegment =
  | { type: "text"; text: string }
  | { type: "link"; url: string }
  | { type: "mention"; pubkey: string; raw: string };

const TOKEN_RE =
  /(nostr:(?:npub|nprofile)1[02-9ac-hj-np-z]+|https?:\/\/[^\s<>"]+)/gi;
const TRAILING_PUNCT_RE = /[.,!?;:)\]}'"]+$/;

/** Hex pubkey from a `nostr:npub…` / `nostr:nprofile…` URI, or null. */
export function mentionPubkey(uri: string): string | null {
  try {
    const decoded = nip19.decode(uri.replace(/^nostr:/i, ""));
    if (decoded.type === "npub") return decoded.data;
    if (decoded.type === "nprofile") return decoded.data.pubkey;
  } catch {
    // not a valid bech32 entity
  }
  return null;
}

/**
 * Split kind 1 note text into plain text, links, and profile mentions so it
 * can be rendered without dangerouslySetInnerHTML.
 */
export function splitNoteContent(content: string): NoteSegment[] {
  const out: NoteSegment[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    const prev = out[out.length - 1];
    if (prev?.type === "text") prev.text += text;
    else out.push({ type: "text", text });
  };

  let last = 0;
  for (const match of content.matchAll(TOKEN_RE)) {
    const start = match.index ?? 0;
    let token = match[0];
    let trailing = "";
    if (!token.toLowerCase().startsWith("nostr:")) {
      const punct = token.match(TRAILING_PUNCT_RE)?.[0] ?? "";
      if (punct) {
        token = token.slice(0, -punct.length);
        trailing = punct;
      }
    }
    pushText(content.slice(last, start));
    if (token.toLowerCase().startsWith("nostr:")) {
      const pubkey = mentionPubkey(token);
      if (pubkey) out.push({ type: "mention", pubkey, raw: token });
      else pushText(token);
    } else {
      out.push({ type: "link", url: token });
    }
    pushText(trailing);
    last = start + match[0].length;
  }
  pushText(content.slice(last));
  return out;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)$/i;

/**
 * Whether a link points straight at an image or a video file, judged by the
 * path's file ending (a Blossom URL is its hash plus the ending). Only
 * https: links count, so media never loads over plain http.
 */
export function mediaKind(url: string): "image" | "video" | null {
  let path: string;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    path = u.pathname;
  } catch {
    return null;
  }
  if (IMAGE_EXT.test(path)) return "image";
  if (VIDEO_EXT.test(path)) return "video";
  return null;
}

/**
 * Line breaks next to a link shown as its own block (an image, a video, a
 * game card) would add blank space around it: the block already sits on its
 * own line. Drops them, keeping all other text as written.
 */
export function trimAroundBlocks(
  segments: NoteSegment[],
  isBlock: (url: string) => boolean,
): NoteSegment[] {
  const out = segments.map((s) => ({ ...s }));
  out.forEach((seg, i) => {
    if (seg.type !== "link" || !isBlock(seg.url)) return;
    const before = out[i - 1];
    const after = out[i + 1];
    if (before?.type === "text") before.text = before.text.replace(/[ \t]*\n[\s]*$/, "");
    if (after?.type === "text") after.text = after.text.replace(/^[ \t]*\n\s*/, "");
  });
  return out.filter((s) => s.type !== "text" || s.text !== "");
}

/** Whether a link renders as its own block: an image, a video, or a game card. */
export function isBlockLink(url: string): boolean {
  return mediaKind(url) !== null || gameIdOfLink(url) !== null;
}

const ALT_LIMIT = 2000;

/** Image descriptions by link, from a note's NIP-92 `imeta` tags. */
export function imageAlts(tags: string[][]): Map<string, string> {
  const alts = new Map<string, string>();
  for (const tag of tags) {
    if (tag[0] !== "imeta") continue;
    const field = (name: string) =>
      tag.find((v, i) => i > 0 && v.startsWith(`${name} `))?.slice(name.length + 1).trim();
    const url = field("url");
    const alt = field("alt");
    if (url && alt) alts.set(url, alt.slice(0, ALT_LIMIT));
  }
  return alts;
}
