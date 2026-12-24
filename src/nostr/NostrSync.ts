import { NDKEvent, NDKFilter } from "@nostr-dev-kit/ndk";
import { SignerReadError } from "./signerCheck";
import { isDeletionMarker } from "./deletedEvents";
import type { GameState, PlayerRack } from "../types/game";
import { otherPlayer } from "../utils/otherPlayer";
import { RACK_SIZE, TILE_DISTRIBUTION } from "../engine/constants";
import {
  GAME_KIND,
  GAME_D_TAG_PREFIX,
  RACK_D_TAG_PREFIX,
  DecryptedGameEvent,
} from "../types/nostr";
import {
  getCurrentUser,
  fetchEvents,
  publishEvent,
  createEvent,
  ensureNDK,
  signWithTimeout,
  subscribeToEvents,
  getDiscoveryRelayUrls,
} from "./client";
import { getGameRelays, mainGameRelays, noteRelayFailure } from "./gameRelays";
import {
  encryptGameState,
  decryptGameState,
  encryptToSelf,
  decryptFromSelf,
} from "./encryption";
import { recordGameState } from "../prizes/prizeStore";

const TOTAL_TILES_IN_BAG = Object.values(TILE_DISTRIBUTION).reduce(
  (sum, count) => sum + count,
  0,
);

/**
 * Pure validation helper for incoming game state transitions.
 * Allows:
 * 1. Normal turn advances (turn.index + 1, activePlayer authored, matching lastMoveHash) on active games
 * 2. Terminal status updates (abandoned by either player, deleted by creator) on active games
 * 3. Player 2's initial 7-tile rack draw (same turn.index, bag reduced by RACK_SIZE, board & scores unchanged)
 */
export function validateStateTransition(
  currentState: GameState,
  newState: GameState,
  authorPubkey: string,
  expectedPreviousEventId: string,
): { valid: boolean; error?: string } {
  const players = [currentState.meta.playerOne, currentState.meta.playerTwo];
  if (!players.includes(authorPubkey)) {
    return {
      valid: false,
      error: `Unauthorized author: ${authorPubkey} is not a player in this game`,
    };
  }

  if (currentState.meta.status !== "active") {
    return {
      valid: false,
      error: `Game is already ${currentState.meta.status} and cannot transition`,
    };
  }

  // Allow terminal status transitions (resign / abandon / delete) from active games
  if (
    newState.meta.status === "abandoned" ||
    newState.meta.status === "deleted"
  ) {
    if (
      newState.meta.status === "deleted" &&
      authorPubkey !== currentState.meta.playerOne
    ) {
      return {
        valid: false,
        error: "Only the game creator can delete a game",
      };
    }
    return { valid: true };
  }

  // Allow Player 2's initial rack draw (reduces tileBag by RACK_SIZE without advancing turn)
  const currentBoardKeys = Object.keys(currentState.board);
  const newBoardKeys = Object.keys(newState.board);
  const initialDrawStillAvailable =
    currentState.tileBag.length + currentBoardKeys.length >
    TOTAL_TILES_IN_BAG - 2 * RACK_SIZE;
  if (
    initialDrawStillAvailable &&
    newState.meta.status === "active" &&
    newState.turn.index === currentState.turn.index &&
    newState.turn.activePlayer === currentState.turn.activePlayer &&
    authorPubkey === currentState.meta.playerTwo &&
    newState.tileBag.length === currentState.tileBag.length - RACK_SIZE &&
    newBoardKeys.length === currentBoardKeys.length &&
    JSON.stringify(newState.board) === JSON.stringify(currentState.board) &&
    newState.scoring.p1Score === currentState.scoring.p1Score &&
    newState.scoring.p2Score === currentState.scoring.p2Score &&
    newState.scoring.history.length === currentState.scoring.history.length
  ) {
    return { valid: true };
  }

  // Normal move / pass / exchange: turn index must increment by 1
  if (newState.turn.index !== currentState.turn.index + 1) {
    return {
      valid: false,
      error: `Invalid turn index: expected ${currentState.turn.index + 1}, got ${newState.turn.index}`,
    };
  }

  // Check lastMoveHash matches previous event (when known)
  if (
    expectedPreviousEventId &&
    newState.turn.lastMoveHash !== expectedPreviousEventId
  ) {
    return {
      valid: false,
      error: `Invalid lastMoveHash: expected ${expectedPreviousEventId}, got ${newState.turn.lastMoveHash}`,
    };
  }

  // Check it was the active player's turn
  if (authorPubkey !== currentState.turn.activePlayer) {
    return {
      valid: false,
      error: `Wrong player: expected ${currentState.turn.activePlayer}, got ${authorPubkey}`,
    };
  }

  return { valid: true };
}

