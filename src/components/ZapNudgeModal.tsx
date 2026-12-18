import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  setShareToNostrDefault,
  setShareMethodDefault,
  getSaveShareSettingDefault,
  setSaveShareSettingDefault,
  getZapNudgeDefaultAmount,
  setZapNudgeDefaultAmount,
} from "../settings/appSettings";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import { presenceClass, usePresence } from "../hooks/usePresence";
import {
  getFreshOpponentZapTarget,
  type GameThreadState,
  type ShareMode,
} from "../nostr/share";
import { MEDIA_SLOT, withMediaLine } from "../nostr/moveCardPost";
import {
  buildThreadReplyZapComment,
  formatTurnZapComment,
} from "../utils/turnShareText";
import {
  getNoteActions,
  subscribeToNoteActions,
} from "../stores/noteActionsStore";
import { EmojiButton, EmojiPanel } from "./EmojiPicker";
import { NotePreview, ShareToggle, savedTurnShareMode } from "./ShareControls";
import type { ImageStatus } from "../utils/canvasReadback";
import "./ZapNudgeModal.css";

interface ZapNudgeModalProps {
  open: boolean;
  word: string;
  points: number;
  moveKind?: "move" | "skip";
  myScore: number;
  opponentScore: number;
  opponentLabel: string;
  opponentPubkey?: string;
  myPubkey?: string;
  walletConnected: boolean;
  zapsDisabled: boolean;
  /** Exact text of the game thread post, as it will be signed. */
  shareText: string;
  /** Default editable memo sent with the zap (top-level app URL is appended automatically). */
  defaultZapMemo?: string;
  gameLink: string;
  authorName: string;
  authorPicture?: string | null;
  /** Display names by hex pubkey, for mentions in the post. */
  mentionNames?: Record<string, string>;
  /** The move image, drawn on this device and not uploaded until confirm. */
  moveImage?: { src: string; alt: string } | null;
  moveImageStatus: ImageStatus;
  gameThread?: GameThreadState | null;
  loadingThread?: boolean;
  /** Rejects with a message to show (e.g. the image upload failed). */
  onConfirm: (options: {
    zapAmount: number;
    shareMode: ShareMode;
    includeImage: boolean;
    replyTo?: string;
    /** Comment sent with the zap. */
    zapComment?: string;
  }) => void | Promise<void>;
  onClose: () => void;
  /** Triggered after the modal's exit animation finishes and it unmounts. */
  onExited?: () => void;
  onOpenWalletSettings?: () => void;
}

