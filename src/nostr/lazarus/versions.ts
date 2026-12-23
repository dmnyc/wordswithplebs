import { verifyEvent, type Event } from "nostr-tools";

// Lazarus core, ported from Mutable and cut down to the two kinds this app
// restores: your profile (kind 0) and your follow list (kind 3).
// https://github.com/dmnyc/lazarus/blob/main/SPEC.md
// Pure: nothing here talks to a relay, signs, or publishes.

export type LazarusKind = 0 | 3;

// A drop of at least 20% and at least 5 follows between two versions is a
// sudden drop; people unfollow a few accounts at a time.
const CLOBBER_MIN_LOSS_RATIO = 0.2;
const CLOBBER_MIN_LOSS_ITEMS = 5;
const CLOBBER_EPISODE_SECONDS = 24 * 60 * 60;
// A clobber edited on this often, over this long, is the user's choice now.
const SETTLED_MIN_EDITS = 5;
const SETTLED_MIN_SECONDS = 7 * 24 * 60 * 60;

export interface LazarusTaggedEvent {
  event: Event;
  relayUrl: string;
}

export type LazarusRelayOutcome = "answered" | "failed" | "timed-out";

export type LazarusRelayListStatus = "found" | "missing" | "unknown";

export interface LazarusCandidate {
  event: Event;
  foundOn: string[];
  // Accounts followed, or 1 for a profile with something in it.
  size: number;
  isCurrent: boolean;
  isRecommended: boolean;
}

export interface LazarusRanking {
  // Newest first.
  candidates: LazarusCandidate[];
  current: LazarusCandidate | undefined;
  recommended: LazarusCandidate | undefined;
}

// Relays are untrusted: a restore would sign whatever content they return.
export function isLazarusVersion(
  event: Event,
  kind: number,
  pubkey: string,
): boolean {
  try {
    return event.kind === kind && event.pubkey === pubkey && verifyEvent(event);
  } catch {
    return false;
  }
}

export function followsOf(event: Event | undefined): string[] {
  const people = (event?.tags ?? [])
    .filter((tag) => tag[0] === "p" && tag[1])
    .map((tag) => tag[1]);
  return Array.from(new Set(people));
}