/**
 * NostrSync - Handles game state synchronization via Nostr relays
 */
/**
 * Game-state events this tab published. NDK echoes our own publishes into our
 * subscriptions; decrypting them again would cost a signer round trip (a phone
 * prompt with a remote signer) for a state we already have. Events from the
 * same account on another device still come through.
 */
const publishedHere = new Set<string>();

/**
 * With only a few relays to ask, hear from all of them, since the newest move
 * may be on the slower one. A hung relay adds at most the grace period.
 */
const SHORT_LIST_FETCH = {
  timeoutMs: 8000,
  waitForAllRelays: true,
  graceAfterFirstAnswerMs: 1500,
};

function isTabHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}
const MAX_PUBLISHED_HERE = 200;

function rememberPublished(id: string): void {
  publishedHere.add(id);
  if (publishedHere.size > MAX_PUBLISHED_HERE) {
    const oldest = publishedHere.values().next().value;
    if (oldest) publishedHere.delete(oldest);
  }
}

export class NostrSync {
  private gameId: string;
  private opponentPubkey: string;
  private unsubscribe: (() => void) | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatMs: number | null = null;
  private visibilityHandler: (() => void) | null = null;
  private subscriptionGeneration = 0;
  private subscriptionCallbacks: {
    onUpdate: (event: DecryptedGameEvent) => void;
    onError?: (error: Error) => void;
  } | null = null;

  // Timestamp of the newest rack this game has seen, so an older copy from
  // another relay never replaces it.
  private rackSeenAt = 0;

  constructor(gameId: string, opponentPubkey: string) {
    this.gameId = gameId;
    this.opponentPubkey = opponentPubkey;
  }

  /**
   * Get the d-tag for game state events
   */
  private getGameDTag(): string {
    return `${GAME_D_TAG_PREFIX}${this.gameId}`;
  }

  /** Who one of your own game events was encrypted for: the other player it names. */
  private opponentOf(event: NDKEvent, myPubkey: string): string {
    const players = event.tags.filter((t) => t[0] === "p").map((t) => t[1]);
    return otherPlayer(players, myPubkey) || this.opponentPubkey;
  }

  /**
   * Get the d-tag for player rack events
   */
  private getRackDTag(): string {
    return `${RACK_D_TAG_PREFIX}${this.gameId}`;
  }

  /** The game's own relays: the main defaults and a few from each player. */
  private async gameRelays(myPubkey: string, opponent = this.opponentPubkey): Promise<string[]> {
    return getGameRelays([myPubkey, opponent]);
  }

  /**
   * Fetch the latest game state. Looks on the game's own relays, and on every
   * relay we know when it isn't there. `wide` goes straight to all of them.
   */
  async fetchLatestGameState(
    options: { wide?: boolean } = {},
  ): Promise<DecryptedGameEvent | null> {
    const user = getCurrentUser();
    if (!user?.pubkey) {
      throw new Error("Must be logged in to fetch game state");
    }

    const filter: NDKFilter = {
      kinds: [GAME_KIND],
      "#d": [this.getGameDTag()],
    };

    if (!options.wide) {
      const events = await fetchEvents(filter, {
        relayUrls: await this.gameRelays(user.pubkey),
        ...SHORT_LIST_FETCH,
      });
      const latest = await this.newestReadable(events, user.pubkey);
      if (latest) return latest;
    }

    const relayUrls = await getDiscoveryRelayUrls([
      user.pubkey,
      this.opponentPubkey,
    ]);
    let events = await fetchEvents(filter, {
      relayUrls,
      timeoutMs: 8000,
    });

    if (events.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      events = await fetchEvents(filter, {
        relayUrls,
        timeoutMs: 8000,
      });
    }

    return this.newestReadable(events, user.pubkey);
  }

  /** The newest of these game events that we can decrypt. */
  private async newestReadable(
    events: NDKEvent[],
    myPubkey: string,
  ): Promise<DecryptedGameEvent | null> {
    // Sort by created_at descending to get the most recent
    const sorted = events.sort(
      (a, b) => (b.created_at || 0) - (a.created_at || 0),
    );

    // Try to decrypt each event starting from most recent
    for (const event of sorted) {
      // Nothing to decrypt in a deletion marker; don't ask the signer.
      if (isDeletionMarker(event)) continue;
      try {
        const senderPubkey = event.pubkey;
        // Determine the other party for decryption
        const decryptKey =
          senderPubkey === myPubkey
            ? this.opponentOf(event, myPubkey)
            : senderPubkey;

        const state = await decryptGameState<GameState>(
          decryptKey,
          event.content,
        );
        recordGameState(state, { createdAt: event.created_at });

        return {
          event: {
            id: event.id,
            pubkey: event.pubkey,
            created_at: event.created_at || 0,
            kind: GAME_KIND,
            tags: event.tags,
            content: event.content,
            sig: event.sig || "",
          },
          state,
        };
      } catch (err) {
        // The signer hasn't confirmed the account; the next event can't do better.
        if (err instanceof SignerReadError) return null;
        // Failed to decrypt, try next event
        console.warn("Failed to decrypt event:", event.id, err);
        continue;
      }
    }

    return null;
  }

