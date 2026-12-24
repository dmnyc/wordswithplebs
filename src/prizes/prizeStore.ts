/**
 * The player's prize tile ledger: tallied from every game state the app
 * decrypts, kept in localStorage, and synced to the player's relays as a
 * NIP-44 encrypted kind 30078 event so it follows them across devices.
 *
 * Relay copies merge as a union (see mergeLedgers), so a device that missed
 * games only ever gains. To keep signer prompts rare, the relay copy is only
 * published when a game ends or prize tiles change. Moves in active games
 * can always be recounted from the game itself.
 *
 * Each device remembers which relay copy it has already merged, so opening the
 * app only asks the signer to decrypt a copy it hasn't seen.
 *
 * Dev and preview builds count every game and sync under a separate key, so
 * prize tiles earned while testing never carry over to the real release.
 */

import type { GameState } from "../types/game";
import { createEvent, fetchOwnEvents, getCurrentUser, publishEvent } from "../nostr/client";
import { decryptMessage, encryptMessage, hasNip44Support } from "../nostr/encryption";
import { signerConfirmed } from "../nostr/signerCheck";
import {
  emptyLedger,
  mergeLedgers,
  tallyGame,
  type GameSource,
  type PracticeDifficulty,
  type PrizeLedger,
} from "./ledger";
import { MAX_ENCODED_LEDGER, decodeLedger, encodeLedger } from "./ledgerCodec";
import { PRIZE_TILES_LAUNCH_AT, awardPrizes } from "./rules";

export const PRIZE_TEST_BUILD = import.meta.env.DEV || import.meta.env.VITE_VERCEL_ENV === "preview";

/** Test builds keep their own ledger, so nothing earned testing carries over. */
const KIND_APP_DATA = 30078;
const D_TAG = PRIZE_TEST_BUILD ? "wordswithzaps/prizes-dev" : "wordswithzaps/prizes";
const storageKey = (pubkey: string) =>
  `wwz_prize_ledger_${PRIZE_TEST_BUILD ? "dev_" : ""}${pubkey.toLowerCase()}`;
const syncKey = (pubkey: string) => `${storageKey(pubkey)}_sync`;
const PUBLISH_DEBOUNCE_MS = 3000;

let _pubkey: string | null = null;
let _ledger: PrizeLedger = emptyLedger();
let _publishTimer: ReturnType<typeof setTimeout> | null = null;
let _publishing: Promise<void> | null = null;
let _publishAgain = false;
let _lastCreatedAt = 0;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* ignore */
    }
  });
}

export function getPrizeLedger(): PrizeLedger {
  return _ledger;
}

export function subscribePrizeLedger(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function loadLocal(pubkey: string): PrizeLedger {
  try {
    const raw = localStorage.getItem(storageKey(pubkey));
    if (!raw) return emptyLedger();
    const parsed = JSON.parse(raw) as PrizeLedger;
    return parsed?.v === 1 ? parsed : emptyLedger();
  } catch {
    return emptyLedger();
  }
}

function saveLocal(): boolean {
  if (!_pubkey) return false;
  try {
    localStorage.setItem(storageKey(_pubkey), JSON.stringify(_ledger));
    return true;
  } catch (err) {
    console.warn("[Prizes] Couldn't save the ledger locally:", err);
    return false;
  }
}

interface SyncRecord {
  /** The relay copy this device's ledger already includes. */
  mergedId?: string;
  /** Changes meant for the relays haven't reached them yet. */
  unsent?: boolean;
}

function loadSync(pubkey: string): SyncRecord {
  try {
    // Without the ledger itself, the record says nothing.
    if (!localStorage.getItem(storageKey(pubkey))) return {};
    return (JSON.parse(localStorage.getItem(syncKey(pubkey)) ?? "{}") as SyncRecord | null) ?? {};
  } catch {
    return {};
  }
}

function saveSync(pubkey: string, change: SyncRecord): void {
  try {
    localStorage.setItem(syncKey(pubkey), JSON.stringify({ ...loadSync(pubkey), ...change }));
  } catch {
    /* The next start decrypts the relay copy again. */
  }
}

/** Swap in a new ledger, awarding any levels it reaches. */
function commit(next: PrizeLedger, { sync }: { sync: boolean }): string[] {
  const { ledger, awarded } = awardPrizes(next, Math.floor(Date.now() / 1000), PRIZE_TILES_LAUNCH_AT);
  _ledger = ledger;
  saveLocal();
  emit();
  if (sync || awarded.length > 0) schedulePublish();
  return awarded;
}

/** The newest relay copy; `ledger` is null when this device already merged it. */
async function fetchRelayLedger(
  pubkey: string,
): Promise<{ id: string; ledger: PrizeLedger | null } | null> {
  const events = await fetchOwnEvents(pubkey, { kinds: [KIND_APP_DATA], "#d": [D_TAG] });
  const latest = events.sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))[0];
  if (!latest) return null;
  _lastCreatedAt = Math.max(_lastCreatedAt, latest.created_at ?? 0);
  if (latest.id && latest.id === loadSync(pubkey).mergedId) return { id: latest.id, ledger: null };
  const ledger = await decodeLedger(await decryptMessage(pubkey, latest.content));
  if (!ledger) throw new Error("The relay ledger couldn't be read; leaving it alone");
  return { id: latest.id, ledger };
}

