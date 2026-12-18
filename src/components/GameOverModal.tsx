import { useEffect, useMemo, useRef, useState } from "react";
import { TbCpu } from "react-icons/tb";
import {
  getZapNudgeDefaultAmount,
  setZapNudgeDefaultAmount,
  getShareToNostrDefault,
} from "../settings/appSettings";
import type { GameStatus } from "../types/game";
import type { PracticeDifficulty } from "../prizes/ledger";
import { formatDifficulty } from "../practice/practiceStore";
import type { GameEndStats } from "../utils/gameStats";
import { MEDIA_SLOT, withMediaLine, type MediaAttachment } from "../nostr/moveCardPost";
import Modal from "./Modal";
import { NotePreview } from "./ShareControls";
import type { ImageStatus } from "../utils/canvasReadback";
import UserAvatar from "./UserAvatar";
import PrizeReveal, { usePrizeReveal } from "./PrizeReveal";
import "./GameOverModal.css";
import "./ZapNudgeModal.css";

interface GameOverModalProps {
  open: boolean;
  opponentLabel: string;
  walletConnected: boolean;
  winner: string | undefined;
  myPubkey: string;
  gameStatus: GameStatus;
  scores: { my: number; opponent: number };
  gameStats: GameEndStats | null;
  /** Practice games hide zaps, Nostr sharing, and Gamestr opt-in. */
  isPractice?: boolean;
  practiceDifficulty?: PracticeDifficulty;
  onPlayAgain?: (difficulty: PracticeDifficulty) => void;
  sharePreview?: string;
  myPicture?: string | null;
  opponentPicture?: string | null;
  onClose: () => void;
  onSendZap: (amount: number) => Promise<void>;
  onShareResult: (
    gamestrEventId?: string,
    media?: MediaAttachment | null,
    target?: ResultPostTarget,
  ) => Promise<void>;
  /** For the post preview. */
  authorName: string;
  mentionNames?: Record<string, string>;
  /** The link at the end of the post, shown under the snapshot. */
  previewLink?: string;
  /** The winner's or tie card, drawn when the modal opens. */
  resultImage?: { src: string; alt: string } | null;
  resultImageStatus?: ImageStatus;
  onUploadResultImage?: () => Promise<MediaAttachment>;
  onOpenCreatorZap: () => void;
  onOpenWalletSettings?: () => void;
  leaderboardEnabled: boolean;
  onToggleLeaderboard: (enabled: boolean) => void;
  onPublishLeaderboard?: () => Promise<string | null>;
  /** Zaps between the players; the panel is hidden until there's at least one. */
  zapExchange?: GameZapExchange | null;
  /** Opens the prize tiles page from the reveal. */
  onOpenPrizeTiles?: () => void;
}

const PRESET_AMOUNTS = [50, 100, 500, 1000];

/** Where the result goes: a reply in the game thread, or a new top-level note. */
export type ResultPostTarget = "thread" | "new";

const POST_TARGETS: { id: ResultPostTarget; label: string }[] = [
  { id: "thread", label: "Game thread" },
  { id: "new", label: "New post" },
];

/** Zaps the two players sent each other during the game. */
export interface GameZapExchange {
  sats: number;
  count: number;
  mine: { sats: number; count: number };
  theirs: { sats: number; count: number };
}

const zapsLabel = (n: number) => `${n.toLocaleString()} ${n === 1 ? "zap" : "zaps"}`;

function ZapSide({ who, side }: { who: string; side: { sats: number; count: number } }) {
  return (
    <span className="gameover-zaps-side-text">
      <b>{side.count > 0 ? `${side.sats.toLocaleString()} sats` : "No zaps"}</b>
      <small>
        <span className="gameover-zaps-who">{who}</span>
        {side.count > 0 && <span className="gameover-zaps-count">· {zapsLabel(side.count)}</span>}
      </small>
    </span>
  );
}

