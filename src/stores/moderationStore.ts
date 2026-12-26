/**
 * The signed-in user's mute list (NIP-51 kind 10000) and follow list (kind 3),
 * for filtering the bell. Same singleton + listeners pattern as the other
 * stores.
 *
 * The mute list's private half is encrypted to yourself (NIP-44, or NIP-04
 * on older lists); it is decrypted once per list version and cached on this
 * device, so the signer is not asked again until the list changes.
 *
 * No answer from relays is not an empty list: the cached copy stays.
 */
import { signerConfirmed } from "../nostr/signerCheck";
import { collectMuteTags, emptyMuteSet, type MuteSet } from "../utils/mute";
import { muteTagParts } from "../utils/muteReason";

export interface ModerationState {
  pubkey: string | null;
  mute: MuteSet;
  /** People on the private part of the list, with why ("" when not said). */
  privateMutes: Map<string, string>;
  /** null until the follow list has loaded. */
  follows: Set<string> | null;
}

interface StoredModeration {
  muteListId?: string;
  publicTags: string[][];
  /** Decrypted from the list's content. */
  privateTags: string[][];
  follows?: string[];
}

const muteOf = (s: StoredModeration | null) =>
  collectMuteTags([...(s?.publicTags ?? []), ...(s?.privateTags ?? [])], emptyMuteSet());

const reasonsOf = (privateTags: string[][] = []) =>
  new Map(
    privateTags
      .filter((t) => t[0] === "p" && t[1])
      .map((t): [string, string] => [t[1], muteTagParts(t).reason]),
  );

const STORAGE_PREFIX = "wwz_moderation_v2_";

let state: ModerationState = { pubkey: null, mute: emptyMuteSet(), privateMutes: new Map(), follows: null };
const listeners = new Set<() => void>();
let loadToken = 0;

function emit() {
  listeners.forEach((l) => l());
}

export function getModeration(): ModerationState {
  return state;
}

export function subscribeToModeration(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function readStored(pubkey: string): StoredModeration | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + pubkey);
    return raw ? (JSON.parse(raw) as StoredModeration) : null;
  } catch {
    return null;
  }
}

function writeStored(pubkey: string, value: StoredModeration) {
  try {
    localStorage.setItem(STORAGE_PREFIX + pubkey, JSON.stringify(value));
  } catch {
    // storage full or blocked: keep it in memory only
  }
}

function setState(next: ModerationState) {
  state = next;
  emit();
}

/** Test and demo hook: set the lists directly. */
export function setModeration(pubkey: string, muteTags: string[][], follows?: string[]) {
  setState({
    pubkey,
    mute: collectMuteTags(muteTags, emptyMuteSet()),
    privateMutes: reasonsOf(muteTags),
    follows: follows ? new Set(follows) : null,
  });
}

export function clearModeration(): void {
  loadToken++;
  setState({ pubkey: null, mute: emptyMuteSet(), privateMutes: new Map(), follows: null });
}

/** Load both lists for the signed-in user: the cached copy at once, then relays. */
export async function loadModeration(pubkey: string): Promise<void> {
  const token = ++loadToken;
  const stored = readStored(pubkey);
  setState({
    pubkey,
    mute: muteOf(stored),
    privateMutes: reasonsOf(stored?.privateTags),
    follows: stored?.follows ? new Set(stored.follows) : null,
  });

  // Loaded lazily so the store itself stays free of NDK (and testable).
  const { fetchLatestList, decryptOwnList } = await import("../nostr/moderation");
  const [muteEvent, followEvent] = await Promise.all([
    fetchLatestList(pubkey, 10000).catch(() => null),
    fetchLatestList(pubkey, 3).catch(() => null),
  ]);
  if (token !== loadToken) return;

  const next: StoredModeration = { publicTags: [], privateTags: [], ...stored };
  if (muteEvent) {
    let privateTags: string[][] = [];
    let current = true;
    if (stored?.muteListId === muteEvent.id) {
      privateTags = stored.privateTags;
    } else if (muteEvent.content) {
      // A signer that refuses or can't decrypt keeps the previous private
      // entries, and the list id is left unrecorded so the next load retries.
      // The public half needs no signer, so it applies while the card is open.
      setState({
        ...state,
        mute: muteOf({ publicTags: muteEvent.tags, privateTags: stored?.privateTags ?? [] }),
      });
      try {
        if (!(await signerConfirmed(pubkey))) throw new Error("Signer hasn't confirmed the account");
        privateTags = await decryptOwnList(pubkey, muteEvent.content);
      } catch {
        privateTags = stored?.privateTags ?? [];
        current = false;
      }
      if (token !== loadToken) return;
    }
    next.muteListId = current ? muteEvent.id : stored?.muteListId;
    next.publicTags = muteEvent.tags;
    next.privateTags = privateTags;
  }
  if (followEvent) {
    next.follows = followEvent.tags
      .filter((t) => t[0] === "p" && /^[0-9a-f]{64}$/.test(t[1] ?? ""))
      .map((t) => t[1]);
  }
  writeStored(pubkey, next);
  setState({
    pubkey,
    mute: muteOf(next),
    privateMutes: reasonsOf(next.privateTags),
    follows: next.follows ? new Set(next.follows) : null,
  });
}

/** Entries this device holds for your lists, for the fail-closed check before a write. */
export function heldListEntries(pubkey: string): { follows: number; mutes: number } {
  const stored = readStored(pubkey);
  return {
    follows: stored?.follows?.length ?? 0,
    mutes: (stored?.publicTags.length ?? 0) + (stored?.privateTags.length ?? 0),
  };
}

// A list you just published replaces the copy here at once. Any load still in
// flight would bring back the older list, so it's canceled.
function applyStored(pubkey: string, update: (s: StoredModeration) => StoredModeration) {
  loadToken++;
  const next = update({ publicTags: [], privateTags: [], ...readStored(pubkey) });
  writeStored(pubkey, next);
  if (state.pubkey === pubkey) {
    setState({
      pubkey,
      mute: muteOf(next),
      privateMutes: reasonsOf(next.privateTags),
      follows: next.follows ? new Set(next.follows) : null,
    });
  }
}

export function applyFollowList(pubkey: string, tags: string[][]) {
  applyStored(pubkey, (s) => ({
    ...s,
    follows: tags.filter((t) => t[0] === "p" && /^[0-9a-f]{64}$/.test(t[1] ?? "")).map((t) => t[1]),
  }));
}

export function applyMuteList(
  pubkey: string,
  listId: string,
  publicTags: string[][],
  privateTags: string[][],
) {
  applyStored(pubkey, (s) => ({ ...s, muteListId: listId, publicTags, privateTags }));
}
