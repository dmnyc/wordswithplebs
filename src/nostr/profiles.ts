import { secureImageUrl } from "../utils/secureUrl";
import { nip19, verifyEvent, type Event as NostrEvent } from "nostr-tools";
import { DEFAULT_RELAYS, METADATA_RELAYS, type NostrProfile } from "../types/nostr";
import {
  fetchEvents,
  getCurrentUser,
  getNDK,
  getRelayUrls,
  mergeRelayUrls,
  createEvent,
  publishEvent,
} from "./client";
import { getGameLabel } from "../utils/gameLabel";

const PROFILE_KIND = 0;
export const BRAINSTORM_SEARCH_RELAY = "wss://search.brainstorm.world/";
const BRAINSTORM_CONNECT_TIMEOUT_MS = 5000;
const BRAINSTORM_SEARCH_TIMEOUT_MS = 5000;
const HEX_PUBKEY_RE = /^[a-f0-9]{64}$/i;
const OBSERVER_TOKEN_RE = /(?:^|\s)observer:[a-f0-9]{64}(?:\s|$)/i;
const INCLUDE_SPAM_TOKEN_RE = /(?:^|\s)include:spam(?:\s|$)/i;
/**
 * The viewpoint Brainstorm ranks through: the relay's own key, as Sidecar
 * uses. Brainstorm refuses a ranked search that names no observer, and
 * naming the person typing would send their pubkey with every keystroke and
 * come back empty for an account it has not scored. Scores are public, so
 * any key works; this one says nothing about the user.
 */
export const BRAINSTORM_HOUSE_OBSERVER =
  "be7bf5de068c1d842ed34a7c270507ec940f5ea51671cfd062a95e9d09420d0a";
const MAX_SEARCH_TEXT = 64;

interface BrainstormProfileEvent {
  kind: number;
  pubkey: string;
  content: string;
  created_at?: number;
  id?: string;
  sig?: string;
  tags?: string[][];
}

/**
 * What was typed, made safe for a NIP-50 search string. The relay reads
 * `key:value` words and a leading minus as instructions (another viewpoint,
 * no spam floor, an exclusion); none of that is the user's to give from a
 * name box, so those words are dropped and the name is what is left.
 */
