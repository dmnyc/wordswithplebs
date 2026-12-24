import {
  fetchEvents,
  fetchUserRelays,
  getCurrentUser,
  getDiscoveryRelayUrls,
  getNDK,
  getRelayUrls,
  limitRelayUrls,
  mergeRelayUrls,
} from "./client";
import { NDKRelaySet } from "@nostr-dev-kit/ndk";
import { decryptGameState } from "./encryption";
import { recordGameState } from "../prizes/prizeStore";
import { signerConfirmed } from "./signerCheck";
import { isDeletionMarker } from "./deletedEvents";
import type { GameState, GameStatus } from "../types/game";
import { GameEngine } from "../engine/GameEngine";
import { NostrSync } from "./NostrSync";
import {
  GAME_D_TAG_PREFIX,
  GAME_KIND,
  RACK_D_TAG_PREFIX,
} from "../types/nostr";
import { isIdleGame } from "../utils/gameDecay";

export interface GameSummary {
  gameId: string;
  opponentPubkey: string;
  players: string[];
  updatedAt: number;
  eventId: string;
  status?: GameStatus;
  turnIndex?: number;
  activePlayer?: string;
  deletedBy?: string;
  creatorPubkey?: string;
  playerOne?: string;
  playerTwo?: string;
  p1Score?: number;
  p2Score?: number;
  lastMoveWord?: string | null;
  lastMoveScore?: number;
  lastMovePlayer?: string;
  winner?: string;
}

const getTagValues = (tags: string[][], name: string): string[] =>
  tags.filter((tag) => tag[0] === name && tag[1]).map((tag) => tag[1]);

const getEventKey = (event: { id: string; deduplicationKey?: () => string }) =>
  typeof event.deduplicationKey === "function"
    ? event.deduplicationKey()
    : event.id;

// Cache decrypted game summaries by eventId to avoid redundant NIP-44 decryption
const summaryCache = new Map<string, GameSummary>();

// --- localStorage lobby cache ---
const LOBBY_CACHE_KEY = "wwz_lobby_games";

export function loadCachedGames(pubkey: string): GameSummary[] {
  try {
    const raw = localStorage.getItem(`${LOBBY_CACHE_KEY}_${pubkey}`);
    if (!raw) return [];
    return JSON.parse(raw) as GameSummary[];
  } catch {
    return [];
  }
}

