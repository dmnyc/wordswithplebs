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
 * Dev and preview builds count every game and sync under a separate key, so
 * prize tiles earned while testing never carry over to the real release.
 */

import type { GameState } from "../types/game";
import { createEvent, fetchOwnEvents, getCurrentUser, publishEvent } from "../nostr/client";
import { decryptMessage, encryptMessage, hasNip44Support } from "../nostr/encryption";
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

/** When games start counting: every game in test builds, the release date otherwise. */
export const PRIZE_LAUNCH_AT = PRIZE_TEST_BUILD ? 0 : PRIZE_TILES_LAUNCH_AT;

const KIND_APP_DATA = 30078;
const D_TAG = PRIZE_TEST_BUILD ? "wordswithzaps/prizes-dev" : "wordswithzaps/prizes";
const storageKey = (pubkey: string) =>
  `wwz_prize_ledger_${PRIZE_TEST_BUILD ? "dev_" : ""}${pubkey.toLowerCase()}`;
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

function saveLocal(): void {
  if (!_pubkey) return;
  try {
    localStorage.setItem(storageKey(_pubkey), JSON.stringify(_ledger));
  } catch (err) {
    console.warn("[Prizes] Couldn't save the ledger locally:", err);
  }
}

/** Swap in a new ledger, awarding any levels it reaches. */
function commit(next: PrizeLedger, { sync }: { sync: boolean }): string[] {
  const { ledger, awarded } = awardPrizes(next, Math.floor(Date.now() / 1000), PRIZE_LAUNCH_AT);
  _ledger = ledger;
  saveLocal();
  emit();
  if (sync || awarded.length > 0) schedulePublish();
  return awarded;
}

async function fetchRelayLedger(pubkey: string): Promise<PrizeLedger | null> {
  const events = await fetchOwnEvents(pubkey, { kinds: [KIND_APP_DATA], "#d": [D_TAG] });
  const latest = events.sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))[0];
  if (!latest) return null;
  _lastCreatedAt = Math.max(_lastCreatedAt, latest.created_at ?? 0);
  const ledger = await decodeLedger(await decryptMessage(pubkey, latest.content));
  if (!ledger) throw new Error("The relay ledger couldn't be read; leaving it alone");
  return ledger;
}

async function publishNow(): Promise<void> {
  const pubkey = _pubkey;
  if (!pubkey || getCurrentUser()?.pubkey !== pubkey || !hasNip44Support()) return;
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
}

function schedulePublish(): void {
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
    const remote = await fetchRelayLedger(pubkey);
    if (_pubkey !== pubkey) return;
    const merged = remote ? mergeLedgers(_ledger, remote) : _ledger;
    const relayBehind = !remote || JSON.stringify(mergeLedgers(remote, merged)) !== JSON.stringify(remote);
    commit(merged, { sync: relayBehind && Object.keys(merged.games).length > 0 });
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
