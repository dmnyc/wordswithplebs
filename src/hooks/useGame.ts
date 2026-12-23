import { useState, useEffect, useCallback, useRef } from "react";
import type { GameState, TilePlacement, ValidationResult } from "../types/game";
import type { DecryptedGameEvent } from "../types/nostr";
import { GameEngine } from "../engine/GameEngine";
import { TILE_DISTRIBUTION, RACK_SIZE } from "../engine/constants";
import { NostrSync } from "../nostr/NostrSync";
import { getCurrentUser } from "../nostr/client";
import {
  loadCachedGames,
  optimisticMovePlayed,
  optimisticGameStatusUpdated,
} from "../nostr/games";
import {
  repairUncreditedBonusWords,
  type CreditedBonusWord,
} from "../utils/moveHistory";

const TOTAL_TILES_IN_BAG = Object.values(TILE_DISTRIBUTION).reduce(
  (sum, count) => sum + count,
  0,
);

// Every tenth backup poll (about every 5 minutes) looks on every relay we know,
// not just the game's own.
const WIDE_POLL_EVERY = 10;

export interface UseGameReturn {
  gameState: GameState | null;
  playerRack: string[];
  isMyTurn: boolean;
  isLoading: boolean;
  error: string | null;
  lastEventId: string | null;

  // Actions
  createGame: (opponentPubkey: string) => Promise<string>;
  loadGame: (gameId: string, opponentPubkey: string) => Promise<void>;
  makeMove: (placements: TilePlacement[]) => Promise<ValidationResult>;
  pass: () => Promise<void>;
  exchange: (tiles: string[]) => Promise<void>;
  resign: () => Promise<void>;
  declareAbandoned: () => Promise<void>;
  deleteGame: () => Promise<void>;

  // Validation
  validateMove: (placements: TilePlacement[]) => ValidationResult;

  // Dev tools
  repairRack: () => Promise<string[]>;
  repairBonusWords: () => Promise<CreditedBonusWord[]>;
}