export function saveCachedGames(pubkey: string, games: GameSummary[]): void {
  try {
    localStorage.setItem(`${LOBBY_CACHE_KEY}_${pubkey}`, JSON.stringify(games));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Optimistically update a game in the lobby cache after a move is played.
 * Sets activePlayer to the opponent so the lobby shows "Waiting" immediately.
 */
export function optimisticMovePlayed(
  userPubkey: string,
  gameId: string,
  opponentPubkey: string,
  newScore?: { p1Score: number; p2Score: number },
  status?: GameStatus,
): void {
  const games = loadCachedGames(userPubkey);
  const game = games.find((g) => g.gameId === gameId);
  if (!game) return;
  game.activePlayer = opponentPubkey;
  game.updatedAt = Math.floor(Date.now() / 1000);
  if (game.turnIndex != null) game.turnIndex += 1;
  if (status) {
    game.status = status;
  }
  if (newScore) {
    game.p1Score = newScore.p1Score;
    game.p2Score = newScore.p2Score;
  }
  saveCachedGames(userPubkey, games);
}

/**
 * Optimistically update a game's terminal status (abandoned/deleted/completed) in the lobby cache.
 */
export function optimisticGameStatusUpdated(
  userPubkey: string,
  gameId: string,
  status: GameStatus,
  extra?: { deletedBy?: string },
): void {
  const games = loadCachedGames(userPubkey);
  const game = games.find((g) => g.gameId === gameId);
  if (!game) return;
  game.status = status;
  game.updatedAt = Math.floor(Date.now() / 1000);
  if (extra?.deletedBy) {
    game.deletedBy = extra.deletedBy;
  }
  saveCachedGames(userPubkey, games);
}

const TERMINAL_STATUSES: Set<GameStatus> = new Set([
  "completed",
  "abandoned",
  "deleted",
]);

/**
 * Step timings for the lobby load, logged in dev or when
 * localStorage.wwz_debug_lobby is "1" (so it can be turned on in production).
 */
function lobbyTimer(): (step: string, detail?: string) => void {
  let on = false;
  try {
    on = Boolean(import.meta.env?.DEV) || globalThis.localStorage?.getItem("wwz_debug_lobby") === "1";
  } catch {
    on = false;
  }
  if (!on) return () => {};
  const start = performance.now();
  let last = start;
  return (step, detail) => {
    const now = performance.now();
    console.info(
      `[lobby] ${step}: ${Math.round(now - last)}ms (total ${Math.round(now - start)}ms)${detail ? ` · ${detail}` : ""}`,
    );
    last = now;
  };
}

export interface FetchUserGamesOptions {
  /**
   * Called while games are still being checked, with every game whose state
   * is known so far (new information as it lands, cached data otherwise).
   * The returned list is the final word.
   */
  onUpdate?: (games: GameSummary[]) => void;
  /** The relays the games were looked up on. */
  onRelays?: (relayUrls: string[]) => void;
}

export async function fetchUserGames(
  pubkey: string,
  limit: number = 200,
  cachedGames?: GameSummary[],
  options: FetchUserGamesOptions = {},
): Promise<GameSummary[]> {
  const mark = lobbyTimer();
  const relayUrls = await getDiscoveryRelayUrls([pubkey]);
  options.onRelays?.(relayUrls);
  mark("your relays", `${relayUrls.length} relays`);

  // Step 1: Discover games via #p query, with an authors fallback for relays
  // that are inconsistent about indexing p-tags on addressable events.
  const [taggedEvents, authoredEvents] = await Promise.all([
    fetchEvents(
      {
        kinds: [GAME_KIND],
        "#p": [pubkey],
        limit,
      },
      {
        relayUrls,
        timeoutMs: 4000,
        relayReadyWaitMs: 500,
      },
    ),
    fetchEvents(
      {
        kinds: [GAME_KIND],
        authors: [pubkey],
        limit,
      },
      {
        relayUrls,
        timeoutMs: 4000,
        relayReadyWaitMs: 500,
      },
    ),
  ]);

  mark("find games", `${taggedEvents.length} tagged + ${authoredEvents.length} authored events`);
  const events = Array.from(
    new Map(
      [...taggedEvents, ...authoredEvents].map((event) => [
        getEventKey(event),
        event,
      ]),
    ).values(),
  );

  const map = new Map<string, GameSummary>();

  for (const event of events) {
    const dTag = getTagValues(event.tags, "d")[0];
    if (!dTag) continue;
    if (!dTag.startsWith(GAME_D_TAG_PREFIX)) continue;
    if (dTag.startsWith(RACK_D_TAG_PREFIX)) continue;

    const gameId = dTag.slice(GAME_D_TAG_PREFIX.length);
    const players = getTagValues(event.tags, "p");
    const opponent = players.find((p) => p !== pubkey) || "";
    const updatedAt = event.created_at || 0;

    const existing = map.get(gameId);
    if (!existing || updatedAt > existing.updatedAt) {
      map.set(gameId, {
        gameId,
        opponentPubkey: opponent,
        players,
        updatedAt,
        eventId: event.id,
      });
    }
  }

  // Build index of cached games that can skip Step 2 #d verification:
  //  - Terminal games (completed/abandoned/deleted)
  //  - Idle games (30+ days without a move) whose cached state is still current
  //    (if a player makes a new move in an idle game, Step 1 discovers the newer
  //    event with updatedAt > cached.updatedAt and it automatically re-enters Step 2).
  // Also carry forward known active cached games that Step 1 #p might have missed.
  const skipStep2Cache = new Map<string, GameSummary>();
  if (cachedGames) {
    for (const cg of cachedGames) {
      const isTerminal = Boolean(cg.status && TERMINAL_STATUSES.has(cg.status));
      const isCachedIdle = Boolean(cg.status && isIdleGame(cg.updatedAt));
      if (isTerminal || isCachedIdle) {
        skipStep2Cache.set(cg.gameId, cg);
      } else if (cg.gameId && !map.has(cg.gameId)) {
        map.set(cg.gameId, { ...cg });
      }
    }
  }

  // Step 2: Fetch by #d tag to get the true latest event for active games.
  // The #p query can miss events due to relay indexing quirks on addressable events.
  const eventById = new Map(events.map((e) => [e.id, e]));

  const gamesToQuery: GameSummary[] = [];
  for (const summary of map.values()) {
    const cached = skipStep2Cache.get(summary.gameId);
    if (cached && cached.updatedAt >= summary.updatedAt) {
      // Terminal or idle game with no newer event — reuse cached data entirely
      Object.assign(summary, cached);
    } else {
      gamesToQuery.push(summary);
    }
  }
  gamesToQuery.sort((a, b) => b.updatedAt - a.updatedAt);

  if (gamesToQuery.length > 0) {
    // Only expand opponents' NIP-65 relays for active, non-idle games (most recent
    // first, capped at 10) so stale opponents' dead relays don't stall every refresh.
    const activeOpponents = Array.from(
      new Set(
        gamesToQuery
          .filter((g) => !isIdleGame(g.updatedAt))
          .map((g) => g.opponentPubkey)
          .filter((p): p is string => Boolean(p && p !== pubkey)),
      ),
    ).slice(0, 10);

    const step2RelayUrls =
      activeOpponents.length > 0
        ? await getDiscoveryRelayUrls([pubkey, ...activeOpponents]).catch(
            () => relayUrls,
          )
        : relayUrls;
    mark("opponents' relays", `${activeOpponents.length} opponents, ${step2RelayUrls.length} relays`);

    // Batch #d queries for active/non-cached games (parallel)
    const D_TAG_BATCH_SIZE = 20;
    const batches: GameSummary[][] = [];
    for (let i = 0; i < gamesToQuery.length; i += D_TAG_BATCH_SIZE) {
      batches.push(gamesToQuery.slice(i, i + D_TAG_BATCH_SIZE));
    }

    await Promise.all(
      batches.map(async (batch) => {
        const dTags = batch.map((s) => `${GAME_D_TAG_PREFIX}${s.gameId}`);
        try {
          const gameEvents = await fetchEvents(
            {
              kinds: [GAME_KIND],
              "#d": dTags,
              limit: batch.length * 5,
            },
            {
              relayUrls: step2RelayUrls,
              timeoutMs: 4000,
              relayReadyWaitMs: 500,
            },
          );
          for (const event of gameEvents) {
            const dTag = getTagValues(event.tags, "d")[0];
            if (!dTag) continue;
            const gameId = dTag.slice(GAME_D_TAG_PREFIX.length);
            const summary = map.get(gameId);
            if (!summary) continue;
            const updatedAt = event.created_at || 0;
            if (updatedAt > summary.updatedAt) {
              const players = getTagValues(event.tags, "p");
              const opponent = players.find((p) => p !== pubkey) || "";
              summary.opponentPubkey = opponent || summary.opponentPubkey;
              summary.players = players.length > 0 ? players : summary.players;
              summary.updatedAt = updatedAt;
              summary.eventId = event.id;
            }
            eventById.set(event.id, event);
          }
        } catch {
          // Fall back to #p results if batch #d fetch fails
        }
      }),
    );

    mark("latest moves", `${gamesToQuery.length} games checked`);
  } else {
    mark("latest moves", "0 active games to check");
  }

  const summaries = Array.from(map.values()).sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );

  // Seed in-memory summaryCache from localStorage cache to avoid redundant
  // NIP-44 decryption after page reload. Only re-decrypt active non-idle legacy
  // entries that predate `lastMoveWord` so idle/ended games don't trigger a burst
  // of decrypt calls on external signers.
  if (cachedGames) {
    for (const cg of cachedGames) {
      if (!cg.eventId || !cg.status || summaryCache.has(cg.eventId)) continue;
      const isActiveNonIdle =
        !TERMINAL_STATUSES.has(cg.status) && !isIdleGame(cg.updatedAt);
      if (!isActiveNonIdle || "lastMoveWord" in cg) {
        summaryCache.set(cg.eventId, cg);
      }
    }
  }

  // While decrypting, report what's known so far: decrypted games as they
  // land, and the cached copy of everything else (brand-new games appear
  // once decrypted, so an ended game never flashes up as active).
  const cachedById = new Map((cachedGames ?? []).map((g) => [g.gameId, g]));
  let updateTimer: ReturnType<typeof setTimeout> | null = null;
  let decrypted = 0;
  const knownSoFar = (): GameSummary[] =>
    summaries
      .map((s) => (s.status ? { ...s } : cachedById.get(s.gameId)))
      .filter((g): g is GameSummary => Boolean(g))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  const scheduleUpdate = () => {
    if (!options.onUpdate || updateTimer) return;
    updateTimer = setTimeout(() => {
      updateTimer = null;
      options.onUpdate?.(knownSoFar());
    }, 250);
  };

  // Step 3: Decrypt latest state to get status + turn info.
  // Decrypt recent non-idle games first so the visible lobby updates immediately
  // even when an external signer queues decrypt calls sequentially.
  const decryptSummary = async (summary: GameSummary) => {
    const cached = summaryCache.get(summary.eventId);
    if (cached) {
      summary.status = cached.status;
      summary.deletedBy = cached.deletedBy;
      summary.creatorPubkey = cached.creatorPubkey;
      summary.playerOne = cached.playerOne;
      summary.playerTwo = cached.playerTwo;
      summary.turnIndex = cached.turnIndex;
      summary.activePlayer = cached.activePlayer;
      summary.p1Score = cached.p1Score;
      summary.p2Score = cached.p2Score;
      summary.lastMoveWord = cached.lastMoveWord;
      summary.lastMoveScore = cached.lastMoveScore;
      summary.lastMovePlayer = cached.lastMovePlayer;
      summary.winner = cached.winner;
      // Also reconcile opponentPubkey from cached authoritative data
      if (cached.opponentPubkey) {
        summary.opponentPubkey = cached.opponentPubkey;
      }
      return;
    }

    const event = eventById.get(summary.eventId);
    if (!event) return;
    // The newest event for the game is a deletion marker: the game is gone, and
    // there is nothing to decrypt. Cache it as deleted so it isn't asked about again.
    if (isDeletionMarker(event)) {
      summary.status = "deleted";
      summary.deletedBy = event.pubkey;
      summaryCache.set(summary.eventId, { ...summary });
      scheduleUpdate();
      return;
    }
    if (!summary.opponentPubkey) return;
    if (!(await signerConfirmed(pubkey))) return;
    try {
      const decryptKey =
        event.pubkey === pubkey ? summary.opponentPubkey : event.pubkey;
      const state = await decryptGameState<GameState>(
        decryptKey,
        event.content,
      );
      recordGameState(state, { createdAt: event.created_at });
      const history = Array.isArray(state.scoring?.history)
        ? state.scoring.history
        : [];
      const lastMove = history[history.length - 1];
      summary.status = state.meta.status;
      summary.deletedBy = state.meta.deletedBy;
      summary.creatorPubkey = state.meta.playerOne;
      summary.playerOne = state.meta.playerOne;
      summary.playerTwo = state.meta.playerTwo;
      summary.turnIndex = state.turn.index;
      summary.activePlayer = state.turn.activePlayer;
      summary.p1Score = state.scoring.p1Score;
      summary.p2Score = state.scoring.p2Score;
      summary.lastMoveWord = lastMove ? lastMove.word : null;
      summary.lastMoveScore = lastMove?.score;
      summary.lastMovePlayer = lastMove?.player;
      summary.winner = state.meta.winner;

      // Reconcile opponentPubkey with the authoritative decrypted state.
      // The p-tags used in Steps 1/2 can be stale due to relay caching or
      // NDK deduplication on addressable events; the encrypted playerOne/
      // playerTwo fields are the ground truth.
      if (state.meta.playerOne === pubkey) {
        summary.opponentPubkey = state.meta.playerTwo;
      } else if (state.meta.playerTwo === pubkey) {
        summary.opponentPubkey = state.meta.playerOne;
      }

      summaryCache.set(summary.eventId, { ...summary });
      decrypted += 1;
      scheduleUpdate();
    } catch {
      // Skip if decryption fails
    }
  };

  const recentSummaries: GameSummary[] = [];
  const olderSummaries: GameSummary[] = [];
  for (const summary of summaries) {
    if (!isIdleGame(summary.updatedAt)) {
      recentSummaries.push(summary);
    } else {
      olderSummaries.push(summary);
    }
  }

  await Promise.all(recentSummaries.map(decryptSummary));
  if (olderSummaries.length > 0) {
    if (options.onUpdate && recentSummaries.length > 0) {
      if (updateTimer) {
        clearTimeout(updateTimer);
        updateTimer = null;
      }
      options.onUpdate(knownSoFar());
    }
    await Promise.all(olderSummaries.map(decryptSummary));
  }

  if (updateTimer) clearTimeout(updateTimer);
  mark("decrypt", `${decrypted} decrypted, ${summaries.length - decrypted} from cache`);

  // Each move is a new event id; drop cached entries for older moves of the
  // games we just saw so the cache doesn't grow with every turn played.
  const currentByGame = new Map(summaries.map((s) => [s.gameId, s.eventId]));
  for (const [eventId, cached] of summaryCache) {
    const current = currentByGame.get(cached.gameId);
    if (current && current !== eventId) summaryCache.delete(eventId);
  }

  return summaries;
}

export async function deleteGameFromLobby(
  gameId: string,
  userPubkey: string,
): Promise<void> {
  const dTag = `${GAME_D_TAG_PREFIX}${gameId}`;
  const relayUrls = await getDiscoveryRelayUrls([userPubkey]);
  const events = await fetchEvents(
    {
      kinds: [GAME_KIND],
      "#d": [dTag],
      limit: 20,
    },
    {
      relayUrls,
      timeoutMs: 8000,
    },
  );

  if (events.length === 0) {
    throw new Error("Game not found on relays");
  }

  const sorted = events.sort(
    (a, b) => (b.created_at || 0) - (a.created_at || 0),
  );

  let lastError: Error | null = null;

  for (const event of sorted) {
    // A deletion marker has nothing to decrypt; don't ask the signer.
    if (isDeletionMarker(event)) continue;
    const players = getTagValues(event.tags, "p");
    if (players.length === 0 || !players.includes(userPubkey)) {
      continue;
    }
    const opponent = players.find((p) => p !== userPubkey) || "";
    if (!opponent) continue;

    let state: GameState;
    try {
      const decryptKey = event.pubkey === userPubkey ? opponent : event.pubkey;
      state = await decryptGameState<GameState>(decryptKey, event.content);
    } catch (err) {
      // Can't read this one: try the next newest.
      lastError = err instanceof Error ? err : new Error(String(err));
      continue;
    }

    // The newest readable state decides. Never fall back to an older one: an
    // ended game would otherwise be deleted from a state before it ended.
    if (state.meta.playerOne !== userPubkey) {
      throw new Error("Only the game creator can delete this game");
    }

    const newState = GameEngine.deleteGame(state, userPubkey);
    const sync = new NostrSync(gameId, opponent);
    await sync.publishGameState(newState, event.id);
    await sync.publishDeletionForGame(`Deleted Words With Zaps game ${gameId}`);
    optimisticGameStatusUpdated(userPubkey, gameId, "deleted", {
      deletedBy: userPubkey,
    });
    return;
  }

  throw (
    lastError || new Error("Unable to delete game. No decryptable state found.")
  );
}

/**
 * Look up a game's players by gameId across discovery relays.
 * Accepts an optional `hintPubkey` (e.g. from `?gameId=...&p=<inviter>`) so
 * cold invite links also query the inviter's NIP-65 relays.
 */
export async function fetchGamePlayers(
  gameId: string,
  hintPubkey?: string,
): Promise<{
  players: string[];
  updatedAt: number;
  eventId: string;
} | null> {
  const currentUser = getCurrentUser();
  const hintPubkeys = [currentUser?.pubkey, hintPubkey].filter(
    (p): p is string => Boolean(p),
  );
  const relayUrls = await getDiscoveryRelayUrls(hintPubkeys);
  const dTag = `${GAME_D_TAG_PREFIX}${gameId}`;
  const filter = {
    kinds: [GAME_KIND],
    "#d": [dTag],
    limit: 10,
  };

  // Query an explicit relay set so direct game open doesn't depend on which
  // pool relays happened to connect first.
  let events = await fetchEvents(filter, {
    relayUrls,
    timeoutMs: 8000,
  });

  // One retry after a short delay handles transient relay slowness and lets
  // any in-flight relay connections complete.
  if (events.length === 0) {
    await new Promise((r) => setTimeout(r, 2000));
    events = await fetchEvents(filter, {
      relayUrls,
      timeoutMs: 8000,
    });
  }

  if (events.length === 0) return null;

  const sorted = events.sort(
    (a, b) => (b.created_at || 0) - (a.created_at || 0),
  );
  const latest = sorted[0];
  const players = getTagValues(latest.tags, "p");

  return {
    players,
    updatedAt: latest.created_at || 0,
    eventId: latest.id,
  };
}

/**
 * Rebroadcast a game event to all connected relays plus both players' NIP-65 read + write relays.
 * Useful when opponents can't find the game event on their relays.
 */
export async function rebroadcastGame(gameId: string): Promise<number> {
  const currentUser = getCurrentUser();
  const discoveryRelays = await getDiscoveryRelayUrls(
    currentUser?.pubkey ? [currentUser.pubkey] : [],
  );
  const dTag = `${GAME_D_TAG_PREFIX}${gameId}`;
  const events = await fetchEvents(
    {
      kinds: [GAME_KIND],
      "#d": [dTag],
      limit: 10,
    },
    {
      relayUrls: discoveryRelays,
      timeoutMs: 8000,
    },
  );

  if (events.length === 0) {
    throw new Error("Game event not found");
  }

  // Get the latest event
  const sorted = events.sort(
    (a, b) => (b.created_at || 0) - (a.created_at || 0),
  );
  const latest = sorted[0];

  // Get players from the event and fetch BOTH read (inbox) and write (outbox) relays
  const players = getTagValues(latest.tags, "p");
  const playerRelays: string[] = [];

  await Promise.all(
    players.map(async (pubkey) => {
      try {
        const relays = await fetchUserRelays(pubkey);
        playerRelays.push(...relays.read, ...relays.write);
      } catch (err) {
        console.warn(`[rebroadcast] Failed to fetch relays for ${pubkey}:`, err);
      }
    }),
  );

  // Build relay set: pool relays + discovery relays + player read/write relays
  const ndk = getNDK();
  const allRelayUrls = mergeRelayUrls(
    getRelayUrls(),
    discoveryRelays,
    playerRelays,
  );

  // Create temporary relay set and give newly-added relays time to connect before publishing
  const relaySet = NDKRelaySet.fromRelayUrls(limitRelayUrls(allRelayUrls), ndk, true);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  console.log(
    `[rebroadcast] Publishing to ${allRelayUrls.length} relays (${playerRelays.length} from players)`,
  );

  // Rebroadcast original signed event (do NOT re-sign — it may be authored by the opponent)
  const relays = await latest.publish(relaySet, 5000);

  return relays.size;
}