/** A profile's fields, or none when its content can't be read. */
export function profileFieldsOf(
  event: Event | undefined,
): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(event?.content || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function sizeOf(event: Event): number {
  if (event.kind === 3) return followsOf(event).length;
  return Object.values(profileFieldsOf(event)).some(
    (value) => typeof value === "string" && value.trim(),
  )
    ? 1
    : 0;
}

function looksClobbered(later: number, earlier: number): boolean {
  if (earlier <= 0) return false;
  if (later <= 0) return true;
  const loss = earlier - later;
  return (
    loss >= CLOBBER_MIN_LOSS_ITEMS &&
    loss >= earlier * CLOBBER_MIN_LOSS_RATIO
  );
}

function oldestFirst(candidates: LazarusCandidate[]): LazarusCandidate[] {
  return [...candidates].sort(
    (a, b) =>
      a.event.created_at - b.event.created_at ||
      (a.event.id < b.event.id ? 1 : -1),
  );
}

interface ClobberEpisode {
  drops: number[];
  first: number;
  last: number;
}

// Newest episode first. Drops back to back or within a day are one episode.
function findClobberEpisodes(timeline: LazarusCandidate[]): ClobberEpisode[] {
  const episodes: ClobberEpisode[] = [];
  for (let i = 1; i < timeline.length; i++) {
    if (!looksClobbered(timeline[i].size, timeline[i - 1].size)) continue;
    const open = episodes[episodes.length - 1];
    if (
      open &&
      (i - 1 === open.last ||
        timeline[i].event.created_at - timeline[open.last].event.created_at <=
          CLOBBER_EPISODE_SECONDS)
    ) {
      open.drops.push(i);
      open.last = i;
    } else {
      episodes.push({ drops: [i], first: i - 1, last: i });
    }
  }
  return episodes.reverse();
}

function findRestorePoint(
  candidates: LazarusCandidate[],
  current: LazarusCandidate,
): LazarusCandidate | undefined {
  const timeline = oldestFirst(candidates);

  for (const episode of findClobberEpisodes(timeline)) {
    const restorePoint = episode.drops
      .map((i) => timeline[i - 1])
      .reduce((fullest, c) => (c.size >= fullest.size ? c : fullest));
    if (!looksClobbered(current.size, restorePoint.size)) continue;
    const edits = timeline.length - 1 - episode.last;
    const settledFor =
      current.event.created_at - timeline[episode.last].event.created_at;
    if (edits >= SETTLED_MIN_EDITS && settledFor >= SETTLED_MIN_SECONDS) {
      return undefined;
    }
    return restorePoint;
  }
  return undefined;
}

// `currentConfirmed` is whether one of the user's write relays answered: with
// no word from them the newest version seen may not be the current one, so
// nothing is suggested.
export function rankLazarusVersions(
  kind: LazarusKind,
  taggedEvents: LazarusTaggedEvent[],
  currentConfirmed = true,
): LazarusRanking {
  const byId = new Map<string, LazarusCandidate>();
  for (const { event, relayUrl } of taggedEvents) {
    const existing = byId.get(event.id);
    if (existing) {
      if (!existing.foundOn.includes(relayUrl)) existing.foundOn.push(relayUrl);
      continue;
    }
    byId.set(event.id, {
      event,
      foundOn: [relayUrl],
      size: sizeOf(event),
      isCurrent: false,
      isRecommended: false,
    });
  }
  // Same-second versions: the lowest id wins, as relays apply it (NIP-01).
  const candidates = oldestFirst(Array.from(byId.values())).reverse();
  const current = candidates[0];
  if (current) current.isCurrent = true;
  // Profiles have no size to compare, so only a follow list gets a suggestion.
  const recommended =
    kind === 3 && currentConfirmed && current
      ? findRestorePoint(candidates, current)
      : undefined;
  if (recommended) recommended.isRecommended = true;
  return { candidates, current, recommended };
}

/**
 * The versions worth listing: the current one, then older ones that hold
 * something and aren't an exact repeat of a newer one.
 */
export function listableVersions(
  candidates: LazarusCandidate[],
): LazarusCandidate[] {
  const seen = new Set<string>();
  return candidates.filter(({ event, size, isCurrent }) => {
    const key = JSON.stringify([event.content, event.tags]);
    if (!isCurrent && (size === 0 || seen.has(key))) return false;
    seen.add(key);
    return true;
  });
}

export interface FollowChanges {
  added: string[];
  removed: string[];
}

/** Who a restore would follow again, and who it would unfollow. */
export function computeFollowChanges(
  chosen: Event,
  current: Event | undefined,
): FollowChanges {
  const to = followsOf(chosen);
  const from = followsOf(current);
  const toSet = new Set(to);
  const fromSet = new Set(from);
  return {
    added: to.filter((pubkey) => !fromSet.has(pubkey)),
    removed: from.filter((pubkey) => !toSet.has(pubkey)),
  };
}

const PROFILE_FIELDS = [
  "name",
  "display_name",
  "about",
  "picture",
  "banner",
  "nip05",
  "lud16",
  "lud06",
  "website",
];

export interface LazarusProfileChange {
  field: string;
  from?: string;
  to?: string;
}

// A restore replaces all of a profile, so every field and tag counts.
export function computeLazarusProfileChanges(
  chosen: Event,
  current: Event | undefined,
): LazarusProfileChange[] {
  const tagsOf = (event: Event | undefined): Record<string, string> => {
    const byName: Record<string, string[]> = {};
    for (const [name, ...values] of event?.tags ?? []) {
      if (name) (byName[`${name} tags`] ??= []).push(values.join(" "));
    }
    return Object.fromEntries(
      Object.entries(byName).map(([field, values]) => [
        field,
        values.sort().join(", "),
      ]),
    );
  };
  const text = (value: unknown) => {
    if (typeof value === "string") return value.trim() ? value : undefined;
    return value === undefined || value === null
      ? undefined
      : JSON.stringify(value);
  };
  const to = profileFieldsOf(chosen);
  const from = profileFieldsOf(current);
  const toTags = tagsOf(chosen);
  const fromTags = tagsOf(current);
  const otherFields = Array.from(
    new Set([...Object.keys(from), ...Object.keys(to)]),
  )
    .filter((field) => !PROFILE_FIELDS.includes(field))
    .sort();
  const tagFields = Array.from(
    new Set([...Object.keys(fromTags), ...Object.keys(toTags)]),
  ).sort();
  return [
    ...[...PROFILE_FIELDS, ...otherFields].map((field) => ({
      field,
      from: text(from[field]),
      to: text(to[field]),
    })),
    ...tagFields.map((field) => ({
      field,
      from: fromTags[field],
      to: toTags[field],
    })),
  ].filter((change) => change.from !== change.to);
}

export interface LazarusReadAnswer {
  events: Event[];
  answered: boolean;
}

export type LazarusCurrentCheck =
  | { status: "proceed"; current: Event | undefined }
  | { status: "changed"; current: Event }
  | { status: "unconfirmed" };

// Only a newer version is a change: the re-read asks fewer relays than the
// scan did. An empty answer from a write relay confirms; the local copy alone
// never does.
export function checkLazarusCurrent(
  reviewed: Event | undefined,
  local: Event | undefined,
  answers: LazarusReadAnswer[],
): LazarusCurrentCheck {
  let newest = reviewed;
  for (const event of [local, ...answers.flatMap((answer) => answer.events)]) {
    if (event && (!newest || event.created_at > newest.created_at)) {
      newest = event;
    }
  }
  if (newest && newest.id !== reviewed?.id) {
    return { status: "changed", current: newest };
  }
  if (!answers.some((answer) => answer.answered)) {
    return { status: "unconfirmed" };
  }
  return { status: "proceed", current: reviewed };
}

export interface LazarusRecoveryDraft {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

// Copies the version verbatim and dates it after current, even when a
// clobbering client's clock ran ahead.
export function buildLazarusRecoveryDraft(
  chosen: Event,
  {
    current,
    now = Math.floor(Date.now() / 1000),
  }: { current?: Event; now?: number } = {},
): LazarusRecoveryDraft {
  return {
    kind: chosen.kind,
    content: chosen.content,
    tags: chosen.tags.map((tag) => [...tag]),
    created_at: Math.max(now, (current?.created_at ?? 0) + 1),
  };
}

// NIP-46 requests travel NIP-44 encrypted, which caps a request's plaintext.
const NIP46_MAX_REQUEST_BYTES = 65535;

/** Whether a remote signer can take this version in one request. */
export function fitsRemoteSigner(chosen: Event): boolean {
  const draft = { ...buildLazarusRecoveryDraft(chosen), pubkey: chosen.pubkey };
  const request = JSON.stringify({
    id: "0".repeat(64),
    method: "sign_event",
    params: [JSON.stringify(draft)],
  });
  return new TextEncoder().encode(request).length <= NIP46_MAX_REQUEST_BYTES;
}
