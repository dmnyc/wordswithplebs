/**
 * What opens once a move is in: share it in the game's thread, zap the
 * opponent, both, or neither. Two switches and the post itself; everything
 * else appears only when it's needed.
 */
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  setShareToNostrDefault,
  setShareMethodDefault,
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
import AmountInput from "./AmountInput";
import { EmojiButton, EmojiPanel } from "./EmojiPicker";
import { NotePreview, savedTurnShareMode } from "./ShareControls";
import type { ImageStatus } from "../utils/canvasReadback";
import "./ZapNudgeModal.css";

interface ZapNudgeModalProps {
  open: boolean;
  word: string;
  points: number;
  moveKind?: "move" | "skip";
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
  /** Rejects with a message to show. */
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

const sats = (amount: number) => `${amount.toLocaleString()} sat${amount === 1 ? "" : "s"}`;

/** The saved zap as the form holds it. No zap leaves 21 ready for when it's switched on. */
function savedZap(): { on: boolean; amount: number | "custom"; custom: string } {
  const saved = getZapNudgeDefaultAmount();
  if (saved <= 0) return { on: false, amount: PRESET_AMOUNTS[0], custom: "" };
  return PRESET_AMOUNTS.includes(saved)
    ? { on: true, amount: saved, custom: "" }
    : { on: true, amount: "custom", custom: String(saved) };
}

function SwitchRow({
  label,
  checked,
  disabled,
  onChange,
  children,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  /** Shown under the switch while it's on. */
  children?: ReactNode;
}) {
  return (
    <div className="turn-option">
      <label className="turn-switch">
        <span>{label}</span>
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
      </label>
      {checked && children}
    </div>
  );
}

export function ZapNudgeModal({
  open,
  word,
  points,
  moveKind,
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
  onConfirm,
  onClose,
  onExited,
  onOpenWalletSettings,
}: ZapNudgeModalProps) {
  useBodyScrollLock(open);
  const [zapOn, setZapOn] = useState(() => savedZap().on);
  const [selectedAmount, setSelectedAmount] = useState(() => savedZap().amount);
  const [customAmount, setCustomAmount] = useState(() => savedZap().custom);
  const [shareMode, setShareMode] = useState<ShareMode>(savedTurnShareMode);
  // Anonymous players have no wallet and can't set one up.
  const canZap = !zapsDisabled && (walletConnected || Boolean(onOpenWalletSettings));
  const titleId = useId();
  const [isSubmitting, setIsSubmitting] = useState(false);
  // The main button glows until it's pressed.
  const [pressed, setPressed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // null until edited, so the default memo tracks the current move.
  const [zapMemoDraft, setZapMemoDraft] = useState<string | null>(null);
  const [editingMemo, setEditingMemo] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const isMountedRef = useRef(true);
  const customInputRef = useRef<HTMLInputElement>(null);
  const zapMemoRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setIsSubmitting(false);
      setPressed(false);
      setError(null);
      setZapMemoDraft(null);
      setEmojiOpen(false);
      setEditingMemo(false);
      const zap = savedZap();
      setZapOn(zap.on);
      setSelectedAmount(zap.amount);
      setCustomAmount(zap.custom);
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

  const resolvedZapAmount = useMemo(() => {
    if (!zapOn || zapsDisabled || !walletConnected) return 0;
    if (selectedAmount === "custom") return customAmountValue;
    return selectedAmount;
  }, [customAmountValue, selectedAmount, walletConnected, zapOn, zapsDisabled]);

  const noteActions = useSyncExternalStore(subscribeToNoteActions, () =>
    getNoteActions(myPubkey),
  );
  const customAmountInvalid =
    zapOn && canZap && walletConnected && selectedAmount === "custom" && customAmountValue <= 0;
  const hasZap = resolvedZapAmount > 0;
  const hasShare = shareMode !== "none";
  // With a post, the post says it all; a zap on its own carries the message.
  const showZapMessage = !hasShare && zapOn && canZap && walletConnected;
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
      ? `⚡ ${sats(resolvedZapAmount)} · via Words With Zaps`
      : "zap · via Words With Zaps";
  const imageReady = moveImageStatus === "ready" && Boolean(moveImage);
  const withImage = hasShare && imageReady;
  const waitingForImage = hasShare && moveImageStatus === "drawing";
  const previewText = withImage ? withMediaLine(shareText, MEDIA_SLOT, gameLink) : shareText;
  const hasAction = hasShare || (zapOn && canZap && walletConnected);
  const confirmLabel = hasZap
    ? `${hasShare ? "Share & zap" : "Zap"} ${sats(resolvedZapAmount)}`
    : hasShare
      ? "Share"
      : hasAction
        ? "Zap"
        : "Done";

  const confirm = () => {
    if (isSubmitting || waitingForImage || customAmountInvalid) return;
    // The next turn starts from what was used on this one.
    if (canZap && walletConnected) setZapNudgeDefaultAmount(resolvedZapAmount);
    setShareToNostrDefault(hasShare);
    if (shareMode !== "none") setShareMethodDefault(shareMode);
    setPressed(true);
    setIsSubmitting(true);
    setError(null);
    Promise.resolve(
      onConfirm({
        zapAmount: resolvedZapAmount,
        shareMode,
        includeImage: withImage,
        zapComment: hasZap ? outgoingZapComment : undefined,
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
  };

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
        aria-labelledby={titleId}
      >
        <div className="zap-modal-header turn-header">
          <div>
            <h2 id={titleId}>
              {word || "Your move"}
              {points > 0 && <span className="turn-points"> +{points}</span>}
            </h2>
            <p className="turn-next">Your move is in. {opponentLabel} is up next.</p>
          </div>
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
          <div className="turn-options">
            <SwitchRow
              label="Share in the game thread"
              checked={hasShare}
              disabled={isSubmitting}
              onChange={(on) => setShareMode(on ? "public-thread" : "none")}
            />
            {canZap && !walletConnected && (
              <div className="turn-option turn-switch">
                <span>Zap {opponentLabel}</span>
                <button
                  className="turn-link"
                  type="button"
                  onClick={onOpenWalletSettings}
                  disabled={isSubmitting}
                >
                  Connect a wallet
                </button>
              </div>
            )}
            {canZap && walletConnected && (
              <SwitchRow
                label={`Zap ${opponentLabel}`}
                checked={zapOn}
                disabled={isSubmitting}
                onChange={setZapOn}
              >
                <div className="turn-amounts" role="group" aria-label="Zap amount in sats">
                  {PRESET_AMOUNTS.map((amount) => (
                    <button
                      key={amount}
                      className={`zap-amount-btn ${selectedAmount === amount ? "active" : ""}`}
                      aria-pressed={selectedAmount === amount}
                      onClick={() => setSelectedAmount(amount)}
                      type="button"
                      disabled={isSubmitting}
                    >
                      {amount}
                    </button>
                  ))}
                  {selectedAmount === "custom" ? (
                    <AmountInput
                      ref={customInputRef}
                      className={`zap-amount-btn zap-amount-custom-input active${customAmountInvalid ? " invalid" : ""}`}
                      placeholder="sats"
                      aria-label="Custom zap amount in sats"
                      aria-invalid={customAmountInvalid}
                      value={customAmount}
                      disabled={isSubmitting}
                      onValueChange={setCustomAmount}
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
                      Other
                    </button>
                  )}
                </div>
              </SwitchRow>
            )}
          </div>

          {hasShare && (
            <>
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
            </>
          )}

          {showZapMessage && (
            <>
              <NotePreview
                text={zapComment}
                authorName={authorName}
                authorPicture={authorPicture}
                mentionNames={mentionNames}
                gameLink={gameLink}
                meta={zapPreviewMeta}
              />
              {editingMemo ? (
                <div className="zap-memo-field turn-memo">
                  <div className="zap-memo-head">
                    <label className="zap-memo-label" htmlFor="turn-zap-memo">
                      Message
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
                </div>
              ) : (
                <button
                  className="turn-link turn-edit"
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    setEditingMemo(true);
                    requestAnimationFrame(() => zapMemoRef.current?.focus());
                  }}
                >
                  Edit message
                </button>
              )}
            </>
          )}
        </div>

        <div className="zap-modal-footer">
          {error && (
            <div className="zap-error" role="alert">
              <span>{error}</span>
            </div>
          )}

          <div className="turn-actions">
            <button
              className={`zap-btn primary${hasAction && !pressed ? " glowing" : ""}`}
              type="button"
              disabled={isSubmitting || (hasAction && waitingForImage) || customAmountInvalid}
              onClick={confirm}
            >
              {isSubmitting ? (withImage ? "Uploading snapshot…" : "Sending…") : confirmLabel}
            </button>
            {hasAction && (
              <button
                className="zap-btn turn-skip"
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
              >
                Not now
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default ZapNudgeModal;
