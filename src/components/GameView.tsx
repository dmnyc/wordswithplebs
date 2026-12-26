import { useState, useCallback, useMemo, useEffect, useRef, memo, useSyncExternalStore } from "react";
import type { BoardTile, TilePlacement } from "../types/game";
import type { PracticeDifficulty } from "../prizes/ledger";
import { useGame } from "../hooks/useGame";
import { usePracticeGame } from "../hooks/usePracticeGame";
import { useWallet } from "../hooks/useWallet";
import { getComputerName, getComputerPicture } from "../practice/practiceStore";
import { getCurrentUser } from "../nostr/client";
import {
  fetchGameThread,
  getCachedGameThread,
  getFreshOpponentZapTarget,
  publishShareMessage,
  getGameThreadAddress,
  type GameThreadContext,
  type GameThreadState,
  type ShareMode,
  getThreadSeenCount,
  markThreadSeen,
  subscribeThreadSeen,
} from "../nostr/share";
import { getNoteActions, recordZap } from "../stores/noteActionsStore";
import { uploadSnapshot, withMediaLine, type MediaAttachment } from "../nostr/moveCardPost";
import { otherPlayer } from "../utils/otherPlayer";
import {
  bonusKind,
  bonusKindsOnBoard,
  challengeCardAlt,
  moveCardAlt,
  renderChallengeCard,
  renderMoveCard,
  renderResultCard,
  resultCardAlt,
  type BoardBonusMove,
  type ResultCardData,
  type BonusKind,
  type ChallengeCardData,
  type MoveCardData,
} from "../utils/moveCard";
import {
  buildTurnShareText,
  buildTurnZapMessage,
  formatTurnZapComment,
} from "../utils/turnShareText";
import Board from "./Board";
import ZoomableBoard from "./ZoomableBoard";
import Rack from "./Rack";
import ScoreBoard from "./ScoreBoard";
import GameControls from "./GameControls";
import BlankTilePicker from "./BlankTilePicker";
import ExchangeTilesModal from "./ExchangeTilesModal";
import { BINGO_BONUS, RACK_SIZE, shuffleArray } from "../engine/constants";
import {
  getDisableGameplayZaps,
  subscribeAppSettings,
  addDismissedGame,
  isGameOverSeen,
  addGameOverSeen,
  getPublishToLeaderboard,
  setPublishToLeaderboard,
  getMoveCardsEnabled,
  getTurnScreenEnabled,
} from "../settings/appSettings";
import { updateGamestrAfterGame, isGamePublished } from "../nostr/gamestr";
import { PRIZE_TEST_BUILD, getPrizeLedger, markPrizesSent } from "../prizes/prizeStore";
import { gamestrPrizeIds } from "../prizes/rules";
import ZapNudgeModal from "./ZapNudgeModal";
import { NudgeModal } from "./NudgeModal";
import {
  clearUserNudge,
  formatNudgeCooldown,
  getNudgeCooldownRemainingMs,
  getNudgeCooldowns,
  recordUserNudge,
  subscribeToNudgeCooldowns,
} from "../stores/nudgeCooldownStore";
import GameThreadModal from "./GameThreadModal";
import { buildShareLink } from "../utils/shareUrl";
import type { RackReturnFlight } from "../utils/rackMotion";
import GameOverModal, { type GameZapExchange, type ResultPostTarget } from "./GameOverModal";
import AchievementModal from "./AchievementModal";
import GameRulesModal from "./GameRulesModal";
import MoveHistoryModal from "./MoveHistoryModal";
import BonusWordCelebration from "./BonusWordCelebration";
import ZapSquareCelebration, { ZAP_SQUARE_CELEBRATION_MS } from "./ZapSquareCelebration";
import Modal from "./Modal";
import { ZTileLoader } from "./ZTileLoader";
import { detectAchievement, type Achievement } from "../utils/achievements";
import { nip19 } from "nostr-tools";
import { fetchProfile } from "../nostr/profiles";
import { canDeclareAbandoned, getDecayTier } from "../utils/gameDecay";
import {
  countOtherGamesWaitingOnMe,
  normalizeTimestampSeconds,
  type GameScorePreview,
} from "../utils/userGames";
import { useUserGames } from "../hooks/useUserGames";
import { patchUserGameState } from "../stores/userGamesStore";
import { computeGameEndStats, type GameEndStats } from "../utils/gameStats";
import { fetchGameZapTotals, type GameZapTotals } from "../nostr/gameZapTotals";
import DevTools from "./DevTools";
import TileBagInspector from "./TileBagInspector";
import "./GameView.css";
import Shimmer from "./motion/Shimmer";
import { CanvasBlockedError, type ImageStatus } from "../utils/canvasReadback";

/** Asks the game view to open its thread at a post. */
export interface ThreadRequest {
  postId?: string;
}

/** Added to the toast when a post went out without its snapshot. */
const NO_SNAPSHOT_NOTE = "The snapshot didn't upload, so it's text only.";

interface GameViewProps {
  gameId: string;
  opponentPubkey: string;
  /** Set for local Practice games against the computer. */
  practiceDifficulty?: PracticeDifficulty;
  onStartPractice?: (difficulty: PracticeDifficulty) => void;
  /** Open the thread at this post, e.g. from a notification. */
  threadRequest?: ThreadRequest;
  onOpenPrizeTiles?: () => void;
  onShareGame?: (copyFn: () => void) => void;
  onToast?: (message: string, tone?: "success" | "error" | "info") => void;
  onOpenCreatorZap?: (onReturn?: () => void) => void;
  onOpenWalletSettings?: () => void;
  onOpenRelayList?: () => void;
  onBackToLobby?: () => void;
  onZapSent?: () => void;
}

type WordScorePop = {
  id: number;
  points: number;
};