/** The "Zaps this game" panel: total, who sent what, and a split bar. */
export function GameZapsPanel({
  zaps,
  opponentLabel,
  myPicture,
  opponentPicture,
}: {
  zaps: GameZapExchange;
  opponentLabel: string;
  myPicture?: string | null;
  opponentPicture?: string | null;
}) {
  const minePct = zaps.sats > 0 ? (zaps.mine.sats / zaps.sats) * 100 : 50;
  return (
    <section
      className="gameover-zaps"
      role="group"
      aria-label={`Zaps this game: ${zaps.sats.toLocaleString()} sats in ${zapsLabel(zaps.count)}. You sent ${zaps.mine.sats.toLocaleString()} sats, ${opponentLabel} sent ${zaps.theirs.sats.toLocaleString()} sats.`}
    >
      <span className="gameover-zaps-title">
        <img src="/assets/bolt-yellow.svg" alt="" aria-hidden="true" className="gameover-zaps-bolt" />
        Zaps this game
      </span>
      <div className="gameover-zaps-total">
        <strong>{zaps.sats.toLocaleString()} sats</strong>
        <span>in {zapsLabel(zaps.count)}</span>
      </div>
      <div className="gameover-zaps-bar" aria-hidden="true">
        {zaps.mine.sats > 0 && <i className="mine" style={{ width: `${minePct}%` }} />}
        {zaps.theirs.sats > 0 && <i className="theirs" style={{ width: `${100 - minePct}%` }} />}
      </div>
      <div className="gameover-zaps-split">
        <span className="gameover-zaps-side">
          <UserAvatar src={myPicture} className="gameover-zaps-avatar mine" />
          <ZapSide who="You" side={zaps.mine} />
        </span>
        <span className="gameover-zaps-side theirs">
          <ZapSide who={opponentLabel} side={zaps.theirs} />
          <UserAvatar src={opponentPicture} alt={opponentLabel} className="gameover-zaps-avatar theirs" />
        </span>
      </div>
    </section>
  );
}

