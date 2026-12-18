/**
 * A prize tile post: a plain kind 1 note (not in any game's thread) with
 * the prize card image the player saw in the preview.
 */
import { createEvent, publishEvent } from "./client";
import { imetaTag, type MediaAttachment } from "./moveCardPost";
import { hashtagTags } from "./threadReply";

export function prizePostTags(text: string, media: MediaAttachment | null): string[][] {
  const tags: string[][] = [["t", "wordswithzaps"]];
  for (const t of hashtagTags(text)) {
    if (t[1] !== "wordswithzaps") tags.push(t);
  }
  if (media) tags.push(imetaTag(media));
  tags.push(["client", "Words With Zaps"]);
  return tags;
}

/** Publish the note. Throws if no relay took it, so the caller can say so. */
export async function publishPrizePost(
  text: string,
  media: MediaAttachment | null,
): Promise<{ eventId?: string; relays: string[] }> {
  const event = createEvent(1, text, prizePostTags(text, media));
  const relays = await publishEvent(event);
  return { eventId: event.id, relays: Array.from(relays).map((r) => r.url) };
}
