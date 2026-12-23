/**
 * Names for the people you follow, for the @mention list. Your follow list
 * already comes in with the bell (moderationStore); this fetches their
 * profiles once, keeps the few fields a suggestion needs on this device, and
 * matches what you type against them with no network round trip, so the
 * people you know are listed first and before any search answers.
 */
import type { NostrProfile } from "../types/nostr";
import { getModeration } from "../stores/moderationStore";
import { fetchEvents } from "./client";
import { parseProfile } from "./profiles";
import { followMatchScore } from "../utils/mentions";

const STORAGE_PREFIX = "wwz_follow_profiles_v1_";
const REFRESH_MS = 6 * 60 * 60 * 1000;
const AUTHORS_PER_REQUEST = 250;
const FETCH_TIMEOUT_MS = 8000;
const RETRY_MS = 60 * 1000;

type Stored = { savedAt: number; profiles: NostrProfile[] };

let loadedFor: string | null = null;
let profiles = new Map<string, NostrProfile>();
let savedAt = 0;
let loading: Promise<void> | null = null;
let loadingFor: string | null = null;

const slim = (p: NostrProfile): NostrProfile => ({
  pubkey: p.pubkey,
  name: p.name,
  displayName: p.displayName,
  picture: p.picture,
  nip05: p.nip05,
});

function readStored(pubkey: string): Stored | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + pubkey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Stored;
    return Array.isArray(parsed?.profiles) ? parsed : null;
  } catch {
    return null;
  }
}

function writeStored(pubkey: string, list: NostrProfile[]) {
  try {
    localStorage.setItem(
      STORAGE_PREFIX + pubkey,
      JSON.stringify({ savedAt: Date.now(), profiles: list } satisfies Stored),
    );
  } catch {
    // Storage full or blocked: the list still works for this session.
  }
}

/** The newest profiles for these accounts; ones no relay has are left out. */
export async function fetchFollowProfiles(follows: string[]): Promise<NostrProfile[]> {
  const newest = new Map<string, { at: number; content: string }>();
  for (let i = 0; i < follows.length; i += AUTHORS_PER_REQUEST) {
    const authors = follows.slice(i, i + AUTHORS_PER_REQUEST);
    const events = await fetchEvents(
      { kinds: [0], authors, limit: authors.length },
      { timeoutMs: FETCH_TIMEOUT_MS },
    ).catch(() => []);
    for (const ev of events) {
      const at = ev.created_at ?? 0;
      const had = newest.get(ev.pubkey);
      if (!had || at > had.at) newest.set(ev.pubkey, { at, content: ev.content });
    }
  }
  const list: NostrProfile[] = [];
  for (const [pubkey, { content }] of newest) {
    const p = parseProfile(pubkey, content);
    if (p) list.push(slim(p));
  }
  return list;
}

/**
 * Make sure the signed-in user's follows have names to match. Instant when
 * they were saved on this device; refreshed in the background after a while.
 * Resolves once there is something to match (or nothing to load).
 */
export function ensureFollowProfiles(): Promise<void> {
  const { pubkey, follows } = getModeration();
  if (!pubkey || !follows || follows.size === 0) return Promise.resolve();

  if (loadedFor !== pubkey) {
    const stored = readStored(pubkey);
    profiles = new Map((stored?.profiles ?? []).map((p) => [p.pubkey, p]));
    savedAt = stored?.savedAt ?? 0;
    loadedFor = pubkey;
  }
  if (Date.now() - savedAt < REFRESH_MS) return Promise.resolve();

  if (loading && loadingFor === pubkey) return loading;
  const list = [...follows];
  loadingFor = pubkey;
  loading = fetchFollowProfiles(list)
    .then((fetched) => {
      if (loadedFor !== pubkey) return;
      // A relay that did not answer is not an unfollow: keep what we had.
      if (fetched.length === 0) {
        // No relay answered: try again in a minute, not on every key.
        savedAt = Date.now() - REFRESH_MS + RETRY_MS;
        return;
      }
      for (const p of fetched) profiles.set(p.pubkey, p);
      savedAt = Date.now();
      writeStored(pubkey, [...profiles.values()]);
    })
    .finally(() => {
      loading = null;
      loadingFor = null;
    });
  return loading;
}

/** Follows whose name or NIP-05 matches, best match first. */
export function searchFollowProfiles(query: string, limit: number): NostrProfile[] {
  const { pubkey, follows } = getModeration();
  if (!pubkey || pubkey !== loadedFor || !follows) return [];
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return [...profiles.values()]
    .filter((p) => follows.has(p.pubkey))
    .map((p) => ({ p, s: followMatchScore(p, q) }))
    .filter(({ s }) => s >= 0)
    .sort((a, b) => a.s - b.s)
    .slice(0, limit)
    .map(({ p }) => p);
}