export function GameOverModal({
  open,
  opponentLabel,
  walletConnected,
  winner,
  myPubkey,
  gameStatus,
  scores,
  gameStats,
  isPractice = false,
  practiceDifficulty,
  onPlayAgain,
  sharePreview,
  myPicture,
  opponentPicture,
  onClose,
  onSendZap,
  onShareResult,
  authorName,
  mentionNames,
  previewLink,
  resultImage,
  resultImageStatus = "none",
  onUploadResultImage,
  onOpenCreatorZap,
  onOpenWalletSettings,
  leaderboardEnabled,
  onToggleLeaderboard,
  onPublishLeaderboard,
  zapExchange,
  onOpenPrizeTiles,
}: GameOverModalProps) {
  const iWon = winner === myPubkey;
  const iLost = !!winner && winner !== myPubkey;
  const isTie = gameStatus === "completed" && !winner;
  const isAbandoned = gameStatus === "abandoned";
  const canShare = !isPractice && (iWon || isTie);
  const newPrizeIds = usePrizeReveal(open);

  // Zap state
  const [selectedAmount, setSelectedAmount] = useState<number | "custom" | 0>(
    () => {
      const saved = getZapNudgeDefaultAmount();
      return saved > 0 && !PRESET_AMOUNTS.includes(saved) ? "custom" : saved;
    },
  );
  const [customAmount, setCustomAmount] = useState(() => {
    const saved = getZapNudgeDefaultAmount();
    return saved > 0 && !PRESET_AMOUNTS.includes(saved) ? String(saved) : "";
  });
  const [isSending, setIsSending] = useState(false);
  const customInputRef = useRef<HTMLInputElement>(null);

  // Share state
  const [willShare, setWillShare] = useState(
    () => canShare && getShareToNostrDefault(),
  );
  const [includeImage, setIncludeImage] = useState(true);
  const [postTarget, setPostTarget] = useState<ResultPostTarget>("thread");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const saved = getZapNudgeDefaultAmount();
    setSelectedAmount(
      saved > 0 && !PRESET_AMOUNTS.includes(saved) ? "custom" : saved,
    );
    setCustomAmount(
      saved > 0 && !PRESET_AMOUNTS.includes(saved) ? String(saved) : "",
    );
    setIsSending(false);
    setWillShare(canShare && getShareToNostrDefault());
    setIncludeImage(true);
    setPostTarget("thread");
    setError(null);
  }, [open, canShare]);

  const customAmountValue = useMemo(() => {
    const parsed = parseInt(customAmount, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [customAmount]);

  const selectPresetAmount = (amount: number) => {
    setSelectedAmount(amount);
    setZapNudgeDefaultAmount(amount);
  };

  const resolvedAmount = useMemo(() => {
    if (selectedAmount === "custom") return customAmountValue;
    return selectedAmount;
  }, [customAmountValue, selectedAmount]);

  const customAmountInvalid =
    selectedAmount === "custom" && customAmountValue <= 0;

  const imageReady = resultImageStatus === "ready" && Boolean(resultImage);
  const withImage =
    canShare && willShare && imageReady && includeImage && Boolean(onUploadResultImage);

  const handleSend = async () => {
    if (isSending) return;

    if (!isAbandoned && walletConnected) {
      if (selectedAmount !== "custom" || customAmountValue > 0) {
        setZapNudgeDefaultAmount(customAmountInvalid ? 0 : resolvedAmount);
      }
    }

    const shouldZap = walletConnected && resolvedAmount > 0;
    const shouldShare = canShare && willShare;
    const shouldPublishLeaderboard =
      leaderboardEnabled && onPublishLeaderboard;

    // Upload the snapshot before anything goes out. If it fails, nothing is
    // posted and the player can retry or post without it.
    let media: MediaAttachment | null = null;
    if (shouldShare && withImage && onUploadResultImage) {
      setIsSending(true);
      setError(null);
      try {
        media = await onUploadResultImage();
      } catch (err) {
        const reason = err instanceof Error ? err.message : "unknown error";
        setError(
          `The snapshot didn't upload (${reason}). Nothing was posted.`,
        );
        setIsSending(false);
        return;
      }
    }

    // Close modal immediately — zap, share, and leaderboard run in the background
    onClose();

    // Fire sequentially: leaderboard first (to get event ID for share), then share, then zap
    (async () => {
      let gamestrEventId: string | null = null;
      if (shouldPublishLeaderboard) {
        try {
          gamestrEventId = await onPublishLeaderboard();
        } catch {
          // toast handled inside onPublishLeaderboard
        }
      }
      if (shouldShare) {
        try {
          await onShareResult(gamestrEventId ?? undefined, media, postTarget);
        } catch {
          // toast handled inside onShareResult
        }
      }
      if (shouldZap) {
        try {
          await onSendZap(resolvedAmount);
        } catch {
          // toast handled inside onSendZap
        }
      }
    })();
  };

  // Determine button label
  const hasZap = !isPractice && !isAbandoned && walletConnected && resolvedAmount > 0;
  const hasShare = canShare && willShare;
  const showLeaderboard =
    !isPractice &&
    (gameStatus === "completed" || (gameStatus === "abandoned" && !!winner)) &&
    !!onPublishLeaderboard;
  const hasLeaderboard = leaderboardEnabled && showLeaderboard;
  const hasAction = hasZap || hasShare || hasLeaderboard;
  let buttonLabel = "Done";
  if (hasZap && hasShare) buttonLabel = "Share & Zap";
  else if (hasZap) buttonLabel = "Send GG zap";
  else if (hasShare) buttonLabel = "Share";
  else if (hasLeaderboard) buttonLabel = "Publish";

  const nextPracticeDifficulty: PracticeDifficulty | null =
    isPractice && iWon && !isAbandoned
      ? practiceDifficulty === "easy"
        ? "medium"
        : practiceDifficulty === "medium"
          ? "hard"
          : null
      : null;

  // Title
  let title = "Game Over";
  if (iWon) title = "Victory!";
  else if (isTie) title = "It's a Tie!";
  else if (isAbandoned) title = isPractice ? "Practice Forfeited" : "Game Abandoned";

  const showStats =
    (iWon || isTie || (isPractice && !isAbandoned)) &&
    Boolean(gameStats && gameStats.highestWord);

  const practiceFlavorText = (() => {
    if (iWon && !isAbandoned) {
      if (practiceDifficulty === "easy" && newPrizeIds.includes("shuffler")) {
        return "You beat the computer on Easy and unlocked Medium!";
      }
      if (practiceDifficulty === "medium" && newPrizeIds.includes("word-nerd")) {
        return "You beat the computer on Medium and unlocked Hard!";
      }
      if (practiceDifficulty) {
        return `You beat the computer on ${formatDifficulty(practiceDifficulty)}!`;
      }
      return "You beat the computer!";
    }
    if (isTie) return "Dead even against the computer. Ready for a rematch?";
    if (isAbandoned) return "You forfeited this practice game.";
    return "The computer won this round. Ready for a rematch?";
  })();

  const footerContent =
    isPractice && onPlayAgain && practiceDifficulty ? (
      <div className="gameover-footer gameover-footer-practice">
        <button
          className="gameover-action-btn"
          type="button"
          onClick={() => {
            onClose();
            onPlayAgain(nextPracticeDifficulty ?? practiceDifficulty);
          }}
        >
          {nextPracticeDifficulty
            ? `Play ${formatDifficulty(nextPracticeDifficulty)}`
            : "Play Again"}
        </button>
        <button
          className="gameover-secondary-btn"
          type="button"
          onClick={onClose}
        >
          Done
        </button>
      </div>
    ) : (
      <div className="gameover-footer">
        {error && (
          <div className="zap-error" role="alert">
            <span>{error}</span>
            {withImage && (
              <button
                type="button"
                className="zap-error-action"
                disabled={isSending}
                onClick={() => {
                  setIncludeImage(false);
                  setError(null);
                }}
              >
                Post without snapshot
              </button>
            )}
          </div>
        )}
        <button
          className="gameover-action-btn"
          type="button"
          onClick={hasAction ? () => void handleSend() : onClose}
          disabled={isSending || (hasZap && customAmountInvalid)}
        >
          {isSending ? (withImage ? "Uploading snapshot…" : "Sending…") : buttonLabel}
        </button>
      </div>
    );

  return (
    <Modal open={open} title={title} onClose={onClose} footer={footerContent}>
      <div className="gameover-body">
        <img
          src={iWon ? "/assets/victory.svg" : "/assets/game_over.svg"}
          alt={iWon ? "Victory" : "Game over"}
          className={`gameover-graphic ${iWon ? "victory" : ""}`}
        />

        {/* Score display */}
        {(gameStatus === "completed" || (gameStatus === "abandoned" && winner)) && (
          <div className="gameover-scores">
            <div className={`gameover-score ${iWon || isTie ? "winner" : ""}`}>
              <span className="gameover-score-name">You</span>
              <div className="gameover-score-row">
                <UserAvatar src={myPicture} className="gameover-avatar" />
                <span className="gameover-score-value">{scores.my}</span>
              </div>
            </div>
            <div className="gameover-score-divider" />
            <div className={`gameover-score ${iLost ? "winner" : ""}`}>
              <span className="gameover-score-name">{opponentLabel}</span>
              <div className="gameover-score-row">
                <span className="gameover-score-value">{scores.opponent}</span>
                {isPractice ? (
                  <span
                    className="gameover-avatar gameover-cpu-avatar"
                    aria-hidden="true"
                  >
                    <TbCpu />
                  </span>
                ) : (
                  <UserAvatar src={opponentPicture} className="gameover-avatar" />
                )}
              </div>
            </div>
          </div>
        )}

        {/* Stats */}
        {showStats && gameStats && gameStats.highestWord && (
          <div className="gameover-stats">
            <div className="gameover-stat">
              <span className="gameover-stat-label">Best word</span>
              <span className="gameover-stat-value">
                {gameStats.highestWord.toUpperCase()} (
                {gameStats.highestWordScore} pts)
              </span>
            </div>
            <div className="gameover-stat">
              <span className="gameover-stat-label">Words played</span>
              <span className="gameover-stat-value">
                {gameStats.totalWordsPlayed}
              </span>
            </div>
          </div>
        )}

        <PrizeReveal
          ids={newPrizeIds}
          onOpenAll={onOpenPrizeTiles}
          allowShare={!isPractice}
        />

        {!isPractice && zapExchange && zapExchange.count > 0 && (
          <GameZapsPanel
            zaps={zapExchange}
            opponentLabel={opponentLabel}
            myPicture={myPicture}
            opponentPicture={opponentPicture}
          />
        )}

        {/* Flavor text */}
        <p className="gameover-text">
          {isPractice
            ? practiceFlavorText
            : iWon && !isAbandoned && walletConnected
              ? `Share your victory or send a GG zap to ${opponentLabel}!`
              : iWon
                ? "Share your victory on Nostr!"
                : iLost && !isAbandoned && walletConnected
                  ? `Want to send a GG zap to ${opponentLabel}?`
                  : isTie && walletConnected
                    ? `Share the result or send a GG zap to ${opponentLabel}!`
                    : isTie
                      ? "Share the result on Nostr!"
                      : isAbandoned
                        ? "This game was abandoned."
                        : "Thanks for playing!"}
        </p>
      </div>

      {/* Share option (winner and tie only) */}
      {canShare && sharePreview && (
        <div className="gameover-share">
          <div className="gameover-share-row">
            <label className="gameover-share-check">
              <input
                type="checkbox"
                checked={!!willShare}
                onChange={(e) => setWillShare(e.target.checked)}
              />
              Share result to Nostr
            </label>
            {willShare && (
              <div className="gameover-post-target" role="radiogroup" aria-label="Where to post">
                {POST_TARGETS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="radio"
                    aria-checked={postTarget === t.id}
                    className={postTarget === t.id ? "active" : ""}
                    onClick={() => setPostTarget(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {willShare && (
            <p className="gameover-post-target-hint">
              {postTarget === "thread"
                ? "Replies in this game's thread, with the turns."
                : "A new note your followers see in their feed. It still links to this game."}
            </p>
          )}
          {willShare && (
            <div className="gameover-share-preview-note">
              <NotePreview
                text={
                  withImage
                    ? withMediaLine(sharePreview, MEDIA_SLOT, previewLink)
                    : sharePreview
                }
                authorName={authorName}
                authorPicture={myPicture}
                mentionNames={mentionNames}
                image={withImage ? resultImage : null}
                gameLink={previewLink}
              />
              {resultImageStatus === "drawing" && (
                <p className="zap-image-note">Taking the snapshot…</p>
              )}
              {resultImageStatus === "failed" && (
                <p className="zap-image-note">
                  The snapshot couldn&apos;t be drawn, so this post is text only.
                </p>
              )}
              {resultImageStatus === "blocked" && (
                <p className="zap-image-note">
                  Your browser&apos;s fingerprinting protection blocks the snapshot, so this
                  post is text only.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Leaderboard opt-in (completed or abandoned wins, not yet published) */}
      {showLeaderboard && (
        <div className="gameover-share">
          <label className="gameover-share-check">
            <input
              type="checkbox"
              checked={leaderboardEnabled}
              onChange={(e) => onToggleLeaderboard(e.target.checked)}
            />
            Publish stats to gamestr leaderboard
          </label>
        </div>
      )}

      {/* GG zap (not for abandoned or practice) */}
      {!isPractice && !isAbandoned && walletConnected ? (
        <div className="gameover-zap">
          <div className="gameover-section-title">GG zap amount</div>
          <div className="zap-amounts">
            <button
              className={`zap-amount-btn ${selectedAmount === 0 ? "active" : ""}`}
              onClick={() => selectPresetAmount(0)}
              type="button"
            >
              No zap
            </button>
            {PRESET_AMOUNTS.map((amount) => (
              <button
                key={amount}
                className={`zap-amount-btn ${selectedAmount === amount ? "active" : ""}`}
                onClick={() => selectPresetAmount(amount)}
                type="button"
              >
                <img
                  src="/assets/bolt-yellow.svg"
                  alt=""
                  className="gameover-bolt"
                />
                {amount}
              </button>
            ))}
            {selectedAmount === "custom" ? (
              <input
                ref={customInputRef}
                className={`zap-amount-btn zap-amount-custom-input active${customAmountInvalid ? " invalid" : ""}`}
                type="number"
                inputMode="numeric"
                min={1}
                placeholder="sats"
                aria-label="Custom zap amount in sats"
                value={customAmount}
                onChange={(event) =>
                  setCustomAmount(
                    event.target.value.replace(/[^\d]/g, "").slice(0, 6),
                  )
                }
                onBlur={() => {
                  if (customAmountValue > 0) {
                    setZapNudgeDefaultAmount(customAmountValue);
                  }
                }}
              />
            ) : (
              <button
                className="zap-amount-btn"
                onClick={() => {
                  setSelectedAmount("custom");
                  requestAnimationFrame(() => customInputRef.current?.focus());
                }}
                type="button"
              >
                Custom
              </button>
            )}
          </div>
          {selectedAmount === "custom" && customAmountInvalid && (
            <p className="zap-custom-error-line">Enter a zap amount.</p>
          )}
        </div>
      ) : !isPractice && !isAbandoned && onOpenWalletSettings ? (
        <div className="gameover-wallet-cta">
          <button
            className="gameover-wallet-btn"
            type="button"
            onClick={onOpenWalletSettings}
          >
            Connect wallet to send GG zaps
          </button>
        </div>
      ) : null}

      {!isPractice && (
        <div className="gameover-creator">
          <button
            className="gameover-creator-btn"
            type="button"
            onClick={onOpenCreatorZap}
          >
            If you enjoyed this game, you can also zap to support it.
          </button>
        </div>
      )}
    </Modal>
  );
}

export default GameOverModal;