  /**
   * Publish a new game state to the game's relays. If they don't take it, it
   * goes to every relay we know.
   */
  async publishGameState(
    state: GameState,
    previousEventId?: string,
  ): Promise<string> {
    void previousEventId;
    const user = getCurrentUser();
    if (!user?.pubkey) {
      throw new Error("Must be logged in to publish game state");
    }

    // Only ever the other player in this game. Anyone else would get a readable
    // copy (with the tile bag), and the real opponent couldn't read the move.
    const opponentPubkey = otherPlayer(
      [state.meta.playerOne, state.meta.playerTwo],
      user.pubkey,
    );
    if (!opponentPubkey) {
      throw new Error("You're not a player in this game");
    }

    // Encrypt while the relay lists load; neither depends on the other.
    const encrypting = encryptGameState(opponentPubkey, state);

    const loadingRelays = this.gameRelays(user.pubkey, opponentPubkey);

    const encryptedContent = await encrypting;

    // Create the event with proper tags
    const event = createEvent(GAME_KIND, encryptedContent, [
      ["d", this.getGameDTag()],
      ["p", state.meta.playerOne],
      ["p", state.meta.playerTwo],
    ]);

    // Sign first so the id is known before NDK echoes the event locally.
    event.ndk = await ensureNDK();
    await signWithTimeout(event);
    rememberPublished(event.id);
    const relays = await publishEvent(event, {
      onlyRelays: await loadingRelays,
      onRelayFailure: noteRelayFailure,
    });
    // Only once it's out: a move that never published must not count.
    recordGameState(state, { createdAt: event.created_at });
    console.log(
      `[game] state confirmed by ${relays.size} relay(s) for game ${this.gameId}`,
    );

    return event.id;
  }

  /**
   * Fetch player's rack from the game's relays, or from every relay we know if
   * it isn't there (or with `wide`). With `newerOnly`, null means nothing newer
   * than the last rack seen.
   */
  async fetchPlayerRack(
    options: { wide?: boolean; newerOnly?: boolean } = {},
  ): Promise<PlayerRack | null> {
    const user = getCurrentUser();
    if (!user?.pubkey) {
      throw new Error("Must be logged in to fetch rack");
    }

    const filter: NDKFilter = {
      kinds: [GAME_KIND],
      authors: [user.pubkey],
      "#d": [this.getRackDTag()],
    };

    let events: NDKEvent[] = [];
    if (!options.wide) {
      events = await fetchEvents(filter, {
        relayUrls: await this.gameRelays(user.pubkey),
        ...SHORT_LIST_FETCH,
      });
    }
    if (events.length === 0) {
      events = await fetchEvents(filter, {
        relayUrls: await getDiscoveryRelayUrls([user.pubkey]),
        timeoutMs: 8000,
      });
    }

    if (events.length === 0) {
      return null;
    }

    // Get the most recent
    const sorted = events.sort(
      (a, b) => (b.created_at || 0) - (a.created_at || 0),
    );
    const latest = sorted[0];
    const savedAt = latest.created_at || 0;
    if (savedAt < this.rackSeenAt) return null;
    if (options.newerOnly && savedAt === this.rackSeenAt) return null;

    try {
      const rack = await decryptFromSelf<PlayerRack>(latest.content);
      // A newer rack may have been saved while this one was decrypting.
      if (savedAt < this.rackSeenAt) return null;
      this.rackSeenAt = savedAt;
      return rack;
    } catch (err) {
      console.error("Failed to decrypt rack:", err);
      return null;
    }
  }

  /**
   * Save player's rack to relays (encrypted to self)
   */
  async savePlayerRack(rack: PlayerRack): Promise<void> {
    const user = getCurrentUser();
    if (!user?.pubkey) {
      throw new Error("Must be logged in to save rack");
    }

    const [encryptedContent, onlyRelays] = await Promise.all([
      encryptToSelf(rack),
      this.gameRelays(user.pubkey),
    ]);

    const event = createEvent(GAME_KIND, encryptedContent, [
      ["d", this.getRackDTag()],
    ]);

    const relays = await publishEvent(event, {
      onlyRelays,
      onRelayFailure: noteRelayFailure,
    });
    this.rackSeenAt = Math.max(this.rackSeenAt, event.created_at || 0);
    console.log(
      `[game] rack confirmed by ${relays.size} relay(s) for game ${this.gameId}`,
    );
  }

