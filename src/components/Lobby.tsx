import { useState, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useGame } from "../hooks/useGame";
import { useUserGames } from "../hooks/useUserGames";
import { getCurrentUser } from "../nostr/client";
import {
  fetchGameThread,
  getCachedGameThread,
  getGameThreadAddress,
  getFreshOpponentZapTarget,
  publishShareMessage,
  type GameThreadContext,
  type GameThreadState,
  type ShareMode,
} from "../nostr/share";
import { getNoteActions, recordZap } from "../stores/noteActionsStore";
import { fetchProfile, normalizePubkey } from "../nostr/profiles";
import type { GameSummary } from "../nostr/games";
import type { NostrProfile } from "../types/nostr";
import OpponentSearch from "./OpponentSearch";
import { ZTileLoader } from "./ZTileLoader";
import {
  TbHandFingerRight,
  TbCircleCheck,
  TbX,
  TbChevronDown,
  TbSearch,
} from "react-icons/tb";
import { NudgeModal } from "./NudgeModal";
import PracticeSection from "./PracticeSection";
import PrizeTilesCard from "./PrizeTilesCard";
import type { PracticeDifficulty } from "../prizes/ledger";
import type { PracticeSessionData } from "../practice/practiceStore";
import UserAvatar from "./UserAvatar";
import {
  canDeclareAbandoned,
  getDecayTier,
  IDLE_HIDE_DAYS,
  isIdleGame,
  type DecayInfo,
} from "../utils/gameDecay";
import {
  filterLobbyGames,
  formatLobbyGameMeta,
  isGameEnded,
} from "../utils/userGames";
import { declareGameAbandoned } from "../nostr/abandonGame";
import { Modal } from "./Modal";
import { useWallet } from "../hooks/useWallet";
import { isGameDismissed, addDismissedGame } from "../settings/appSettings";
import {
  clearUserNudge,
  formatNudgeCooldown,
  getNudgeCooldownRemainingMs,
  getNudgeCooldowns,
  recordUserNudge,
  subscribeToNudgeCooldowns,
} from "../stores/nudgeCooldownStore";
import "./Lobby.css";
import { buildShareLink } from "../utils/shareUrl";

interface LobbyProps {
  onGameStart: (gameId: string, opponentPubkey: string) => void;
  onStartPractice?: (difficulty: PracticeDifficulty) => void;
  onResumePractice?: (session: PracticeSessionData) => void;
  onToast?: (message: string, tone?: "success" | "error" | "info") => void;
  onZapSent?: () => void;
  onOpenWallet?: () => void;
  /** Set while playing anonymously. */
  onKeepAccount?: () => void;
  /** Still restoring the user's saved wallet: show a caption, not the setup prompt. */
  walletChecking?: boolean;
  prefillGameId?: string | null;
  prefillError?: string | null;
  /** Opens the prize tiles page; the lobby shows its guide card when set. */
  onOpenPrizeTiles?: () => void;
}

