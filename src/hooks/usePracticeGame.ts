import { useState, useEffect, useCallback, useRef } from "react";
import type { GameState, TilePlacement, ValidationResult } from "../types/game";
import type { PracticeDifficulty } from "../prizes/ledger";
import { GameEngine } from "../engine/GameEngine";
import { getDictionary } from "../engine/Dictionary";
import {
  computeComputerDecision,
  warmUpPracticeEngine,
} from "../engine/practiceEngine";
import { getCurrentUser } from "../nostr/client";
import { recordGameState } from "../prizes/prizeStore";
import {
  createPracticeSession,
  getComputerLabel,
  getComputerPlayerId,
  loadPracticeSession,
  savePracticeSession,
  type PracticeSessionData,
} from "../practice/practiceStore";

const COMPUTER_REPLY_MIN_MS = 250;

function shouldSkipReplyDelay(): boolean {
  if (typeof window === "undefined") return true;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

function removeTilesFromRack(rack: string[], tilesToRemove: string[]): string[] {
  const next = [...rack];
  for (const tile of tilesToRemove) {
    const idx = next.indexOf(tile);
    if (idx !== -1) next.splice(idx, 1);
  }
  return next;
}

function tallyPracticeState(state: GameState, difficulty: PracticeDifficulty): void {
  const ended = state.meta.status !== "active";
  recordGameState(state, {
    source: "practice",
    difficulty,
    ...(ended ? { createdAt: Math.floor(Date.now() / 1000) } : {}),
  });
}

export interface UsePracticeGameOptions {
  enabled: boolean;
  gameId?: string;
  difficulty?: PracticeDifficulty;
  onComputerAction?: (message: string) => void;
}

export interface UsePracticeGameReturn {
  gameState: GameState | null;
  playerRack: string[];
  difficulty: PracticeDifficulty;
  isMyTurn: boolean;
  isLoading: boolean;
  isComputerThinking: boolean;
  error: string | null;
  makeMove: (placements: TilePlacement[]) => Promise<ValidationResult>;
  pass: () => Promise<void>;
  exchange: (tiles: string[]) => Promise<void>;
  resign: () => Promise<void>;
  validateMove: (placements: TilePlacement[]) => ValidationResult;
}

export function usePracticeGame({
  enabled,
  gameId,
  difficulty: requestedDifficulty = "easy",
  onComputerAction,
}: UsePracticeGameOptions): UsePracticeGameReturn {
  const [session, setSession] = useState<PracticeSessionData | null>(null);
  const [isComputerThinking, setIsComputerThinking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sessionRef = useRef<PracticeSessionData | null>(null);
  sessionRef.current = session;
  const onComputerActionRef = useRef(onComputerAction);
  onComputerActionRef.current = onComputerAction;
  const turnSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const user = getCurrentUser();
  const myPubkey = user?.pubkey || "";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      turnSeqRef.current++;
    };
  }, []);

  const persistAndSet = useCallback(
    (next: PracticeSessionData) => {
      sessionRef.current = next;
      setSession(next);
      if (myPubkey) {
        savePracticeSession(myPubkey, next);
      }
      tallyPracticeState(next.state, next.difficulty);
    },
    [myPubkey],
  );

  const runComputerTurn = useCallback(
    async (current: PracticeSessionData) => {
      if (!myPubkey) return;
      if (current.state.meta.status !== "active") return;

      const computerId = getComputerPlayerId(current.difficulty);
      if (current.state.turn.activePlayer !== computerId) return;

      const seq = ++turnSeqRef.current;
      setIsComputerThinking(true);
      setError(null);

      try {
        // If resuming from a cold refresh, wait briefly for dictionary load.
        let waitAttempts = 0;
        while (!getDictionary().isLoaded() && waitAttempts < 50) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (!mountedRef.current || seq !== turnSeqRef.current) return;
          waitAttempts++;
        }
        if (!getDictionary().isLoaded()) {
          throw new Error("Dictionary is still loading. Try again in a moment.");
        }

        const minDelay = shouldSkipReplyDelay() ? 0 : COMPUTER_REPLY_MIN_MS;
        const [decision] = await Promise.all([
          computeComputerDecision(
            current.state.board,
            current.computerRack,
            current.state.tileBag.length,
            current.difficulty,
          ),
          minDelay > 0
            ? new Promise((resolve) => setTimeout(resolve, minDelay))
            : Promise.resolve(),
        ]);

        if (!mountedRef.current || seq !== turnSeqRef.current) return;

        let nextState = current.state;
        let nextComputerRack = current.computerRack;
        const label = getComputerLabel(current.difficulty);

        if (decision.type === "move") {
          const { state: afterMove, tilesDrawn } = GameEngine.applyMove(
            current.state,
            decision.move.placements,
            computerId,
            "",
          );
          const usedTiles = decision.move.placements.map((p) =>
            p.isBlank ? "BLANK" : p.letter,
          );
          nextComputerRack = [
            ...removeTilesFromRack(current.computerRack, usedTiles),
            ...tilesDrawn,
          ];
          const didGoOut = nextComputerRack.length === 0;
          nextState =
            didGoOut ||
            GameEngine.isGameOver(afterMove, current.humanRack, nextComputerRack)
              ? GameEngine.endGame(afterMove, current.humanRack, nextComputerRack)
              : afterMove;
        } else if (decision.type === "exchange") {
          const { state: afterExchange, newTiles } = GameEngine.exchangeTiles(
            current.state,
            decision.tiles,
            current.computerRack,
            computerId,
            "",
          );
          nextComputerRack = [
            ...removeTilesFromRack(current.computerRack, decision.tiles),
            ...newTiles,
          ];
          nextState = afterExchange;
          onComputerActionRef.current?.(
            `${label} swapped ${decision.tiles.length} tile${decision.tiles.length === 1 ? "" : "s"}`,
          );
        } else {
          const afterPass = GameEngine.applyPass(current.state, computerId, "");
          nextState = GameEngine.isGameOver(
            afterPass,
            current.humanRack,
            nextComputerRack,
          )
            ? GameEngine.endGame(afterPass, current.humanRack, nextComputerRack)
            : afterPass;
          onComputerActionRef.current?.(`${label} passed`);
        }

        const updated: PracticeSessionData = {
          ...current,
          state: nextState,
          computerRack: nextComputerRack,
          inGame: nextState.meta.status === "active",
        };
        persistAndSet(updated);
      } catch (err) {
        if (!mountedRef.current || seq !== turnSeqRef.current) return;
        const message =
          err instanceof Error ? err.message : "Computer move failed";
        setError(message);
      } finally {
        if (mountedRef.current && seq === turnSeqRef.current) {
          setIsComputerThinking(false);
        }
      }
    },
    [myPubkey, persistAndSet],
  );

  // Load or initialize the Practice session when enabled.
  useEffect(() => {
    if (!enabled || !myPubkey) {
      setSession(null);
      setIsComputerThinking(false);
      setError(null);
      return;
    }

    warmUpPracticeEngine();
    turnSeqRef.current++;

    const saved = loadPracticeSession(myPubkey);
    let active: PracticeSessionData;
    if (saved && (!gameId || saved.state.meta.gameId === gameId)) {
      active = saved.inGame ? saved : { ...saved, inGame: saved.state.meta.status === "active" };
      savePracticeSession(myPubkey, active);
    } else {
      active = createPracticeSession(myPubkey, requestedDifficulty);
    }

    sessionRef.current = active;
    setSession(active);
    setError(null);

    // If a refresh occurred while it was the computer's turn, resume it automatically.
    if (
      active.state.meta.status === "active" &&
      active.state.turn.activePlayer !== myPubkey
    ) {
      void runComputerTurn(active);
    }
  }, [enabled, myPubkey, gameId, requestedDifficulty, runComputerTurn]);

  const gameState = session?.state ?? null;
  const playerRack = session?.humanRack ?? [];
  const difficulty = session?.difficulty ?? requestedDifficulty;
  const isMyTurn =
    Boolean(gameState) &&
    gameState?.meta.status === "active" &&
    gameState.turn.activePlayer === myPubkey &&
    !isComputerThinking;

  const validateMove = useCallback(
    (placements: TilePlacement[]): ValidationResult => {
      if (!gameState) {
        return { valid: false, error: "No game loaded" };
      }
      return GameEngine.validateMove(gameState, placements, playerRack);
    },
    [gameState, playerRack],
  );

  const makeMove = useCallback(
    async (placements: TilePlacement[]): Promise<ValidationResult> => {
      const current = sessionRef.current;
      if (!current || !myPubkey) {
        return { valid: false, error: "Game not ready" };
      }
      if (current.state.turn.activePlayer !== myPubkey || isComputerThinking) {
        return { valid: false, error: "Not your turn" };
      }

      const validation = GameEngine.validateMove(
        current.state,
        placements,
        current.humanRack,
      );
      if (!validation.valid) {
        return validation;
      }

      setError(null);

      const { state: afterMove, move, tilesDrawn } = GameEngine.applyMove(
        current.state,
        placements,
        myPubkey,
        "",
      );
      const usedTiles = placements.map((p) => (p.isBlank ? "BLANK" : p.letter));
      const nextHumanRack = [
        ...removeTilesFromRack(current.humanRack, usedTiles),
        ...tilesDrawn,
      ];

      const didGoOut = nextHumanRack.length === 0;
      const finalState =
        didGoOut ||
        GameEngine.isGameOver(afterMove, nextHumanRack, current.computerRack)
          ? GameEngine.endGame(afterMove, nextHumanRack, current.computerRack)
          : afterMove;

      const updated: PracticeSessionData = {
        ...current,
        state: finalState,
        humanRack: nextHumanRack,
        inGame: finalState.meta.status === "active",
      };
      persistAndSet(updated);

      if (finalState.meta.status === "active") {
        void runComputerTurn(updated);
      }

      return {
        valid: true,
        words: validation.words,
        score: move.score,
      };
    },
    [myPubkey, isComputerThinking, persistAndSet, runComputerTurn],
  );

  const pass = useCallback(async () => {
    const current = sessionRef.current;
    if (!current || !myPubkey) {
      throw new Error("Game not ready");
    }
    if (current.state.turn.activePlayer !== myPubkey || isComputerThinking) {
      throw new Error("Not your turn");
    }

    setError(null);

    const afterPass = GameEngine.applyPass(current.state, myPubkey, "");
    const finalState = GameEngine.isGameOver(
      afterPass,
      current.humanRack,
      current.computerRack,
    )
      ? GameEngine.endGame(afterPass, current.humanRack, current.computerRack)
      : afterPass;

    const updated: PracticeSessionData = {
      ...current,
      state: finalState,
      inGame: finalState.meta.status === "active",
    };
    persistAndSet(updated);

    if (finalState.meta.status === "active") {
      void runComputerTurn(updated);
    }
  }, [myPubkey, isComputerThinking, persistAndSet, runComputerTurn]);

  const exchange = useCallback(
    async (tiles: string[]) => {
      const current = sessionRef.current;
      if (!current || !myPubkey) {
        throw new Error("Game not ready");
      }
      if (current.state.turn.activePlayer !== myPubkey || isComputerThinking) {
        throw new Error("Not your turn");
      }

      setError(null);

      const { state: afterExchange, newTiles } = GameEngine.exchangeTiles(
        current.state,
        tiles,
        current.humanRack,
        myPubkey,
        "",
      );
      const nextHumanRack = [
        ...removeTilesFromRack(current.humanRack, tiles),
        ...newTiles,
      ];

      const updated: PracticeSessionData = {
        ...current,
        state: afterExchange,
        humanRack: nextHumanRack,
        inGame: true,
      };
      persistAndSet(updated);

      void runComputerTurn(updated);
    },
    [myPubkey, isComputerThinking, persistAndSet, runComputerTurn],
  );

  const resign = useCallback(async () => {
    const current = sessionRef.current;
    if (!current || !myPubkey) {
      throw new Error("Game not ready");
    }

    // Cancel any in-flight computer move before ending the game.
    turnSeqRef.current++;
    setIsComputerThinking(false);
    setError(null);

    const finalState = GameEngine.abandonGame(current.state, myPubkey);
    const updated: PracticeSessionData = {
      ...current,
      state: finalState,
      inGame: false,
    };
    persistAndSet(updated);
  }, [myPubkey, persistAndSet]);

  return {
    gameState,
    playerRack,
    difficulty,
    isMyTurn,
    isLoading: isComputerThinking,
    isComputerThinking,
    error,
    makeMove,
    pass,
    exchange,
    resign,
    validateMove,
  };
}

export default usePracticeGame;