  /**
   * Publish NIP-09 deletion events for this game (creator's events only)
   */
  async publishDeletionForGame(reason: string = "Game deleted"): Promise<void> {
    const user = getCurrentUser();
    if (!user?.pubkey) {
      throw new Error("Must be logged in to delete game");
    }

    const dTag = this.getGameDTag();
    const relayUrls = await getDiscoveryRelayUrls([
      user.pubkey,
      this.opponentPubkey,
    ]);
    const events = await fetchEvents(
      {
        kinds: [GAME_KIND],
        authors: [user.pubkey],
        "#d": [dTag],
        limit: 50,
      },
      {
        relayUrls,
        timeoutMs: 8000,
      },
    );

    if (events.length === 0) return;

    const tags: string[][] = events.map((event) => ["e", event.id]);
    tags.push(["a", `${GAME_KIND}:${user.pubkey}:${dTag}`]);
    tags.push(["k", GAME_KIND.toString()]);

    const deletionEvent = createEvent(5, reason, tags);
    await publishEvent(deletionEvent, { additionalRelays: relayUrls });
  }

  /**
   * Subscribe to game state updates on the game's relays.
   */
  subscribeToGameUpdates(
    onUpdate: (event: DecryptedGameEvent) => void,
    onError?: (error: Error) => void,
    options?: { heartbeatMs?: number },
  ): void {
    this.subscriptionCallbacks = { onUpdate, onError };
    this.heartbeatMs = options?.heartbeatMs ?? null;
    // Subscribing twice must not orphan the first subscription.
    this.unsubscribeOnly();
    this.startSubscription();
    this.startHeartbeat();
  }

  private startSubscription(): void {
    const user = getCurrentUser();
    if (!user?.pubkey) {
      this.subscriptionCallbacks?.onError?.(
        new Error("Must be logged in to subscribe"),
      );
      return;
    }

    const generation = ++this.subscriptionGeneration;
    const seenEventIds = new Set<string>();

    const filter: NDKFilter = {
      kinds: [GAME_KIND],
      "#d": [this.getGameDTag()],
      since: Math.floor(Date.now() / 1000) - 60, // Last minute
    };

    const handleEvent = async (event: NDKEvent) => {
      if (seenEventIds.has(event.id)) return;
      seenEventIds.add(event.id);
      if (publishedHere.has(event.id)) return;
      if (isDeletionMarker(event)) return;
      try {
        const senderPubkey = event.pubkey;
        const decryptKey =
          senderPubkey === user.pubkey
            ? this.opponentOf(event, user.pubkey)
            : senderPubkey;

        const state = await decryptGameState<GameState>(
          decryptKey,
          event.content,
        );
        recordGameState(state, { createdAt: event.created_at });

        this.subscriptionCallbacks?.onUpdate({
          event: {
            id: event.id,
            pubkey: event.pubkey,
            created_at: event.created_at || 0,
            kind: GAME_KIND,
            tags: event.tags,
            content: event.content,
            sig: event.sig || "",
          },
          state,
        });
      } catch (err) {
        this.subscriptionCallbacks?.onError?.(err as Error);
      }
    };

    // Start right away on the main defaults (usually connected already), then
    // add the players' relays once their lists are in.
    const main = mainGameRelays();
    const mainSub = subscribeToEvents(filter, handleEvent, undefined, {
      relayUrls: main,
    });
    let playerSub: { unsubscribe: () => void } | null = null;

    this.unsubscribe = () => {
      mainSub.unsubscribe();
      playerSub?.unsubscribe();
      playerSub = null;
    };

    this.gameRelays(user.pubkey)
      .then((relayUrls) => {
        if (generation !== this.subscriptionGeneration) return;
        const rest = relayUrls.filter((url) => !main.includes(url));
        if (!this.subscriptionCallbacks || rest.length === 0) return;
        playerSub = subscribeToEvents(filter, handleEvent, undefined, {
          relayUrls: rest,
        });
      })
      .catch(() => {
        // The main defaults stay subscribed
      });
  }

