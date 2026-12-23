import type { NspamNote } from "../nostr/spam";
import { isMutedNotification, type MuteSet } from "./mute";

type ThreadPostLike = Pick<NspamNote, "id" | "pubkey" | "content" | "tags">;

/**
 * A game thread without what you've muted. Your own posts always show. The
 * other player's are hidden only if you muted that person: a muted word or
 * hashtag shouldn't make moves disappear.
 */
export function withoutMuted<T extends ThreadPostLike>(
  posts: T[],
  mute: MuteSet,
  myPubkey: string,
  players: ReadonlySet<string>,
): T[] {
  if (!mute.size) return posts;
  return posts.filter((post) => {
    if (post.pubkey === myPubkey) return true;
    if (players.has(post.pubkey)) return !mute.pubkeys.has(post.pubkey);
    return !isMutedNotification(mute, {
      fromPubkey: post.pubkey,
      content: post.content,
      tags: post.tags,
      eventId: post.id,
    });
  });
}