export function cleanSearchText(text: string): string {
  return String(text ?? "")
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !/^[a-z]+:\S/i.test(w) && !w.startsWith("-") && !/^["'*]+$/.test(w))
    .join(" ")
    .slice(0, MAX_SEARCH_TEXT)
    .trim();
}

/** A search answer counts only if it is signed by the key it names. */
function signedProfileEvent(event: BrainstormProfileEvent): boolean {
  try {
    return verifyEvent(event as unknown as NostrEvent);
  } catch {
    return false;
  }
}

/**
 * Unranked matches, put in an order a person would expect: the name as
 * typed, then names that start with it, then the rest; a NIP-05 breaks ties.
 */
export function orderUnrankedProfiles(
  profiles: NostrProfile[],
  query: string,
): NostrProfile[] {
  const q = query.trim().toLowerCase();
  const score = (p: NostrProfile) => {
    const names = [p.displayName, p.name].filter(Boolean).map((n) => n!.trim().toLowerCase());
    const nameScore = names.includes(q) ? 0 : names.some((n) => n.startsWith(q)) ? 1 : 2;
    return nameScore * 2 + (p.nip05 ? 0 : 1);
  };
  return profiles
    .map((p, i) => ({ p, i, s: score(p) }))
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map(({ p }) => p);
}

interface PendingBrainstormRequest {
  resolve: (value: BrainstormProfileEvent[]) => void;
  reject: (reason?: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
  results: BrainstormProfileEvent[];
}

// Brainstorm NIP-50 search relay WebSocket connection
let brainstormWs: WebSocket | null = null;
let brainstormConnectPromise: Promise<WebSocket | null> | null = null;
const brainstormPendingRequests = new Map<string, PendingBrainstormRequest>();

// Close the search socket after a minute with no searches instead of holding
// it for the whole session.
const BRAINSTORM_IDLE_CLOSE_MS = 60_000;
let brainstormIdleTimer: ReturnType<typeof setTimeout> | null = null;

function cancelBrainstormIdleClose(): void {
  if (brainstormIdleTimer) {
    clearTimeout(brainstormIdleTimer);
    brainstormIdleTimer = null;
  }
}

function scheduleBrainstormIdleClose(): void {
  cancelBrainstormIdleClose();
  brainstormIdleTimer = setTimeout(() => {
    brainstormIdleTimer = null;
    if (brainstormPendingRequests.size > 0) return;
    const ws = brainstormWs;
    brainstormWs = null;
    try {
      ws?.close();
    } catch {
      // ignore
    }
  }, BRAINSTORM_IDLE_CLOSE_MS);
}

const stringOrUndefined = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export const parseProfile = (pubkey: string, content: string): NostrProfile | null => {
  try {
    const metadata = JSON.parse(content) as Record<string, unknown>;
    const displayName =
      stringOrUndefined(metadata["display_name"]) ||
      stringOrUndefined(metadata["displayName"]);

    return {
      pubkey,
      name: stringOrUndefined(metadata["name"]),
      displayName,
      about: stringOrUndefined(metadata["about"]),
      picture: secureImageUrl(metadata["picture"]),
      banner: secureImageUrl(metadata["banner"]),
      nip05: stringOrUndefined(metadata["nip05"]),
      website: stringOrUndefined(metadata["website"]),
      lud16: stringOrUndefined(metadata["lud16"]),
      lud06: stringOrUndefined(metadata["lud06"]),
    };
  } catch {
    return null;
  }
};

export function buildBrainstormSearchQuery(
  query: string,
  options: { observerPubkey?: string | null; includeSpam?: boolean } = {},
): string {
  const trimmed = query.trim();
  if (!trimmed) return "";

  const parts = [trimmed];
  const hasExplicitObserver = OBSERVER_TOKEN_RE.test(trimmed);
  const hasExplicitIncludeSpam = INCLUDE_SPAM_TOKEN_RE.test(trimmed);

  const normalizedObserver =
    options.observerPubkey && HEX_PUBKEY_RE.test(options.observerPubkey)
      ? options.observerPubkey.toLowerCase()
      : null;

  if (normalizedObserver && !hasExplicitObserver) {
    parts.push(`observer:${normalizedObserver}`);
  }

  // Brainstorm requires either an observer:<64-hex> or include:spam on every read.
  const needsIncludeSpam =
    Boolean(options.includeSpam) ||
    (!normalizedObserver && !hasExplicitObserver);
  if (needsIncludeSpam && !hasExplicitIncludeSpam) {
    parts.push("include:spam");
  }

  return parts.join(" ");
}

export function parseBrainstormProfileEvents(
  events: BrainstormProfileEvent[],
  limit: number,
  verify?: (event: BrainstormProfileEvent) => boolean,
): NostrProfile[] {
  const profiles: NostrProfile[] = [];
  const seenPubkeys = new Set<string>();

  for (const event of events) {
    if (!event || event.kind !== PROFILE_KIND) continue;
    if (verify && !verify(event)) continue;
    if (typeof event.pubkey !== "string" || seenPubkeys.has(event.pubkey)) {
      continue;
    }
    const profile = parseProfile(event.pubkey, event.content);
    if (!profile) continue;
    if (profile.nip05 && profile.nip05.includes("mostr.pub")) {
      continue;
    }
    seenPubkeys.add(event.pubkey);
    profiles.push(profile);
    if (profiles.length >= limit) break;
  }

  return profiles;
}

function rejectPendingBrainstormRequests(reason: Error): void {
  for (const [requestId, request] of brainstormPendingRequests.entries()) {
    clearTimeout(request.timeout);
    request.reject(reason);
    brainstormPendingRequests.delete(requestId);
  }
}

function closeBrainstormSubscription(ws: WebSocket, requestId: string): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(["CLOSE", requestId]));
    } catch {
      // Ignore send errors while closing a subscription
    }
  }
}

