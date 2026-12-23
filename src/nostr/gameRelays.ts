import { DEFAULT_RELAYS, METADATA_RELAYS, type UserRelayList } from "../types/nostr";
import { isAllowedRelayUrl } from "../utils/secureUrl";
import { fetchUserRelays, getCurrentUser, normalizeRelayUrl, prefetchUserRelays } from "./client";

/**
 * The relays one game is played on: the main defaults plus a few from each
 * player. Short on purpose, since every relay is a connection to keep open and
 * another copy of every move.
 *
 * Both players' apps work the list out for themselves. It can differ slightly
 * (a relay may refuse one player and not the other), so the main defaults are
 * always in it: every version of the app reads and writes those, which
 * guarantees the two sides overlap.
 */
const MAIN_DEFAULTS = 3;
const RELAYS_PER_PLAYER = 3;

/** Relays that can't hold a game: search, aggregators, and send-only relays. */
const SPECIAL_PURPOSE_HOSTS = new Set([
  "aggr.nostr.land",
  "filter.nostr.wine",
  "hist.nostr.land",
  "relay.nostr.band",
  "relay.noswhere.com",
  "search.nos.today",
  "sendit.nosflare.com",
]);

/** The defaults every version of the app uses for every game. */
export function mainGameRelays(): string[] {
  return DEFAULT_RELAYS.slice(0, MAIN_DEFAULTS).map(normalizeRelayUrl);
}

function canHoldGames(url: string): boolean {
  if (!isAllowedRelayUrl(url)) return false;
  try {
    return !SPECIAL_PURPOSE_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Pick a game's relays from the players' relay lists. The order of the players
 * doesn't change which relays are picked.
 */
export function pickGameRelays(
  players: UserRelayList[],
  refused: ReadonlySet<string> = new Set(),
): string[] {
  const main = mainGameRelays();
  const picked = new Set(main);
  const profileOnly = new Set(METADATA_RELAYS.map(normalizeRelayUrl));
  // A profile relay that is also a main default is still a game relay.
  const usable = (url: string) =>
    !main.includes(url) && !profileOnly.has(url) && !refused.has(url) && canHoldGames(url);

  const lists = players.map((list) => ({
    all: Array.from(new Set(list.all.map(normalizeRelayUrl))).filter(usable),
    read: new Set(list.read.map(normalizeRelayUrl)),
    write: new Set(list.write.map(normalizeRelayUrl)),
  }));

  lists.forEach((list, i) => {
    // Best first: relays the players share, then ones used both ways.
    const score = (url: string) =>
      (lists.some((other, j) => j !== i && other.all.includes(url)) ? 2 : 0) +
      (list.read.has(url) && list.write.has(url) ? 1 : 0);
    [...list.all]
      .sort((a, b) => score(b) - score(a))
      .slice(0, RELAYS_PER_PLAYER)
      .forEach((url) => picked.add(url));
  });

  // Players without a relay list: use the rest of the defaults instead.
  for (const url of DEFAULT_RELAYS) {
    if (picked.size >= DEFAULT_RELAYS.length) break;
    picked.add(normalizeRelayUrl(url));
  }
  return Array.from(picked);
}

/** The short relay list for a game between these players. */
export async function getGameRelays(players: string[]): Promise<string[]> {
  const pubkeys = Array.from(new Set(players.filter(Boolean)));
  if (pubkeys.length > 1) await prefetchUserRelays(pubkeys).catch(() => {});
  const lists = await Promise.all(
    pubkeys.map((pubkey) =>
      fetchUserRelays(pubkey).catch(() => ({ read: [], write: [], all: [] })),
    ),
  );
  return pickGameRelays(lists, refusedRelays());
}

// ── Relays that refuse game moves ──────────────────────────────────────────
//
// Paid and invite-only relays say no when someone who isn't a member writes to
// them. Remember that for a week, per account, so another of the player's relays
// gets the slot. A timeout or a rate limit isn't a refusal; the relay may be
// fine later.

const REFUSALS_KEY = "wwz_relay_refusals";
const REFUSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const refusals = new Map<string, Record<string, number>>();

const refusalsKey = () => `${REFUSALS_KEY}_${getCurrentUser()?.pubkey ?? ""}`;

function loadRefusals(key: string): Record<string, number> {
  let known = refusals.get(key);
  if (known) return known;
  try {
    known = (JSON.parse(localStorage.getItem(key) || "{}") ?? {}) as Record<string, number>;
  } catch {
    known = {};
  }
  refusals.set(key, known);
  return known;
}

function refusedRelays(now = Date.now()): Set<string> {
  return new Set(
    Object.entries(loadRefusals(refusalsKey()))
      .filter(([, at]) => now - at < REFUSAL_TTL_MS)
      .map(([url]) => url),
  );
}

/** Whether a relay's answer means it won't take this player's moves at all. */
export function isRefusal(reason: string): boolean {
  return /^(blocked|restricted|pow):|payment required|\bpaid\b|not (on the )?(allowed|whitelist)|members? only|subscri/i.test(
    reason.trim(),
  );
}

/** Note a relay's reason for not taking a move. */
export function noteRelayFailure(url: string, reason: string): void {
  if (!isRefusal(reason)) return;
  const key = refusalsKey();
  const known = loadRefusals(key);
  known[normalizeRelayUrl(url)] = Date.now();
  try {
    localStorage.setItem(key, JSON.stringify(known));
  } catch {
    // Remembered for this session only.
  }
}