const PRESET_AMOUNTS = [21, 50, 100, 500];
export function ZapNudgeModal({
  open,
  word,
  points,
  moveKind,
  myScore,
  opponentScore,
  opponentLabel,
  opponentPubkey,
  myPubkey,
  walletConnected,
  zapsDisabled,
  shareText,
  defaultZapMemo,
  gameLink,
  authorName,
  authorPicture,
  mentionNames,
  moveImage,
  moveImageStatus,
  gameThread,
  loadingThread,
  onConfirm,
  onClose,
  onExited,
  onOpenWalletSettings,
}: ZapNudgeModalProps) {
  useBodyScrollLock(open);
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
  const [shareMode, setShareMode] = useState<ShareMode>(savedTurnShareMode);
  const [saveShareSetting, setSaveShareSetting] = useState(() =>
    getSaveShareSettingDefault(),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [includeImage, setIncludeImage] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // null until edited, so the default memo tracks the current move.
  const [zapMemoDraft, setZapMemoDraft] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const isMountedRef = useRef(true);
  const customInputRef = useRef<HTMLInputElement>(null);
  const zapMemoRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setIsSubmitting(false);
      setIncludeImage(true);
      setError(null);
      setZapMemoDraft(null);
      setEmojiOpen(false);
      const saved = getZapNudgeDefaultAmount();
      setSelectedAmount(
        saved > 0 && !PRESET_AMOUNTS.includes(saved) ? "custom" : saved,
      );
      setCustomAmount(
        saved > 0 && !PRESET_AMOUNTS.includes(saved) ? String(saved) : "",
      );
      setSaveShareSetting(getSaveShareSettingDefault());
      setShareMode(savedTurnShareMode());
    }
  }, [open]);

  const fallbackZapMemo = word
    ? `Played ${word} for ${points} point${points === 1 ? "" : "s"} in #WordsWithZaps — your turn!`
    : "It's your turn in #WordsWithZaps!";
  const zapMemo = zapMemoDraft ?? (defaultZapMemo || fallbackZapMemo);
  const zapComment = useMemo(
    () => formatTurnZapComment(zapMemo, gameLink),
    [zapMemo, gameLink],
  );

  const customAmountValue = useMemo(() => {
    const parsed = parseInt(customAmount, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [customAmount]);

  const selectPresetAmount = (amount: number) => {
    setSelectedAmount(amount);
    setZapNudgeDefaultAmount(amount);
  };

  const resolvedZapAmount = useMemo(() => {
    if (zapsDisabled || !walletConnected) return 0;
    if (selectedAmount === "custom") return customAmountValue;
    return selectedAmount;
  }, [customAmountValue, selectedAmount, walletConnected, zapsDisabled]);

  const noteActions = useSyncExternalStore(subscribeToNoteActions, () =>
    getNoteActions(myPubkey),
  );
  const customAmountInvalid =
    selectedAmount === "custom" && customAmountValue <= 0;
  const hasZap = resolvedZapAmount > 0;
  const hasShare = shareMode !== "none";
  const showZapMemoEditor =
    !hasShare && !zapsDisabled && walletConnected && selectedAmount !== 0;
  const zapTargetEventId = useMemo(
    () =>
      getFreshOpponentZapTarget({
        thread: gameThread,
        opponentPubkey,
        myPubkey,
        alreadyZappedEventIds: noteActions.zaps,
      }),
    [gameThread, opponentPubkey, myPubkey, noteActions.zaps],
  );
  const outgoingZapComment = useMemo(() => {
    if (hasShare && zapTargetEventId && zapMemoDraft === null) {
      return formatTurnZapComment(
        buildThreadReplyZapComment(moveKind ?? (word ? "move" : "skip")),
        gameLink,
      );
    }
    return zapComment;
  }, [hasShare, zapTargetEventId, zapMemoDraft, moveKind, word, zapComment, gameLink]);
  const zapPreviewMeta =
    resolvedZapAmount > 0
      ? `⚡ ${resolvedZapAmount.toLocaleString()} sat${resolvedZapAmount === 1 ? "" : "s"} · via Words With Zaps`
      : "zap · via Words With Zaps";
  const imageReady = moveImageStatus === "ready" && Boolean(moveImage);
  const withImage = hasShare && imageReady && includeImage;
  const waitingForImage = hasShare && moveImageStatus === "drawing";
  const previewText = withImage ? withMediaLine(shareText, MEDIA_SLOT, gameLink) : shareText;
  const confirmLabel = useMemo(() => {
    if (hasZap && hasShare) return "Share & Zap";
    if (hasZap && !hasShare) return "Zap";
    if (!hasZap && hasShare) return "Share";
    return "Done";
  }, [hasShare, hasZap]);

  useEffect(() => {
    if (!open || !saveShareSetting) return;
    if (shareMode === "none") {
      setShareToNostrDefault(false);
      return;
    }
    setShareToNostrDefault(true);
    setShareMethodDefault(shareMode);
  }, [open, shareMode, saveShareSetting]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const { mounted, state } = usePresence(open, 150);
  const wasMountedRef = useRef(false);
  const onExitedRef = useRef(onExited);
  onExitedRef.current = onExited;

  useEffect(() => {
    if (wasMountedRef.current && !mounted) {
      onExitedRef.current?.();
    }
    wasMountedRef.current = mounted;
  }, [mounted]);

  useEffect(() => {
    if (!open || isSubmitting) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, isSubmitting, onClose]);

  if (!mounted) return null;
  const motion = presenceClass(state);

  return (
    <div className={`zap-modal-overlay t-modal-backdrop ${motion}`}>
      <div
        className={`zap-modal t-modal ${motion}`}
        role="dialog"
        aria-modal="true"
        aria-label="Share & Zap"
      >
        <div className="zap-modal-header">
          <h2>Share & Zap</h2>
          <button
            className="zap-modal-close"
            onClick={onClose}
            aria-label="Close"
            disabled={isSubmitting}
          >
            &times;
          </button>
        </div>

        <div className="zap-modal-body">
          <div className="zap-summary">
            <div className="zap-summary-top">
              <div className="zap-summary-word">{word || "Your move"}</div>
              <div className="zap-summary-points">
                {points} point{points === 1 ? "" : "s"}
              </div>
            </div>
            <div className="zap-summary-scores">
              <div>
                <span className="zap-summary-label">You</span>
                <span className="zap-summary-value">{myScore}</span>
              </div>
              <div>
                <span className="zap-summary-label">{opponentLabel}</span>
                <span className="zap-summary-value">{opponentScore}</span>
              </div>
            </div>
          </div>

          <div className="zap-section">
            <h3>Nudge opponent with a zap?</h3>
            {zapsDisabled ? (
              <p className="zap-hint">Gameplay zaps are disabled.</p>
            ) : !walletConnected ? (
              <div className="zap-wallet-cta">
                <p className="zap-hint">Connect a wallet to send a zap.</p>
                {onOpenWalletSettings && (
                  <button
                    className="zap-btn tertiary"
                    type="button"
                    onClick={onOpenWalletSettings}
                    disabled={isSubmitting}
                  >
                    Open Wallet Settings
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="zap-amounts">
                  <button
                    className={`zap-amount-btn ${selectedAmount === 0 ? "active" : ""}`}
                    onClick={() => selectPresetAmount(0)}
                    type="button"
                    disabled={isSubmitting}
                  >
                    No zap
                  </button>
                  {PRESET_AMOUNTS.map((amount) => (
                    <button
                      key={amount}
                      className={`zap-amount-btn ${selectedAmount === amount ? "active" : ""}`}
                      onClick={() => selectPresetAmount(amount)}
                      type="button"
                      disabled={isSubmitting}
                    >
                      {amount}
                    </button>
                  ))}
                  {selectedAmount === "custom" ? (
                    <input
                      ref={customInputRef}
                      className={`zap-amount-btn zap-amount-custom-input active${customAmountInvalid ? " invalid" : ""}`}
                      // Text, not number: a number field changes its value on
                      // mouse wheel, trackpad swipe and arrow keys, which made
                      // it easy to zap a different amount by accident.
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="off"
                      placeholder="sats"
                      aria-label="Custom zap amount in sats"
                      value={customAmount}
                      disabled={isSubmitting}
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
                      disabled={isSubmitting}
                    >
                      Custom
                    </button>
                  )}
                </div>
                {selectedAmount === "custom" && customAmountInvalid && (
                  <p className="zap-custom-error-line">Enter a zap amount.</p>
                )}
              </>
            )}
          </div>

          <div className="zap-share-stack">
            <div className="zap-share-head">
              <h3>Share</h3>
              <label className="zap-save-setting">
                <input
                  type="checkbox"
                  checked={saveShareSetting}
                  disabled={isSubmitting}
                  onChange={() => {
                    setSaveShareSetting((prev) => {
                      const next = !prev;
                      setSaveShareSettingDefault(next);
                      if (next) {
                        if (shareMode === "none") {
                          setShareToNostrDefault(false);
                        } else {
                          setShareToNostrDefault(true);
                          setShareMethodDefault(shareMode);
                        }
                      }
                      return next;
                    });
                  }}
                />
                <span>Save share setting</span>
              </label>
            </div>
            <ShareToggle value={shareMode} onChange={setShareMode} disabled={isSubmitting} />
          </div>
          {showZapMemoEditor && (
            <>
              <div className="zap-memo-field">
                <div className="zap-memo-head">
                  <label className="zap-memo-label" htmlFor="turn-zap-memo">
                    Zap memo
                  </label>
                  <EmojiButton
                    open={emojiOpen}
                    onToggle={() => setEmojiOpen((o) => !o)}
                    disabled={isSubmitting}
                  />
                </div>
                <textarea
                  id="turn-zap-memo"
                  ref={zapMemoRef}
                  className="zap-memo-input"
                  rows={2}
                  maxLength={200}
                  value={zapMemo}
                  onChange={(e) => setZapMemoDraft(e.target.value)}
                  disabled={isSubmitting}
                />
                {emojiOpen && (
                  <EmojiPanel
                    onPick={(emoji) => {
                      const el = zapMemoRef.current;
                      const start = el?.selectionStart ?? zapMemo.length;
                      const end = el?.selectionEnd ?? start;
                      const next = zapMemo.slice(0, start) + emoji + zapMemo.slice(end);
                      setEmojiOpen(false);
                      if (next.length > 200) return;
                      setZapMemoDraft(next);
                      requestAnimationFrame(() => {
                        el?.focus();
                        el?.setSelectionRange(start + emoji.length, start + emoji.length);
                      });
                    }}
                    onClose={() => {
                      setEmojiOpen(false);
                      zapMemoRef.current?.focus();
                    }}
                  />
                )}
                <span className="zap-memo-hint">
                  The game link is added after your memo.
                </span>
              </div>
              <div className="zap-preview">
                <div className="zap-preview-title">Zap message preview</div>
                <div className="zap-thread-status">
                  {zapTargetEventId
                    ? `Zaps ${opponentLabel}'s last post in this game's thread`
                    : loadingThread
                      ? `Checking game thread for ${opponentLabel}'s last post...`
                      : `Sends as a profile zap to ${opponentLabel}`}
                </div>
                <NotePreview
                  text={zapComment}
                  authorName={authorName}
                  authorPicture={authorPicture}
                  mentionNames={mentionNames}
                  meta={zapPreviewMeta}
                />
              </div>
            </>
          )}
          {shareMode !== "none" && (
            <div className="zap-preview">
              <div className="zap-preview-title">
                {gameThread ? "Game thread reply preview" : "Game thread post preview"}
              </div>
              <div className="zap-thread-status">
                {gameThread
                  ? `Replying in this game's thread (${gameThread.postCount} ${gameThread.postCount === 1 ? "post" : "posts"} so far)`
                  : loadingThread
                    ? "Checking for existing game thread..."
                    : "Starts a new game thread — future turns will reply here"}
              </div>
              <NotePreview
                text={previewText}
                authorName={authorName}
                authorPicture={authorPicture}
                mentionNames={mentionNames}
                image={withImage ? moveImage : null}
                gameLink={gameLink}
              />
              {moveImageStatus === "drawing" && (
                <p className="zap-image-note">Taking the snapshot…</p>
              )}
              {moveImageStatus === "failed" && (
                <p className="zap-image-note">
                  The snapshot couldn&apos;t be drawn, so this post is text only.
                </p>
              )}
              {moveImageStatus === "blocked" && (
                <p className="zap-image-note">
                  Your browser&apos;s fingerprinting protection blocks the snapshot, so this
                  post is text only.
                </p>
              )}
            </div>
          )}
        </div>

        <div className="zap-modal-footer">
          {error && (
            <div className="zap-error" role="alert">
              <span>{error}</span>
              {withImage && (
                <button
                  type="button"
                  className="zap-error-action"
                  disabled={isSubmitting}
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

          <div className="zap-actions">
            <button
              className="zap-btn primary"
              disabled={isSubmitting || waitingForImage}
              onClick={() => {
                if (isSubmitting || waitingForImage) return;
                const zapAmountToSend = customAmountInvalid ? 0 : resolvedZapAmount;
                if (!zapsDisabled && walletConnected) {
                  if (selectedAmount !== "custom" || customAmountValue > 0) {
                    setZapNudgeDefaultAmount(zapAmountToSend);
                  }
                }
                setIsSubmitting(true);
                setError(null);
                Promise.resolve(
                  onConfirm({
                    zapAmount: zapAmountToSend,
                    shareMode,
                    includeImage: withImage,
                    zapComment: zapAmountToSend > 0 ? outgoingZapComment : undefined,
                  }),
                )
                  .catch((err) => {
                    if (isMountedRef.current) {
                      setError(err instanceof Error ? err.message : String(err));
                    }
                  })
                  .finally(() => {
                    if (isMountedRef.current) {
                      setIsSubmitting(false);
                    }
                  });
              }}
            >
              {isSubmitting ? (withImage ? "Uploading snapshot…" : "Sending…") : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default ZapNudgeModal;