const WORD_SCORE_POP_DURATION_MS = 900;
const POST_MOVE_MODAL_DELAY_MS = 1000;
const BONUS_INTRO_DELAY_MS = 260;
const CELEBRATION_PAUSE_MS = 220;
/** Sample zaps for the DevTools end-screen previews. */
const DEV_ZAP_EXCHANGE: GameZapExchange = {
  sats: 4210,
  count: 12,
  mine: { sats: 2100, count: 7 },
  theirs: { sats: 2110, count: 5 },
};
const BINGO_CELEBRATION_MS = 2200;
export function GameView({
  gameId,
  opponentPubkey: openedOpponentPubkey,
  practiceDifficulty,
  onStartPractice,
  threadRequest,
  onOpenPrizeTiles,
  onShareGame: _onShareGame,
  onToast,
  onOpenCreatorZap,
  onOpenWalletSettings,
  onOpenRelayList,
  onBackToLobby,
  onZapSent,
}: GameViewProps) {
  void _onShareGame; // Reserved for share UI
  const isPractice = practiceDifficulty !== undefined;

  const handleComputerAction = useCallback(
    (message: string) => {
      onToast?.(message, "info");
    },
    [onToast],
  );

  // Set further down, once the celebration state exists.
  const [celebrating, setCelebrating] = useState(false);
  const nostrGame = useGame();
  const practiceGame = usePracticeGame({
    enabled: isPractice,
    gameId,
    difficulty: practiceDifficulty,
    onComputerAction: handleComputerAction,
    paused: celebrating,
  });

  const gameState = isPractice ? practiceGame.gameState : nostrGame.gameState;
  const playerRack = isPractice ? practiceGame.playerRack : nostrGame.playerRack;
  const isMyTurn = isPractice ? practiceGame.isMyTurn : nostrGame.isMyTurn;
  const isLoading = isPractice ? practiceGame.isLoading : nostrGame.isLoading;
  const error = isPractice ? practiceGame.error : nostrGame.error;
  const loadGame = nostrGame.loadGame;
  const makeMove = isPractice ? practiceGame.makeMove : nostrGame.makeMove;
  const pass = isPractice ? practiceGame.pass : nostrGame.pass;
  const exchange = isPractice ? practiceGame.exchange : nostrGame.exchange;
  const validateMove = isPractice ? practiceGame.validateMove : nostrGame.validateMove;
  const resign = isPractice ? practiceGame.resign : nostrGame.resign;
  const declareAbandoned = nostrGame.declareAbandoned;
  const deleteGame = nostrGame.deleteGame;
  const repairRack = nostrGame.repairRack;
  const repairBonusWords = nostrGame.repairBonusWords;
  const activePracticeDifficulty = practiceGame.difficulty;
  const user = getCurrentUser();
  const myPubkey = user?.pubkey || "";
  // The game itself knows its players, so it wins over how it was opened.
  const opponentPubkey =
    otherPlayer([gameState?.meta.playerOne, gameState?.meta.playerTwo], myPubkey) ||
    openedOpponentPubkey;

  const [pendingPlacements, setPendingPlacements] = useState<TilePlacement[]>(
    [],
  );
  const [selectedTileIndex, setSelectedTileIndex] = useState<number | null>(
    null,
  );
  const [localRack, setLocalRack] = useState<string[]>([]);
  const [exchangeMode, setExchangeMode] = useState(false);
  const [exchangeSelection, setExchangeSelection] = useState<number[]>([]);
  const [shuffleCount, setShuffleCount] = useState(0);
  const [returnFlight, setReturnFlight] = useState<RackReturnFlight | null>(null);
  const [pendingBlankPosition, setPendingBlankPosition] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [zapsDisabled, setZapsDisabled] = useState(() =>
    getDisableGameplayZaps(),
  );
  const [showZapModal, setShowZapModal] = useState(false);
  const [pendingMoveSummary, setPendingMoveSummary] = useState<{
    word: string;
    points: number;
    myScore: number;
    opponentScore: number;
    isFirstMove: boolean;
    kind: "move" | "skip";
    skipReason?: "pass" | "swap";
    /** For the move image: the board after the move and where the tiles went. */
    board?: Record<string, string | BoardTile>;
    placed?: { x: number; y: number }[];
    bingo?: boolean;
    zapBonus?: number;
    bonusWords?: string[];
    boardBonusMoves?: BoardBonusMove[];
  } | null>(null);
  const [opponentDisplayName, setOpponentDisplayName] = useState<string | null>(
    null,
  );
  const [profilePicture, setProfilePicture] = useState<string | null>(null);
  const opponentPicture = isPractice
    ? getComputerPicture(activePracticeDifficulty)
    : profilePicture;
  const [myPicture, setMyPicture] = useState<string | null>(null);
  const [myName, setMyName] = useState<string | null>(null);
  // The move image for the turn editor: drawn on this device as soon as the
  // editor opens so the player sees it before signing; uploaded on confirm.
  const [moveImage, setMoveImage] = useState<{
    png: Blob;
    src: string;
    alt: string;
    /** What the Blossom upload is labeled with. */
    description: string;
  } | null>(null);
  const [moveImageStatus, setMoveImageStatus] = useState<ImageStatus>("none");
  const uploadedMoveImageRef = useRef<{ png: Blob; media: MediaAttachment } | null>(null);
  // The result card for the game-over post (winner or tie), drawn when the
  // game-over screen opens; uploaded only when the player shares.
  const [resultImage, setResultImage] = useState<{
    png: Blob;
    src: string;
    alt: string;
    description: string;
  } | null>(null);
  const [resultImageStatus, setResultImageStatus] = useState<ImageStatus>("none");
  const uploadedResultImageRef = useRef<{ png: Blob; media: MediaAttachment } | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    "forfeit" | "delete" | "pass" | "abandon" | null
  >(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [showGameOverModal, setShowGameOverModal] = useState(false);
  const [leaderboardEnabled, setLeaderboardEnabled] = useState(
    getPublishToLeaderboard,
  );
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [pendingAchievement, setPendingAchievement] =
    useState<Achievement | null>(null);
  const [showBingoCelebration, setShowBingoCelebration] = useState(false);
  /** Points for the "You landed on a ZAP SQUARE!" burst; null when hidden. */
  const [zapSquarePoints, setZapSquarePoints] = useState<number | null>(null);
  const [bonusCelebration, setBonusCelebration] = useState<{
    open: boolean;
    words: string[];
    points?: number;
  }>({ open: false, words: [] });
  const [showVictoryCelebration, setShowVictoryCelebration] = useState(false);
  const [wordScorePop, setWordScorePop] = useState<WordScorePop | null>(null);
  const [devBonusTiles, setDevBonusTiles] = useState<
    Record<string, string> | undefined
  >();
  const [devOverride, setDevOverride] = useState<{
    winner: string | undefined;
    status: "completed" | "abandoned";
    scores: { my: number; opponent: number };
    stats: GameEndStats | null;
  } | null>(null);
  const lastAchievementTurnRef = useRef<number | null>(null);
  const wordScoreTimeoutRef = useRef<number | null>(null);
  const postMoveModalTimeoutRef = useRef<number | null>(null);
  const bingoTimeoutRef = useRef<number | null>(null);
  const bonusCelebrationTimeoutRef = useRef<number | null>(null);
  const pendingPostMoveShareRef = useRef(false);
  const showZapModalRef = useRef(showZapModal);
  showZapModalRef.current = showZapModal;
  const devBonusPreviewToggleRef = useRef(0);

  /** Open Share & Zap for the move just made, unless it's switched off in the menu. */
  const openTurnScreen = useCallback(() => {
    if (getTurnScreenEnabled()) setShowZapModal(true);
    else setPendingMoveSummary(null);
  }, []);

  const schedulePostMoveShare = useCallback((delayMs: number) => {
    if (postMoveModalTimeoutRef.current !== null) {
      window.clearTimeout(postMoveModalTimeoutRef.current);
      postMoveModalTimeoutRef.current = null;
    }
    postMoveModalTimeoutRef.current = window.setTimeout(() => {
      postMoveModalTimeoutRef.current = null;
      if (!pendingPostMoveShareRef.current) return;
      pendingPostMoveShareRef.current = false;
      openTurnScreen();
    }, delayMs);
  }, [openTurnScreen]);

  const handleBonusCelebrationClose = useCallback(() => {
    setBonusCelebration((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);

  const handleBonusCelebrationExited = useCallback(() => {
    if (!pendingPostMoveShareRef.current) return;
    schedulePostMoveShare(CELEBRATION_PAUSE_MS);
  }, [schedulePostMoveShare]);

  // The computer waits for your celebration to finish before it plays.
  useEffect(() => {
    setCelebrating(showBingoCelebration || zapSquarePoints !== null || bonusCelebration.open);
  }, [showBingoCelebration, zapSquarePoints, bonusCelebration.open]);

  const opponentLabel = isPractice
    ? getComputerName(activePracticeDifficulty)
    : opponentDisplayName || "Opponent";
  const opponentNpub = useMemo(() => {
    if (isPractice || !opponentPubkey) return "";
    try {
      return nip19.npubEncode(opponentPubkey);
    } catch {
      return opponentPubkey;
    }
  }, [isPractice, opponentPubkey]);

  const isCreator = gameState?.meta.playerOne === myPubkey;
  const { zapUser, state: walletState, bitcoinConnectConnected } = useWallet();
  const isWalletConnected = walletState.connected || bitcoinConnectConnected;
  const { games: userGames } = useUserGames();
  const [showNudgeModal, setShowNudgeModal] = useState(false);

  const otherWaitingGamesCount = useMemo(
    () => countOtherGamesWaitingOnMe(userGames, myPubkey, gameId),
    [userGames, myPubkey, gameId],
  );

  const currentGameSummary = useMemo(
    () => userGames.find((g) => g.gameId === gameId) ?? null,
    [userGames, gameId],
  );

  const lastMoveUpdatedAt = useMemo(
    () =>
      normalizeTimestampSeconds(gameState?.turn.timestamp) ||
      currentGameSummary?.updatedAt ||
      0,
    [gameState?.turn.timestamp, currentGameSummary?.updatedAt],
  );

  const opponentDecay = useMemo(() => {
    if (isPractice || !gameState || isMyTurn || gameState.meta.status !== "active") {
      return null;
    }
    if (!lastMoveUpdatedAt) return null;
    return getDecayTier(lastMoveUpdatedAt);
  }, [isPractice, gameState, isMyTurn, lastMoveUpdatedAt]);

  const canNudgeOpponent = Boolean(
    !isPractice && opponentDecay && opponentDecay.tier !== "fresh",
  );

  const nudgeCooldowns = useSyncExternalStore(
    subscribeToNudgeCooldowns,
    () => getNudgeCooldowns(myPubkey),
  );
  const [nudgeCooldownNowMs, setNudgeCooldownNowMs] = useState(() => Date.now());
  const opponentNudgeCooldownMs = getNudgeCooldownRemainingMs(
    myPubkey,
    opponentPubkey,
    nudgeCooldownNowMs,
  );
  const isOpponentNudgeOnCooldown = opponentNudgeCooldownMs > 0;

  useEffect(() => {
    if (!isOpponentNudgeOnCooldown) return;
    setNudgeCooldownNowMs(Date.now());
    const id = window.setInterval(() => setNudgeCooldownNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [isOpponentNudgeOnCooldown, nudgeCooldowns]);

  useEffect(() => {
    if (isPractice || !gameState) return;
    const history = Array.isArray(gameState.scoring?.history)
      ? gameState.scoring.history
      : [];
    const lastMove = history[history.length - 1];
    patchUserGameState({
      gameId,
      activePlayer: gameState.turn.activePlayer,
      status: gameState.meta.status,
      updatedAt: lastMoveUpdatedAt || undefined,
      p1Score: gameState.scoring.p1Score,
      p2Score: gameState.scoring.p2Score,
      lastMoveWord: lastMove ? lastMove.word : null,
      lastMoveScore: lastMove?.score,
      lastMovePlayer: lastMove?.player,
      winner: gameState.meta.winner,
    });
  }, [
    isPractice,
    gameId,
    gameState,
    lastMoveUpdatedAt,
  ]);

  const gameThreadContext = useMemo<GameThreadContext | undefined>(() => {
    if (isPractice) return undefined;
    const playerOne = gameState?.meta.playerOne;
    if (!gameId || !playerOne) return undefined;
    return {
      gameId,
      playerOne,
      playerTwo: gameState?.meta.playerTwo || opponentPubkey || undefined,
    };
  }, [isPractice, gameId, gameState?.meta.playerOne, gameState?.meta.playerTwo, opponentPubkey]);

  const currentGameScore = useMemo<GameScorePreview | null>(() => {
    if (!gameState || !myPubkey) return null;
    const isPlayerOne =
      gameState.meta.playerOne.toLowerCase() === myPubkey.toLowerCase();
    const isEnded = gameState.meta.status !== "active";
    return {
      myScore: isPlayerOne
        ? gameState.scoring.p1Score
        : gameState.scoring.p2Score,
      opponentScore: isPlayerOne
        ? gameState.scoring.p2Score
        : gameState.scoring.p1Score,
      isEnded,
      isMyTurn:
        !isEnded &&
        gameState.turn.activePlayer.toLowerCase() === myPubkey.toLowerCase(),
      opponentPubkey: opponentPubkey || undefined,
      opponentName: opponentDisplayName || undefined,
    };
  }, [gameState, myPubkey, opponentPubkey, opponentDisplayName]);

  // The game's address, tagged on zaps sent from this game.
  const gameAddress = useMemo(
    () =>
      gameThreadContext
        ? getGameThreadAddress(gameThreadContext.gameId, gameThreadContext.playerOne)
        : undefined,
    [gameThreadContext],
  );

  const [gameThread, setGameThread] = useState<GameThreadState | null>(() =>
    gameId ? getCachedGameThread(gameId) : null,
  );
  const [loadingGameThread, setLoadingGameThread] = useState(false);
  const [showThreadModal, setShowThreadModal] = useState(false);
  const [threadFocusId, setThreadFocusId] = useState<string | undefined>();
  // Each request opens the thread once, as soon as the game knows its
  // thread. A new request for the same game (another notification tap)
  // arrives as a new object, so it opens again.
  const handledThreadRequest = useRef<ThreadRequest | undefined>(undefined);
  const threadSeen = useSyncExternalStore(subscribeThreadSeen, () => getThreadSeenCount(gameId));
  const threadUnread = Math.max(0, (gameThread?.postCount ?? 0) - threadSeen);
  // Reading the thread catches the badge up, including posts that load while
  // it's open.
  useEffect(() => {
    if (showThreadModal && gameThread) markThreadSeen(gameId, gameThread.postCount);
  }, [showThreadModal, gameThread, gameId]);

  useEffect(() => {
    setGameThread(gameId ? getCachedGameThread(gameId) : null);
  }, [gameId]);

  useEffect(() => {
    if (!threadRequest || !gameThreadContext) return;
    if (handledThreadRequest.current === threadRequest) return;
    handledThreadRequest.current = threadRequest;
    setThreadFocusId(threadRequest.postId);
    setShowThreadModal(true);
  }, [threadRequest, gameThreadContext]);

  useEffect(() => {
    if (!gameThreadContext) return;
    let canceled = false;
    setLoadingGameThread(true);
    fetchGameThread(gameThreadContext)
      .then((found) => {
        if (!canceled) {
          setGameThread(found);
        }
      })
      .catch(() => {
        // Non-fatal: keep cached thread if any
      })
      .finally(() => {
        if (!canceled) {
          setLoadingGameThread(false);
        }
      });
    return () => {
      canceled = true;
    };
  }, [
    gameThreadContext,
    gameState?.turn.index,
    showZapModal,
    showNudgeModal,
    showGameOverModal,
  ]);

  const gameEndStats = useMemo(() => {
    if (!gameState || gameState.meta.status === "active") return null;
    return computeGameEndStats(gameState.scoring.history, myPubkey);
  }, [gameState?.meta.status, gameState?.scoring.history, myPubkey]);

  const gameEndScores = useMemo(() => {
    if (!gameState || gameState.meta.status === "active")
      return { my: 0, opponent: 0 };
    const isPlayerOne = gameState.meta.playerOne === myPubkey;
    return {
      my: isPlayerOne ? gameState.scoring.p1Score : gameState.scoring.p2Score,
      opponent: isPlayerOne
        ? gameState.scoring.p2Score
        : gameState.scoring.p1Score,
    };
  }, [
    gameState?.meta.status,
    gameState?.scoring.p1Score,
    gameState?.scoring.p2Score,
    gameState?.meta.playerOne,
    myPubkey,
  ]);

  useEffect(() => {
    const unsubscribe = subscribeAppSettings(() => {
      setZapsDisabled(getDisableGameplayZaps());
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    let canceled = false;
    if (isPractice || !opponentPubkey) {
      setOpponentDisplayName(null);
      setProfilePicture(null);
      return;
    }
    fetchProfile(opponentPubkey)
      .then((profile) => {
        if (canceled) return;
        setOpponentDisplayName(profile?.displayName || profile?.name || null);
        setProfilePicture(profile?.picture || null);
      })
      .catch(() => {
        if (!canceled) {
          setOpponentDisplayName(null);
          setProfilePicture(null);
        }
      });
    return () => {
      canceled = true;
    };
  }, [isPractice, opponentPubkey]);

  useEffect(() => {
    if (!myPubkey) return;
    let canceled = false;
    fetchProfile(myPubkey)
      .then((profile) => {
        if (canceled) return;
        setMyPicture(profile?.picture || null);
        setMyName(profile?.displayName || profile?.name || null);
      })
      .catch(() => {
        if (!canceled) setMyPicture(null);
      });
    return () => {
      canceled = true;
    };
  }, [myPubkey]);

  // Shared links always use the public site, even when playing on localhost
  // or a preview deploy.
  const gameLink = useMemo(
    () => buildShareLink({ gameId, p: myPubkey }),
    [gameId, myPubkey],
  );

  const appLink = useMemo(() => buildShareLink(), []);

  useEffect(() => {
    if (isPractice) return;
    const url = new URL(window.location.href);
    url.searchParams.set("gameId", gameId);
    window.history.replaceState({}, "", url.toString());
  }, [isPractice, gameId]);

  const victoryCelebrationRef = useRef<number | null>(null);
  useEffect(() => {
    if (!gameState) return;
    const ended =
      gameState.meta.status === "completed" ||
      gameState.meta.status === "abandoned";
    if (ended) {
      // Suppress any pending post-move celebrations or ZapNudgeModal — game is over
      pendingPostMoveShareRef.current = false;
      if (postMoveModalTimeoutRef.current !== null) {
        window.clearTimeout(postMoveModalTimeoutRef.current);
        postMoveModalTimeoutRef.current = null;
      }
      if (bingoTimeoutRef.current !== null) {
        window.clearTimeout(bingoTimeoutRef.current);
        bingoTimeoutRef.current = null;
      }
      if (bonusCelebrationTimeoutRef.current !== null) {
        window.clearTimeout(bonusCelebrationTimeoutRef.current);
        bonusCelebrationTimeoutRef.current = null;
      }
      setShowBingoCelebration(false);
      setZapSquarePoints(null);
      setBonusCelebration((prev) => (prev.open ? { ...prev, open: false } : prev));
      setShowZapModal(false);
      setPendingMoveSummary(null);

      // Don't show modal again if user already saw it
      const alreadySeen = isGameOverSeen(gameId);

      // Mark modal as seen and (for people games) dismiss from lobby
      addGameOverSeen(gameId);
      if (!isPractice) {
        addDismissedGame(gameId);
      }

      if (alreadySeen) return;

      const iWon = gameState.meta.winner === myPubkey;
      if (iWon) {
        setShowVictoryCelebration(true);
        victoryCelebrationRef.current = window.setTimeout(
          () => {
            setShowVictoryCelebration(false);
            setShowGameOverModal(true);
            victoryCelebrationRef.current = null;
          },
          isPractice ? 3000 : 8000,
        );
      } else {
        setShowGameOverModal(true);
      }
    }
  }, [gameState?.meta.status, gameId, isPractice, myPubkey]);

  useEffect(() => {
    return () => {
      if (wordScoreTimeoutRef.current !== null) {
        window.clearTimeout(wordScoreTimeoutRef.current);
      }
      if (postMoveModalTimeoutRef.current !== null) {
        window.clearTimeout(postMoveModalTimeoutRef.current);
      }
      if (bingoTimeoutRef.current !== null) {
        window.clearTimeout(bingoTimeoutRef.current);
      }
      if (victoryCelebrationRef.current !== null) {
        window.clearTimeout(victoryCelebrationRef.current);
      }
      if (bonusCelebrationTimeoutRef.current !== null) {
        window.clearTimeout(bonusCelebrationTimeoutRef.current);
      }
    };
  }, []);

  // Sync local rack with latest playerRack.
  // Always sync when tile contents differ to pick up newly drawn tiles.
  const gameEnded =
    gameState?.meta.status === "completed" ||
    gameState?.meta.status === "abandoned";

  // Zaps the players sent each other, for the end screen and the result card.
  // Fetched once the game ends; refetched when the end screen opens so a zap
  // sent on the last turn is counted.
  const [zapTotals, setZapTotals] = useState<GameZapTotals | null>(null);
  useEffect(() => {
    setZapTotals(null);
  }, [gameId]);
  useEffect(() => {
    if (isPractice || !gameEnded || !gameThreadContext?.playerTwo || !myPubkey) return;
    let canceled = false;
    fetchGameZapTotals(gameThreadContext, myPubkey)
      .then((totals) => {
        if (canceled) return;
        // Keep the same object when nothing changed so the result card isn't redrawn.
        setZapTotals((prev) =>
          prev && JSON.stringify(prev) === JSON.stringify(totals) ? prev : totals,
        );
      })
      .catch(() => {});
    return () => {
      canceled = true;
    };
  }, [isPractice, gameEnded, gameThreadContext, myPubkey, showGameOverModal]);

  const zapExchange = useMemo<GameZapExchange | null>(() => {
    if (isPractice) return null;
    if (devOverride) return DEV_ZAP_EXCHANGE;
    if (!zapTotals || zapTotals.count === 0 || !myPubkey || !opponentPubkey) return null;
    const none = { sats: 0, count: 0 };
    return {
      sats: zapTotals.sats,
      count: zapTotals.count,
      mine: zapTotals.bySender[myPubkey.toLowerCase()] ?? none,
      theirs: zapTotals.bySender[opponentPubkey.toLowerCase()] ?? none,
    };
  }, [isPractice, devOverride, myPubkey, opponentPubkey, zapTotals]);
  useEffect(() => {
    // Allow syncing to empty rack when game has ended (player went out)
    if (playerRack.length === 0 && !gameEnded) return;
    const sameLength = playerRack.length === localRack.length;
    // Compare tile contents (sorted) rather than order to preserve shuffle
    const sameTiles =
      sameLength &&
      [...playerRack].sort().join(",") === [...localRack].sort().join(",");
    if (!sameTiles) {
      setLocalRack(playerRack);
    }
  }, [playerRack, localRack, gameEnded]);

  const achievementSeenKey = `wwz_achievement_seen_${gameId}_${myPubkey}`;
  const markAchievementSeen = useCallback(() => {
    if (lastAchievementTurnRef.current === null) return;
    try {
      localStorage.setItem(achievementSeenKey, String(lastAchievementTurnRef.current));
    } catch {
      // It may be offered again next time.
    }
  }, [achievementSeenKey]);

  // Detect opponent's achievement when our turn begins
  useEffect(() => {
    if (isPractice || !gameState || !isMyTurn) return;

    const currentTurnIndex = gameState.turn.index;
    if (lastAchievementTurnRef.current === currentTurnIndex) return;
    lastAchievementTurnRef.current = currentTurnIndex;

    if (currentTurnIndex === 0) return;
    // Already zapped or skipped; don't ask again when the game is reopened.
    if (localStorage.getItem(achievementSeenKey) === String(currentTurnIndex)) return;

    const history = gameState.scoring.history;
    const lastMove = history[history.length - 1];

    // Check if the last move was by the opponent
    if (
      lastMove &&
      lastMove.player !== myPubkey &&
      lastMove.coords.length > 0
    ) {
      const achievement = detectAchievement(
        lastMove.word,
        lastMove.score,
        lastMove.coords,
        lastMove.bonusWords,
      );
      if (achievement) {
        setPendingAchievement(achievement);
      }
    }
  }, [isPractice, gameState, isMyTurn, myPubkey, achievementSeenKey]);

  const closeAchievement = useCallback(() => {
    setPendingAchievement(null);
    markAchievementSeen();
  }, [markAchievementSeen]);

  // Load game on mount / when gameId or opponentPubkey changes
  useEffect(() => {
    if (isPractice) return;
    if (gameId && opponentPubkey) {
      loadGame(gameId, opponentPubkey).catch(() => {});
    }
  }, [isPractice, gameId, opponentPubkey, loadGame]);

  // Available tiles in rack (excluding placed ones)
  const availableRack = useMemo(() => {
    const used = pendingPlacements.map((p) => (p.isBlank ? "BLANK" : p.letter));
    const rack = [...localRack];
    for (const letter of used) {
      const idx = rack.indexOf(letter);
      if (idx !== -1) rack.splice(idx, 1);
    }
    return rack;
  }, [localRack, pendingPlacements]);

  // Coords of the opponent's last-placed tiles (highlight when it's our turn)
  const { computerPlacements } = practiceGame;
  const highlightCoords = useMemo(() => {
    if (computerPlacements.length > 0) {
      return new Set(computerPlacements.map((p) => `${p.x},${p.y}`));
    }
    if (!gameState || !isMyTurn) return new Set<string>();
    const history = gameState.scoring.history;
    if (history.length === 0) return new Set<string>();
    const lastMove = history[history.length - 1];
    if (lastMove.player !== myPubkey && lastMove.coords.length > 0) {
      return new Set(lastMove.coords);
    }
    return new Set<string>();
  }, [computerPlacements, gameState, isMyTurn, myPubkey]);

  // The board, plus any tiles the computer is putting down right now.
  const shownBoard = useMemo(() => {
    const base = gameState?.board ?? {};
    if (computerPlacements.length === 0) return base;
    const next: Record<string, string | BoardTile> = { ...base };
    for (const p of computerPlacements) {
      next[`${p.x},${p.y}`] = { letter: p.letter, isBlank: p.isBlank };
    }
    return next;
  }, [computerPlacements, gameState?.board]);

  // Coords of tiles forming bonus words (yellow tint easter egg)
  // Bonus-word tiles and their family: Bitcoin words orange, Nostr purple.
  const bonusWordCoords = useMemo(() => {
    const kinds = gameState
      ? bonusKindsOnBoard(gameState.board, gameState.scoring.history)
      : new Map<string, BonusKind>();
    if (devBonusTiles) {
      // The dev tool's word, read in board order.
      const coords = Object.keys(devBonusTiles).sort((p, q) => {
        const [px, py] = p.split(",").map(Number);
        const [qx, qy] = q.split(",").map(Number);
        return py - qy || px - qx;
      });
      const kind = bonusKind(coords.map((c) => devBonusTiles[c]).join(""));
      for (const c of coords) kinds.set(c, kind);
    }
    return kinds;
  }, [gameState?.board, gameState?.scoring.history, devBonusTiles]);

  // Validate current pending move
  const validation = useMemo(() => {
    if (pendingPlacements.length === 0) return null;
    return validateMove(pendingPlacements);
  }, [pendingPlacements, validateMove]);

  const handlePlaceTile = useCallback(
    (x: number, y: number) => {
      if (selectedTileIndex === null) return;
      if (!isMyTurn) return;

      const letter = availableRack[selectedTileIndex];
      if (!letter) return;

      // Check if position is already occupied
      const existing = pendingPlacements.find((p) => p.x === x && p.y === y);
      if (existing) return;

      if (gameState?.board[`${x},${y}`]) return;

      // Handle blank tiles - show letter picker
      if (letter === "BLANK") {
        setPendingBlankPosition({ x, y });
        return;
      }

      const placement: TilePlacement = {
        letter,
        x,
        y,
        isBlank: false,
      };

      setPendingPlacements((prev) => [...prev, placement]);
      setSelectedTileIndex(null);
    },
    [
      selectedTileIndex,
      availableRack,
      isMyTurn,
      pendingPlacements,
      gameState?.board,
    ],
  );

  const handleBlankLetterSelect = useCallback(
    (letter: string) => {
      if (!pendingBlankPosition) return;

      const placement: TilePlacement = {
        letter,
        x: pendingBlankPosition.x,
        y: pendingBlankPosition.y,
        isBlank: true,
      };

      setPendingPlacements((prev) => [...prev, placement]);
      setPendingBlankPosition(null);
      setSelectedTileIndex(null);
    },
    [pendingBlankPosition],
  );

  const handleBlankPickerCancel = useCallback(() => {
    setPendingBlankPosition(null);
  }, []);

  const handleRemoveTile = useCallback((x: number, y: number) => {
    setPendingPlacements((prev) => prev.filter((p) => p.x !== x || p.y !== y));
  }, []);

  // Reorder the full localRack to match a reordered availableRack.
  // The Rack component only sees availableRack (tiles not on the board),
  // so we map the reorder back into localRack, preserving placed tiles
  // in their original positions.
  const handleRackReorder = useCallback(
    (reorderedAvailable: string[]) => {
      setLocalRack((prev) => {
        // Figure out which localRack indices are "used" (on the board)
        const used = pendingPlacements.map((p) =>
          p.isBlank ? "BLANK" : p.letter,
        );
        const usedRemaining = [...used];
        const isUsed: boolean[] = prev.map((letter) => {
          const idx = usedRemaining.indexOf(letter);
          if (idx !== -1) {
            usedRemaining.splice(idx, 1);
            return true;
          }
          return false;
        });

        // Rebuild: walk localRack, keep used tiles in place,
        // fill available slots with the reordered tiles in order
        const result: string[] = [];
        let availIdx = 0;
        for (let i = 0; i < prev.length; i++) {
          if (isUsed[i]) {
            result.push(prev[i]);
          } else {
            result.push(reorderedAvailable[availIdx++]);
          }
        }
        return result;
      });
    },
    [pendingPlacements],
  );

  const handleMoveTile = useCallback(
    (fromX: number, fromY: number, toX: number, toY: number) => {
      if (!isMyTurn) return;
      if (fromX === toX && fromY === toY) return;
      if (gameState?.board[`${toX},${toY}`]) return;

      setPendingPlacements((prev) => {
        const movingIndex = prev.findIndex(
          (p) => p.x === fromX && p.y === fromY,
        );
        if (movingIndex === -1) return prev;
        if (prev.some((p) => p.x === toX && p.y === toY)) return prev;

        const next = [...prev];
        next[movingIndex] = { ...next[movingIndex], x: toX, y: toY };
        return next;
      });
    },
    [gameState?.board, isMyTurn],
  );

  const triggerWordScorePop = useCallback((points: number) => {
    if (points <= 0) return;

    if (wordScoreTimeoutRef.current !== null) {
      window.clearTimeout(wordScoreTimeoutRef.current);
    }

    setWordScorePop({
      id: Date.now(),
      points,
    });

    wordScoreTimeoutRef.current = window.setTimeout(() => {
      setWordScorePop(null);
      wordScoreTimeoutRef.current = null;
    }, WORD_SCORE_POP_DURATION_MS);
  }, []);

  // The zap animation is shown once by App, which also checks the user's
  // zap animation setting.
  const triggerZapAnimation = useCallback(() => {
    onZapSent?.();
  }, [onZapSent]);

  const handlePlay = useCallback(async () => {
    if (!validation?.valid) return;

    const mainWord = validation.words?.[0] || "Your move";
    const points = validation.score ?? 0;
    const p1Score = gameState?.scoring.p1Score || 0;
    const p2Score = gameState?.scoring.p2Score || 0;
    const isPlayerOne = gameState?.meta.playerOne === myPubkey;
    const myScore = isPlayerOne ? p1Score + points : p2Score + points;
    const opponentScore = isPlayerOne ? p2Score : p1Score;
    const isFirstMove = (gameState?.turn.index ?? 0) === 0;
    const boardAfter: Record<string, string | BoardTile> = { ...(gameState?.board ?? {}) };
    for (const p of pendingPlacements) {
      boardAfter[`${p.x},${p.y}`] = p.isBlank ? { letter: p.letter, isBlank: true } : p.letter;
    }
    const boardBonusMoves: BoardBonusMove[] = (gameState?.scoring.history ?? [])
      .filter((m) => m.bonusWordCoords && m.bonusWordCoords.length > 0)
      .map((m) => ({
        bonusWords: m.bonusWords,
        bonusWordCoords: m.bonusWordCoords,
      }));
    const moveSummary = {
      word: mainWord,
      points,
      myScore,
      opponentScore,
      isFirstMove,
      kind: "move" as const,
      board: boardAfter,
      placed: pendingPlacements.map(({ x, y }) => ({ x, y })),
      bingo: pendingPlacements.length === 7,
      // The opening word's center square isn't a zap square bonus.
      zapBonus: Object.keys(gameState?.board ?? {}).length === 0 ? 0 : (validation.zapBonus ?? 0),
      bonusWords: validation.bonusWords ?? [],
      boardBonusMoves,
    };

    const wasBingo = pendingPlacements.length === 7;

    const result = await makeMove(pendingPlacements);
    if (result.valid) {
      if (!isPractice) {
        onToast?.("Move synced", "info");
      }
      setPendingPlacements([]);

      // Cancel any leftover post-move timers before starting the new sequence.
      if (bingoTimeoutRef.current !== null) {
        window.clearTimeout(bingoTimeoutRef.current);
        bingoTimeoutRef.current = null;
      }
      if (bonusCelebrationTimeoutRef.current !== null) {
        window.clearTimeout(bonusCelebrationTimeoutRef.current);
        bonusCelebrationTimeoutRef.current = null;
      }
      if (postMoveModalTimeoutRef.current !== null) {
        window.clearTimeout(postMoveModalTimeoutRef.current);
        postMoveModalTimeoutRef.current = null;
      }

      triggerWordScorePop(points);
      if (!isPractice) {
        setPendingMoveSummary(moveSummary);
        pendingPostMoveShareRef.current = true;
      }

      const bonusWords = validation.bonusWords ?? [];
      const hasBonus = bonusWords.length > 0;
      // The opening word always covers the center zap square, so only later
      // words get the zap square burst (an empty board means the opening word,
      // even if someone passed first).
      const openingWord = Object.keys(gameState?.board ?? {}).length === 0;
      const zapSquareBonus = openingWord ? 0 : (validation.zapBonus ?? 0);

      // After an intro celebration, hand off after a breathing pause to either
      // the Bonus Word celebration or (in people games) the Turn Share modal.
      const continueAfterIntro = () => {
        if (!isPractice && !pendingPostMoveShareRef.current) return;
        if (hasBonus) {
          bonusCelebrationTimeoutRef.current = window.setTimeout(() => {
            bonusCelebrationTimeoutRef.current = null;
            if (!isPractice && !pendingPostMoveShareRef.current) return;
            setBonusCelebration({ open: true, words: bonusWords, points });
          }, CELEBRATION_PAUSE_MS);
        } else if (!isPractice) {
          schedulePostMoveShare(CELEBRATION_PAUSE_MS);
        }
      };

      if (wasBingo) {
        // Zapathon outranks the zap square burst; it plays alone.
        setShowBingoCelebration(true);
        if (!isPractice) triggerZapAnimation();
        bingoTimeoutRef.current = window.setTimeout(() => {
          setShowBingoCelebration(false);
          bingoTimeoutRef.current = null;
          continueAfterIntro();
        }, BINGO_CELEBRATION_MS);
      } else if (zapSquareBonus > 0) {
        setZapSquarePoints(zapSquareBonus);
        if (!isPractice) triggerZapAnimation();
        bingoTimeoutRef.current = window.setTimeout(() => {
          setZapSquarePoints(null);
          bingoTimeoutRef.current = null;
          continueAfterIntro();
        }, ZAP_SQUARE_CELEBRATION_MS);
      } else if (hasBonus) {
        // Brief beat so the played tiles settle on the board, then open the 2.0
        // Bonus Word celebration. Turn Share opens cleanly in onExited after a pause.
        bonusCelebrationTimeoutRef.current = window.setTimeout(() => {
          bonusCelebrationTimeoutRef.current = null;
          if (!isPractice && !pendingPostMoveShareRef.current) return;
          setBonusCelebration({ open: true, words: bonusWords, points });
        }, BONUS_INTRO_DELAY_MS);
      } else if (!isPractice) {
        schedulePostMoveShare(POST_MOVE_MODAL_DELAY_MS);
      }
    }
  }, [
    availableRack,
    gameState?.board,
    gameState?.meta.playerOne,
    gameState?.scoring.p1Score,
    gameState?.scoring.p2Score,
    isPractice,
    makeMove,
    myPubkey,
    onToast,
    pendingPlacements,
    schedulePostMoveShare,
    triggerWordScorePop,
    triggerZapAnimation,
    validation,
  ]);

  // The exact text of the turn post: previewed in the editor and signed as is.
  const shareText = useMemo(
    () =>
      pendingMoveSummary
        ? buildTurnShareText(pendingMoveSummary, { opponentNpub, opponentLabel, gameLink })
        : "",
    [gameLink, opponentLabel, opponentNpub, pendingMoveSummary],
  );

  // Default memo sent with a turn zap (game link is appended automatically).
  const defaultZapMemo = useMemo(
    () => (pendingMoveSummary ? buildTurnZapMessage(pendingMoveSummary) : ""),
    [pendingMoveSummary],
  );

  const myDisplayName = myName || "Me";

  useEffect(() => {
    const summary = pendingMoveSummary;
    // First turn: the challenge card, also for an opening pass or swap.
    // Later turns: the move snapshot, for moves only.
    const challenge = Boolean(summary?.isFirstMove);
    if (
      isPractice ||
      !summary ||
      showVictoryCelebration ||
      showGameOverModal ||
      (!challenge && (summary.kind !== "move" || !summary.board)) ||
      !getMoveCardsEnabled() ||
      !getTurnScreenEnabled()
    ) {
      setMoveImage(null);
      setMoveImageStatus("none");
      return;
    }
    let canceled = false;
    let src: string | null = null;
    setMoveImage(null);
    setMoveImageStatus("drawing");
    let render: Promise<Blob>;
    let alt: string;
    let description: string;
    if (challenge) {
      const isBonus = (summary.bonusWords ?? []).some(
        (w) => w.toUpperCase() === summary.word.toUpperCase(),
      );
      const card: ChallengeCardData = {
        challenger: { name: myDisplayName, picture: myPicture ?? undefined },
        opponent: { name: opponentLabel, picture: opponentPicture ?? undefined },
        opening:
          summary.kind === "move"
            ? {
                kind: "move",
                word: summary.word,
                points: summary.points,
                bonus: isBonus,
                bingo: summary.bingo,
                bonusWords: summary.bonusWords,
              }
            : { kind: summary.skipReason === "swap" ? "swap" : "pass" },
      };
      render = renderChallengeCard(card);
      alt = challengeCardAlt(card);
      description = "Words With Zaps: challenge";
    } else {
      const data: MoveCardData = {
        word: summary.word,
        points: summary.points,
        board: summary.board!,
        placed: summary.placed ?? [],
        playerName: myDisplayName,
        opponentName: opponentLabel,
        playerPicture: myPicture ?? undefined,
        opponentPicture: opponentPicture ?? undefined,
        playerScore: summary.myScore,
        opponentScore: summary.opponentScore,
        bingo: summary.bingo,
        zapBonus: summary.zapBonus,
        bonusWords: summary.bonusWords,
        boardBonusMoves: summary.boardBonusMoves,
      };
      render = renderMoveCard(data, { avatars: true });
      alt = moveCardAlt(data);
      description = `Words With Zaps: ${data.word}`;
    }
    render
      .then((png) => {
        if (canceled) return;
        src = URL.createObjectURL(png);
        setMoveImage({ png, src, alt, description });
        setMoveImageStatus("ready");
      })
      .catch((err) => {
        console.warn("Move image not drawn:", err);
        if (!canceled) setMoveImageStatus(err instanceof CanvasBlockedError ? "blocked" : "failed");
      });
    return () => {
      canceled = true;
      if (src) URL.revokeObjectURL(src);
    };
  }, [
    isPractice,
    pendingMoveSummary,
    showVictoryCelebration,
    showGameOverModal,
    myDisplayName,
    opponentLabel,
    myPicture,
    opponentPicture,
  ]);

  // The result card: the winner's card, or the tie card.
  useEffect(() => {
    const winner = devOverride ? devOverride.winner : gameState?.meta.winner;
    const status = devOverride?.status ?? gameState?.meta.status;
    const won = winner === myPubkey;
    const tied = status === "completed" && !winner;
    if (
      isPractice ||
      !showGameOverModal ||
      !gameState ||
      !(won || tied) ||
      !getMoveCardsEnabled()
    ) {
      setResultImage(null);
      setResultImageStatus("none");
      return;
    }
    const scores = devOverride?.scores ?? gameEndScores;
    const stats = devOverride?.stats ?? gameEndStats;
    const best = stats?.highestWord;
    const card: ResultCardData = {
      outcome: won ? "won" : "tied",
      me: { name: myDisplayName, picture: myPicture ?? undefined, score: scores.my },
      opponent: { name: opponentLabel, picture: opponentPicture ?? undefined, score: scores.opponent },
      board: gameState.board,
      boardBonusMoves: gameState.scoring.history
        .filter((m) => m.bonusWordCoords && m.bonusWordCoords.length > 0)
        .map((m) => ({
          bonusWords: m.bonusWords,
          bonusWordCoords: m.bonusWordCoords,
        })),
      bestWord: best
        ? {
            word: best,
            points: stats.highestWordScore,
            bonus: gameState.scoring.history.some((m) =>
              m.bonusWords?.some((w) => w.toUpperCase() === best.toUpperCase()),
            ),
          }
        : undefined,
      wordsPlayed: stats?.totalWordsPlayed,
      zaps: zapExchange ? { sats: zapExchange.sats, count: zapExchange.count } : undefined,
    };
    let canceled = false;
    let src: string | null = null;
    setResultImage(null);
    setResultImageStatus("drawing");
    renderResultCard(card)
      .then((png) => {
        if (canceled) return;
        src = URL.createObjectURL(png);
        setResultImage({ png, src, alt: resultCardAlt(card), description: "Words With Zaps: final score" });
        setResultImageStatus("ready");
      })
      .catch((err) => {
        console.warn("Result card not drawn:", err);
        if (!canceled) setResultImageStatus(err instanceof CanvasBlockedError ? "blocked" : "failed");
      });
    return () => {
      canceled = true;
      if (src) URL.revokeObjectURL(src);
    };
  }, [
    isPractice,
    showGameOverModal,
    gameState,
    devOverride,
    myPubkey,
    gameEndScores,
    gameEndStats,
    myDisplayName,
    opponentLabel,
    myPicture,
    opponentPicture,
    zapExchange,
  ]);

  /** Upload the result card the player saw; throws if it can't be. */
  const uploadResultImage = useCallback(async (): Promise<MediaAttachment> => {
    if (!resultImage) throw new Error("no snapshot");
    const cached = uploadedResultImageRef.current;
    if (cached && cached.png === resultImage.png) return cached.media;
    const media = await uploadSnapshot(resultImage.png, {
      description: resultImage.description,
      alt: resultImage.alt,
    });
    uploadedResultImageRef.current = { png: resultImage.png, media };
    return media;
  }, [resultImage]);

  const handleConfirmPlay = useCallback(
    async (options: {
      zapAmount: number;
      shareMode: ShareMode;
      includeImage: boolean;
      replyTo?: string;
      zapComment?: string;
    }) => {
      // Upload the previewed image before anything else, with the editor
      // still open. If it won't go up the post goes out as text only, and the
      // toast says so: a missing snapshot isn't worth stopping the player.
      let media: MediaAttachment | null = null;
      let snapshotFailed = false;
      if (options.shareMode !== "none" && options.includeImage && moveImage) {
        const cached = uploadedMoveImageRef.current;
        if (cached && cached.png === moveImage.png) {
          media = cached.media;
        } else {
          try {
            media = await uploadSnapshot(moveImage.png, {
              description: moveImage.description,
              alt: moveImage.alt,
            });
          } catch (err) {
            console.warn("Move snapshot not uploaded:", err);
            snapshotFailed = true;
          }
          if (media) uploadedMoveImageRef.current = { png: moveImage.png, media };
        }
      }

      // Close modal immediately - zap and share run in the background
      // pendingMoveSummary clears in ZapNudgeModal's onExited so the fade-out stays intact.
      setShowZapModal(false);

      const moveDescription =
        options.zapComment?.trim() ||
        formatTurnZapComment(defaultZapMemo || "It's your turn!", gameLink);

      const opponentThreadEventId = getFreshOpponentZapTarget({
        thread: gameThread,
        opponentPubkey,
        myPubkey,
        alreadyZappedEventIds: getNoteActions(myPubkey).zaps,
      });

      // Build the zap (if applicable); it's sent once the post is out, below
      const sendZap =
        !zapsDisabled &&
        options.zapAmount > 0 &&
        isWalletConnected &&
        opponentPubkey
          ? () => zapUser({
              recipientPubkey: opponentPubkey,
              amountSats: options.zapAmount,
              gameId,
              gameAddress,
              eventId: opponentThreadEventId,
              moveDescription,
            }).then(() => {
              if (opponentThreadEventId && myPubkey) {
                recordZap(myPubkey, opponentThreadEventId, options.zapAmount);
              }
              triggerZapAnimation();
              onToast?.(
                `Sent ${options.zapAmount} sat${
                  options.zapAmount === 1 ? "" : "s"
                }!`,
                "success",
              );
            })
          : null;

      // Build share promise (if applicable)
      let sharePromise: Promise<void> | null = null;
      if (options.shareMode !== "none") {
        const hadExistingThread = Boolean(gameThread);
        onToast?.(
          options.shareMode === "public-thread"
            ? "Posting your move to the game thread…"
            : "Sharing your move…",
          "info",
        );
        sharePromise = publishShareMessage({
          text: media ? withMediaLine(shareText, media.url, gameLink) : shareText,
          shareMode: options.shareMode as Exclude<ShareMode, "none">,
          recipientPubkey: opponentPubkey || "",
          replyTo: options.replyTo,
          gameContext: gameThreadContext,
          gameThread,
          media,
        }).then((result) => {
          if (result.thread) {
            setGameThread(result.thread);
          } else if (gameId) {
            const cached = getCachedGameThread(gameId);
            if (cached) setGameThread(cached);
          }
          const toastLabel =
            options.shareMode === "public-thread"
              ? hadExistingThread || (result.thread && result.thread.postCount > 1)
                ? "Replied in game thread!"
                : "Started game thread!"
              : "Shared publicly!";
          onToast?.(snapshotFailed ? `${toastLabel} ${NO_SNAPSHOT_NOTE}` : toastLabel, "success");
        });
      }

      // The zap goes with the post: it waits for it, and isn't sent if the post
      // wasn't (a signer that timed out or was turned down would otherwise get the
      // zap request next, as if the move had been shared).
      const shared = sharePromise?.then(
        () => true,
        (err) => {
          const errorMsg = err instanceof Error ? err.message : String(err);
          onToast?.(`Sharing failed: ${errorMsg}`, "error");
          return false;
        },
      );
      const zapped = sendZap
        ? (shared ?? Promise.resolve(true)).then((posted) => {
            if (!posted) {
              onToast?.("Zap not sent: the post didn't go out.", "info");
              return;
            }
            return sendZap().catch((err) => {
              console.warn("Zap failed:", err);
              const errorMsg = err instanceof Error ? err.message : String(err);
              onToast?.(`Zap failed: ${errorMsg}`, "error");
            });
          })
        : null;

      const promises: Promise<unknown>[] = [];
      if (zapped) promises.push(zapped);
      if (shared) promises.push(shared);

      if (promises.length > 0) {
        await Promise.allSettled(promises);
      }
    },
    [
      moveImage,
      shareText,
      defaultZapMemo,
      gameId,
      gameAddress,
      gameLink,
      gameThread,
      gameThreadContext,
      onToast,
      opponentPubkey,
      triggerZapAnimation,
      isWalletConnected,
      zapUser,
      zapsDisabled,
    ],
  );

  const handlePass = useCallback(() => {
    setConfirmAction("pass");
  }, []);

  const handleClear = useCallback(() => {
    // Note where each tile sits on the board so the rack can fly it home.
    const tiles = pendingPlacements.flatMap((p) => {
      const cell = document.querySelector<HTMLElement>(`[data-cell="${p.x},${p.y}"]`);
      if (!cell) return [];
      const { left, top, width, height } = cell.getBoundingClientRect();
      return [{ letter: p.isBlank ? "BLANK" : p.letter, rect: { left, top, width, height } }];
    });
    if (tiles.length > 0) setReturnFlight((prev) => ({ key: (prev?.key ?? 0) + 1, tiles }));
    setPendingPlacements([]);
    setSelectedTileIndex(null);
  }, [pendingPlacements]);

  const handleShuffle = useCallback(() => {
    setShuffleCount((c) => c + 1);
    setLocalRack((prev) => shuffleArray(prev));
  }, []);


  const handleExchange = useCallback(() => {
    // Enter exchange mode - clear any pending placements first
    setPendingPlacements([]);
    setSelectedTileIndex(null);
    setExchangeMode(true);
    setExchangeSelection([]);
  }, []);

  const handleToggleExchangeSelect = useCallback((index: number) => {
    setExchangeSelection((prev) => {
      if (prev.includes(index)) {
        return prev.filter((i) => i !== index);
      }
      // Limit to rack size
      if (prev.length >= RACK_SIZE) return prev;
      return [...prev, index];
    });
  }, []);

  const handleCancelExchange = useCallback(() => {
    setExchangeMode(false);
    setExchangeSelection([]);
  }, []);

  const handleConfirmExchange = useCallback(async () => {
    if (exchangeSelection.length === 0) return;

    const tilesToExchange = exchangeSelection.map((idx) => availableRack[idx]);

    try {
      await exchange(tilesToExchange);
      onToast?.(
        `Exchanged ${tilesToExchange.length} tile${tilesToExchange.length === 1 ? "" : "s"}`,
        "success",
      );
      if (!isPractice) {
        const isPlayerOne = gameState?.meta.playerOne === myPubkey;
        const p1Score = gameState?.scoring.p1Score || 0;
        const p2Score = gameState?.scoring.p2Score || 0;
        setPendingMoveSummary({
          word: "Turn completed",
          points: 0,
          myScore: isPlayerOne ? p1Score : p2Score,
          opponentScore: isPlayerOne ? p2Score : p1Score,
          isFirstMove: (gameState?.turn.index ?? 0) === 0,
          kind: "skip",
          skipReason: "swap",
        });
        openTurnScreen();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Exchange failed";
      onToast?.(message, "error");
    }

    setExchangeMode(false);
    setExchangeSelection([]);
  }, [exchangeSelection, availableRack, exchange, onToast, gameState, isPractice, myPubkey, openTurnScreen]);

  const handleCopyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(gameLink);
      onToast?.("Link copied!", "success");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to copy game link";
      onToast?.(message, "error");
    }
  }, [gameLink, onToast]);

  const handleSendGgZap = useCallback(
    async (amount: number) => {
      if (!isWalletConnected || !opponentPubkey) return;
      try {
        const message = formatTurnZapComment("Words With Zaps: GG!", gameLink);
        const opponentThreadEventId = getFreshOpponentZapTarget({
          thread: gameThread,
          opponentPubkey,
          myPubkey,
          alreadyZappedEventIds: getNoteActions(myPubkey).zaps,
        });
        await zapUser({
          recipientPubkey: opponentPubkey,
          amountSats: amount,
          gameId,
          gameAddress,
          eventId: opponentThreadEventId,
          moveDescription: message,
        });
        if (opponentThreadEventId && myPubkey) {
          recordZap(myPubkey, opponentThreadEventId, amount);
        }
        triggerZapAnimation();
        onToast?.(`Sent ${amount} sat${amount === 1 ? "" : "s"}!`, "success");
      } catch (err) {
        const message = err instanceof Error ? err.message : "Zap failed";
        onToast?.(`GG zap failed: ${message}`, "error");
        throw err;
      }
    },
    [
      gameId,
      gameLink,
      gameAddress,
      gameThread,
      myPubkey,
      onToast,
      opponentPubkey,
      triggerZapAnimation,
      isWalletConnected,
      zapUser,
    ],
  );

  const GAMESTR_LINK_PLACEHOLDER = "https://gamestr.io/wordswithzaps/score/... (link added when posted)";

  const sharePreview = useMemo(() => {
    if (!gameState) return "";
    const status = gameState.meta.status;
    if (status !== "completed" && status !== "abandoned") return "";
    const iWon = gameState.meta.winner === myPubkey;
    const isTie = status === "completed" && !gameState.meta.winner;
    if (!iWon && !isTie) return "";

    const myScore = gameEndScores.my;
    const oppScore = gameEndScores.opponent;
    const opponentRef = opponentPubkey
      ? `nostr:${opponentNpub}`
      : opponentLabel;
    const trailingLink = leaderboardEnabled ? GAMESTR_LINK_PLACEHOLDER : appLink;

    // "Best word: HAVE (44 pts)" and, under it,
    // "20 words played · 23 zaps · 1,563 sats exchanged" (zaps only if any).
    const bestWordLine = gameEndStats?.highestWord
      ? `Best word: ${gameEndStats.highestWord.toUpperCase()} (${gameEndStats.highestWordScore} pts)`
      : "";
    const words = gameEndStats?.totalWordsPlayed ?? 0;
    const tallyLine = [
      words > 0 ? `${words} ${words === 1 ? "word" : "words"} played` : "",
      zapExchange && zapExchange.count > 0
        ? `${zapExchange.count.toLocaleString()} ${zapExchange.count === 1 ? "zap" : "zaps"} · ${zapExchange.sats.toLocaleString()} sats exchanged`
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const statsBlock = [iWon ? bestWordLine : "", tallyLine].filter(Boolean).join("\n");
    const stats = statsBlock ? `\n\n${statsBlock}` : "";

    if (iWon) {
      return `I just won ${myScore} to ${oppScore} against ${opponentRef} in #WordsWithZaps! 🏆⚡${stats}\n\n${trailingLink}`;
    }
    return `🤝⚡ Tied ${myScore}-${oppScore} against ${opponentRef} in #WordsWithZaps!${stats}\n\n${trailingLink}`;
  }, [
    gameState?.meta.winner,
    gameState?.meta.status,
    gameEndScores,
    gameEndStats,
    appLink,
    leaderboardEnabled,
    myPubkey,
    opponentLabel,
    opponentNpub,
    opponentPubkey,
    zapExchange,
  ]);

  const handleShareResult = useCallback(async (
    gamestrEventId?: string,
    media?: MediaAttachment | null,
    target: ResultPostTarget = "thread",
    snapshotFailed = false,
  ) => {
    if (!sharePreview) return;
    const gamestrUrl = gamestrEventId
      ? `https://gamestr.io/wordswithzaps/score/${gamestrEventId}`
      : null;
    const link = gamestrUrl ?? appLink;
    const text = sharePreview.replace(GAMESTR_LINK_PLACEHOLDER, link);
    // The snapshot's link goes on its own line above the trailing link.
    const content = media ? withMediaLine(text, media.url, link) : text;
    try {
      const hadExistingThread = Boolean(gameThread);
      const result = await publishShareMessage({
        text: content,
        // A new post is top-level but keeps the game's `a` tag, so it still
        // shows in the in-app thread and the opponent's notifications.
        shareMode: target === "new" ? "public" : "public-thread",
        recipientPubkey: opponentPubkey || "",
        gameContext: gameThreadContext,
        gameThread,
        media,
      });
      if (result.thread) {
        setGameThread(result.thread);
      }
      const toastLabel =
        target === "new"
          ? "Result posted to Nostr!"
          : hadExistingThread || (result.thread && result.thread.postCount > 1)
            ? "Result replied in game thread!"
            : "Shared to Nostr!";
      onToast?.(snapshotFailed ? `${toastLabel} ${NO_SNAPSHOT_NOTE}` : toastLabel, "success");
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      onToast?.(`Sharing failed: ${errorMsg}`, "error");
    }
  }, [
    sharePreview,
    appLink,
    onToast,
    opponentPubkey,
    gameThread,
    gameThreadContext,
  ]);

  const handleToggleLeaderboard = useCallback((enabled: boolean) => {
    setLeaderboardEnabled(enabled);
    setPublishToLeaderboard(enabled);
  }, []);

  const handlePublishLeaderboard = useCallback(async (): Promise<string | null> => {
    if (!gameState) return null;
    const { status, winner } = gameState.meta;
    if (status !== "completed" && !(status === "abandoned" && winner)) return null;
    const outcome = winner === myPubkey
      ? "win"
      : winner
        ? "loss"
        : "tie";
    // Compute score directly from gameState to avoid memo closure staleness
    const isPlayerOne = gameState.meta.playerOne === myPubkey;
    const myScore = isPlayerOne
      ? gameState.scoring.p1Score
      : gameState.scoring.p2Score;
    const bestWord = gameEndStats?.highestWord || "";
    const bestWordScore = gameEndStats?.highestWordScore || 0;

    console.log("[Gamestr] Publishing leaderboard:", {
      gameId,
      outcome,
      myScore,
      bestWord,
      bestWordScore,
      p1Score: gameState.scoring.p1Score,
      p2Score: gameState.scoring.p2Score,
      playerOne: gameState.meta.playerOne,
      myPubkey,
      isPlayerOne,
    });

    if (myScore <= 0) {
      console.error("[Gamestr] Refusing to publish score <= 0");
      return null;
    }

    try {
      // Prize tiles earned since the last score go out with this one. Test
      // builds keep a separate ledger and never send prize IDs to Gamestr.
      const prizeIds = PRIZE_TEST_BUILD ? [] : gamestrPrizeIds(getPrizeLedger());
      const eventId = await updateGamestrAfterGame(
        gameId,
        outcome,
        myScore,
        bestWord,
        bestWordScore,
        prizeIds,
      );
      if (eventId && prizeIds.length > 0) markPrizesSent(prizeIds);
      onToast?.("Leaderboard updated!", "info");
      return eventId;
    } catch (err) {
      console.error("[Gamestr] Failed to publish:", err);
      onToast?.("Unable to publish to gamestr leaderboard", "error");
      return null;
    }
  }, [gameState, myPubkey, gameEndStats, gameId, onToast]);

  const handleAchievementZap = useCallback(
    (amount: number, message: string): Promise<boolean> => {
      if (!isWalletConnected || !opponentPubkey) return Promise.resolve(false);
      // The window shows progress and closes itself; closing it early doesn't
      // stop the zap.
      const opponentThreadEventId = getFreshOpponentZapTarget({
        thread: gameThread,
        opponentPubkey,
        myPubkey,
        alreadyZappedEventIds: getNoteActions(myPubkey).zaps,
      });
      return zapUser({
        recipientPubkey: opponentPubkey,
        amountSats: amount,
        gameId,
        gameAddress,
        eventId: opponentThreadEventId,
        moveDescription: formatTurnZapComment(message, gameLink),
      })
        .then(() => {
          if (opponentThreadEventId && myPubkey) {
            recordZap(myPubkey, opponentThreadEventId, amount);
          }
          triggerZapAnimation();
          onToast?.(`Sent ${amount} sat${amount === 1 ? "" : "s"}!`, "success");
          return true;
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : "Zap failed";
          onToast?.(`Zap failed: ${msg}`, "error");
          return false;
        });
    },
    [
      gameId,
      gameLink,
      gameAddress,
      gameThread,
      myPubkey,
      onToast,
      opponentPubkey,
      triggerZapAnimation,
      isWalletConnected,
      zapUser,
    ],
  );

  const handleNudgeConfirm = useCallback(
    async (options: {
      zapAmount: number;
      shareMode: ShareMode;
      replyTo?: string;
      publicMessage: string;
      zapComment: string;
    }) => {
      if (!opponentPubkey) return;
      const remainingMs = getNudgeCooldownRemainingMs(myPubkey, opponentPubkey);
      if (remainingMs > 0) {
        setShowNudgeModal(false);
        onToast?.(
          `Already nudged — try again in ${formatNudgeCooldown(remainingMs)}.`,
          "info",
        );
        return;
      }

      const willZap = options.zapAmount > 0 && isWalletConnected;
      const willShare = options.shareMode !== "none";
      if (willZap || willShare) {
        recordUserNudge(myPubkey, opponentPubkey);
      }

      let anySucceeded = false;

      const opponentThreadEventId = getFreshOpponentZapTarget({
        thread: gameThread,
        opponentPubkey,
        myPubkey,
        alreadyZappedEventIds: getNoteActions(myPubkey).zaps,
      });

      const sendZap = () =>
        zapUser({
          recipientPubkey: opponentPubkey,
          amountSats: options.zapAmount,
          gameId,
          gameAddress,
          eventId: opponentThreadEventId,
          moveDescription: options.zapComment,
        })
          .then(() => {
            anySucceeded = true;
            if (opponentThreadEventId && myPubkey) {
              recordZap(myPubkey, opponentThreadEventId, options.zapAmount);
            }
            triggerZapAnimation();
            onToast?.(
              `Sent ${options.zapAmount} sat${options.zapAmount === 1 ? "" : "s"}!`,
              "success",
            );
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            onToast?.(`Zap failed: ${msg}`, "error");
          });

      const hadExistingThread = Boolean(gameThread);
      const sharePromise = willShare
        ? publishShareMessage({
            text: options.publicMessage,
            shareMode: options.shareMode as Exclude<ShareMode, "none">,
            recipientPubkey: opponentPubkey,
            replyTo: options.replyTo,
            gameContext: gameThreadContext,
            gameThread,
          })
            .then((result) => {
              anySucceeded = true;
              if (result.thread) {
                setGameThread(result.thread);
              }
              const label =
                options.shareMode === "public-thread"
                  ? hadExistingThread ||
                    (result.thread && result.thread.postCount > 1)
                    ? "Posted nudge to game thread"
                    : "Started game thread on Nostr"
                  : "Posted nudge to Nostr";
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

      setShowNudgeModal(false);

      const promises: Promise<unknown>[] = [];
      if (zapPromise) promises.push(zapPromise);
      if (sharePromise) promises.push(sharePromise);
      if (promises.length > 0) {
        void Promise.allSettled(promises).then(() => {
          if (!anySucceeded) {
            clearUserNudge(myPubkey, opponentPubkey);
          }
        });
      }
    },
    [
      myPubkey,
      opponentPubkey,
      isWalletConnected,
      zapUser,
      gameId,
      gameAddress,
      triggerZapAnimation,
      onToast,
      gameThread,
      gameThreadContext,
    ],
  );

  const handleForfeit = useCallback(() => {
    if (
      !isPractice &&
      !isMyTurn &&
      gameState &&
      lastMoveUpdatedAt > 0 &&
      canDeclareAbandoned(lastMoveUpdatedAt)
    ) {
      setConfirmAction("abandon");
    } else {
      setConfirmAction("forfeit");
    }
  }, [isPractice, isMyTurn, gameState, lastMoveUpdatedAt]);

  const handleDeleteGame = useCallback(() => {
    if (!isCreator) return;
    setConfirmAction("delete");
  }, [isCreator]);

  const confirmConfig = useMemo(() => {
    if (confirmAction === "forfeit") {
      return {
        title: "Forfeit game?",
        message: isMyTurn
          ? "You will lose and the game will end. Consider passing your turn instead — two consecutive passes will end the game automatically."
          : "You will lose and the game will end.",
        confirmLabel: "Forfeit game",
        tone: "danger",
        showCancel: true,
      };
    }
    if (confirmAction === "pass") {
      return {
        title: "Pass your turn?",
        message: isPractice
          ? `You'll skip this turn and ${opponentLabel} will play.`
          : "You'll skip this turn and your opponent can play.",
        confirmLabel: "Pass turn",
        tone: "danger",
        showCancel: true,
      };
    }
    if (confirmAction === "delete") {
      return {
        title: "Delete game?",
        message: "This will mark the game as deleted for both players.",
        confirmLabel: "Delete game",
        tone: "danger",
        showCancel: true,
      };
    }
    if (confirmAction === "abandon") {
      return {
        title: "Declare abandoned?",
        message:
          "This game has been idle for over 2 weeks. Declaring it abandoned ends the game — neither player wins or loses.",
        confirmLabel: "Declare abandoned",
        tone: "danger",
        showCancel: true,
      };
    }
    return null;
  }, [confirmAction, isMyTurn, isPractice, opponentLabel]);
  // Keep the last dialog's content on screen while it animates out.
  const [lastConfirm, setLastConfirm] = useState(confirmConfig);
  useEffect(() => {
    if (confirmConfig) setLastConfirm(confirmConfig);
  }, [confirmConfig]);
  const shownConfirm = confirmConfig ?? lastConfirm;

  const handleConfirmAction = useCallback(async () => {
    if (!confirmAction) return;
    setConfirmBusy(true);
    try {
      if (confirmAction === "forfeit") {
        await resign();
        onToast?.("Game forfeited.", "info");
      }
      if (confirmAction === "pass") {
        await pass();
        onToast?.("Turn passed", "info");
        setPendingPlacements([]);
        if (!isPractice) {
          const isPlayerOne = gameState?.meta.playerOne === myPubkey;
          const p1Score = gameState?.scoring.p1Score || 0;
          const p2Score = gameState?.scoring.p2Score || 0;
          setPendingMoveSummary({
            word: "Turn completed",
            points: 0,
            myScore: isPlayerOne ? p1Score : p2Score,
            opponentScore: isPlayerOne ? p2Score : p1Score,
            isFirstMove: (gameState?.turn.index ?? 0) === 0,
            kind: "skip",
            skipReason: "pass",
          });
          openTurnScreen();
        }
      }
      if (confirmAction === "abandon") {
        await declareAbandoned();
        onToast?.("Game declared abandoned.", "info");
      }
      if (confirmAction === "delete") {
        await deleteGame();
        onToast?.("Game deleted", "info");
      }
      setConfirmAction(null);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Action failed. Try again.";
      onToast?.(message, "error");
    } finally {
      setConfirmBusy(false);
    }
  }, [
    confirmAction,
    declareAbandoned,
    deleteGame,
    isPractice,
    myPubkey,
    onToast,
    resign,
    pass,
    gameState,
    openTurnScreen,
  ]);

  const handleCloseConfirm = useCallback(() => {
    if (confirmBusy) return;
    setConfirmAction(null);
  }, [confirmBusy]);

  useEffect(() => {
    if (!error) return;
    onToast?.(error, "error");
  }, [error, onToast]);

  void handleDeleteGame; // Reserved for delete button UI

  // Dev tools handlers
  const handleDevTriggerVictory = useCallback(() => {
    setShowVictoryCelebration(true);
    if (victoryCelebrationRef.current)
      window.clearTimeout(victoryCelebrationRef.current);
    victoryCelebrationRef.current = window.setTimeout(() => {
      setShowVictoryCelebration(false);
      victoryCelebrationRef.current = null;
    }, 8000);
  }, []);

  const handleDevTriggerGameOver = useCallback(
    (
      outcome:
        | "won"
        | "lost"
        | "tie"
        | "abandoned"
        | "forfeit-lost"
        | "forfeit-won",
    ) => {
      const fakeStats: GameEndStats = {
        highestWord: "QUARTZ",
        highestWordScore: 68,
        totalWordsPlayed: 14,
        totalMoves: 16,
      };
      if (outcome === "won") {
        setDevOverride({
          winner: myPubkey,
          status: "completed",
          scores: { my: 342, opponent: 278 },
          stats: fakeStats,
        });
      } else if (outcome === "lost") {
        setDevOverride({
          winner: opponentPubkey,
          status: "completed",
          scores: { my: 278, opponent: 342 },
          stats: fakeStats,
        });
      } else if (outcome === "tie") {
        setDevOverride({
          winner: undefined,
          status: "completed",
          scores: { my: 305, opponent: 305 },
          stats: fakeStats,
        });
      } else if (outcome === "forfeit-lost") {
        setDevOverride({
          winner: opponentPubkey,
          status: "abandoned",
          scores: { my: 180, opponent: 120 },
          stats: null,
        });
      } else if (outcome === "forfeit-won") {
        setDevOverride({
          winner: myPubkey,
          status: "abandoned",
          scores: { my: 180, opponent: 120 },
          stats: null,
        });
      } else {
        setDevOverride({
          winner: undefined,
          status: "abandoned",
          scores: { my: 180, opponent: 120 },
          stats: null,
        });
      }
      setShowGameOverModal(true);
    },
    [myPubkey, opponentPubkey],
  );

  const handleDevPlaceBonusWord = useCallback(() => {
    // Place "BITCOIN" horizontally at row 1, starting col 1
    const word = "BITCOIN";
    const tiles: Record<string, string> = {};
    for (let i = 0; i < word.length; i++) {
      tiles[`${1 + i},1`] = word[i];
    }
    setDevBonusTiles((prev) => (prev ? { ...prev, ...tiles } : tiles));
  }, []);

  const handleDevClearBonusWord = useCallback(() => {
    setDevBonusTiles(undefined);
  }, []);

  const handleDevRepairBonusWords = useCallback(async () => {
    const credited = await repairBonusWords();
    if (credited.length > 0) {
      const summary = credited
        .map((c) => `${c.word} (+${c.pointsAdded})`)
        .join(", ");
      onToast?.(`Credited bonus word: ${summary}`, "success");
    } else {
      onToast?.("No uncredited bonus words found in history", "info");
    }
    return credited;
  }, [repairBonusWords, onToast]);

  const handleDevTriggerZapathon = useCallback(() => {
    setShowBingoCelebration(true);
    triggerZapAnimation();
    if (bingoTimeoutRef.current) window.clearTimeout(bingoTimeoutRef.current);
    bingoTimeoutRef.current = window.setTimeout(() => {
      setShowBingoCelebration(false);
      bingoTimeoutRef.current = null;
    }, 2500);
  }, []);

  const handleDevTriggerZapSquare = useCallback(() => {
    pendingPostMoveShareRef.current = false;
    setZapSquarePoints(21);
    triggerZapAnimation();
    if (bingoTimeoutRef.current) window.clearTimeout(bingoTimeoutRef.current);
    bingoTimeoutRef.current = window.setTimeout(() => {
      setZapSquarePoints(null);
      bingoTimeoutRef.current = null;
    }, ZAP_SQUARE_CELEBRATION_MS);
  }, [triggerZapAnimation]);

  const handleDevTriggerBonusCelebration = useCallback(() => {
    const sample =
      devBonusPreviewToggleRef.current % 2 === 0
        ? { words: ["BITCOIN"], points: 64 }
        : { words: ["NOSTR"], points: 42 };
    devBonusPreviewToggleRef.current += 1;
    pendingPostMoveShareRef.current = false;
    setBonusCelebration({ open: true, words: sample.words, points: sample.points });
  }, []);

  if (!gameState) {
    return (
      <div className="game-view loading">
        {!error && <ZTileLoader />}
        <p>{error ? "Couldn't load game" : <Shimmer text="Loading game..." />}</p>
        {error && <p className="error">{error}</p>}
        {error && (
          <div style={{ display: "flex", gap: "0.75rem", marginTop: "0.75rem" }}>
            <button
              className="secondary-btn"
              onClick={() => loadGame(gameId, opponentPubkey).catch(() => {})}
              disabled={isLoading}
            >
              {isLoading ? "Retrying..." : "Retry"}
            </button>
            {onBackToLobby && (
              <button className="secondary-btn" onClick={onBackToLobby}>
                Back to all games
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const _isPlayerOne = gameState.meta.playerOne === myPubkey;
  void _isPlayerOne; // Reserved for future use

  return (
    <div className="game-view">
      <div className="game-header">
        <ScoreBoard
          player1={{
            pubkey: gameState.meta.playerOne,
            score: gameState.scoring.p1Score,
            isActive: gameState.turn.activePlayer === gameState.meta.playerOne,
          }}
          player2={{
            pubkey: gameState.meta.playerTwo,
            score: gameState.scoring.p2Score,
            isActive: gameState.turn.activePlayer === gameState.meta.playerTwo,
          }}
          tilesRemaining={gameState.tileBag.length}
          currentUserPubkey={myPubkey}
          walletConnected={isPractice ? false : isWalletConnected}
          practiceOpponentLabel={isPractice ? opponentLabel : undefined}
          practiceOpponentPicture={isPractice ? opponentPicture : undefined}
          onShare={isPractice ? undefined : handleCopyLink}
          onShowHistory={() => setShowHistoryModal(true)}
          moveCount={gameState.scoring.history.length}
          onShowRules={() => setShowRulesModal(true)}
          onShowRelays={isPractice ? undefined : onOpenRelayList}
          onShowThread={
            !isPractice && gameThreadContext
              ? () => setShowThreadModal(true)
              : undefined
          }
          threadPostCount={isPractice ? 0 : (gameThread?.postCount ?? 0)}
          threadUnreadCount={isPractice ? 0 : threadUnread}
          onRefresh={isPractice ? undefined : () => loadGame(gameId, opponentPubkey)}
          onForfeit={
            gameState.meta.status === "active" ? handleForfeit : undefined
          }
          forfeitDisabled={isLoading}
          onBackToLobby={onBackToLobby}
          otherWaitingGamesCount={otherWaitingGamesCount}
          onZapUser={
            isPractice
              ? undefined
              : (pubkey, amount, message) => {
                  zapUser({
                    recipientPubkey: pubkey,
                    amountSats: amount,
                    gameId,
                    gameAddress,
                    moveDescription: message,
                  })
                    .then(() => {
                      triggerZapAnimation();
                      onToast?.(
                        `Sent ${amount} sat${amount === 1 ? "" : "s"}!`,
                        "success",
                      );
                    })
                    .catch((err) => {
                      const msg = err instanceof Error ? err.message : "Zap failed";
                      onToast?.(`Zap failed: ${msg}`, "error");
                    });
                }
          }
          onOpenWalletSettings={isPractice ? undefined : onOpenWalletSettings}
        />

        {gameState.meta.status !== "active" && (
          <div className="game-status">
            {gameState.meta.status === "completed" ? (
              <span className="status-completed">
                {gameState.meta.winner
                  ? `Game Over! Winner: ${
                      gameState.meta.winner === myPubkey
                        ? "You!"
                        : isPractice
                          ? opponentLabel
                          : "Opponent"
                    }`
                  : "Game Over! It's a tie!"}
              </span>
            ) : gameState.meta.status === "abandoned" && gameState.meta.winner ? (
              <span className="status-completed">
                {gameState.meta.winner === myPubkey
                  ? "You win by forfeit!"
                  : isPractice
                    ? `You forfeited — ${opponentLabel} wins`
                    : "You lose — opponent wins by forfeit"}
              </span>
            ) : gameState.meta.status === "abandoned" ? (
              <span className="status-abandoned">Game Abandoned</span>
            ) : gameState.meta.status === "deleted" ? (
              <span className="status-deleted">
                Game Deleted{" "}
                {gameState.meta.deletedBy
                  ? gameState.meta.deletedBy === myPubkey
                    ? "(by you)"
                    : "(by opponent)"
                  : ""}
              </span>
            ) : null}
          </div>
        )}
      </div>

      <ZoomableBoard
        gameId={gameId}
        placing={pendingPlacements.length > 0 || pendingBlankPosition !== null}
      >
        <Board
          board={
            devBonusTiles
              ? { ...shownBoard, ...devBonusTiles }
              : shownBoard
          }
          pendingPlacements={pendingPlacements}
          selectedTileIndex={selectedTileIndex}
          onPlaceTile={handlePlaceTile}
          onRemoveTile={handleRemoveTile}
          onMoveTile={handleMoveTile}
          disabled={!isMyTurn || gameState.meta.status !== "active"}
          isFirstMove={(gameState.turn.index ?? 0) === 0}
          highlightCoords={highlightCoords}
          opponentPlacing={computerPlacements.length > 0}
          bonusWordCoords={bonusWordCoords}
        />
      </ZoomableBoard>

      <Rack
        tiles={availableRack}
        selectedTile={selectedTileIndex}
        onSelectTile={setSelectedTileIndex}
        onReturnTile={handleRemoveTile}
        onReorder={handleRackReorder}
        disabled={!isMyTurn || gameState.meta.status !== "active"}
        shuffleKey={shuffleCount}
        returnFlight={returnFlight}
        exchangeMode={exchangeMode}
        exchangeSelection={exchangeSelection}
        onToggleExchangeSelect={handleToggleExchangeSelect}
      />

      <GameControls
        canPlay={isMyTurn && (validation?.valid || false)}
        canPass={isMyTurn && gameState.meta.status === "active"}
        canExchange={
          isMyTurn &&
          gameState.meta.status === "active" &&
          gameState.tileBag.length >= RACK_SIZE
        }
        isLoading={isLoading}
        isMyTurn={isMyTurn}
        gameOver={gameState.meta.status !== "active"}
        canNudge={isPractice ? false : canNudgeOpponent}
        nudgeDisabled={isOpponentNudgeOnCooldown}
        nudgeLabel={
          isOpponentNudgeOnCooldown
            ? `Nudged (${formatNudgeCooldown(opponentNudgeCooldownMs, { compact: true })})`
            : opponentDecay
              ? `Nudge (${opponentDecay.label})`
              : undefined
        }
        nudgeTitle={
          isOpponentNudgeOnCooldown
            ? `Already nudged ${opponentLabel} — available in ${formatNudgeCooldown(opponentNudgeCooldownMs)}`
            : "Send a nudge to your opponent"
        }
        waitingLabel={
            isPractice
              ? `${opponentLabel} is ${computerPlacements.length > 0 ? "playing" : "thinking"}...`
              : undefined
          }
        pendingScore={validation?.score}
        onPlay={handlePlay}
        onNudge={
          isPractice
            ? undefined
            : () => {
                if (isOpponentNudgeOnCooldown) return;
                setShowNudgeModal(true);
              }
        }
        onPass={handlePass}
        onExchange={handleExchange}
        onClear={handleClear}
        onShuffle={handleShuffle}
        scorePop={wordScorePop}
      />

      <TileBagInspector tileBag={gameState.tileBag} />

      {!isPractice && showNudgeModal && opponentDecay && opponentPubkey && (
        <NudgeModal
          open={showNudgeModal}
          opponentName={opponentLabel}
          opponentPubkey={opponentPubkey}
          myPubkey={myPubkey}
          authorName={myDisplayName}
          authorPicture={myPicture}
          gameId={gameId}
          gameLink={gameLink}
          updatedAt={lastMoveUpdatedAt}
          decay={opponentDecay}
          walletConnected={isWalletConnected}
          gameThread={gameThread}
          loadingThread={loadingGameThread}
          cooldownRemainingMs={opponentNudgeCooldownMs}
          onZap={zapUser}
          onConfirm={handleNudgeConfirm}
          onDeclareAbandoned={() => {
            setShowNudgeModal(false);
            setConfirmAction("abandon");
          }}
          onClose={() => setShowNudgeModal(false)}
          onOpenWalletSettings={onOpenWalletSettings}
        />
      )}


      <ExchangeTilesModal
        open={exchangeMode}
        tiles={availableRack}
        exchangeSelection={exchangeSelection}
        isLoading={isLoading}
        onToggleExchangeSelect={handleToggleExchangeSelect}
        onCancel={handleCancelExchange}
        onConfirm={handleConfirmExchange}
      />

      {pendingBlankPosition && (
        <BlankTilePicker
          onSelect={handleBlankLetterSelect}
          onCancel={handleBlankPickerCancel}
        />
      )}

      {!isPractice && pendingMoveSummary && !showVictoryCelebration && !showGameOverModal && (
        <ZapNudgeModal
          open={showZapModal}
          word={pendingMoveSummary.word}
          points={pendingMoveSummary.points}
          moveKind={pendingMoveSummary.kind}
          opponentLabel={opponentLabel}
          opponentPubkey={opponentPubkey || undefined}
          myPubkey={myPubkey}
          walletConnected={isWalletConnected}
          zapsDisabled={zapsDisabled}
          shareText={shareText}
          defaultZapMemo={defaultZapMemo}
          gameLink={gameLink}
          authorName={myDisplayName}
          authorPicture={myPicture}
          mentionNames={opponentPubkey ? { [opponentPubkey]: opponentLabel } : undefined}
          moveImage={moveImage}
          moveImageStatus={moveImageStatus}
          gameThread={gameThread}
          onConfirm={handleConfirmPlay}
          onClose={() => {
            setShowZapModal(false);
          }}
          onExited={() => {
            if (!showZapModalRef.current) {
              setPendingMoveSummary(null);
            }
          }}
          onOpenWalletSettings={onOpenWalletSettings}
        />
      )}

      {shownConfirm && (
        <Modal
          open={Boolean(confirmConfig)}
          title={shownConfirm.title}
          onClose={handleCloseConfirm}
          footer={
            <div className="wwz-modal-actions">
              {shownConfirm.showCancel && (
                <button
                  className="wwz-modal-btn"
                  type="button"
                  onClick={handleCloseConfirm}
                  disabled={confirmBusy}
                >
                  Cancel
                </button>
              )}
              <button
                className={`wwz-modal-btn ${shownConfirm.tone}`}
                type="button"
                onClick={handleConfirmAction}
                disabled={confirmBusy}
              >
                {confirmBusy ? "Working..." : shownConfirm.confirmLabel}
              </button>
            </div>
          }
        >
          <p>{shownConfirm.message}</p>
        </Modal>
      )}

      {(gameState.meta.status !== "active" || devOverride) && (
        <GameOverModal
          open={showGameOverModal}
          isPractice={isPractice}
          practiceDifficulty={isPractice ? activePracticeDifficulty : undefined}
          onPlayAgain={isPractice ? onStartPractice : undefined}
          onOpenPrizeTiles={onOpenPrizeTiles}
          opponentLabel={opponentLabel}
          walletConnected={isPractice ? false : isWalletConnected}
          winner={devOverride?.winner ?? gameState.meta.winner}
          myPubkey={myPubkey}
          gameStatus={devOverride?.status ?? gameState.meta.status}
          scores={devOverride?.scores ?? gameEndScores}
          gameStats={devOverride?.stats ?? gameEndStats}
          sharePreview={
            isPractice
              ? undefined
              : devOverride
                ? devOverride.winner === myPubkey
                  ? `I just won ${devOverride.scores.my} to ${devOverride.scores.opponent} against ${opponentLabel} in #WordsWithZaps! 🏆⚡\n\nBest word: QUARTZ (68 pts)\n14 words played · 12 zaps · 4,210 sats exchanged\n\n${appLink}`
                  : devOverride.status === "completed" && !devOverride.winner
                    ? `🤝⚡ Tied ${devOverride.scores.my}-${devOverride.scores.opponent} against ${opponentLabel} in #WordsWithZaps!\n\n14 words played · 12 zaps · 4,210 sats exchanged\n\n${appLink}`
                    : undefined
                : sharePreview
          }
          myPicture={myPicture}
          opponentPicture={opponentPicture}
          authorName={myDisplayName}
          mentionNames={
            !isPractice && opponentPubkey
              ? { [opponentPubkey]: opponentLabel }
              : undefined
          }
          previewLink={leaderboardEnabled ? GAMESTR_LINK_PLACEHOLDER : appLink}
          resultImage={isPractice ? null : resultImage}
          resultImageStatus={isPractice ? "none" : resultImageStatus}
          onUploadResultImage={isPractice ? undefined : uploadResultImage}
          onClose={() => {
            setShowGameOverModal(false);
            setDevOverride(null);
            // Suppress any lingering Share & Zap modal state
            setShowZapModal(false);
            setPendingMoveSummary(null);
            // Mark game as dismissed so it hides from lobby
            if (!isPractice) {
              addDismissedGame(gameId);
            }
          }}
          onSendZap={handleSendGgZap}
          onShareResult={handleShareResult}
          onOpenCreatorZap={
            onOpenCreatorZap &&
            (() => {
              setShowGameOverModal(false);
              onOpenCreatorZap(() => setShowGameOverModal(true));
            })
          }
          onOpenWalletSettings={isPractice ? undefined : onOpenWalletSettings}
          leaderboardEnabled={
            !isPractice && leaderboardEnabled && !isGamePublished(gameId)
          }
          onToggleLeaderboard={handleToggleLeaderboard}
          onPublishLeaderboard={
            isPractice || isGamePublished(gameId)
              ? undefined
              : handlePublishLeaderboard
          }
          zapExchange={isPractice ? null : zapExchange}
        />
      )}

      {!isPractice && pendingAchievement && (
        <AchievementModal
          achievement={pendingAchievement}
          opponentName={opponentLabel}
          walletConnected={isWalletConnected}
          onZap={handleAchievementZap}
          onClose={closeAchievement}
          onOpenWalletSettings={onOpenWalletSettings}
        />
      )}

      {showBingoCelebration && (
        <div className="zapathon-celebration">
          <div className="zapathon-confetti">
            {Array.from({ length: 30 }).map((_, i) => (
              <div
                key={i}
                className="confetti-piece zapathon-confetti-piece"
                style={{
                  left: `${Math.random() * 100}%`,
                  animationDelay: `${Math.random() * 0.5}s`,
                  animationDuration: `${2 + Math.random() * 1}s`,
                }}
              />
            ))}
          </div>
          <div className="zapathon-celebration-content">
            <img
              src="/assets/zapathon.svg"
              alt="Zapathon"
              className="zapathon-celebration-graphic"
            />
            <div className="zapathon-bonus">+{BINGO_BONUS} bonus points</div>
          </div>
        </div>
      )}

      {zapSquarePoints !== null && <ZapSquareCelebration points={zapSquarePoints} />}

      <BonusWordCelebration
        open={bonusCelebration.open}
        words={bonusCelebration.words}
        points={bonusCelebration.points}
        onRequestClose={handleBonusCelebrationClose}
        onExited={handleBonusCelebrationExited}
      />

      {showVictoryCelebration && (
        <div className="victory-celebration">
          <div className="victory-confetti">
            {Array.from({ length: 100 }).map((_, i) => (
              <div
                key={i}
                className="confetti-piece victory-confetti-piece"
                style={{
                  left: `${Math.random() * 100}%`,
                  top: `${-10 - Math.random() * 20}%`,
                  animationDelay: `${Math.random() * 3}s`,
                  animationDuration: `${2.5 + Math.random() * 1.5}s`,
                }}
              />
            ))}
          </div>
          <div className="victory-celebration-content">
            <div className="victory-celebration-text">VICTORY!</div>
            <div className="victory-celebration-score">
              {gameEndScores.my} - {gameEndScores.opponent}
            </div>
          </div>
        </div>
      )}

      {!isPractice && (
        <GameThreadModal
          open={showThreadModal}
          onClose={() => {
            setShowThreadModal(false);
            setThreadFocusId(undefined);
          }}
          focusPostId={threadFocusId}
          gameContext={gameThreadContext}
          currentGameScore={currentGameScore}
          gameThread={gameThread}
          myPubkey={myPubkey}
          opponentPubkey={opponentPubkey || undefined}
          onThreadUpdated={setGameThread}
          onToast={onToast}
        />
      )}

      <GameRulesModal
        open={showRulesModal}
        onClose={() => setShowRulesModal(false)}
      />

      <MoveHistoryModal
        open={showHistoryModal}
        onClose={() => setShowHistoryModal(false)}
        gameState={gameState}
        myPubkey={myPubkey}
        myPicture={myPicture}
        opponentLabel={opponentLabel}
        opponentPicture={opponentPicture}
        gameThreadContext={isPractice ? undefined : gameThreadContext}
        gameThread={isPractice ? null : gameThread}
      />


      <DevTools
        onTriggerVictory={handleDevTriggerVictory}
        onTriggerGameOver={handleDevTriggerGameOver}
        onTriggerZapAnimation={triggerZapAnimation}
        onTriggerZapathon={handleDevTriggerZapathon}
        onTriggerZapSquare={handleDevTriggerZapSquare}
        onTriggerBonusCelebration={handleDevTriggerBonusCelebration}
        onTriggerAchievement={setPendingAchievement}
        onRepairRack={isPractice ? undefined : repairRack}
        onRepairBonusWords={isPractice ? undefined : handleDevRepairBonusWords}
        onPlaceBonusWord={handleDevPlaceBonusWord}
        onClearBonusWord={devBonusTiles ? handleDevClearBonusWord : undefined}
      />
    </div>
  );
}

// Memoized: App re-renders on wallet/relay/toast changes that GameView ignores.
export default memo(GameView);
