/**
 * Pure parts of editing your follow list (kind 3) and mute list (kind
 * 10000): what the new tags are, and whether a read is safe to build on.
 * The relay side is in nostr/listEdits.ts.
 */
import { cleanMuteReason, muteTagParts, withMuteReason } from "./muteReason";

const isPerson = (t: string[], pubkey: string) =>
  t[0] === "p" && (t[1] ?? "").toLowerCase() === pubkey;

/** The follow list's tags with `target` added or taken out; everything else kept. */
export function nextFollowTags(
  tags: string[][],
  target: string,
  follow: boolean,
): { tags: string[][]; changed: boolean } {
  const present = tags.some((t) => isPerson(t, target));
  if (follow === present) return { tags, changed: false };
  return {
    tags: follow ? [...tags.map((t) => [...t]), ["p", target]] : tags.filter((t) => !isPerson(t, target)),
    changed: true,
  };
}

/**
 * A mute goes in the private part, where nobody reading the list can see it.
 * An unmute takes the person out of wherever they are, public or private, so
 * a mute made in another app can be undone here. `rewrite` says whether the
 * private part changed and has to be encrypted again.
 */
export function nextMuteLists(
  publicTags: string[][],
  privateTags: string[][],
  target: string,
  mute: boolean,
): { publicTags: string[][]; privateTags: string[][]; changed: boolean; rewrite: boolean } {
  const inPublic = publicTags.some((t) => isPerson(t, target));
  const inPrivate = privateTags.some((t) => isPerson(t, target));
  if (mute) {
    if (inPublic || inPrivate) return { publicTags, privateTags, changed: false, rewrite: false };
    return {
      publicTags,
      privateTags: [...privateTags.map((t) => [...t]), ["p", target]],
      changed: true,
      rewrite: true,
    };
  }
  return {
    publicTags: inPublic ? publicTags.filter((t) => !isPerson(t, target)) : publicTags,
    privateTags: inPrivate ? privateTags.filter((t) => !isPerson(t, target)) : privateTags,
    changed: inPublic || inPrivate,
    rewrite: inPrivate,
  };
}

/**
 * The private entries with `target`'s reason changed ("" takes it out), or
 * null when they aren't muted privately: a public entry never gets a reason.
 */
export function nextMuteReason(
  privateTags: string[][],
  target: string,
  reason: string,
): { privateTags: string[][]; changed: boolean } | null {
  const at = privateTags.findIndex((t) => isPerson(t, target));
  if (at < 0) return null;
  if (muteTagParts(privateTags[at]).reason === cleanMuteReason(reason)) {
    return { privateTags, changed: false };
  }
  return {
    privateTags: privateTags.map((t, i) => (i === at ? withMuteReason(t, reason) : [...t])),
    changed: true,
  };
}

/**
 * Whether a read of your list is safe to write over. A replaceable list built
 * on a failed read erases everything in it, so this fails closed:
 *
 * - No list found is only "you have none yet" when the same read found your
 *   profile (so relays answered) and this device holds no entries for it.
 * - A list that reads as empty while this device holds entries is a bad read.
 */
export function readLooksSafe(read: {
  found: boolean;
  entries: number;
  hasProfile: boolean;
  heldEntries: number;
}): boolean {
  if (!read.found) return read.hasProfile && read.heldEntries === 0;
  return !(read.entries === 0 && read.heldEntries > 0);
}

/** Newer than the list it replaces, even within the same second. */
export function nextCreatedAt(previous: number | undefined, now = Math.floor(Date.now() / 1000)): number {
  return Math.max(now, previous !== undefined ? previous + 1 : 0);
}
