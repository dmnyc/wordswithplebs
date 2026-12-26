/**
 * Follow, unfollow, mute and unmute one person, as Sidecar does it: read your
 * newest list first, refuse when that read can't be trusted, change only the
 * one entry, and publish. Mutes are private (encrypted to yourself, with the
 * scheme the list already uses), and public entries are left as they are.
 * Changes run one at a time, so two quick taps can't publish a list that
 * lacks the first.
 */
import { createEvent, fetchEvents, getCurrentUser, getDiscoveryRelayUrls, publishEvent } from "./client";
import {
  decryptDirectMessage,
  decryptMessage,
  encryptDirectMessage,
  encryptMessage,
} from "./encryption";
import {
  applyFollowList,
  applyMuteList,
  heldListEntries,
} from "../stores/moderationStore";
import { nextCreatedAt, nextFollowTags, nextMuteLists, nextMuteReason, readLooksSafe } from "../utils/listEdits";

interface OwnList {
  tags: string[][];
  content: string;
  createdAt: number;
}

const HEX = /^[0-9a-f]{64}$/;

// Your newest list of `kind`, and whether the same read found your profile.
async function readOwnList(pubkey: string, kind: number): Promise<{ list: OwnList | null; hasProfile: boolean }> {
  const relayUrls = await getDiscoveryRelayUrls([pubkey]);
  const events = await fetchEvents(
    { kinds: [kind, 0], authors: [pubkey] },
    { relayUrls, timeoutMs: 8000, waitForAllRelays: true, graceAfterFirstAnswerMs: 2500 },
  );
  const mine = events.filter((e) => e.pubkey === pubkey);
  const newest = mine
    .filter((e) => e.kind === kind)
    .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))[0];
  return {
    list: newest
      ? { tags: newest.tags.map((t) => [...t]), content: newest.content ?? "", createdAt: newest.created_at ?? 0 }
      : null,
    hasProfile: mine.some((e) => e.kind === 0),
  };
}

function self(): string {
  const pubkey = getCurrentUser()?.pubkey;
  if (!pubkey) throw new Error("Sign in first.");
  return pubkey;
}

function checkTarget(me: string, target: string) {
  if (!HEX.test(target)) throw new Error("That isn't a valid account.");
  if (target === me) throw new Error("That's you.");
}

async function publishList(kind: number, tags: string[][], content: string, previous: OwnList | null) {
  const event = createEvent(kind, content, tags);
  event.created_at = nextCreatedAt(previous?.createdAt);
  const confirmed = await publishEvent(event);
  if (confirmed.size === 0) throw new Error("No relay accepted the change.");
  return event;
}

let queue: Promise<unknown> = Promise.resolve();
/** One change to a list at a time. */
export function serialized<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => undefined);
  return run;
}

/** Follow or unfollow `target`. Resolves to whether the list changed. */
export function setFollowing(target: string, follow: boolean): Promise<boolean> {
  return serialized(async () => {
    const me = self();
    checkTarget(me, target);
    const { list, hasProfile } = await readOwnList(me, 3);
    const entries = list?.tags.filter((t) => t[0] === "p").length ?? 0;
    if (!readLooksSafe({ found: !!list, entries, hasProfile, heldEntries: heldListEntries(me).follows })) {
      throw new Error("Couldn't read your follow list, so nothing was changed.");
    }
    const next = nextFollowTags(list?.tags ?? [], target, follow);
    if (next.changed) await publishList(3, next.tags, list?.content ?? "", list);
    applyFollowList(me, next.tags);
    return next.changed;
  });
}

type Scheme = "nip44" | "nip04";

async function readPrivate(me: string, content: string): Promise<{ tags: string[][]; scheme: Scheme }> {
  if (!content) return { tags: [], scheme: "nip44" };
  const order: Scheme[] = content.includes("?iv=") ? ["nip04", "nip44"] : ["nip44", "nip04"];
  for (const scheme of order) {
    try {
      const plain =
        scheme === "nip04" ? await decryptDirectMessage(me, content) : await decryptMessage(me, content);
      const parsed: unknown = JSON.parse(plain);
      if (Array.isArray(parsed)) {
        return {
          tags: parsed.filter((t): t is string[] => Array.isArray(t) && t.every((v) => typeof v === "string")),
          scheme,
        };
      }
    } catch {
      // try the other scheme
    }
  }
  // Writing back without the entries we couldn't read would delete them.
  throw new Error("Couldn't read your private mutes, so nothing was changed.");
}

// Your mute list, read for an edit: fails closed rather than lose entries.
async function readMuteList(me: string) {
  const { list, hasProfile } = await readOwnList(me, 10000);
  const hidden = await readPrivate(me, list?.content ?? "");
  const entries = (list?.tags.length ?? 0) + hidden.tags.length;
  if (!readLooksSafe({ found: !!list, entries, hasProfile, heldEntries: heldListEntries(me).mutes })) {
    throw new Error("Couldn't read your mute list, so nothing was changed.");
  }
  return { list, hidden };
}

function encryptPrivate(me: string, tags: string[][], scheme: Scheme): Promise<string> {
  const plaintext = JSON.stringify(tags);
  return scheme === "nip04" ? encryptDirectMessage(me, plaintext) : encryptMessage(me, plaintext);
}

/** Mute (privately) or unmute `target`. Resolves to whether the list changed. */
export function setMuted(target: string, mute: boolean): Promise<boolean> {
  return serialized(async () => {
    const me = self();
    checkTarget(me, target);
    const { list, hidden } = await readMuteList(me);
    const next = nextMuteLists(list?.tags ?? [], hidden.tags, target, mute);
    if (!next.changed) return false;
    const content = next.rewrite
      ? await encryptPrivate(me, next.privateTags, hidden.scheme)
      : (list?.content ?? "");
    const event = await publishList(10000, next.publicTags, content, list);
    applyMuteList(me, event.id, next.publicTags, next.privateTags);
    return true;
  });
}

/** Say why `target` is muted, in the encrypted part of the list. "" clears it. */
export function setMuteReason(target: string, reason: string): Promise<boolean> {
  return serialized(async () => {
    const me = self();
    checkTarget(me, target);
    const { list, hidden } = await readMuteList(me);
    const next = nextMuteReason(hidden.tags, target, reason);
    if (!next) throw new Error("Only a private mute can have a reason.");
    if (!next.changed) return false;
    const publicTags = list?.tags ?? [];
    const content = await encryptPrivate(me, next.privateTags, hidden.scheme);
    const event = await publishList(10000, publicTags, content, list);
    applyMuteList(me, event.id, publicTags, next.privateTags);
    return true;
  });
}