async function connectToBrainstorm(): Promise<WebSocket | null> {
  if (brainstormWs && brainstormWs.readyState === WebSocket.OPEN) {
    return brainstormWs;
  }

  if (brainstormConnectPromise) {
    return brainstormConnectPromise;
  }

  brainstormConnectPromise = new Promise<WebSocket | null>((resolve) => {
    let settled = false;
    let ws: WebSocket;

    try {
      ws = new WebSocket(BRAINSTORM_SEARCH_RELAY);
    } catch {
      brainstormConnectPromise = null;
      resolve(null);
      return;
    }

    const connectionTimeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        brainstormConnectPromise = null;
        if (brainstormWs === ws) {
          brainstormWs = null;
        }
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
        resolve(null);
      }
    }, BRAINSTORM_CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      clearTimeout(connectionTimeout);
      brainstormWs = ws;
      brainstormConnectPromise = null;
      if (!settled) {
        settled = true;
        resolve(ws);
      }
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data));
        if (!Array.isArray(message) || message.length < 2) return;
        const [type, requestId, payload] = message;

        if (
          type === "EVENT" &&
          typeof requestId === "string" &&
          brainstormPendingRequests.has(requestId)
        ) {
          const request = brainstormPendingRequests.get(requestId)!;
          if (
            payload &&
            typeof payload === "object" &&
            payload.kind === PROFILE_KIND &&
            typeof payload.pubkey === "string" &&
            typeof payload.content === "string"
          ) {
            request.results.push(payload as BrainstormProfileEvent);
          }
          return;
        }

        if (
          type === "EOSE" &&
          typeof requestId === "string" &&
          brainstormPendingRequests.has(requestId)
        ) {
          const request = brainstormPendingRequests.get(requestId)!;
          clearTimeout(request.timeout);
          brainstormPendingRequests.delete(requestId);
          closeBrainstormSubscription(ws, requestId);
          request.resolve(request.results);
          return;
        }

        if (
          type === "CLOSED" &&
          typeof requestId === "string" &&
          brainstormPendingRequests.has(requestId)
        ) {
          const request = brainstormPendingRequests.get(requestId)!;
          clearTimeout(request.timeout);
          brainstormPendingRequests.delete(requestId);
          request.reject(
            new Error(
              `Brainstorm search closed: ${typeof payload === "string" ? payload : "unknown reason"}`,
            ),
          );
        }
      } catch {
        // Ignore malformed frames
      }
    };

    ws.onerror = () => {
      clearTimeout(connectionTimeout);
      if (brainstormWs === ws) {
        brainstormWs = null;
      }
      brainstormConnectPromise = null;
      rejectPendingBrainstormRequests(
        new Error("Brainstorm search connection error"),
      );
      if (!settled) {
        settled = true;
        resolve(null);
      }
    };

    ws.onclose = () => {
      clearTimeout(connectionTimeout);
      if (brainstormWs === ws) {
        brainstormWs = null;
      }
      brainstormConnectPromise = null;
      rejectPendingBrainstormRequests(
        new Error("Brainstorm search connection closed"),
      );
      if (!settled) {
        settled = true;
        resolve(null);
      }
    };
  });

  return brainstormConnectPromise;
}

async function searchBrainstorm(
  query: string,
  limit: number,
  options: { observerPubkey?: string | null; includeSpam?: boolean } = {},
): Promise<BrainstormProfileEvent[]> {
  const searchString = buildBrainstormSearchQuery(query, options);
  if (!searchString) return [];

  cancelBrainstormIdleClose();
  const ws = await connectToBrainstorm();
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    throw new Error("Failed to connect to Brainstorm search relay");
  }

  const requestId = `brainstorm_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2, 9)}`;

  const request = new Promise<BrainstormProfileEvent[]>((resolve, reject) => {
    const timeout = setTimeout(() => {
      brainstormPendingRequests.delete(requestId);
      closeBrainstormSubscription(ws, requestId);
      reject(new Error("Brainstorm search timeout"));
    }, BRAINSTORM_SEARCH_TIMEOUT_MS);

    brainstormPendingRequests.set(requestId, {
      resolve,
      reject,
      timeout,
      results: [],
    });

    const req = [
      "REQ",
      requestId,
      {
        kinds: [PROFILE_KIND],
        limit,
        search: searchString,
      },
    ];

    try {
      ws.send(JSON.stringify(req));
    } catch (err) {
      clearTimeout(timeout);
      brainstormPendingRequests.delete(requestId);
      reject(
        err instanceof Error
          ? err
          : new Error("Failed to send Brainstorm search request"),
      );
    }
  });
  return request.finally(scheduleBrainstormIdleClose);
}