export function Lobby({
  onGameStart,
  onStartPractice,
  onResumePractice,
  onToast,
  onZapSent,
  onOpenWallet,
  onKeepAccount,
  walletChecking = false,
  prefillGameId,
  prefillError,
  onOpenPrizeTiles,
}: LobbyProps) {
  const [opponentInput, setOpponentInput] = useState("");
  const [selectedOpponent, setSelectedOpponent] = useState<NostrProfile | null>(
    null,
  );
  // The wallet prompt can be closed for good; the nav bar's "Set up" button
  // still opens wallet setup.
  const [walletPromptDismissed, setWalletPromptDismissed] = useState(() => {
    try {
      return localStorage.getItem("wwz_wallet_prompt_dismissed") === "1";
    } catch {
      return false;
    }
  });
  const dismissWalletPrompt = () => {
    setWalletPromptDismissed(true);
    try {
      localStorage.setItem("wwz_wallet_prompt_dismissed", "1");
    } catch {
      /* private mode: hide for this visit only */
    }
  };
  // Comes back on the next visit: losing the account is worth a reminder.
  const [anonymousPromptDismissed, setAnonymousPromptDismissed] = useState(false);
  const [joinGameId, setJoinGameId] = useState("");
  const [joinOpponent, setJoinOpponent] = useState("");
  const [showJoinForm, setShowJoinForm] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showEndedGames, setShowEndedGames] = useState(false);
  const [showGameSearch, setShowGameSearch] = useState(false);
  const [gameSearchQuery, setGameSearchQuery] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(10);
  const [showIdleGames, setShowIdleGames] = useState(false);
  const [abandoningIds, setAbandoningIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [showBulkAbandon, setShowBulkAbandon] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [profiles, setProfiles] = useState<Record<string, NostrProfile | null>>(
    {},
  );
  const [nudgeTarget, setNudgeTarget] = useState<{
    game: GameSummary;
    decay: DecayInfo;
  } | null>(null);
  const gameSearchInputRef = useRef<HTMLInputElement>(null);

  const { createGame } = useGame();
  const {
    games,
    isLoading: isLoadingGames,
    refresh: loadGames,
    scheduleRefresh,
    syncFromCache,
  } = useUserGames();
  const { zapUser, state: walletState } = useWallet();
  const isWalletConnected = walletState.connected;
  const user = getCurrentUser();
  const nudgeCooldowns = useSyncExternalStore(
    subscribeToNudgeCooldowns,
    () => getNudgeCooldowns(user?.pubkey),
  );
  const [cooldownNowMs, setCooldownNowMs] = useState(() => Date.now());
  const hasActiveNudgeCooldown = Object.keys(nudgeCooldowns).length > 0;

  useEffect(() => {
    if (!hasActiveNudgeCooldown) return;
    setCooldownNowMs(Date.now());
    const id = window.setInterval(() => setCooldownNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [hasActiveNudgeCooldown, nudgeCooldowns]);

  useEffect(() => {
    if (prefillGameId && !joinGameId) {
      setJoinGameId(prefillGameId);
      setShowJoinForm(true);
    }
    if (prefillError) {
      setError(prefillError);
    }
  }, [prefillGameId, prefillError, joinGameId]);

  useEffect(() => {
    if (showGameSearch) {
      gameSearchInputRef.current?.focus();
    }
  }, [showGameSearch]);

  // Refresh games when entering the lobby (cached list renders immediately).
  useEffect(() => {
    if (!user?.pubkey) return;
    loadGames();
  }, [user?.pubkey, loadGames]);

  const handleOpponentSelect = (profile: NostrProfile) => {
    setSelectedOpponent(profile);
    setError(null);
  };

  const handleCreateGame = useCallback(async () => {
    const pubkey =
      selectedOpponent?.pubkey || normalizePubkey(opponentInput) || "";
    if (!pubkey) {
      setError("Select an opponent or enter a valid npub");
      return;
    }

    if (pubkey === user?.pubkey) {
      setError("Cannot play against yourself");
      return;
    }

    setIsCreating(true);
    setError(null);

    try {
      const gameId = await createGame(pubkey);
      onGameStart(gameId, pubkey);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create game");
    } finally {
      setIsCreating(false);
    }
  }, [opponentInput, selectedOpponent, user?.pubkey, createGame, onGameStart]);

  const handleJoinGame = useCallback(() => {
    if (!joinGameId.trim() || !joinOpponent.trim()) {
      setError("Enter both game ID and opponent");
      return;
    }

    const pubkey = normalizePubkey(joinOpponent);
    if (!pubkey) {
      setError("Invalid opponent pubkey");
      return;
    }

    onGameStart(joinGameId.trim(), pubkey);
  }, [joinGameId, joinOpponent, onGameStart]);

  const getOpponentName = (pubkey: string) => {
    const profile = profiles[pubkey];
    return profile?.displayName || profile?.name || pubkey.slice(0, 8) + "...";
  };

  const getOpponentPicture = (pubkey: string) => profiles[pubkey]?.picture;

  const isMyTurn = (game: GameSummary) => game.activePlayer === user?.pubkey;

  // Active games with no move in IDLE_HIDE_DAYS drop out of the main list
  // into a collapsed Idle section. "Show ended" brings everything back.
  const isIdle = (game: GameSummary) =>
    !isGameEnded(game) && isIdleGame(game.updatedAt);

  const filteredGames = useMemo(
    () =>
      showEndedGames
        ? games
        : games.filter(
            (game) =>
              (!isGameEnded(game) || !isGameDismissed(game.gameId)) &&
              !isIdle(game),
          ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [games, showEndedGames],
  );
  const idleGames = useMemo(
    () => (showEndedGames ? [] : games.filter((game) => isIdle(game))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [games, showEndedGames],
  );
  // Only games waiting on the opponent can be declared abandoned.
  const abandonableIdleGames = idleGames.filter(
    (game) =>
      !isMyTurn(game) &&
      canDeclareAbandoned(game.updatedAt) &&
      !abandoningIds.has(game.gameId),
  );
  const visibleGames = useMemo(
    () => filteredGames.slice(0, visibleLimit),
    [filteredGames, visibleLimit],
  );
  const hasMore = filteredGames.length > visibleLimit;

  const hasSearchQuery = gameSearchQuery.trim().length > 0;
  const searchableGames = useMemo(
    () => (showEndedGames ? games : [...filteredGames, ...idleGames]),
    [showEndedGames, games, filteredGames, idleGames],
  );
  const searchMatches = useMemo(
    () =>
      hasSearchQuery
        ? filterLobbyGames(
            searchableGames,
            gameSearchQuery,
            profiles,
            user?.pubkey,
          )
        : [],
    [hasSearchQuery, searchableGames, gameSearchQuery, profiles, user?.pubkey],
  );

  // Load profiles for visible opponents — and for all searchable opponents once
  // the local filter is opened so idle/paginated games match by player name.
  useEffect(() => {
    if (!user?.pubkey) return;
    const pubkeys = new Set<string>();
    const shown = showGameSearch
      ? searchableGames
      : showIdleGames
        ? [...visibleGames, ...idleGames]
        : visibleGames;
    for (const game of shown) {
      const pk =
        game.opponentPubkey ||
        game.players.find((p) => p !== user.pubkey) ||
        "";
      if (pk) {
        pubkeys.add(pk);
      }
    }

    // Only fetch profiles we don't already have
    const toFetch = Array.from(pubkeys).filter((pk) => !(pk in profiles));
    if (toFetch.length === 0) return;

    let canceled = false;

    const loadProfiles = async () => {
      const results = await Promise.all(
        toFetch.map(async (pubkey) => {
          try {
            return await fetchProfile(pubkey);
          } catch {
            return null;
          }
        }),
      );

      if (canceled) return;

      setProfiles((prev) => {
        const next = { ...prev };
        toFetch.forEach((pubkey, index) => {
          next[pubkey] = results[index];
        });
        return next;
      });
    };

    loadProfiles();

    return () => {
      canceled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    user?.pubkey,
    visibleGames,
    idleGames,
    showIdleGames,
    showGameSearch,
    searchableGames,
  ]);

  // Auto-dismiss ended games after they've been shown once in the lobby,
  // so they're hidden on the next visit unless "Show ended" is toggled.
  useEffect(() => {
    if (showEndedGames) return;
    for (const game of visibleGames) {
      if (isGameEnded(game) && !isGameDismissed(game.gameId)) {
        addDismissedGame(game.gameId);
      }
    }
  }, [visibleGames, showEndedGames]);

  const getGameOpponent = (game: GameSummary) =>
    game.opponentPubkey ||
    game.players.find((p) => p !== user?.pubkey) ||
    "";

  const setAbandoning = (gameId: string, on: boolean) =>
    setAbandoningIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(gameId);
      else next.delete(gameId);
      return next;
    });

  // Publish one game's abandoned state. Returns whether it succeeded.
  const abandonGame = async (game: GameSummary): Promise<boolean> => {
    if (!user?.pubkey) return false;
    setAbandoning(game.gameId, true);
    try {
      await declareGameAbandoned(
        game.gameId,
        getGameOpponent(game),
        user.pubkey,
      );
      syncFromCache();
      return true;
    } catch (err) {
      console.error("Failed to declare game abandoned:", err);
      return false;
    } finally {
      setAbandoning(game.gameId, false);
    }
  };

  const handleDeclareAbandoned = async (game: GameSummary) => {
    const ok = await abandonGame(game);
    onToast?.(
      ok
        ? "Game declared abandoned."
        : "Couldn't declare that game abandoned. Try again.",
      ok ? "info" : "error",
    );
    if (ok) scheduleRefresh();
  };

  const handleBulkAbandon = async () => {
    const targets = abandonableIdleGames;
    if (targets.length === 0) return;
    setBulkProgress({ done: 0, total: targets.length });
    let succeeded = 0;
    // One at a time, so a slow signer (NIP-46) isn't flooded with requests.
    for (const game of targets) {
      if (await abandonGame(game)) succeeded += 1;
      setBulkProgress((prev) => (prev ? { ...prev, done: prev.done + 1 } : prev));
    }
    setBulkProgress(null);
    setShowBulkAbandon(false);
    const failed = targets.length - succeeded;
    onToast?.(
      failed === 0
        ? `Declared ${succeeded} game${succeeded === 1 ? "" : "s"} abandoned.`
        : `Declared ${succeeded} of ${targets.length} games abandoned. ${failed} failed; try again.`,
      failed === 0 ? "info" : "error",
    );
    scheduleRefresh();
  };

  const renderGameCard = (game: GameSummary) => {
    const opponentPubkey =
      game.opponentPubkey ||
      game.players.find((p) => p !== user?.pubkey) ||
      "";
    const ended = isGameEnded(game);
    const dismissed = ended && isGameDismissed(game.gameId);
    const myTurn = isMyTurn(game);
    const scorePreview = getScorePreview(game);
    const meta = formatLobbyGameMeta(game, user?.pubkey);
    const decay =
      !myTurn && !ended ? getDecayTier(game.updatedAt) : null;

    return (
      <div
        key={game.gameId}
        className={`game-card ${ended && dismissed ? "ended" : ""} ${ended && !dismissed && game.status === "completed" ? "completed" : ""} ${ended && !dismissed && game.status !== "completed" ? "forfeited" : ""} ${myTurn && !ended ? "my-turn" : ""} ${decay && decay.tier !== "fresh" ? `decay-${decay.tier}` : ""} ${abandoningIds.has(game.gameId) ? "abandoning" : ""}`}
        onClick={() => handleGameClick(game)}
      >
        <div className="opponent-avatar-wrapper">
          <UserAvatar
            src={
              opponentPubkey
                ? getOpponentPicture(opponentPubkey)
                : undefined
            }
            alt=""
            className="opponent-avatar"
          />
        </div>

        <div className="game-info">
          <div className="game-top-row">
            <span className="opponent-name">
              {opponentPubkey
                ? getOpponentName(opponentPubkey)
                : "Unknown"}
            </span>
            {!ended && (
              <span
                className={`turn-badge ${myTurn ? "your-turn" : decay ? decay.tier : "their-turn"}`}
              >
                {myTurn ? "Your turn" : (decay?.label ?? "Waiting")}
              </span>
            )}
          </div>
          <div className="game-subtext">
            {scorePreview && (
              <span className="game-score">
                {scorePreview.myScore} – {scorePreview.opponentScore}
              </span>
            )}
            {meta.moveText && (
              <span className="game-move-summary">
                {scorePreview ? "· " : ""}
                {meta.moveText}
              </span>
            )}
            {meta.timeText && (
              <span className="game-time">
                {scorePreview || meta.moveText ? "· " : ""}
                {meta.timeText}
              </span>
            )}
          </div>
        </div>

        {!ended && decay && decay.tier !== "fresh" && (() => {
          const nudgeCooldownMs = getNudgeCooldownRemainingMs(
            user?.pubkey,
            opponentPubkey,
            cooldownNowMs,
          );
          const onNudgeCooldown = nudgeCooldownMs > 0;
          const nudgeTitle = onNudgeCooldown
            ? `Already nudged — available in ${formatNudgeCooldown(nudgeCooldownMs)}`
            : "Send a nudge";
          return (
            <button
              className="nudge-icon-btn"
              title={nudgeTitle}
              aria-label={nudgeTitle}
              disabled={onNudgeCooldown}
              onClick={(e) => {
                e.stopPropagation();
                if (onNudgeCooldown) return;
                setNudgeTarget({ game, decay });
              }}
            >
              <TbHandFingerRight className="nudge-icon" />
            </button>
          );
        })()}

        {ended && game.status === "completed" && (
          <div className="completed-icon-btn">
            <TbCircleCheck className="completed-icon" />
          </div>
        )}

        {ended &&
          (game.status === "abandoned" ||
            game.status === "deleted") && (
            <div className="forfeited-icon-btn">
              <TbX className="forfeited-icon" />
            </div>
          )}
      </div>
    );
  };

  const nudgeGameLink = useMemo(() => {
    if (!nudgeTarget) return "";
    return buildShareLink({
      gameId: nudgeTarget.game.gameId,
      p: user?.pubkey,
    });
  }, [nudgeTarget, user?.pubkey]);

  const nudgeGameContext = useMemo<GameThreadContext | undefined>(() => {
    if (!nudgeTarget) return undefined;
    const game = nudgeTarget.game;
    const playerOne = game.playerOne || game.creatorPubkey || game.players[0];
    if (!game.gameId || !playerOne) return undefined;
    const playerTwo =
      game.playerTwo ||
      game.players.find((p) => p !== playerOne) ||
      game.opponentPubkey;
    return {
      gameId: game.gameId,
      playerOne,
      playerTwo,
    };
  }, [nudgeTarget]);

  const [nudgeGameThread, setNudgeGameThread] =
    useState<GameThreadState | null>(null);
  const [loadingNudgeThread, setLoadingNudgeThread] = useState(false);

  useEffect(() => {
    if (!nudgeGameContext) {
      setNudgeGameThread(null);
      setLoadingNudgeThread(false);
      return;
    }
    let canceled = false;
    setNudgeGameThread(getCachedGameThread(nudgeGameContext.gameId));
    setLoadingNudgeThread(true);
    fetchGameThread(nudgeGameContext)
      .then((found) => {
        if (!canceled) {
          setNudgeGameThread(found);
        }
      })
      .catch(() => {
        // Non-fatal: keep cached thread if any
      })
      .finally(() => {
        if (!canceled) {
          setLoadingNudgeThread(false);
        }
      });
    return () => {
      canceled = true;
    };
  }, [nudgeGameContext]);

  const handleNudgeConfirm = useCallback(
    async (options: {
      zapAmount: number;
      shareMode: ShareMode;
      replyTo?: string;
      publicMessage: string;
      zapComment: string;
    }) => {
      if (!nudgeTarget) return;
      const opponentPubkey =
        nudgeTarget.game.opponentPubkey ||
        nudgeTarget.game.players.find((p) => p !== user?.pubkey) ||
        "";
      const remainingMs = getNudgeCooldownRemainingMs(user?.pubkey, opponentPubkey);
      if (remainingMs > 0) {
        setNudgeTarget(null);
        onToast?.(
          `Already nudged — try again in ${formatNudgeCooldown(remainingMs)}.`,
          "info",
        );
        return;
      }

      const willZap = options.zapAmount > 0 && isWalletConnected && Boolean(opponentPubkey);
      const willShare = options.shareMode !== "none" && Boolean(opponentPubkey);
      if (willZap || willShare) {
        recordUserNudge(user?.pubkey, opponentPubkey);
      }

      let anySucceeded = false;

      const opponentThreadEventId = getFreshOpponentZapTarget({
        thread: nudgeGameThread,
        opponentPubkey,
        myPubkey: user?.pubkey,
        alreadyZappedEventIds: getNoteActions(user?.pubkey).zaps,
      });

      const sendZap = () =>
        zapUser({
          recipientPubkey: opponentPubkey,
          amountSats: options.zapAmount,
          gameId: nudgeTarget.game.gameId,
          gameAddress: nudgeGameContext
            ? getGameThreadAddress(nudgeGameContext.gameId, nudgeGameContext.playerOne)
            : undefined,
          eventId: opponentThreadEventId,
          moveDescription: options.zapComment,
        })
          .then(() => {
            anySucceeded = true;
            if (opponentThreadEventId && user?.pubkey) {
              recordZap(user.pubkey, opponentThreadEventId, options.zapAmount);
            }
            onZapSent?.();
            onToast?.(
              `Sent ${options.zapAmount} sat${options.zapAmount === 1 ? "" : "s"}!`,
              "success",
            );
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            onToast?.(`Zap failed: ${msg}`, "error");
          });

      const hadExistingThread = Boolean(nudgeGameThread);
      const sharePromise = willShare
        ? publishShareMessage({
            text: options.publicMessage,
            shareMode: options.shareMode as Exclude<ShareMode, "none">,
            recipientPubkey: opponentPubkey,
            replyTo: options.replyTo,
            gameContext: nudgeGameContext,
            gameThread: nudgeGameThread,
          })
            .then((result) => {
              anySucceeded = true;
              const label =
                options.shareMode === "public-thread"
                  ? hadExistingThread ||
                    (result.thread && result.thread.postCount > 1)
                    ? "Replied in game thread!"
                    : "Started game thread!"
                  : "Shared publicly!";
              onToast?.(label, "success");
              return true;
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              onToast?.(`Share failed: ${msg}`, "error");
              return false;
            })
        : null;

      // The zap goes with the post: it waits for it, and isn't sent if the post
      // wasn't (a signer that timed out or was turned down would otherwise get the
      // zap request next, as if the nudge had gone out).
      const zapPromise = willZap
        ? (sharePromise ?? Promise.resolve(true)).then((posted) => {
            if (posted) return sendZap();
            onToast?.("Zap not sent: the nudge wasn't posted.", "info");
          })
        : null;

      // Close modal immediately — zap and share run in the background
      setNudgeTarget(null);

      const promises: Promise<unknown>[] = [];
      if (zapPromise) promises.push(zapPromise);
      if (sharePromise) promises.push(sharePromise);
      if (promises.length > 0) {
        void Promise.allSettled(promises).then(() => {
          if (!anySucceeded) {
            clearUserNudge(user?.pubkey, opponentPubkey);
          }
        });
      }
    },
    [
      nudgeTarget,
      nudgeGameContext,
      nudgeGameThread,
      user?.pubkey,
      isWalletConnected,
      zapUser,
      onToast,
      onZapSent,
    ],
  );

  const handleGameClick = (game: GameSummary) => {
    const opponent =
      game.opponentPubkey || game.players.find((p) => p !== user?.pubkey);
    if (opponent) {
      onGameStart(game.gameId, opponent);
    }
  };

  const getScorePreview = (game: GameSummary) => {
    if (game.p1Score === undefined || game.p2Score === undefined) return null;
    const isPlayerOne = (game.playerOne || game.creatorPubkey) === user?.pubkey;
    const myScore = isPlayerOne ? game.p1Score : game.p2Score;
    const opponentScore = isPlayerOne ? game.p2Score : game.p1Score;
    return { myScore, opponentScore };
  };

  return (
    <div className="lobby">
      {error && <div className="lobby-error">{error}</div>}

      {/* While a returning user's wallet is restoring, say so quietly instead
          of asking them to set one up. */}
      {!isWalletConnected && walletChecking && (
        <p className="wallet-checking" role="status">
          <svg viewBox="0 0 24 24" fill="currentColor" width="12" height="12" aria-hidden="true">
            <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />
          </svg>
          Looking for your wallet…
        </p>
      )}

      {/* Wallet setup prompt once no wallet was found (Spark, NWC, or
          Bitcoin Connect; isWalletConnected covers all of them). */}
      {!isWalletConnected && !walletChecking && onOpenWallet && !walletPromptDismissed && (
        <div className="wallet-prompt">
          <button
            type="button"
            className="wallet-prompt-close"
            onClick={dismissWalletPrompt}
            aria-label="Dismiss wallet setup"
            title="Not now. You can set up a wallet from the top bar."
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          <p className="wallet-prompt-title">Words With Zaps is better with zaps!</p>
          <p className="wallet-prompt-desc">Connect a wallet for the full experience.</p>
          <button className="wallet-prompt-btn" onClick={onOpenWallet}>
            <svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18" aria-hidden="true">
              <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />
            </svg>
            Set Up Wallet
          </button>
        </div>
      )}

      {onKeepAccount && !anonymousPromptDismissed && (
        <div className="wallet-prompt anonymous-prompt">
          <button
            type="button"
            className="wallet-prompt-close"
            onClick={() => setAnonymousPromptDismissed(true)}
            aria-label="Dismiss"
            title="You can still keep this account from the menu."
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          <p className="wallet-prompt-title">You&apos;re playing anonymously</p>
          <p className="wallet-prompt-desc">
            This account lives only in this browser. Keep it to save your games,
            zap, and chat.
          </p>
          <button className="wallet-prompt-btn" onClick={onKeepAccount}>
            Keep this account
          </button>
        </div>
      )}

      {/* New Game (top so it's not buried below long game lists) */}
      <div className="new-game-section">
        <h2>New Game</h2>

        <OpponentSearch
          value={opponentInput}
          onChange={(val) => {
            setOpponentInput(val);
            if (selectedOpponent) setSelectedOpponent(null);
            if (error) setError(null);
          }}
          onSelect={handleOpponentSelect}
        />

        {selectedOpponent && (
          <div className="selected-opponent">
            <UserAvatar
              src={selectedOpponent.picture}
              alt=""
              className="opponent-avatar"
            />
            <div className="selected-opponent-info">
              <div className="selected-opponent-name">
                {selectedOpponent.displayName ||
                  selectedOpponent.name ||
                  "Anonymous"}
              </div>
              {selectedOpponent.nip05 && (
                <div className="selected-opponent-nip05">
                  {selectedOpponent.nip05}
                </div>
              )}
            </div>
            <button
              className="clear-btn"
              onClick={() => {
                setSelectedOpponent(null);
                setOpponentInput("");
              }}
            >
              Clear
            </button>
          </div>
        )}

        <button
          className="create-btn"
          onClick={handleCreateGame}
          disabled={isCreating || (!selectedOpponent && !opponentInput.trim())}
        >
          {isCreating ? "Creating..." : "Create Game"}
        </button>

        {/* Join existing game - collapsed by default */}
        <div className="join-toggle">
          <button
            className="join-toggle-btn"
            onClick={() => setShowJoinForm((prev) => !prev)}
          >
            {showJoinForm ? "Cancel" : "Join existing game →"}
          </button>
        </div>

        {showJoinForm && (
          <div className="join-form">
            <input
              type="text"
              placeholder="Game ID"
              value={joinGameId}
              onChange={(e) => setJoinGameId(e.target.value)}
            />
            <input
              type="text"
              placeholder="Opponent npub or pubkey"
              value={joinOpponent}
              onChange={(e) => setJoinOpponent(e.target.value)}
            />
            <button className="join-btn" onClick={handleJoinGame}>
              Join Game
            </button>
          </div>
        )}
      </div>

      {user?.pubkey && onStartPractice && onResumePractice && (
        <PracticeSection
          pubkey={user.pubkey}
          onStartPractice={onStartPractice}
          onResumePractice={onResumePractice}
        />
      )}

      {onOpenPrizeTiles && <PrizeTilesCard onOpen={onOpenPrizeTiles} />}

      {/* Games List */}
      <div className="games-section">
        <div className="games-header">
          <h2>Your Games</h2>
          <div className="games-header-actions">
            {(games.length > 3 || showGameSearch) && (
              <button
                type="button"
                className={`text-btn icon-only ${showGameSearch ? "active" : ""}`}
                onClick={() => {
                  setShowGameSearch((prev) => {
                    const next = !prev;
                    if (!next) setGameSearchQuery("");
                    return next;
                  });
                }}
                title={showGameSearch ? "Close game filter" : "Filter your games"}
                aria-label={
                  showGameSearch ? "Close game filter" : "Filter your games"
                }
                aria-expanded={showGameSearch}
              >
                <TbSearch className="games-header-search-icon" aria-hidden="true" />
              </button>
            )}
            <button
              className="text-btn"
              onClick={loadGames}
              disabled={isLoadingGames}
            >
              {isLoadingGames && games.length > 0 && (
                <svg
                  className="refresh-spinner"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M14 8a6 6 0 1 1-1.5-4" />
                  <path d="M14 2v4h-4" />
                </svg>
              )}
              Refresh
            </button>
            <button
              className={`text-btn ${showEndedGames ? "active" : ""}`}
              onClick={() => setShowEndedGames((prev) => !prev)}
            >
              {showEndedGames ? "Hide ended" : "Show ended"}
            </button>
          </div>
        </div>

        {showGameSearch && (
          <div className="games-search-bar">
            <TbSearch className="games-search-icon" aria-hidden="true" />
            <input
              ref={gameSearchInputRef}
              type="text"
              className="games-search-input"
              placeholder="Filter your games by player or #ID…"
              aria-label="Filter your games"
              value={gameSearchQuery}
              onChange={(e) => setGameSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (gameSearchQuery) {
                    setGameSearchQuery("");
                  } else {
                    setShowGameSearch(false);
                  }
                }
              }}
            />
            {gameSearchQuery && (
              <button
                type="button"
                className="games-search-clear"
                onClick={() => {
                  setGameSearchQuery("");
                  gameSearchInputRef.current?.focus();
                }}
                aria-label="Clear filter"
                title="Clear filter"
              >
                <TbX aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {hasSearchQuery ? (
          searchMatches.length === 0 ? (
            <div className="games-empty">No matching games</div>
          ) : (
            <div className={`games-list ${isLoadingGames ? "loading" : ""}`}>
              {searchMatches.map((game) => renderGameCard(game))}
            </div>
          )
        ) : (
          <>
            {visibleGames.length === 0 && idleGames.length === 0 ? (
              <div className="games-empty">
                {isLoadingGames && games.length === 0 ? (
                  <ZTileLoader />
                ) : games.length === 0 ? (
                  "No games yet"
                ) : (
                  "No active games"
                )}
              </div>
            ) : (
              <div className={`games-list ${isLoadingGames ? "loading" : ""}`}>
                {visibleGames.map((game) => renderGameCard(game))}
                {hasMore && (
                  <button
                    className="show-more-btn"
                    onClick={() => setVisibleLimit((prev) => prev + 10)}
                  >
                    Show more ({filteredGames.length - visibleLimit} remaining)
                  </button>
                )}
              </div>
            )}

            {idleGames.length > 0 && (
              <div className="idle-games">
                <button
                  className={`idle-toggle ${showIdleGames ? "open" : ""}`}
                  onClick={() => setShowIdleGames((prev) => !prev)}
                  aria-expanded={showIdleGames}
                >
                  <span className="idle-toggle-label">
                    Idle games ({idleGames.length})
                  </span>
                  <span className="idle-toggle-hint">
                    No moves in {IDLE_HIDE_DAYS}+ days
                  </span>
                  <TbChevronDown className="idle-toggle-chevron" />
                </button>
                {showIdleGames && (
                  <>
                    {abandonableIdleGames.length > 0 && (
                      <button
                        className="idle-abandon-all"
                        onClick={() => setShowBulkAbandon(true)}
                        disabled={abandoningIds.size > 0}
                      >
                        Abandon all idle games ({abandonableIdleGames.length})
                      </button>
                    )}
                    <div className="games-list">
                      {idleGames.map((game) => renderGameCard(game))}
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {nudgeTarget && (() => {
        const nudgeOpponentPubkey =
          nudgeTarget.game.opponentPubkey ||
          nudgeTarget.game.players.find((p) => p !== user?.pubkey) ||
          "";
        const myProfile = user?.pubkey ? profiles[user.pubkey] : null;
        const myAuthorName =
          myProfile?.displayName ||
          myProfile?.name ||
          user?.profile?.displayName ||
          user?.profile?.name ||
          "You";
        const myAuthorPicture =
          myProfile?.picture || user?.profile?.picture || user?.profile?.image || null;
        return (
          <NudgeModal
            open={!!nudgeTarget}
            opponentName={getOpponentName(nudgeOpponentPubkey)}
            opponentPubkey={nudgeOpponentPubkey}
            myPubkey={user?.pubkey}
            authorName={myAuthorName}
            authorPicture={myAuthorPicture}
            gameId={nudgeTarget.game.gameId}
            gameLink={nudgeGameLink}
            updatedAt={nudgeTarget.game.updatedAt}
            decay={nudgeTarget.decay}
            walletConnected={isWalletConnected}
            gameThread={nudgeGameThread}
            loadingThread={loadingNudgeThread}
            cooldownRemainingMs={getNudgeCooldownRemainingMs(
              user?.pubkey,
              nudgeOpponentPubkey,
              cooldownNowMs,
            )}
            onZap={zapUser}
            onConfirm={handleNudgeConfirm}
            onDeclareAbandoned={() => {
              const game = nudgeTarget.game;
              setNudgeTarget(null);
              void handleDeclareAbandoned(game);
            }}
            onClose={() => setNudgeTarget(null)}
          />
        );
      })()}

      <Modal
        open={showBulkAbandon}
        title="Abandon idle games?"
        onClose={() => {
          if (!bulkProgress) setShowBulkAbandon(false);
        }}
        footer={
          <div className="wwz-modal-actions">
            <button
              className="wwz-modal-btn"
              type="button"
              onClick={() => setShowBulkAbandon(false)}
              disabled={Boolean(bulkProgress)}
            >
              Cancel
            </button>
            <button
              className="wwz-modal-btn danger"
              type="button"
              onClick={handleBulkAbandon}
              disabled={Boolean(bulkProgress)}
            >
              {bulkProgress
                ? `Abandoning ${Math.min(bulkProgress.done + 1, bulkProgress.total)} of ${bulkProgress.total}…`
                : `Abandon ${abandonableIdleGames.length} game${abandonableIdleGames.length === 1 ? "" : "s"}`}
            </button>
          </div>
        }
      >
        <p>
          {abandonableIdleGames.length === 1
            ? "1 game has"
            : `${abandonableIdleGames.length} games have`}{" "}
          been waiting on your opponent for {IDLE_HIDE_DAYS}+ days. Declaring
          them abandoned ends them with no winner or loser.
        </p>
        {idleGames.length > abandonableIdleGames.length && (
          <p className="idle-abandon-note">
            Idle games where it&apos;s your turn stay as they are. You can resign
            those from inside the game.
          </p>
        )}
      </Modal>
    </div>
  );
}

export default Lobby;
