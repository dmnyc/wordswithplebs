/**
 * A standalone kind 1 note, tagged the way Sidecar's composer tags one: people
 * mentioned (`p`), notes quoted (`q`, their authors `p`), hashtags, and an
 * `imeta` per image. It carries nothing about a game.
 */
import { nip19 } from "nostr-tools";
import { assertCanWritePosts } from "../stores/anonymousStore";
import { mentionedPubkeys } from "../utils/mentions";
import { createEvent, fetchUserReadRelays, getCurrentUser, publishEvent } from "./client";
import { imetaTag, type MediaAttachment } from "./moveCardPost";
import { CLIENT_TAG, hashtagTags } from "./threadReply";

const CODE_RE = /(```[\s\S]*?```|`[^`\n]+`)/;
// Standing on its own: not already `nostr:`, and not part of a link.
const BARE_REF_RE =
  /(^|[\s([{"'\u201c\u2018<])((?:npub1|nprofile1|note1|nevent1|naddr1)[02-9ac-hj-np-z]+)/g;
const QUOTE_REF_RE = /nostr:((?:note1|nevent1|naddr1)[02-9ac-hj-np-z]+)/g;

/** A pasted npub1…, note1… or nevent1… gets its `nostr:` form (NIP-27). */
export function linkBareRefs(text: string): string {
  return text
    .split(CODE_RE)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(BARE_REF_RE, (whole, lead: string, ref: string) => {
            try {
              nip19.decode(ref);
            } catch {
              return whole;
            }
            return `${lead}nostr:${ref}`;
          }),
    )
    .join("");
}

/** NIP-18 `q` tags for the notes a text quotes, and who wrote them where known. */
export function quoteTags(text: string): { tags: string[][]; authors: string[] } {
  const tags: string[][] = [];
  const authors: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(QUOTE_REF_RE)) {
    let value: string;
    let relay = "";
    let author = "";
    try {
      const ref = nip19.decode(match[1]);
      if (ref.type === "note") {
        value = ref.data;
      } else if (ref.type === "nevent") {
        value = ref.data.id;
        relay = ref.data.relays?.[0] ?? "";
        author = ref.data.author ?? "";
      } else if (ref.type === "naddr") {
        value = `${ref.data.kind}:${ref.data.pubkey}:${ref.data.identifier}`;
        relay = ref.data.relays?.[0] ?? "";
        author = ref.data.pubkey;
      } else continue;
    } catch {
      continue; // unreadable: it stays as text
    }
    if (seen.has(value)) continue;
    seen.add(value);
    tags.push(author ? ["q", value, relay, author] : relay ? ["q", value, relay] : ["q", value]);
    if (author) authors.push(author);
  }
  return { tags, authors };
}

export interface NoteDraft {
  text: string;
  /** Images already linked in `text`. */
  media?: MediaAttachment[];
}

export function buildNote(
  { text, media = [] }: NoteDraft,
  selfPubkey?: string,
): { content: string; tags: string[][] } {
  const content = linkBareRefs(text);
  const quotes = quoteTags(content);
  const people = new Set(
    [...mentionedPubkeys(content), ...quotes.authors].filter((pk) => pk !== selfPubkey),
  );
  return {
    content,
    tags: [
      [...CLIENT_TAG],
      ...[...people].map((pk) => ["p", pk]),
      ...quotes.tags,
      ...hashtagTags(content),
      ...media.map(imetaTag),
    ],
  };
}

export interface PostedNote {
  id: string;
  author: string;
  /** The relays that had it when posting returned; more can follow. */
  relays: string[];
}

/**
 * Sign and publish a note to your relays and the inboxes of those it names.
 * `onRelay` hears each relay that takes it, including after this returns.
 */
export async function publishNote(
  draft: NoteDraft,
  onRelay?: (url: string) => void,
): Promise<PostedNote> {
  const self = getCurrentUser()?.pubkey;
  if (!self) throw new Error("Sign in to post");
  assertCanWritePosts(self);
  const { content, tags } = buildNote(draft, self);
  const people = tags.filter((t) => t[0] === "p").map((t) => t[1]);
  const inboxes = (
    await Promise.all(people.slice(0, 5).map((pk) => fetchUserReadRelays(pk).catch(() => [])))
  ).flat();
  const event = createEvent(1, content, tags);
  event.on("relay:published", (relay: { url: string }) => onRelay?.(relay.url));
  const confirmed = await publishEvent(event, { additionalRelays: inboxes });
  return { id: event.id, author: self, relays: Array.from(confirmed).map((r) => r.url) };
}
