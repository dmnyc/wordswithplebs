import {
  useState,
  useEffect,
  useCallback,
  useRef,
  useSyncExternalStore,
  lazy,
  Suspense,
} from "react";
import { nip19 } from "nostr-tools";
import { useNostr } from "./hooks/useNostr";
import { useWallet } from "./hooks/useWallet";
import { getDictionary } from "./engine/Dictionary";
import { fetchGamePlayers, loadCachedGames } from "./nostr/games";
import { fetchProfile, normalizePubkey } from "./nostr/profiles";
import { getCurrentUser } from "./nostr/client";
import LoginScreen from "./components/LoginScreen";
import Lobby from "./components/Lobby";
import GameView, { type ThreadRequest } from "./components/GameView";
import type { OpenGameHandler } from "./types/game";
import NavBar from "./components/NavBar";
import AboutModal, { type AboutTab } from "./components/AboutModal";
import PrizeTilesModal from "./components/PrizeTilesModal";
import GameRulesModal from "./components/GameRulesModal";
import RelayListModal from "./components/RelayListModal";
import ZapAnimation from "./components/ZapAnimation";
import { sendPayment } from "./wallet/walletManager";
import { rebroadcastGame } from "./nostr/games";
import { startSubscriptions, stopSubscriptions } from "./nostr/zapReceipts";
import {
  getUserGamesSnapshot,
  startUserGamesSync,
  stopUserGamesSync,
} from "./stores/userGamesStore";
import { startPrizeLedger, stopPrizeLedger } from "./prizes/prizeStore";
import type { PracticeDifficulty } from "./prizes/ledger";
import {
  createPracticeSession,
  loadPracticeSession,
  markPracticeInGame,
  savePracticeSession,
  type PracticeSessionData,
} from "./practice/practiceStore";
import { clearGamestrCache } from "./nostr/gamestr";
import { getLateSignerAnswers, subscribeToLateSignerAnswers } from "./nostr/signerCheck";
import { getZapAnimationEnabled } from "./settings/appSettings";
import { getSignerDisplayLabel } from "./utils/signerEnvironment";
import { publishAnonymousAccount } from "./nostr/anonymousAccount";
import { clearAnonymousAccount, useAnonymousAccount } from "./stores/anonymousStore";
import { otherPlayer } from "./utils/otherPlayer";
import "./index.css";

/** Longest the lobby says "Looking for your wallet" before offering setup. */
const WALLET_CHECK_MAX_MS = 15_000;

/** The zap animation plays unless the user turned it off or prefers reduced motion. */
function zapAnimationAllowed(): boolean {
  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return getZapAnimationEnabled() && !reducedMotion;
}

// Rarely opened, heavy panels load on first use instead of with the app.
const WalletSettings = lazy(() => import("./components/WalletSettings"));
const ProfileSettings = lazy(() => import("./components/ProfileSettings"));
const KeyBackupModal = lazy(() => import("./components/KeyBackupModal"));
const DisconnectModal = lazy(() => import("./components/DisconnectModal"));
const KeepAccountModal = lazy(() =>
  import("./components/AnonymousModals").then((m) => ({ default: m.KeepAccountModal })),
);
const LeaveAnonymousModal = lazy(() =>
  import("./components/AnonymousModals").then((m) => ({ default: m.LeaveAnonymousModal })),
);
const NoteComposer = lazy(() => import("./components/NoteComposer"));
/** How often to retry publishing an anonymous profile that hasn't gone out. */
const ANONYMOUS_PUBLISH_RETRY_MS = 30_000;
import { usePresence } from "./hooks/usePresence";
import AppToast from "./components/motion/AppToast";
import ComposeFab from "./components/ComposeFab";
import { useIsAnnouncer } from "./hooks/useIsAnnouncer";

type Screen = "login" | "lobby" | "game";

interface GameSession {
  gameId: string;
  opponentPubkey: string;
  mode?: "people" | "practice";
  practiceDifficulty?: PracticeDifficulty;
  /** Open the game thread at this post; a new object each time it's asked. */
  threadRequest?: ThreadRequest;
}

function truncateNpub(pk: string): string {
  try {
    const np = nip19.npubEncode(pk);
    return np.slice(0, 12) + "…" + np.slice(-4);
  } catch {
    return pk.slice(0, 12) + "…";
  }
}