async function publishNow(): Promise<void> {
  const pubkey = _pubkey;
  if (!pubkey || getCurrentUser()?.pubkey !== pubkey || !hasNip44Support()) return;
  if (!(await signerConfirmed(pubkey)) || _pubkey !== pubkey) return;
  const encoded = await encodeLedger(_ledger);
  if (encoded.length > MAX_ENCODED_LEDGER) {
    console.warn("[Prizes] The ledger is too big to encrypt; keeping it on this device only.");
    return;
  }
  const event = createEvent(KIND_APP_DATA, await encryptMessage(pubkey, encoded), [
    ["d", D_TAG],
    ["encryption", "nip44"],
  ]);
  // Strictly newer than any copy seen, so relays never keep an older one.
  event.created_at = Math.max(Math.floor(Date.now() / 1000), _lastCreatedAt + 1);
  _lastCreatedAt = event.created_at;
  await publishEvent(event);
  // A change made while this was going out has its own publish waiting.
  const changedSince = _pubkey === pubkey && (_publishTimer !== null || _publishAgain);
  saveSync(pubkey, { mergedId: event.id, ...(changedSince ? {} : { unsent: false }) });
}

function schedulePublish(): void {
  if (_pubkey) saveSync(_pubkey, { unsent: true });
  if (_publishTimer) clearTimeout(_publishTimer);
  _publishTimer = setTimeout(() => {
    _publishTimer = null;
    if (_publishing) {
      _publishAgain = true;
      return;
    }
    _publishing = publishNow()
      .catch((err) => console.warn("[Prizes] Couldn't sync the ledger:", err))
      .finally(() => {
        _publishing = null;
        if (_publishAgain) {
          _publishAgain = false;
          schedulePublish();
        }
      });
  }, PUBLISH_DEBOUNCE_MS);
}

/**
 * Load the player's ledger from this device, then merge in the relay copy.
 * Publishes the merged ledger when this device had something the relays
 * didn't.
 */
export async function startPrizeLedger(pubkey: string): Promise<void> {
  if (_pubkey === pubkey) return;
  stopPrizeLedger();
  _pubkey = pubkey;
  _ledger = loadLocal(pubkey);
  emit();
  if (!hasNip44Support()) return;
  try {
    if (!(await signerConfirmed(pubkey)) || _pubkey !== pubkey) return;
    const copy = await fetchRelayLedger(pubkey);
    if (_pubkey !== pubkey) return;
    if (copy && !copy.ledger) {
      commit(_ledger, { sync: loadSync(pubkey).unsent === true });
      return;
    }
    const remote = copy?.ledger ?? null;
    const merged = remote ? mergeLedgers(_ledger, remote) : _ledger;
    const relayBehind = !remote || JSON.stringify(mergeLedgers(remote, merged)) !== JSON.stringify(remote);
    commit(merged, { sync: relayBehind && Object.keys(merged.games).length > 0 });
    if (copy && saveLocal()) saveSync(pubkey, { mergedId: copy.id });
  } catch (err) {
    console.warn("[Prizes] Couldn't load the relay ledger:", err);
  }
}

export function stopPrizeLedger(): void {
  if (_publishTimer) {
    clearTimeout(_publishTimer);
    _publishTimer = null;
  }
  _pubkey = null;
  _ledger = emptyLedger();
  emit();
}

/**
 * Tally a decrypted game state into the ledger. Call it for every state the
 * app sees, received or published: turns already counted are skipped.
 * Returns prize IDs earned by this update.
 */
export function recordGameState(
  state: GameState,
  options: { createdAt?: number; source?: GameSource; difficulty?: PracticeDifficulty } = {},
): string[] {
  const me = _pubkey;
  const gameId = state?.meta?.gameId;
  if (!me || !gameId) return [];
  const players = [state.meta.playerOne, state.meta.playerTwo].map((p) => p?.toLowerCase());
  if (!players.includes(me.toLowerCase())) return [];

  const prev = _ledger.games[gameId];
  const next = tallyGame(prev, {
    state,
    me,
    source: options.source ?? "people",
    difficulty: options.difficulty,
    endedAt: options.createdAt,
  });
  if (next === prev || JSON.stringify(next) === JSON.stringify(prev)) return [];
  const justEnded = !!next.finish && !prev?.finish;
  return commit({ ..._ledger, games: { ..._ledger.games, [gameId]: next } }, { sync: justEnded });
}

/** The player has seen these newly earned prize tiles. */
export function markPrizesSeen(ids: string[]): void {
  const unseen = _ledger.unseen.filter((id) => !ids.includes(id));
  if (unseen.length === _ledger.unseen.length) return;
  commit({ ..._ledger, unseen }, { sync: true });
}

/** These prize IDs went out in a Gamestr score event. */
export function markPrizesSent(ids: string[]): void {
  const sent = [...new Set([..._ledger.sent, ...ids])];
  if (sent.length === _ledger.sent.length) return;
  commit({ ..._ledger, sent }, { sync: true });
}