export function normalizePubkey(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const lowerTrimmed = trimmed.toLowerCase();
  const withoutPrefix = lowerTrimmed.startsWith("nostr:")
    ? trimmed.slice("nostr:".length)
    : trimmed;
  const normalized = withoutPrefix.toLowerCase();

  if (normalized.startsWith("npub1") || normalized.startsWith("nprofile1")) {
    try {
      const decoded = nip19.decode(normalized);
      if (decoded.type === "npub") {
        return decoded.data;
      }
      if (decoded.type === "nprofile") {
        return decoded.data.pubkey;
      }
      return null;
    } catch {
      return null;
    }
  }

  if (/^[a-f0-9]{64}$/i.test(withoutPrefix)) {
    return withoutPrefix.toLowerCase();
  }

  return null;
}

// Per-pubkey profile cache with 5-minute TTL
const PROFILE_SINGLE_CACHE_TTL_MS = 5 * 60_000;
/** "Not found" is often a slow relay, so ask again sooner. */
const PROFILE_MISSING_CACHE_TTL_MS = 30_000;
const profileCache = new Map<
  string,
  { profile: NostrProfile | null; fetchedAt: number }
>();

/** Seed the profile cache (e.g. with fake profiles in dev demos). */
export function cacheProfile(profile: NostrProfile): void {
  profileCache.set(profile.pubkey, { profile, fetchedAt: Date.now() });
}

/** A profile already loaded on this page, if any (no network). */
export function getCachedProfile(pubkey: string): NostrProfile | null {
  return profileCache.get(pubkey)?.profile ?? null;
}

/**
 * The newest kind 0 for `pubkey` from your relays, the defaults and the
 * profile directories, waiting for the slower ones. Many people's profiles
 * aren't on the big relays at all, and a normal fetch stops once about half
 * the relays have answered.
 */
async function fetchNewestProfileEvent(pubkey: string, graceMs: number) {
  const events = await fetchEvents(
    { kinds: [PROFILE_KIND], authors: [pubkey] },
    {
      relayUrls: mergeRelayUrls(METADATA_RELAYS, getRelayUrls(), DEFAULT_RELAYS),
      waitForAllRelays: true,
      graceAfterFirstAnswerMs: graceMs,
      relayReadyWaitMs: 1500,
    },
  );
  return events.reduce<(typeof events)[number] | null>(
    (best, ev) => (!best || (ev.created_at || 0) > (best.created_at || 0) ? ev : best),
    null,
  );
}

/** Longer wait before editing a profile: missing it would overwrite it. */
const EDIT_GRACE_MS = 3000;
const SHOW_GRACE_MS = 1500;

export async function fetchProfile(
  pubkey: string,
  options: {
    /** Skip the cache, e.g. before paying their Lightning address. */
    fresh?: boolean;
  } = {},
): Promise<NostrProfile | null> {
  const cached = profileCache.get(pubkey);
  const ttl = cached?.profile ? PROFILE_SINGLE_CACHE_TTL_MS : PROFILE_MISSING_CACHE_TTL_MS;
  if (cached && !options.fresh && Date.now() - cached.fetchedAt < ttl) {
    return cached.profile;
  }

  // Try NDK's built-in profile fetch first (with timeout)
  try {
    const ndk = getNDK();
    const ndkUser = ndk.getUser({ pubkey });

    await Promise.race([
      ndkUser.fetchProfile(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("timeout")), 8000),
      ),
    ]);

    const p = ndkUser.profile;
    if (p) {
      const profile = ndkProfileToNostrProfile(pubkey, p);
      profileCache.set(pubkey, { profile, fetchedAt: Date.now() });
      return profile;
    }
  } catch {
    // NDK fetch failed or timed out — fall through to direct relay query
  }

  // Fallback: ask the profile directories and slower relays too
  try {
    const latest = await fetchNewestProfileEvent(pubkey, SHOW_GRACE_MS);
    if (latest) {
      const profile = parseProfile(pubkey, latest.content);
      profileCache.set(pubkey, { profile, fetchedAt: Date.now() });
      return profile;
    }
  } catch {
    // Both methods failed
  }

  profileCache.set(pubkey, { profile: null, fetchedAt: Date.now() });
  return null;
}