  private startHeartbeat(): void {
    if (!this.heartbeatMs || this.heartbeatMs <= 0) return;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
    }
    this.heartbeatTimer = setInterval(() => {
      // Nothing to refresh while the tab is hidden; resubscribe on return.
      if (!this.subscriptionCallbacks || isTabHidden()) return;
      this.unsubscribeOnly();
      this.startSubscription();
    }, this.heartbeatMs);
    if (!this.visibilityHandler && typeof document !== "undefined") {
      this.visibilityHandler = () => {
        if (isTabHidden() || !this.subscriptionCallbacks) return;
        this.unsubscribeOnly();
        this.startSubscription();
      };
      document.addEventListener("visibilitychange", this.visibilityHandler);
    }
  }

  private unsubscribeOnly(): void {
    this.subscriptionGeneration += 1;
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }

  /**
   * Stop listening for updates
   */
  stopSubscription(): void {
    this.subscriptionCallbacks = null;
    this.unsubscribeOnly();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.visibilityHandler && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.visibilityHandler);
      this.visibilityHandler = null;
    }
  }

  /**
   * Validate an incoming state update
   */
  validateStateUpdate(
    currentState: GameState,
    newEvent: DecryptedGameEvent,
    expectedPreviousEventId: string,
  ): { valid: boolean; error?: string } {
    return validateStateTransition(
      currentState,
      newEvent.state,
      newEvent.event.pubkey,
      expectedPreviousEventId,
    );
  }

  /**
   * Create initial game state, draw Player 1's rack, and publish ONCE.
   * Publishing once (instead of publishing full bag and then reduced bag in the
   * same Unix second) avoids NIP-01 addressable-event tie-breaking where relays
   * can discard the reduced-bag event.
   */
  static async createGame(
    playerOne: string,
    playerTwo: string,
  ): Promise<{
    gameId: string;
    state: GameState;
    playerOneRack: string[];
    eventId: string;
  }> {
    // Import here to avoid circular dependency
    const { GameEngine } = await import("../engine/GameEngine");

    const initialState = GameEngine.initializeGame(playerOne, playerTwo);
    const [playerOneRack, remainingBag] = GameEngine.drawInitialRack(
      initialState.tileBag,
    );
    const state: GameState = { ...initialState, tileBag: remainingBag };

    const sync = new NostrSync(state.meta.gameId, playerTwo);
    await sync.savePlayerRack({ rack: playerOneRack });
    const eventId = await sync.publishGameState(state, "");

    return { gameId: state.meta.gameId, state, playerOneRack, eventId };
  }

  /**
   * List games for the current user
   */
  static async listUserGames(): Promise<DecryptedGameEvent[]> {
    const user = getCurrentUser();
    if (!user?.pubkey) {
      throw new Error("Must be logged in to list games");
    }

    const relayUrls = await getDiscoveryRelayUrls([user.pubkey]);

    // Fetch games where user is tagged
    const filter: NDKFilter = {
      kinds: [GAME_KIND],
      "#p": [user.pubkey],
    };

    const events = await fetchEvents(filter, { relayUrls, timeoutMs: 8000 });

    // Filter to only game state events (not racks)
    const gameEvents = events.filter((e) => {
      const dTag = e.tags.find((t) => t[0] === "d")?.[1];
      return dTag?.startsWith(GAME_D_TAG_PREFIX);
    });

    // Group by game ID and get latest for each
    const gameMap = new Map<string, NDKEvent>();
    for (const event of gameEvents) {
      const dTag = event.tags.find((t) => t[0] === "d")?.[1];
      if (!dTag) continue;

      const existing = gameMap.get(dTag);
      if (!existing || (event.created_at || 0) > (existing.created_at || 0)) {
        gameMap.set(dTag, event);
      }
    }

    // Decrypt and return
    const results: DecryptedGameEvent[] = [];
    for (const event of gameMap.values()) {
      if (isDeletionMarker(event)) continue;
      try {
        // Find opponent pubkey from p tags
        const pTags = event.tags.filter((t) => t[0] === "p").map((t) => t[1]);
        const opponentPubkey = pTags.find((p) => p !== user.pubkey) || pTags[0];

        const decryptKey =
          event.pubkey === user.pubkey ? opponentPubkey : event.pubkey;
        const state = await decryptGameState<GameState>(
          decryptKey,
          event.content,
        );
        recordGameState(state, { createdAt: event.created_at });

        results.push({
          event: {
            id: event.id,
            pubkey: event.pubkey,
            created_at: event.created_at || 0,
            kind: GAME_KIND,
            tags: event.tags,
            content: event.content,
            sig: event.sig || "",
          },
          state,
        });
      } catch (err) {
        console.warn("Failed to decrypt game event:", event.id, err);
      }
    }

    return results;
  }
}

export default NostrSync;