function buildMismatchMessage(playerLabels: string[], me: string): string {
  const between =
    playerLabels.length === 2
      ? `${playerLabels[0]} and ${playerLabels[1]}`
      : playerLabels.join(", ");
  return `This game is for ${between}. You're signed in as ${me}.`;
}

function App() {
  const [screen, setScreen] = useState<Screen>("login");
  const [gameSession, setGameSession] = useState<GameSession | null>(null);
  const [, setDictionaryLoaded] = useState(false);
  const [dictionaryError, setDictionaryError] = useState<string | null>(null);
  const [prefillGameId, setPrefillGameId] = useState<string | null>(null);
  const [prefillHintPubkey, setPrefillHintPubkey] = useState<string | null>(
    null,
  );
  // The thread post to open once a game's players have been looked up.
  const linkThreadRequestRef = useRef<{
    gameId: string;
    threadRequest?: ThreadRequest;
  } | null>(null);
  const [prefillError, setPrefillError] = useState<string | null>(null);
  const [pendingEnrichment, setPendingEnrichment] = useState<{
    players: string[];
    myPubkey: string;
  } | null>(null);
  const [toast, setToast] = useState<{
    id: number;
    message: string;
    tone?: "success" | "error" | "info";
  } | null>(null);
  // The last toast stays on screen while it animates out.
  const [lastToast, setLastToast] = useState<typeof toast>(null);
  const toastIdRef = useRef(0);
  const toastPresence = usePresence(Boolean(toast), 250);
  useEffect(() => {
    if (toast) setLastToast(toast);
  }, [toast]);
  const shownToast = toast ?? lastToast;
  const toastTimeoutRef = useRef<number | null>(null);

  const {
    isConnected,
    user,
    disconnect,
    connect,
    connectWithPrivateKey,
    connectWithBunker,
    generateKeypair,
    startNostrConnect,
    waitForNostrConnect,
    cancelNostrConnect,
    isConnecting,
    error,
    authMethod,
    relayCount,
    temporaryRelayCount,
    relayUrls,
    connectedRelayUrls,
    nip46Progress,
  } = useNostr();
  const {
    state: walletState,
    isReady: walletReady,
    bitcoinConnectConnected,
    restoreWalletForUser,
    suspendSession: suspendWalletSession,
  } = useWallet();
  // Set while the signed-in player is playing anonymously.
  const deviceAnonymousAccount = useAnonymousAccount();
  const anonymousAccount =
    user && deviceAnonymousAccount?.pubkey === user.pubkey ? deviceAnonymousAccount : null;
  const isAnonymous = Boolean(anonymousAccount);
  const [anonymousDialog, setAnonymousDialog] = useState<"keep" | "leave" | null>(null);
  const [showKeyBackup, setShowKeyBackup] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const handleBackUpKey = useCallback(() => setShowKeyBackup(true), []);
  const handleKeepAccount = useCallback(() => setAnonymousDialog("keep"), []);
  const [showNoteComposer, setShowNoteComposer] = useState(false);
  // For announcements from the app: only keys in the site's nostr.json see it.
  const canAnnounce = useIsAnnouncer(isAnonymous ? null : user?.pubkey);

  // Usually published before sign-in; this covers starting offline.
  useEffect(() => {
    if (!anonymousAccount || anonymousAccount.published) return;
    const publish = () =>
      void publishAnonymousAccount(anonymousAccount).catch((err) =>
        console.warn("[App] Anonymous profile not published yet:", err),
      );
    publish();
    const id = window.setInterval(publish, ANONYMOUS_PUBLISH_RETRY_MS);
    return () => window.clearInterval(id);
  }, [anonymousAccount]);

  const [walletRestoredForPubkey, setWalletRestoredForPubkey] = useState<
    string | null
  >(null);
  const [showWalletSettings, setShowWalletSettings] = useState(false);
  const [showProfileSettings, setShowProfileSettings] = useState(false);
  // About and Support share one dialog; the tab is kept while it animates out.
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [showPrizeTiles, setShowPrizeTiles] = useState(false);
  const handleOpenPrizeTiles = useCallback(() => setShowPrizeTiles(true), []);
  // How to Play from the menu, so the rules are reachable outside a game.
  const [showRules, setShowRules] = useState(false);
  const handleOpenRules = useCallback(() => setShowRules(true), []);
  const handleCloseRules = useCallback(() => setShowRules(false), []);
  const handleClosePrizeTiles = useCallback(() => setShowPrizeTiles(false), []);
  const [aboutTab, setAboutTab] = useState<AboutTab>("about");
  const [showRelayListModal, setShowRelayListModal] = useState(false);
  const [showZapAnimation, setShowZapAnimation] = useState(false);
  const creatorZapReturnRef = useRef<null | (() => void)>(null);
  const walletType = walletState.providerType;

  const handleOpenWalletSettings = useCallback(() => {
    setShowWalletSettings(true);
  }, []);

  const handleCloseWalletSettings = useCallback(() => {
    setShowWalletSettings(false);
  }, []);

  const handleOpenProfileSettings = useCallback(() => {
    setShowProfileSettings(true);
  }, []);

  const handleCloseProfileSettings = useCallback(() => {
    setShowProfileSettings(false);
  }, []);

  // "Zap to support" opens the dialog on the Support tab. An optional
  // onReturn (e.g. the Game Over screen) reopens the caller when it closes.
  const handleOpenCreatorZap = useCallback((onReturn?: () => void) => {
    creatorZapReturnRef.current = onReturn || null;
    setAboutTab("support");
    setShowAboutModal(true);
  }, []);

  const handleOpenAbout = useCallback(() => {
    creatorZapReturnRef.current = null;
    setAboutTab("about");
    setShowAboutModal(true);
  }, []);

  const handleCloseAbout = useCallback(() => {
    setShowAboutModal(false);
    const returnCallback = creatorZapReturnRef.current;
    creatorZapReturnRef.current = null;
    if (returnCallback) {
      returnCallback();
    }
  }, []);

  const handleOpenRelayList = useCallback(() => {
    setShowRelayListModal(true);
  }, []);

  const handleCloseRelayList = useCallback(() => {
    setShowRelayListModal(false);
  }, []);

  const showToast = useCallback(
    (message: string, tone: "success" | "error" | "info" = "success") => {
      toastIdRef.current += 1;
      setToast({ id: toastIdRef.current, message, tone });
      if (toastTimeoutRef.current) {
        window.clearTimeout(toastTimeoutRef.current);
      }
      toastTimeoutRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimeoutRef.current = null;
      }, 3500);
    },
    [],
  );

  const handleZapCreator = useCallback(
    async (amount: number) => {
      const result = await sendPayment("daniel@breez.tips", {
        amount,
        comment: "Words With Zaps - thanks for the game!",
      });
      if (!result.success) {
        const message = result.error || "Zap failed";
        showToast(message, "error");
        throw new Error(message);
      }
      if (zapAnimationAllowed()) setShowZapAnimation(true);
      showToast(`Sent ${amount} sat${amount === 1 ? "" : "s"}!`, "success");
    },
    [showToast],
  );

  useEffect(
    () => () => {
      if (toastTimeoutRef.current) {
        window.clearTimeout(toastTimeoutRef.current);
      }
    },
    [],
  );

  // Load dictionary on mount
  useEffect(() => {
    const loadDictionary = async () => {
      try {
        const dict = getDictionary();
        if (!dict.isLoaded()) {
          const candidates = [
            import.meta.env.VITE_DICTIONARY_URL,
            "/dictionaries/wwzwords1.txt",
            "/dictionaries/sowpods.txt",
            "/dictionaries/csw21.txt",
            "/dictionaries/nwl2023.txt",
            "/dictionaries/twl06.txt",
          ].filter(Boolean) as string[];

          let loadedFrom: string | null = null;
          let lastError: Error | null = null;

          for (const url of candidates) {
            try {
              await dict.loadFromUrl(url);
              loadedFrom = url;
              break;
            } catch (err) {
              lastError = err instanceof Error ? err : new Error(String(err));
            }
          }

          if (!loadedFrom) {
            throw (
              lastError ||
              new Error("No dictionary file found in /public/dictionaries")
            );
          }
        }
        setDictionaryLoaded(true);
      } catch (err) {
        console.warn("Failed to load dictionary:", err);
        // Load a minimal dictionary for testing
        const dict = getDictionary();
        dict.loadWords([
          "CAT",
          "CATS",
          "DOG",
          "DOGS",
          "HAT",
          "HATS",
          "BAT",
          "BATS",
          "RAT",
          "RATS",
          "MAT",
          "MATS",
          "SAT",
          "AT",
          "IT",
          "IS",
          "AS",
          "THE",
          "AND",
          "FOR",
          "ARE",
          "BUT",
          "NOT",
          "YOU",
          "ALL",
          "WORD",
          "WORDS",
          "PLAY",
          "PLAYS",
          "GAME",
          "GAMES",
          "QUIZ",
          "QUIZZES",
          "JAZZ",
          "FIZZ",
          "BUZZ",
          "PA",
          "PAR",
          "PAIR",
          "PAIRS",
        ]);
        setDictionaryLoaded(true);
        setDictionaryError(
          "Using limited dictionary. Add a word list file to /public/dictionaries/ (sowpods.txt, csw21.txt, nwl2023.txt, or twl06.txt).",
        );
      }
    };

    loadDictionary();
  }, []);

  // Update screen based on connection status
  useEffect(() => {
    if (!isConnected && screen !== "login") {
      setScreen("login");
    }
  }, [isConnected, screen]);

  useEffect(() => {
    if (isConnected && screen === "login" && !prefillGameId) {
      if (user?.pubkey) {
        const saved = loadPracticeSession(user.pubkey);
        if (saved && saved.inGame && saved.state.meta.status === "active") {
          setGameSession({
            gameId: saved.state.meta.gameId,
            opponentPubkey: saved.state.meta.playerTwo,
            mode: "practice",
            practiceDifficulty: saved.difficulty,
          });
          setScreen("game");
          return;
        }
      }
      setScreen("lobby");
    }
  }, [isConnected, screen, prefillGameId, user?.pubkey]);

  // Reads wait for the signer to confirm the account. When it answers only
  // after they gave up, the effects that start them run again.
  const lateSignerAnswers = useSyncExternalStore(
    subscribeToLateSignerAnswers,
    getLateSignerAnswers,
  );

  useEffect(() => {
    if (!isConnected || !user?.pubkey) {
      setWalletRestoredForPubkey(null);
      return;
    }
    let canceled = false;
    const pubkey = user.pubkey;
    restoreWalletForUser(pubkey)
      .catch(() => {})
      .finally(() => {
        if (!canceled) {
          setWalletRestoredForPubkey(pubkey);
        }
      });
    return () => {
      canceled = true;
    };
  }, [isConnected, restoreWalletForUser, user?.pubkey, lateSignerAnswers]);

  // True from sign-in until the saved-wallet restore has finished, so the UI
  // can say it's looking instead of asking a returning user to set one up.
  // Capped at WALLET_CHECK_MAX_MS so a slow relay can't hide the prompt forever.
  const [walletCheckExpiredFor, setWalletCheckExpiredFor] = useState<
    string | null
  >(null);
  const walletChecking =
    isConnected &&
    !isAnonymous &&
    !!user?.pubkey &&
    walletCheckExpiredFor !== user.pubkey &&
    (walletRestoredForPubkey !== user.pubkey || !!walletState.loading);

  useEffect(() => {
    if (!walletChecking || !user?.pubkey) return;
    const pubkey = user.pubkey;
    const timer = window.setTimeout(
      () => setWalletCheckExpiredFor(pubkey),
      WALLET_CHECK_MAX_MS,
    );
    return () => window.clearTimeout(timer);
  }, [walletChecking, user?.pubkey]);

  // Read gameId (and optional inviter pubkey hint `p`) from URL on first load
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const gameId = params.get("gameId");
    const rawHint = params.get("p");
    if (gameId) {
      setPrefillGameId(gameId.trim());
    }
    if (rawHint) {
      const normalizedHint = normalizePubkey(rawHint.trim());
      if (normalizedHint) {
        setPrefillHintPubkey(normalizedHint);
      }
    }
  }, []);

  // Auto-join game when a link is provided
  useEffect(() => {
    if (!prefillGameId || !isConnected || screen === "game") {
      return;
    }

    const user = getCurrentUser();
    if (!user?.pubkey) return;

    let canceled = false;

    const resolveOpponent = async () => {
      try {
        let meta = await fetchGamePlayers(
          prefillGameId,
          prefillHintPubkey || undefined,
        );

        // Fallback: if relays didn't return the event in time, use the
        // local lobby cache. The user already sees the game in their list,
        // so the players are known even when the d-tag query times out.
        if (!meta || meta.players.length === 0) {
          const cached = loadCachedGames(user.pubkey).find(
            (g) => g.gameId === prefillGameId,
          );
          if (cached && cached.players.length > 0) {
            meta = {
              players: cached.players,
              updatedAt: cached.updatedAt,
              eventId: cached.eventId,
            };
          }
        }

        if (!meta || meta.players.length === 0) {
          if (!canceled) {
            setPrefillGameId(null);
            setPrefillHintPubkey(null);
            setPrefillError(
              "Game not found on relays yet. Ask your opponent to rebroadcast, or join manually below.",
            );
            setScreen("lobby");
          }
          return;
        }

        if (!meta.players.includes(user.pubkey)) {
          if (canceled) return;
          const initialLabels = meta.players.map(truncateNpub);
          setPrefillGameId(null);
          setPrefillHintPubkey(null);
          setPrefillError(
            buildMismatchMessage(initialLabels, truncateNpub(user.pubkey)),
          );
          const url = new URL(window.location.href);
          url.searchParams.delete("gameId");
          url.searchParams.delete("p");
          window.history.replaceState({}, "", url.toString());
          setScreen("lobby");
          setPendingEnrichment({
            players: meta.players,
            myPubkey: user.pubkey,
          });
          return;
        }

        const opponent =
          meta.players.find((p) => p !== user.pubkey) || meta.players[0];
        if (!opponent) {
          if (!canceled) {
            setPrefillGameId(null);
            setPrefillHintPubkey(null);
            setPrefillError("Could not determine opponent for this game.");
            setScreen("lobby");
          }
          return;
        }

        if (!canceled) {
          const pending = linkThreadRequestRef.current;
          linkThreadRequestRef.current = null;
          setGameSession({
            gameId: prefillGameId,
            opponentPubkey: opponent,
            threadRequest:
              pending?.gameId === prefillGameId ? pending.threadRequest : undefined,
          });
          setScreen("game");
        }
      } catch (err) {
        if (!canceled) {
          setPrefillGameId(null);
          setPrefillHintPubkey(null);
          setPrefillError(
            err instanceof Error ? err.message : "Failed to open game link.",
          );
          setScreen("lobby");
        }
      }
    };

    resolveOpponent();

    return () => {
      canceled = true;
    };
  }, [prefillGameId, prefillHintPubkey, isConnected, screen]);

  // Enrich the "wrong account" error with display names once profiles load
  useEffect(() => {
    if (!pendingEnrichment) return;
    const { players, myPubkey } = pendingEnrichment;
    let canceled = false;
    Promise.all([
      ...players.map((pk) => fetchProfile(pk).catch(() => null)),
      fetchProfile(myPubkey).catch(() => null),
    ]).then((profiles) => {
      if (canceled) return;
      const labelFor = (
        pk: string,
        profile: { displayName?: string; name?: string } | null,
      ) => profile?.displayName || profile?.name || truncateNpub(pk);
      const playerProfiles = profiles.slice(0, players.length);
      const myProfile = profiles[profiles.length - 1];
      const enrichedLabels = players.map((pk, i) =>
        labelFor(pk, playerProfiles[i]),
      );
      setPrefillError(
        buildMismatchMessage(enrichedLabels, labelFor(myPubkey, myProfile)),
      );
      setPendingEnrichment(null);
    });
    return () => {
      canceled = true;
    };
  }, [pendingEnrichment]);

  // Start/stop zap notification & user game subscriptions based on connection state
  useEffect(() => {
    if (isConnected && user?.pubkey) {
      startSubscriptions(user.pubkey);
      startUserGamesSync(user.pubkey);
    } else {
      stopSubscriptions();
      stopUserGamesSync();
    }
    return () => {
      stopSubscriptions();
      stopUserGamesSync();
    };
  }, [isConnected, user?.pubkey, lateSignerAnswers]);

  // Anonymous players have no prize tiles. Keeping the account starts them.
  useEffect(() => {
    if (!isConnected || !user?.pubkey || isAnonymous) return;
    void startPrizeLedger(user.pubkey);
    return stopPrizeLedger;
  }, [isConnected, user?.pubkey, isAnonymous, lateSignerAnswers]);

  const handleConnected = () => {
    setScreen("lobby");
  };

  // Opening a game with a person: Practice waits in the lobby.
  const leavePractice = () => {
    const current = getCurrentUser();
    if (current?.pubkey) markPracticeInGame(current.pubkey, false);
  };

  const handleGameStart = (gameId: string, opponentPubkey: string) => {
    leavePractice();
    setGameSession({ gameId, opponentPubkey, mode: "people" });
    setScreen("game");
  };

  const handleOpenGame: OpenGameHandler = (gameId, options) => {
    leavePractice();
    const threadRequest =
      options?.threadPostId !== undefined ? { postId: options.threadPostId } : undefined;
    const game = getUserGamesSnapshot().games.find((g) => g.gameId === gameId);
    const opponentPubkey =
      (gameSession?.gameId === gameId ? gameSession.opponentPubkey : undefined) ||
      (game &&
        (otherPlayer([game.playerOne, game.playerTwo], user?.pubkey) ||
          otherPlayer(game.players, user?.pubkey)));
    if (opponentPubkey) {
      setGameSession({ gameId, opponentPubkey, mode: "people", threadRequest });
      setScreen("game");
      return;
    }
    // Not in your games list yet: look its players up, like a game link.
    linkThreadRequestRef.current = { gameId, threadRequest };
    setGameSession(null);
    setPrefillError(null);
    setPrefillHintPubkey(null);
    setPrefillGameId(gameId);
    setScreen("lobby");
  };

  const handleResumePractice = useCallback((session: PracticeSessionData) => {
    const current = getCurrentUser();
    if (!current?.pubkey) return;
    markPracticeInGame(current.pubkey, true);
    setGameSession({
      gameId: session.state.meta.gameId,
      opponentPubkey: session.state.meta.playerTwo,
      mode: "practice",
      practiceDifficulty: session.difficulty,
    });
    setScreen("game");
  }, []);

  const handleStartPractice = useCallback((difficulty: PracticeDifficulty) => {
    const current = getCurrentUser();
    if (!current?.pubkey) return;
    // One Practice game at a time (another tab may have started one).
    const saved = loadPracticeSession(current.pubkey);
    if (saved?.state.meta.status === "active") {
      handleResumePractice(saved);
      return;
    }
    const session = createPracticeSession(current.pubkey, difficulty);
    savePracticeSession(current.pubkey, session);
    setGameSession({
      gameId: session.state.meta.gameId,
      opponentPubkey: session.state.meta.playerTwo,
      mode: "practice",
      practiceDifficulty: session.difficulty,
    });
    setScreen("game");
  }, [handleResumePractice]);

  // Stable so the memoized GameView doesn't re-render when App does.
  const handleBackToLobby = useCallback(() => {
    const current = getCurrentUser();
    if (current?.pubkey) {
      markPracticeInGame(current.pubkey, false);
    }
    setGameSession(null);
    setPrefillGameId(null); // Clear so we don't auto-rejoin
    setPrefillHintPubkey(null);
    // Clear gameId and inviter hint from URL
    const url = new URL(window.location.href);
    url.searchParams.delete("gameId");
    url.searchParams.delete("p");
    window.history.replaceState({}, "", url.toString());
    setScreen("lobby");
  }, []);

  // Every zap (lobby, game, nudge) plays the animation through here, once.
  const handleZapSent = useCallback(() => {
    if (zapAnimationAllowed()) setShowZapAnimation(true);
  }, []);
  const handleZapAnimationComplete = useCallback(
    () => setShowZapAnimation(false),
    [],
  );

  const handleDisconnect = async () => {
    // Suspend active wallet SDK / BC session without erasing per-pubkey saved
    // credentials so logging back in automatically restores the wallet.
    try {
      await suspendWalletSession(user?.pubkey);
    } catch {
      // Best-effort cleanup
    }
    disconnect();
    clearGamestrCache();
    setGameSession(null);
    setScreen("login");
  };

  // Leaving an anonymous account deletes its only key, and disconnecting
  // removes a key this browser was holding, so ask first.
  const handleDisconnectClick = () => {
    if (isAnonymous) setAnonymousDialog("leave");
    else if (authMethod === "private-key") setConfirmDisconnect(true);
    else void handleDisconnect();
  };

  return (
    <div className={`app ${screen === "game" ? "game-mode" : ""}`}>
      {dictionaryError && (
        <div className="dictionary-warning">{dictionaryError}</div>
      )}

      {screen === "login" && (
        <LoginScreen
          onConnected={handleConnected}
          user={user}
          isConnecting={isConnecting}
          error={error}
          connect={connect}
          connectWithPrivateKey={connectWithPrivateKey}
          connectWithBunker={connectWithBunker}
          generateKeypair={generateKeypair}
          startNostrConnect={startNostrConnect}
          waitForNostrConnect={waitForNostrConnect}
          cancelNostrConnect={cancelNostrConnect}
          nip46Progress={nip46Progress}
          onOpenAbout={handleOpenAbout}
        />
      )}

      {screen === "lobby" && (
        <>
          <NavBar
            key={isAnonymous ? "anonymous" : "account"}
            user={user}
            onDisconnect={handleDisconnectClick}
            anonymousName={anonymousAccount?.name}
            onKeepAccount={handleKeepAccount}
            onBackUpKey={handleBackUpKey}
            onOpenSupportZap={isAnonymous ? undefined : handleOpenCreatorZap}
            walletConnected={walletReady}
            walletBalance={walletState.balance}
            walletUsdbBalance={walletState.usdbBalanceFormatted}
            walletStableBalanceActive={walletState.stableBalanceActive}
            walletLoading={walletChecking}
            walletUnreachable={walletState.unreachable}
            walletType={walletType}
            onOpenWalletSettings={isAnonymous ? undefined : handleOpenWalletSettings}
            onOpenProfileSettings={isAnonymous ? undefined : handleOpenProfileSettings}
            onOpenAbout={handleOpenAbout}
            onOpenPrizeTiles={isAnonymous ? undefined : handleOpenPrizeTiles}
            onOpenRules={handleOpenRules}
            connectionMethod={authMethod}
            relayCount={relayCount}
            temporaryRelayCount={temporaryRelayCount}
            onOpenRelayList={handleOpenRelayList}
            onOpenGame={handleOpenGame}
          />
          <Lobby
            onGameStart={handleGameStart}
            onStartPractice={isAnonymous ? undefined : handleStartPractice}
            onResumePractice={isAnonymous ? undefined : handleResumePractice}
            onToast={showToast}
            onZapSent={handleZapSent}
            onOpenWallet={isAnonymous ? undefined : handleOpenWalletSettings}
            onKeepAccount={isAnonymous ? handleKeepAccount : undefined}
            walletChecking={walletChecking}
            prefillGameId={prefillGameId}
            prefillError={prefillError}
            onOpenPrizeTiles={isAnonymous ? undefined : handleOpenPrizeTiles}
          />
        </>
      )}

      {/* Lobby only: in a game it would sit on the rack and controls. */}
      {screen === "lobby" && canAnnounce && (
        <ComposeFab onClick={() => setShowNoteComposer(true)} />
      )}

      {screen === "game" && gameSession && (
        <>
          <NavBar
            key={isAnonymous ? "anonymous" : "account"}
            user={user}
            onDisconnect={handleDisconnectClick}
            anonymousName={anonymousAccount?.name}
            onKeepAccount={handleKeepAccount}
            onBackUpKey={handleBackUpKey}
            onBackToLobby={handleBackToLobby}
            onOpenSupportZap={isAnonymous ? undefined : handleOpenCreatorZap}
            collapsible
            walletConnected={walletReady}
            walletBalance={walletState.balance}
            walletUsdbBalance={walletState.usdbBalanceFormatted}
            walletStableBalanceActive={walletState.stableBalanceActive}
            walletLoading={walletChecking}
            walletUnreachable={walletState.unreachable}
            walletType={walletType}
            onOpenWalletSettings={isAnonymous ? undefined : handleOpenWalletSettings}
            onOpenProfileSettings={isAnonymous ? undefined : handleOpenProfileSettings}
            onOpenAbout={handleOpenAbout}
            onOpenPrizeTiles={isAnonymous ? undefined : handleOpenPrizeTiles}
            onOpenRules={handleOpenRules}
            connectionMethod={authMethod}
            relayCount={relayCount}
            temporaryRelayCount={temporaryRelayCount}
            onOpenRelayList={handleOpenRelayList}
            onOpenGame={handleOpenGame}
          />
          <GameView
            key={gameSession.gameId}
            gameId={gameSession.gameId}
            opponentPubkey={gameSession.opponentPubkey}
            practiceDifficulty={
              gameSession.mode === "practice"
                ? gameSession.practiceDifficulty
                : undefined
            }
            onStartPractice={isAnonymous ? undefined : handleStartPractice}
            threadRequest={gameSession.threadRequest}
            onOpenPrizeTiles={isAnonymous ? undefined : handleOpenPrizeTiles}
            onToast={showToast}
            onOpenCreatorZap={isAnonymous ? undefined : handleOpenCreatorZap}
            onOpenWalletSettings={isAnonymous ? undefined : handleOpenWalletSettings}
            onOpenRelayList={handleOpenRelayList}
            onBackToLobby={handleBackToLobby}
            onZapSent={handleZapSent}
          />
        </>
      )}

      {toastPresence.mounted && shownToast && (
        <AppToast
          // A new toast replaces the old one and animates in again.
          key={shownToast.id}
          message={shownToast.message}
          tone={shownToast.tone || "success"}
          closing={toastPresence.state === "closing"}
        />
      )}

      <Suspense fallback={null}>
        {showWalletSettings && (
          <WalletSettings
            onClose={handleCloseWalletSettings}
            onToast={showToast}
          />
        )}

        {showProfileSettings && (
          <ProfileSettings
            onClose={handleCloseProfileSettings}
            onToast={showToast}
          />
        )}

        {showKeyBackup && user && (
          <KeyBackupModal
            pubkey={user.pubkey}
            signerName={getSignerDisplayLabel(authMethod)}
            onClose={() => setShowKeyBackup(false)}
          />
        )}

        {confirmDisconnect && user && !isAnonymous && (
          <DisconnectModal
            onClose={() => setConfirmDisconnect(false)}
            onBackUp={() => {
              setConfirmDisconnect(false);
              handleBackUpKey();
            }}
            onDisconnect={() => {
              setConfirmDisconnect(false);
              void handleDisconnect();
            }}
          />
        )}

        {showNoteComposer && canAnnounce && user && (
          <NoteComposer
            key={user.pubkey}
            pubkey={user.pubkey}
            onClose={() => setShowNoteComposer(false)}
          />
        )}

        {anonymousAccount && anonymousDialog === "keep" && (
          <KeepAccountModal
            account={anonymousAccount}
            onClose={() => setAnonymousDialog(null)}
            onKept={(name) => {
              setAnonymousDialog(null);
              // The menu bar remounts and reads this until relays answer.
              if (user) user.profile = { name, displayName: name };
              showToast("This account is yours now.");
            }}
          />
        )}

        {anonymousAccount && anonymousDialog === "leave" && (
          <LeaveAnonymousModal
            account={anonymousAccount}
            onClose={() => setAnonymousDialog(null)}
            onKeep={handleKeepAccount}
            onLeave={async () => {
              setAnonymousDialog(null);
              await handleDisconnect();
              clearAnonymousAccount();
            }}
          />
        )}
      </Suspense>

      <PrizeTilesModal open={showPrizeTiles} onClose={handleClosePrizeTiles} />
      <GameRulesModal open={showRules} onClose={handleCloseRules} />

      <AboutModal
        open={showAboutModal}
        tab={aboutTab}
        onTabChange={setAboutTab}
        walletConnected={
          walletReady || walletState.connected || bitcoinConnectConnected
        }
        onSendZap={handleZapCreator}
        onClose={handleCloseAbout}
      />

      <RelayListModal
        open={showRelayListModal}
        pubkey={user?.pubkey}
        relays={relayUrls}
        connectedRelays={connectedRelayUrls}
        gameId={
          gameSession?.mode === "practice" ? undefined : gameSession?.gameId
        }
        opponentPubkey={gameSession?.opponentPubkey}
        onRebroadcast={rebroadcastGame}
        onToast={showToast}
        onClose={handleCloseRelayList}
      />

      {showZapAnimation && (
        <ZapAnimation onComplete={handleZapAnimationComplete} />
      )}
    </div>
  );
}

export default App;