function ndkProfileToNostrProfile(
  pubkey: string,
  p: Record<string, unknown>,
): NostrProfile {
  return {
    pubkey,
    name: stringOrUndefined(p.name),
    displayName:
      stringOrUndefined(p.displayName) || stringOrUndefined(p["display_name"]),
    about: stringOrUndefined(p.bio),
    picture: secureImageUrl(p.image),
    banner: secureImageUrl(p.banner),
    nip05: stringOrUndefined(p.nip05),
    website: stringOrUndefined(p.website),
    lud16: stringOrUndefined(p.lud16),
    lud06: stringOrUndefined(p["lud06"]),
  };
}

/**
 * Fetch raw profile metadata as a plain object
 * Used for profile editing to preserve all fields
 */
export async function fetchProfileMetadata(
  pubkey: string,
): Promise<Record<string, unknown> | null> {
  const latest = await fetchNewestProfileEvent(pubkey, EDIT_GRACE_MS);
  if (!latest) return null;

  try {
    return JSON.parse(latest.content) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Update the current user's profile lightning address (lud16)
 * This fetches the existing profile, updates only the lud16 field, and publishes
 */
export async function updateProfileLightningAddress(
  newLud16: string,
): Promise<void> {
  const currentUser = getCurrentUser();
  if (!currentUser?.pubkey) {
    throw new Error("Must be logged in to update profile");
  }

  // Fetch the existing profile to preserve all other fields
  const latest = await fetchNewestProfileEvent(currentUser.pubkey, EDIT_GRACE_MS);

  // A profile we've already seen but can't read now would be replaced by a
  // nearly empty one.
  if (!latest && getCachedProfile(currentUser.pubkey)) {
    throw new Error("Couldn't read your profile, so nothing was changed.");
  }

  let existingMetadata: Record<string, unknown> = {};

  if (latest) {
    try {
      existingMetadata = JSON.parse(latest.content) as Record<string, unknown>;
    } catch {
      // If we can't parse existing profile, we'll create a minimal one
      console.warn(
        "[Profiles] Could not parse existing profile, creating minimal update",
      );
    }
  }

  // If no existing profile, create a default one
  if (Object.keys(existingMetadata).length === 0) {
    const defaultName = getGameLabel(currentUser.pubkey);
    existingMetadata = {
      display_name: defaultName,
      about: "Words With Zaps player",
      picture: "https://www.wordswithzaps.top/assets/default-avatar.png",
      banner: "https://www.wordswithzaps.top/assets/default-banner.png",
      website: "https://wordswithzaps.top",
    };
  }

  existingMetadata.lud16 = newLud16;

  // Create and publish the updated profile event
  const event = createEvent(PROFILE_KIND, JSON.stringify(existingMetadata), []);
  await publishEvent(event);

  // Invalidate cached profile for current user
  profileCache.delete(currentUser.pubkey);
}

export interface ProfileUpdates {
  name?: string;
  display_name?: string;
  about?: string;
  picture?: string;
  banner?: string;
  nip05?: string;
  website?: string;
  lud16?: string;
}

/**
 * Update the current user's profile with multiple fields
 * Fetches existing profile, merges updates, and publishes
 */
export async function updateProfile(updates: ProfileUpdates): Promise<void> {
  const currentUser = getCurrentUser();
  if (!currentUser?.pubkey) {
    throw new Error("Must be logged in to update profile");
  }

  // Fetch the existing profile to preserve all other fields
  const latest = await fetchNewestProfileEvent(currentUser.pubkey, EDIT_GRACE_MS);

  let existingMetadata: Record<string, unknown> = {};

  if (latest) {
    try {
      existingMetadata = JSON.parse(latest.content) as Record<string, unknown>;
    } catch {
      console.warn(
        "[Profiles] Could not parse existing profile, starting fresh",
      );
    }
  }

  // Merge updates with existing metadata
  // Only overwrite fields that are explicitly provided
  const updatedMetadata = { ...existingMetadata };

  if (updates.name !== undefined) {
    if (updates.name.trim()) {
      updatedMetadata.name = updates.name.trim();
    } else {
      delete updatedMetadata.name;
    }
  }

  if (updates.display_name !== undefined) {
    if (updates.display_name.trim()) {
      updatedMetadata.display_name = updates.display_name.trim();
    } else {
      delete updatedMetadata.display_name;
    }
  }

  if (updates.about !== undefined) {
    if (updates.about.trim()) {
      updatedMetadata.about = updates.about.trim();
    } else {
      delete updatedMetadata.about;
    }
  }

  if (updates.picture !== undefined) {
    if (updates.picture.trim()) {
      updatedMetadata.picture = updates.picture.trim();
    } else {
      delete updatedMetadata.picture;
    }
  }

  if (updates.banner !== undefined) {
    if (updates.banner.trim()) {
      updatedMetadata.banner = updates.banner.trim();
    } else {
      delete updatedMetadata.banner;
    }
  }

  if (updates.nip05 !== undefined) {
    if (updates.nip05.trim()) {
      updatedMetadata.nip05 = updates.nip05.trim();
    } else {
      delete updatedMetadata.nip05;
    }
  }

  if (updates.website !== undefined) {
    if (updates.website.trim()) {
      updatedMetadata.website = updates.website.trim();
    } else {
      delete updatedMetadata.website;
    }
  }

  if (updates.lud16 !== undefined) {
    if (updates.lud16.trim()) {
      updatedMetadata.lud16 = updates.lud16.trim();
    } else {
      delete updatedMetadata.lud16;
    }
  }

  // Create and publish the updated profile event
  const event = createEvent(PROFILE_KIND, JSON.stringify(updatedMetadata), []);
  await publishEvent(event);

  // Invalidate cached profile for current user
  profileCache.delete(currentUser.pubkey);
}

// Search profiles by query string (name, display_name, nip05) via Brainstorm NIP-50
export interface ProfileSearchResult {
  profiles: NostrProfile[];
  /**
   * False when Brainstorm could not rank by trust and the list is plain name
   * matches (its trust index down, or a name below its spam floor).
   */
  ranked: boolean;
}

export async function searchProfilesRanked(
  query: string,
  limit: number = 20,
): Promise<ProfileSearchResult> {
  const trimmed = query.trim();
  if (!trimmed) return { profiles: [], ranked: true };

  const directPubkey = normalizePubkey(trimmed);
  if (directPubkey) {
    const profile = await fetchProfile(directPubkey);
    return { profiles: profile ? [profile] : [], ranked: true };
  }

  const text = cleanSearchText(trimmed);
  if (text.length < 2) return { profiles: [], ranked: true };

  try {
    const observerPubkey = BRAINSTORM_HOUSE_OBSERVER;
    const brainstormEvents = await searchBrainstorm(text, limit, {
      observerPubkey,
    });
    const profiles = parseBrainstormProfileEvents(brainstormEvents, limit, signedProfileEvent);
    if (profiles.length > 0) return { profiles, ranked: true };

    // Nothing ranked: a new or quiet account below the trust floor, or the
    // relay's trust index is down. Retry once with the floor lifted, so the
    // name can still be found, and say the list is not ranked.
    const broaderEvents = await searchBrainstorm(text, limit, {
      observerPubkey,
      includeSpam: true,
    });
    const broader = parseBrainstormProfileEvents(broaderEvents, limit, signedProfileEvent);
    return { profiles: orderUnrankedProfiles(broader, text), ranked: false };
  } catch {
    return { profiles: [], ranked: true };
  }
}

export async function searchProfiles(
  query: string,
  limit: number = 20,
): Promise<NostrProfile[]> {
  return (await searchProfilesRanked(query, limit)).profiles;
}