export function useGame(): UseGameReturn {
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [playerRack, setPlayerRack] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastEventId, setLastEventId] = useState<string | null>(null);

  const syncRef = useRef<NostrSync | null>(null);
  const gameIdRef = useRef<string | null>(null);
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const prevIsMyTurnRef = useRef<boolean | null>(null);
  const gameStateRef = useRef<GameState | null>(null);
  const lastEventIdRef = useRef<string | null>(null);
  // Each loadGame call gets a number; a load that's been superseded (another
  // load started, or the view unmounted) stops before it subscribes or polls.
  const loadSeqRef = useRef(0);

  const user = getCurrentUser();
  const myPubkey = user?.pubkey || "";

  const isMyTurn = gameState?.turn.activePlayer === myPubkey;

  useEffect(() => {
    gameStateRef.current = gameState;
  }, [gameState]);

  useEffect(() => {
    lastEventIdRef.current = lastEventId;
  }, [lastEventId]);

  const deriveOpponentRack = useCallback(
    (state: GameState, myRack: string[]): string[] => {
      const counts: Record<string, number> = { ...TILE_DISTRIBUTION };
      const consume = (tile: string) => {
        const key = tile.toUpperCase();
        if (counts[key] === undefined) return;
        counts[key] = Math.max(0, counts[key] - 1);
      };

      for (const tile of state.tileBag) {
        consume(tile);
      }

      for (const tile of myRack) {
        consume(tile);
      }

      for (const value of Object.values(state.board)) {
        if (!value) continue;
        if (typeof value === "string") {
          consume(value === "BLANK" ? "BLANK" : value);
        } else {
          consume(value.isBlank ? "BLANK" : value.letter);
        }
      }

      const opponentRack: string[] = [];
      for (const [letter, count] of Object.entries(counts)) {
        for (let i = 0; i < count; i += 1) {
          opponentRack.push(letter);
        }
      }
      return opponentRack;
    },
    [],
  );

  // Request notification permission on mount
  useEffect(() => {
    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }
  }, []);

  // Send browser notification when it becomes your turn
  useEffect(() => {
    if (prevIsMyTurnRef.current === false && isMyTurn === true) {
      // It just became our turn - always notify
      if ("Notification" in window && Notification.permission === "granted") {
        new Notification("Words With Zaps", {
          body: "It's your turn!",
          icon: "/assets/wwz_logo_stack.svg",
        });
      }
    }
    prevIsMyTurnRef.current = isMyTurn;
  }, [isMyTurn]);

  // Handle incoming game updates
  const handleGameUpdate = useCallback((event: DecryptedGameEvent) => {
    // Validate the update
    const currentState = gameStateRef.current;
    const currentEventId = lastEventIdRef.current;
    if (currentState && currentEventId) {
      const validation = syncRef.current?.validateStateUpdate(
        currentState,
        event,
        currentEventId,
      );

      if (validation && !validation.valid) {
        console.warn("Invalid state update:", validation.error);
        return;
      }
    }

    setGameState(event.state);
    setLastEventId(event.event.id);
  }, []);

  // Create a new game (draws Player 1's rack before publishing once)
  const createGame = useCallback(
    async (opponentPubkey: string): Promise<string> => {
      if (!myPubkey) {
        throw new Error("Must be logged in to create a game");
      }

      setIsLoading(true);
      setError(null);

      try {
        // Stop any existing sync before creating a new game
        syncRef.current?.stopSubscription();
        if (pollIntervalRef.current) {
          clearInterval(pollIntervalRef.current);
          pollIntervalRef.current = null;
        }

        const { gameId, state, playerOneRack, eventId } =
          await NostrSync.createGame(myPubkey, opponentPubkey);

        // Record that Player 1 already drew their initial rack so an immediate
        // loadGame() never draws a second rack if relay rack propagation lags
        localStorage.setItem(`wwz_drew_initial_${gameId}_${myPubkey}`, "true");

        // Set up sync for live updates
        syncRef.current = new NostrSync(gameId, opponentPubkey);
        gameIdRef.current = gameId;

        setGameState(state);
        setPlayerRack(playerOneRack);
        setLastEventId(eventId);

        // Subscribe to updates
        syncRef.current.subscribeToGameUpdates(
          handleGameUpdate,
          (err) => {
            setError(err.message);
          },
          { heartbeatMs: 45000 },
        );

        return gameId;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to create game";
        setError(message);
        throw err;
      } finally {
        setIsLoading(false);
      }
    },
    [myPubkey, handleGameUpdate],
  );

  // Load an existing game
  const loadGame = useCallback(
    async (gameId: string, opponentPubkey: string) => {
      if (!myPubkey) {
        throw new Error("Must be logged in to load a game");
      }

      setIsLoading(true);
      setError(null);

      // Tear down any previous subscription/poller before switching games
      syncRef.current?.stopSubscription();
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }

      const seq = ++loadSeqRef.current;
      const isCurrent = () => seq === loadSeqRef.current;

      try {
        // Set up sync
        const sync = new NostrSync(gameId, opponentPubkey);
        syncRef.current = sync;
        gameIdRef.current = gameId;

        // Fetch the game state and this player's rack at the same time.
        const [found, firstRack] = await Promise.all([
          sync.fetchLatestGameState(),
          sync.fetchPlayerRack().catch(() => null),
        ]);
        if (!isCurrent()) return;
        let latest = found;
        if (!latest) {
          throw new Error("Game not found");
        }
        // The lobby looks on more relays. If it has seen a later turn, find it.
        const lobbyTurn = loadCachedGames(myPubkey).find(
          (g) => g.gameId === gameId,
        )?.turnIndex;
        if (lobbyTurn != null && lobbyTurn > latest.state.turn.index) {
          const wider = await sync
            .fetchLatestGameState({ wide: true })
            .catch(() => null);
          if (!isCurrent()) return;
          if (wider && wider.state.turn.index > latest.state.turn.index) {
            latest = wider;
          }
        }

        let rackData = firstRack;
        let rack = rackData?.rack || [];
        let updatedState = latest.state;
        let activeEventId = latest.event.id;

        // Check whether initial racks have already been drawn using the conserved
        // total tile count (99 total; 92 after P1 draws, 85 after both draw).
        const boardTileCount = Object.keys(updatedState.board).length;
        const accountedTiles = updatedState.tileBag.length + boardTileCount;
        const bothInitialRacksDrawn =
          accountedTiles <= TOTAL_TILES_IN_BAG - 2 * RACK_SIZE;
        const canDrawInitialRack =
          (myPubkey === updatedState.meta.playerTwo && !bothInitialRacksDrawn) ||
          (myPubkey === updatedState.meta.playerOne &&
            accountedTiles === TOTAL_TILES_IN_BAG);

        // If no rack exists and this player hasn't drawn their initial tiles yet, draw them
        const drawLockKey = `wwz_drew_initial_${gameId}_${myPubkey}`;
        const alreadyDrew = localStorage.getItem(drawLockKey) === "true";
        const mightDrawInitialRack =
          rack.length === 0 &&
          !alreadyDrew &&
          canDrawInitialRack &&
          updatedState.meta.status === "active";
        if (mightDrawInitialRack) {
          // Look for the rack once more before drawing, so a player returning on
          // another device doesn't draw a second rack.
          await new Promise((resolve) => setTimeout(resolve, 1000));
          rackData = await sync
            .fetchPlayerRack({ wide: true })
            .catch(() => null);
          if (!isCurrent()) return;
          rack = rackData?.rack || [];
        }
        if (mightDrawInitialRack && rack.length === 0) {
          const [drawnRack, remainingBag] = GameEngine.drawInitialRack(
            updatedState.tileBag,
          );
          const nextState = { ...updatedState, tileBag: remainingBag };

          // Save the rack and publish updated bag BEFORE setting the localStorage lock
          await sync.savePlayerRack({ rack: drawnRack });
          const newEventId = await sync.publishGameState(
            nextState,
            latest.event.id,
          );
          localStorage.setItem(drawLockKey, "true");

          rack = drawnRack;
          updatedState = nextState;
          activeEventId = newEventId;
        }

        if (!isCurrent()) return;
        setGameState(updatedState);
        setLastEventId(activeEventId);
        setPlayerRack(rack);

        // Subscribe to updates
        sync.subscribeToGameUpdates(
          handleGameUpdate,
          (err) => {
            setError(err.message);
          },
          { heartbeatMs: 45000 },
        );

        const checkForNewer = async (wide: boolean) => {
          if (syncRef.current !== sync || document.hidden) return;
          try {
            const polled = await sync.fetchLatestGameState({ wide });
            if (syncRef.current !== sync) return;
            const currentEventId = lastEventIdRef.current;
            const currentState = gameStateRef.current;
            if (!polled || polled.event.id === currentEventId) return;

            // Never regress to an older turn if the newest relay temporarily dropped
            if (currentState) {
              const isForwardTurn =
                polled.state.turn.index > currentState.turn.index;
              const isSameTurnTerminal =
                polled.state.turn.index === currentState.turn.index &&
                currentState.meta.status === "active" &&
                polled.state.meta.status !== "active";
              const isSameTurnP2Draw =
                polled.state.turn.index === currentState.turn.index &&
                polled.state.tileBag.length ===
                  currentState.tileBag.length - RACK_SIZE &&
                Object.keys(polled.state.board).length ===
                  Object.keys(currentState.board).length;

              if (!isForwardTurn && !isSameTurnTerminal && !isSameTurnP2Draw) {
                return;
              }
            }

            setGameState(polled.state);
            setLastEventId(polled.event.id);

            // Also refresh the rack
            const refreshedRack = await sync.fetchPlayerRack({ wide });
            if (syncRef.current === sync && refreshedRack?.rack) {
              setPlayerRack(refreshedRack.rack);
            }
          } catch (err) {
            console.warn("Polling error:", err);
          }
        };

        // Backup polling (every 30 seconds, skipped while the tab is hidden)
        if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
        let polls = 0;
        pollIntervalRef.current = setInterval(() => {
          polls += 1;
          void checkForNewer(polls % WIDE_POLL_EVERY === 0);
        }, 30000);

        // The game is on screen; now make sure no other relay has a later move
        // or a newer rack.
        void checkForNewer(true);
        void sync
          .fetchPlayerRack({ wide: true, newerOnly: true })
          .then((newer) => {
            if (syncRef.current === sync && newer?.rack) setPlayerRack(newer.rack);
          })
          .catch(() => {});
      } catch (err) {
        if (!isCurrent()) return;
        const message =
          err instanceof Error ? err.message : "Failed to load game";
        setError(message);
        throw err;
      } finally {
        if (isCurrent()) setIsLoading(false);
      }
    },
    [myPubkey, handleGameUpdate],
  );

  // Validate a potential move
  const validateMoveAction = useCallback(
    (placements: TilePlacement[]): ValidationResult => {
      if (!gameState) {
        return { valid: false, error: "No game loaded" };
      }

      return GameEngine.validateMove(gameState, placements, playerRack);
    },
    [gameState, playerRack],
  );

  // Make a move
  const makeMove = useCallback(
    async (placements: TilePlacement[]): Promise<ValidationResult> => {
      if (!gameState || !syncRef.current || !myPubkey) {
        return { valid: false, error: "Game not ready" };
      }

      if (!isMyTurn) {
        return { valid: false, error: "Not your turn" };
      }

      const validation = validateMoveAction(placements);
      if (!validation.valid) {
        return validation;
      }

      setIsLoading(true);
      setError(null);

      try {
        // Apply the move
        const {
          state: newState,
          move,
          tilesDrawn,
        } = GameEngine.applyMove(
          gameState,
          placements,
          myPubkey,
          lastEventId || "",
        );

        // Update rack: remove used tiles, add drawn tiles
        const newRack = [...playerRack];
        for (const p of placements) {
          const tileToRemove = p.isBlank ? "BLANK" : p.letter;
          const idx = newRack.indexOf(tileToRemove);
          if (idx !== -1) {
            newRack.splice(idx, 1);
          }
        }
        newRack.push(...tilesDrawn);

        const opponentRack = deriveOpponentRack(newState, newRack);
        const p1Rack =
          myPubkey === newState.meta.playerOne ? newRack : opponentRack;
        const p2Rack =
          myPubkey === newState.meta.playerTwo ? newRack : opponentRack;
        const didGoOut = newRack.length === 0;
        const finalState =
          didGoOut || GameEngine.isGameOver(newState, p1Rack, p2Rack)
            ? GameEngine.endGame(newState, p1Rack, p2Rack)
            : newState;

        // Publish game state to Nostr (critical - failure means move is lost)
        const eventId = await syncRef.current.publishGameState(
          finalState,
          lastEventId || "",
        );

        // Game state confirmed on relay(s). Update local state.
        setGameState(finalState);
        setLastEventId(eventId);

        // Save rack (non-critical - can be re-derived on reload)
        try {
          await syncRef.current.savePlayerRack({ rack: newRack });
        } catch (rackErr) {
          console.error("Failed to save rack after successful move:", rackErr);
        }
        setPlayerRack(newRack);

        // Optimistically update lobby cache
        const opponent =
          gameState.meta.playerOne === myPubkey
            ? gameState.meta.playerTwo
            : gameState.meta.playerOne;
        optimisticMovePlayed(
          myPubkey,
          gameIdRef.current!,
          opponent,
          {
            p1Score: finalState.scoring.p1Score,
            p2Score: finalState.scoring.p2Score,
          },
          finalState.meta.status,
        );

        return {
          valid: true,
          words: validation.words,
          score: move.score,
        };
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to make move";
        setError(message);
        return { valid: false, error: message };
      } finally {
        setIsLoading(false);
      }
    },
    [
      gameState,
      myPubkey,
      isMyTurn,
      lastEventId,
      playerRack,
      deriveOpponentRack,
      validateMoveAction,
    ],
  );

  // Pass turn
  const pass = useCallback(async () => {
    if (!gameState || !syncRef.current || !myPubkey) {
      throw new Error("Game not ready");
    }

    if (!isMyTurn) {
      throw new Error("Not your turn");
    }

    setIsLoading(true);
    setError(null);

    try {
      const newState = GameEngine.applyPass(
        gameState,
        myPubkey,
        lastEventId || "",
      );
      const opponentRack = deriveOpponentRack(newState, playerRack);
      const p1Rack =
        myPubkey === newState.meta.playerOne ? playerRack : opponentRack;
      const p2Rack =
        myPubkey === newState.meta.playerTwo ? playerRack : opponentRack;
      const finalState = GameEngine.isGameOver(newState, p1Rack, p2Rack)
        ? GameEngine.endGame(newState, p1Rack, p2Rack)
        : newState;
      const eventId = await syncRef.current.publishGameState(
        finalState,
        lastEventId || "",
      );

      setGameState(finalState);
      setLastEventId(eventId);

      // Optimistically update lobby cache
      const opponent =
        gameState.meta.playerOne === myPubkey
          ? gameState.meta.playerTwo
          : gameState.meta.playerOne;
      optimisticMovePlayed(
        myPubkey,
        gameIdRef.current!,
        opponent,
        {
          p1Score: finalState.scoring.p1Score,
          p2Score: finalState.scoring.p2Score,
        },
        finalState.meta.status,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to pass";
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [
    gameState,
    myPubkey,
    isMyTurn,
    lastEventId,
    playerRack,
    deriveOpponentRack,
  ]);

  // Exchange tiles
  const exchange = useCallback(
    async (tiles: string[]) => {
      if (!gameState || !syncRef.current || !myPubkey) {
        throw new Error("Game not ready");
      }

      if (!isMyTurn) {
        throw new Error("Not your turn");
      }

      setIsLoading(true);
      setError(null);

      try {
        const { state: newState, newTiles } = GameEngine.exchangeTiles(
          gameState,
          tiles,
          playerRack,
          myPubkey,
          lastEventId || "",
        );

        // Update rack — remove exchanged tiles one-at-a-time to handle duplicates
        const newRack = [...playerRack];
        for (const t of tiles) {
          const idx = newRack.indexOf(t);
          if (idx !== -1) newRack.splice(idx, 1);
        }
        newRack.push(...newTiles);

        // Publish game state (critical - failure means exchange is lost)
        const eventId = await syncRef.current.publishGameState(
          newState,
          lastEventId || "",
        );

        // Game state confirmed on relay(s). Update local state.
        setGameState(newState);
        setLastEventId(eventId);

        // Save rack (non-critical - can be re-derived on reload)
        try {
          await syncRef.current.savePlayerRack({ rack: newRack });
        } catch (rackErr) {
          console.error("Failed to save rack after exchange:", rackErr);
        }
        setPlayerRack(newRack);

        // Optimistically update lobby cache
        const opponent =
          gameState.meta.playerOne === myPubkey
            ? gameState.meta.playerTwo
            : gameState.meta.playerOne;
        optimisticMovePlayed(myPubkey, gameIdRef.current!, opponent, {
          p1Score: newState.scoring.p1Score,
          p2Score: newState.scoring.p2Score,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to exchange";
        setError(message);
        throw err;
      } finally {
        setIsLoading(false);
      }
    },
    [gameState, myPubkey, isMyTurn, lastEventId, playerRack],
  );

  // Resign
  const resign = useCallback(async () => {
    if (!gameState || !syncRef.current || !myPubkey) {
      throw new Error("Game not ready");
    }

    setIsLoading(true);
    setError(null);

    try {
      const newState = GameEngine.abandonGame(gameState, myPubkey);
      const eventId = await syncRef.current.publishGameState(
        newState,
        lastEventId || "",
      );

      setGameState(newState);
      setLastEventId(eventId);
      optimisticGameStatusUpdated(myPubkey, gameIdRef.current!, "abandoned");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to resign";
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [gameState, myPubkey, lastEventId]);

  // Declare abandoned (opponent idle 14+ days, no winner)
  const declareAbandoned = useCallback(async () => {
    if (!gameState || !syncRef.current || !myPubkey) {
      throw new Error("Game not ready");
    }

    setIsLoading(true);
    setError(null);

    try {
      const newState = GameEngine.declareAbandoned(gameState, myPubkey);
      const eventId = await syncRef.current.publishGameState(
        newState,
        lastEventId || "",
      );

      setGameState(newState);
      setLastEventId(eventId);
      optimisticGameStatusUpdated(myPubkey, gameIdRef.current!, "abandoned");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to declare abandoned";
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [gameState, myPubkey, lastEventId]);

  // Delete game (creator only)
  const deleteGame = useCallback(async () => {
    if (!gameState || !syncRef.current || !myPubkey) {
      throw new Error("Game not ready");
    }

    if (gameState.meta.playerOne !== myPubkey) {
      throw new Error("Only the game creator can delete this game");
    }

    setIsLoading(true);
    setError(null);

    try {
      const newState = GameEngine.deleteGame(gameState, myPubkey);
      const eventId = await syncRef.current.publishGameState(
        newState,
        lastEventId || "",
      );
      // Best-effort deletion notice for creator's events
      try {
        await syncRef.current.publishDeletionForGame(
          `Deleted Words With Zaps game ${gameState.meta.gameId}`,
        );
      } catch (err) {
        console.warn("Failed to publish deletion event:", err);
      }

      setGameState(newState);
      setLastEventId(eventId);
      optimisticGameStatusUpdated(myPubkey, gameIdRef.current!, "deleted", {
        deletedBy: myPubkey,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to delete";
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [gameState, myPubkey, lastEventId]);

  // Cleanup subscription and polling on unmount
  useEffect(() => {
    return () => {
      // Invalidate any load still in flight so it doesn't subscribe afterwards.
      loadSeqRef.current++;
      syncRef.current?.stopSubscription();
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
    };
  }, []);

  // Dev: repair rack by drawing missing tiles from the bag
  const repairRack = useCallback(async (): Promise<string[]> => {
    if (!gameState || !syncRef.current || !lastEventIdRef.current) {
      throw new Error("Game not ready");
    }

    const missing = RACK_SIZE - playerRack.length;
    if (missing <= 0) {
      return playerRack;
    }

    // Draw the missing tiles from the bag
    const [drawn, remainingBag] = GameEngine.drawTiles(
      gameState.tileBag,
      missing,
    );

    const repairedRack = [...playerRack, ...drawn];
    const repairedState = { ...gameState, tileBag: remainingBag };

    // Publish corrected game state with reduced bag
    const eventId = await syncRef.current.publishGameState(
      repairedState,
      lastEventIdRef.current,
    );

    // Save repaired rack
    await syncRef.current.savePlayerRack({ rack: repairedRack });

    setGameState(repairedState);
    setLastEventId(eventId);
    setPlayerRack(repairedRack);

    return repairedRack;
  }, [gameState, playerRack]);

  // Dev: retroactively credit any uncredited Bitcoin/Nostr bonus words in history
  const repairBonusWords = useCallback(async (): Promise<
    CreditedBonusWord[]
  > => {
    if (!gameState || !syncRef.current || !lastEventIdRef.current) {
      throw new Error("Game not ready");
    }

    const { state: repairedState, credited } =
      repairUncreditedBonusWords(gameState);
    if (credited.length === 0) {
      return [];
    }

    const eventId = await syncRef.current.publishGameState(
      repairedState,
      lastEventIdRef.current,
    );

    setGameState(repairedState);
    setLastEventId(eventId);

    return credited;
  }, [gameState]);

  return {
    gameState,
    playerRack,
    isMyTurn,
    isLoading,
    error,
    lastEventId,
    createGame,
    loadGame,
    makeMove,
    pass,
    exchange,
    resign,
    declareAbandoned,
    deleteGame,
    validateMove: validateMoveAction,
    repairRack,
    repairBonusWords,
  };
}

export default useGame;
