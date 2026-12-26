/**
 * Dev-only playground for the motion cues. Open with ?demo=motion on the dev
 * server. Uses the real components with fake data; nothing touches relays.
 */
import { useCallback, useRef, useState } from "react";
import NavBar from "../components/NavBar";
import ScoreBoard from "../components/ScoreBoard";
import GameControls from "../components/GameControls";
import Modal from "../components/Modal";
import ZapNudgeModal from "../components/ZapNudgeModal";
import AppToast from "../components/motion/AppToast";
import { usePresence } from "../hooks/usePresence";
import NotificationBadge from "../components/motion/NotificationBadge";
import Shimmer from "../components/motion/Shimmer";
import ZapAnimation from "../components/ZapAnimation";
import { BellFilledIcon, BellIcon } from "../components/icons/NotificationIcons";

const ME = "a".repeat(64);
const OPPONENT = "b".repeat(64);

type Tone = "success" | "error" | "info";

export default function MotionDemo() {
  const [scores, setScores] = useState({ me: 42, them: 37 });
  const [myTurn, setMyTurn] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [balance, setBalance] = useState(21000);
  const [unread, setUnread] = useState(0);
  const [zapAnimation, setZapAnimation] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareHasThread, setShareHasThread] = useState(false);

  const [toast, setToast] = useState<{ id: number; message: string; tone: Tone } | null>(null);
  const [lastToast, setLastToast] = useState<typeof toast>(null);
  const toastId = useRef(0);
  const toastTimer = useRef<number | null>(null);
  const toastPresence = usePresence(Boolean(toast), 250);
  const shownToast = toast ?? lastToast;

  const showToast = useCallback((message: string, tone: Tone) => {
    toastId.current += 1;
    const next = { id: toastId.current, message, tone };
    setToast(next);
    setLastToast(next);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  const playMove = () => {
    if (!myTurn || playing) return;
    setPlaying(true);
    window.setTimeout(() => {
      const points = 8 + Math.floor(Math.random() * 30);
      setScores((s) => ({ ...s, me: s.me + points }));
      setPlaying(false);
      setMyTurn(false);
      showToast(`You scored ${points}!`, "success");
    }, 900);
  };

  const opponentMove = () => {
    const points = 8 + Math.floor(Math.random() * 30);
    setScores((s) => ({ ...s, them: s.them + points }));
    setMyTurn(true);
    showToast(`Opponent scored ${points}`, "info");
  };

  return (
    <div className="motion-demo">
      <NavBar
        user={null}
        onDisconnect={() => showToast("Disconnect (demo)", "info")}
        onBackToLobby={() => showToast("Back to lobby (demo)", "info")}
        onOpenAbout={() => setModalOpen(true)}
        onOpenWalletSettings={() => setModalOpen(true)}
        walletConnected
        walletBalance={balance}
        walletType="spark"
        connectionMethod="nip07"
        relayCount={5}
        collapsible
      />

      <div className="motion-demo-body">
        <h1>Motion cues demo</h1>
        <p className="motion-demo-hint">
          Real components with fake data. Use the menus in the corner pills
          (wallet, bell, avatar), then the buttons below.
        </p>

        <ScoreBoard
          player1={{ pubkey: ME, score: scores.me, isActive: myTurn }}
          player2={{ pubkey: OPPONENT, score: scores.them, isActive: !myTurn }}
          tilesRemaining={64}
          currentUserPubkey={ME}
          walletConnected
        />

        <GameControls
          canPlay={myTurn && !playing}
          canPass={myTurn}
          canExchange={myTurn}
          isLoading={playing}
          isMyTurn={myTurn}
          gameOver={false}
          onPlay={playMove}
          onPass={() => {
            setMyTurn(false);
            showToast("Turn passed", "info");
          }}
          onExchange={() => setModalOpen(true)}
          onClear={() => {}}
          onShuffle={() => {}}
        />

        <div className="motion-demo-buttons">
          <button onClick={playMove} disabled={!myTurn || playing}>
            1. Play my move (label swap, score pop, turn change)
          </button>
          <button onClick={opponentMove} disabled={myTurn}>
            2. Opponent moves (score pop, turn comes back)
          </button>
          <button onClick={() => showToast("Not a valid word: ZQX", "error")}>
            3. Invalid move (error toast + shake)
          </button>
          <button onClick={() => showToast("Link copied!", "success")}>
            4a. Success toast
          </button>
          <button onClick={() => showToast("Move synced", "info")}>
            4b. Info toast
          </button>
          <button onClick={() => setModalOpen(true)}>6. Open a modal</button>
        </div>

        <h2>More cues</h2>

        <section className="motion-demo-card">
          <h3>7. Notification badge</h3>
          <div className="motion-demo-row">
            <div className="notification-bell-wrap">
              <button className="notification-bell-btn" type="button" title="Notifications">
                {unread > 0 ? (
                  <BellFilledIcon className="notification-bell-icon active" />
                ) : (
                  <BellIcon className="notification-bell-icon" />
                )}
                <NotificationBadge count={unread} className="notification-badge-anchor" />
              </button>
            </div>
            <button onClick={() => setUnread((n) => n + 1)}>New zap (+1)</button>
            <button onClick={() => setUnread(0)} disabled={unread === 0}>
              Mark all read
            </button>
          </div>
        </section>

        <section className="motion-demo-card">
          <h3>Zap animation</h3>
          <p>
            Plays the post-zap lightning with a toast at the same time, like a
            real zap. Should show exactly two bolts.
          </p>
          <div className="motion-demo-row">
            <button
              type="button"
              onClick={() => {
                setZapAnimation(true);
                showToast("Sent 21 sats!", "success");
              }}
            >
              Play zap animation
            </button>
          </div>
        </section>

        <section className="motion-demo-card">
          <h3>8. Wallet balance</h3>
          <div className="motion-demo-row">
            <button onClick={() => setBalance((b) => b + 210)}>Receive 210 sats</button>
            <button onClick={() => setBalance((b) => Math.max(0, b - 1000))}>
              Spend 1,000 sats
            </button>
            <span className="motion-demo-hint">Watch the balance in the menu bar.</span>
          </div>
        </section>

        <section className="motion-demo-card">
          <h3>9. Post-move share</h3>
          <div className="motion-demo-row">
            <button
              onClick={() => {
                setShareHasThread(false);
                setShareOpen(true);
              }}
            >
              First move (starts thread)
            </button>
            <button
              onClick={() => {
                setShareHasThread(true);
                setShareOpen(true);
              }}
            >
              Later move (replies in thread)
            </button>
          </div>
        </section>

        <section className="motion-demo-card">
          <h3>10. Loading shimmer</h3>
          <p>
            <Shimmer text="Loading game..." />
          </p>
          <p>
            <Shimmer text="Loading conversations..." />
          </p>
        </section>
      </div>

      <Modal
        open={modalOpen}
        title="Demo modal"
        onClose={() => setModalOpen(false)}
        footer={
          <div className="wwz-modal-actions">
            <button className="wwz-modal-btn" type="button" onClick={() => setModalOpen(false)}>
              Close
            </button>
          </div>
        }
      >
        <p>Scales in with the backdrop fading behind it. Close with the button, ×, Escape, or a click outside.</p>
      </Modal>

      {shareOpen && (
        <ZapNudgeModal
          open={shareOpen}
          word="TOXIN"
          points={41}
          opponentLabel="nodesy"
          walletConnected
          zapsDisabled={false}
          shareText={`I'm challenging @nodesy to play #WordsWithZaps.\n\nI just played TOXIN for 41 points.\n\nJoin or start a new game here:\n\nhttps://www.wordswithzaps.top/?gameId=6bf81bf9-219d-4e13-a900-dafc75dae915&p=${ME}`}
          gameLink={`https://www.wordswithzaps.top/?gameId=6bf81bf9-219d-4e13-a900-dafc75dae915&p=${ME}`}
          authorName="Me"
          moveImageStatus="none"
          gameThread={
            shareHasThread
              ? ({ rootId: "x".repeat(64), postCount: 3 } as unknown as import("../nostr/share").GameThreadState)
              : null
          }
          onConfirm={({ shareMode, zapAmount }) => {
            setShareOpen(false);
            showToast(`Demo: share=${shareMode}, zap=${zapAmount}`, "info");
          }}
          onClose={() => setShareOpen(false)}
        />
      )}

      {toastPresence.mounted && shownToast && (
        <AppToast
          key={shownToast.id}
          message={shownToast.message}
          tone={shownToast.tone}
          closing={toastPresence.state === "closing"}
        />
      )}

      {zapAnimation && (
        // Inline callback on purpose: parent re-renders must not add bolts.
        <ZapAnimation onComplete={() => setZapAnimation(false)} />
      )}

      <style>{`
        .motion-demo-body {
          max-width: 800px;
          margin: 0 auto;
          padding: 96px 16px 40px;
          display: flex;
          flex-direction: column;
          gap: 20px;
        }
        .motion-demo-body h1 { font-size: 22px; }
        .motion-demo-hint { color: var(--text-muted); font-size: 14px; }
        .motion-demo-buttons { display: flex; flex-direction: column; gap: 8px; }
        .motion-demo-buttons button {
          text-align: left;
          padding: 10px 14px;
          border-radius: 8px;
          border: 1px solid rgba(255,255,255,0.1);
          background: var(--panel);
          color: var(--text);
          cursor: pointer;
          font-size: 14px;
        }
        .motion-demo-buttons button:disabled,
        .motion-demo-row button:disabled { opacity: 0.4; cursor: default; }
        .motion-demo-body h2 { font-size: 18px; margin-top: 12px; }
        .motion-demo-card {
          background: var(--panel);
          border: 1px solid rgba(255,255,255,0.08);
          border-radius: 12px;
          padding: 14px 16px;
          display: flex;
          flex-direction: column;
          gap: 10px;
          color: var(--text-muted);
        }
        .motion-demo-card h3 { font-size: 14px; color: var(--text); }
        .motion-demo-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
        .motion-demo-row > button {
          padding: 8px 12px;
          border-radius: 8px;
          border: 1px solid rgba(255,255,255,0.1);
          background: var(--panel-elevated);
          color: var(--text);
          cursor: pointer;
          text-align: left;
        }
      `}</style>
    </div>
  );
}
