import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { nip19 } from "nostr-tools";
import {
  setShareToNostrDefault,
  setShareMethodDefault,
  type ShareMethod,
  getSaveShareSettingDefault,
  setSaveShareSettingDefault,
} from "../settings/appSettings";
import type { DecayInfo } from "../utils/gameDecay";
import { canDeclareAbandoned } from "../utils/gameDecay";
import {
  getFreshOpponentZapTarget,
  type GameThreadState,
  type ShareMode,
} from "../nostr/share";
import { formatNudgeCooldown } from "../stores/nudgeCooldownStore";
import {
  getNoteActions,
  subscribeToNoteActions,
} from "../stores/noteActionsStore";
import {
  buildThreadReplyZapComment,
  formatTurnZapComment,
} from "../utils/turnShareText";
import AmountInput from "./AmountInput";
import Modal from "./Modal";
import {
  NotePreview,
  SharePreviewBody,
  ShareToggle,
  savedTurnShareMode,
} from "./ShareControls";
import { EmojiButton, EmojiPanel } from "./EmojiPicker";
import "./NudgeModal.css";

const PRESET_AMOUNTS = [21];

interface NudgeModalProps {
  open: boolean;
  opponentName: string;
  opponentPubkey: string;
  myPubkey?: string;
  authorName?: string;
  authorPicture?: string | null;
  gameId: string;
  gameLink: string;
  updatedAt: number;
  decay: DecayInfo;
  walletConnected: boolean;
  gameThread?: GameThreadState | null;
  loadingThread?: boolean;
  /** Remaining ms in the 24h per-user nudge cooldown (0 when ready to nudge). */
  cooldownRemainingMs?: number;
  onZap: (params: {
    recipientPubkey: string;
    amountSats: number;
    gameId: string;
    moveDescription: string;
  }) => Promise<unknown>;
  onConfirm: (options: {
    zapAmount: number;
    shareMode: ShareMode;
    replyTo?: string;
    publicMessage: string;
    /** Comment sent with the zap. */
    zapComment: string;
  }) => void | Promise<void>;
  onDeclareAbandoned?: () => void;
  onClose: () => void;
  onOpenWalletSettings?: () => void;
}

export function NudgeModal({
  open,
  opponentName,
  opponentPubkey,
  myPubkey,
  authorName,
  authorPicture,
  gameLink,
  updatedAt,
  decay,
  walletConnected,
  gameThread,
  loadingThread,
  cooldownRemainingMs = 0,
  onConfirm,
  onDeclareAbandoned,
  onClose,
  onOpenWalletSettings,
}: NudgeModalProps) {
  const [selectedAmount, setSelectedAmount] = useState<number | "custom">(21);
  const [customAmount, setCustomAmount] = useState("");
  const [shareMode, setShareMode] = useState<ShareMode>(savedTurnShareMode);
  const [saveShareSetting, setSaveShareSetting] = useState(() =>
    getSaveShareSettingDefault(),
  );
  const [isSubmitting] = useState(false);
  // null until edited, so the default text follows the idle time.
  const [zapMessageDraft, setZapMessageDraft] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const zapMessageRef = useRef<HTMLTextAreaElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setSaveShareSetting(getSaveShareSettingDefault());
      setShareMode(savedTurnShareMode());
      setZapMessageDraft(null);
    }
  }, [open]);

  const customAmountValue = useMemo(() => {
    const parsed = parseInt(customAmount, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [customAmount]);

  const resolvedAmount = useMemo(() => {
    if (selectedAmount === "custom") return customAmountValue;
    return selectedAmount;
  }, [selectedAmount, customAmountValue]);

  const customAmountInvalid =
    selectedAmount === "custom" && customAmountValue <= 0;

  const abandonable = canDeclareAbandoned(updatedAt);

  const waitLabel =
    decay.ageDays === 1
      ? "1 day"
      : decay.ageDays < 7
        ? `${decay.ageDays} days`
        : decay.ageDays < 14
          ? `${Math.floor(decay.ageDays / 7)} week${Math.floor(decay.ageDays / 7) > 1 ? "s" : ""}`
          : `${Math.floor(decay.ageDays / 7)}+ weeks`;

  const opponentNpub = useMemo(() => {
    try {
      return nip19.npubEncode(opponentPubkey);
    } catch {
      return opponentPubkey;
    }
  }, [opponentPubkey]);

  const publicMessage = `Hey nostr:${opponentNpub}, it's been ${waitLabel}. Don't forget to play your turn on #WordsWithZaps!\n\n${gameLink}`;
  const defaultZapMessage = `Hey, it's been ${waitLabel}. Don't forget to play your turn on #WordsWithZaps!`;
  const zapMessage = zapMessageDraft ?? defaultZapMessage;
  // The game link goes last so a wallet that shortens zap comments cuts it first.
  const zapComment = formatTurnZapComment(zapMessage, gameLink);

  const publicPreview = `Hey ${opponentName}, it's been ${waitLabel}. Don't forget to play your turn on #WordsWithZaps!\n\n${gameLink}`;

  const noteActions = useSyncExternalStore(subscribeToNoteActions, () =>
    getNoteActions(myPubkey),
  );
  const hasZap = walletConnected && resolvedAmount > 0;
  const hasShare = shareMode !== "none";
  const showZapPreview =
    !hasShare && walletConnected && selectedAmount !== 0;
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
  const outgoingZapComment =
    hasShare && zapTargetEventId && zapMessageDraft === null
      ? formatTurnZapComment(buildThreadReplyZapComment("move"), gameLink)
      : zapComment;
  const zapPreviewMeta =
    resolvedAmount > 0
      ? `⚡ ${resolvedAmount.toLocaleString()} sat${resolvedAmount === 1 ? "" : "s"} · via Words With Zaps`
      : "zap · via Words With Zaps";

  const confirmLabel = useMemo(() => {
    if (hasZap && hasShare) return "Zap & Send";
    if (hasZap && !hasShare) return "Send Zap";
    if (!hasZap && hasShare) return "Send Nudge";
    return "Done";
  }, [hasShare, hasZap]);

  // Persist share settings
  useEffect(() => {
    if (!open || !saveShareSetting) return;
    if (shareMode === "none") {
      setShareToNostrDefault(false);
      return;
    }
    setShareToNostrDefault(true);
    setShareMethodDefault(shareMode as ShareMethod);
  }, [open, shareMode, saveShareSetting]);

  const onCooldown = cooldownRemainingMs > 0;

  const handleConfirm = () => {
    if (isSubmitting || onCooldown) return;
    if (confirmLabel === "Done") {
      onClose();
      return;
    }
    // Close immediately — zap and share run in the background
    onConfirm({
      zapAmount: customAmountInvalid ? 0 : hasZap ? resolvedAmount : 0,
      shareMode,
      publicMessage,
      zapComment: outgoingZapComment,
    });
    onClose();
  };

  return (
    <Modal
      open={open}
      title="Send a Nudge"
      onClose={onClose}
      className="nudge-modal"
    >
      <div className="nudge-content">
        <p className="nudge-waiting">
          <strong>{opponentName}</strong> has been idle for{" "}
          <span className={`nudge-time ${decay.tier}`}>{waitLabel}</span>
        </p>

        {onCooldown && (
          <p className="nudge-cooldown-notice">
            You already nudged <strong>{opponentName}</strong>. You can nudge
            them again in{" "}
            <strong>{formatNudgeCooldown(cooldownRemainingMs)}</strong>.
          </p>
        )}

        {walletConnected ? (
          <>
            <div className="zap-amounts">
              <button
                className={`zap-amount-btn ${selectedAmount === 0 ? "active" : ""}`}
                onClick={() => setSelectedAmount(0)}
                type="button"
                disabled={isSubmitting}
              >
                No zap
              </button>
              {PRESET_AMOUNTS.map((amount) => (
                <button
                  key={amount}
                  className={`zap-amount-btn ${selectedAmount === amount ? "active" : ""}`}
                  onClick={() => setSelectedAmount(amount)}
                  type="button"
                  disabled={isSubmitting}
                >
                  <img
                    src="/assets/bolt-yellow.svg"
                    alt=""
                    className="nudge-bolt"
                  />
                  {amount}
                </button>
              ))}
              {selectedAmount === "custom" ? (
                <AmountInput
                  ref={customInputRef}
                  className={`zap-amount-btn zap-amount-custom-input active${customAmountInvalid ? " invalid" : ""}`}
                  placeholder="sats"
                  aria-label="Custom zap amount in sats"
                  value={customAmount}
                  onValueChange={setCustomAmount}
                  disabled={isSubmitting}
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
            {selectedAmount !== 0 && (
              <div className="nudge-zap-message">
                <div className="nudge-zap-message-head">
                  <label className="nudge-zap-message-label" htmlFor="nudge-zap-message">
                    Zap message
                  </label>
                  <EmojiButton
                    open={emojiOpen}
                    onToggle={() => setEmojiOpen((o) => !o)}
                    disabled={isSubmitting}
                  />
                </div>
                <textarea
                  id="nudge-zap-message"
                  ref={zapMessageRef}
                  className="nudge-zap-message-input"
                  rows={2}
                  maxLength={200}
                  value={zapMessage}
                  onChange={(e) => setZapMessageDraft(e.target.value)}
                  disabled={isSubmitting}
                />
                {emojiOpen && (
                  <EmojiPanel
                    onPick={(emoji) => {
                      const el = zapMessageRef.current;
                      const start = el?.selectionStart ?? zapMessage.length;
                      const end = el?.selectionEnd ?? start;
                      const next = zapMessage.slice(0, start) + emoji + zapMessage.slice(end);
                      setEmojiOpen(false);
                      if (next.length > 200) return;
                      setZapMessageDraft(next);
                      requestAnimationFrame(() => {
                        el?.focus();
                        el?.setSelectionRange(start + emoji.length, start + emoji.length);
                      });
                    }}
                    onClose={() => {
                      setEmojiOpen(false);
                      zapMessageRef.current?.focus();
                    }}
                  />
                )}
                <span className="nudge-zap-message-hint">
                  The game link is added after your message.
                </span>
              </div>
            )}
          </>
        ) : onOpenWalletSettings ? (
          <div className="nudge-wallet-cta">
            <p className="nudge-hint">
              Connect a wallet to include a zap with your nudge.
            </p>
            <button
              className="nudge-btn secondary"
              type="button"
              onClick={onOpenWalletSettings}
              disabled={isSubmitting}
            >
              Connect Wallet
            </button>
          </div>
        ) : null}

        <div className="nudge-share-stack">
          <div className="nudge-share-head">
            <h3>Share</h3>
            <label className="nudge-save-setting">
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
                        setShareMethodDefault(shareMode as ShareMethod);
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

        {showZapPreview && (
          <div className="nudge-preview">
            <div className="nudge-preview-title">Zap message preview</div>
            <div className="nudge-thread-status">
              {zapTargetEventId
                ? `Zaps ${opponentName}'s last post in this game's thread`
                : loadingThread
                  ? `Checking game thread for ${opponentName}'s last post...`
                  : `Sends as a profile zap to ${opponentName}`}
            </div>
            <NotePreview
              text={zapComment}
              authorName={authorName || "You"}
              authorPicture={authorPicture}
              meta={zapPreviewMeta}
            />
          </div>
        )}

        {shareMode !== "none" && (
          <div className="nudge-preview">
            <div className="nudge-preview-title">
              {gameThread ? "Game thread reply preview" : "Game thread post preview"}
            </div>
            <div className="nudge-thread-status">
              {gameThread
                ? `Replying in this game's thread (${gameThread.postCount} ${gameThread.postCount === 1 ? "post" : "posts"} so far)`
                : loadingThread
                  ? "Checking for existing game thread..."
                  : "Starts a new game thread — future turns will reply here"}
            </div>
            <SharePreviewBody text={publicPreview} contentClassName="nudge-preview-content" />
          </div>
        )}

        <div className="nudge-actions">
          <button
            className="nudge-btn primary"
            onClick={handleConfirm}
            disabled={isSubmitting || onCooldown}
          >
            {onCooldown
              ? `Nudge available in ${formatNudgeCooldown(cooldownRemainingMs)}`
              : confirmLabel}
          </button>
        </div>

        {abandonable && onDeclareAbandoned && (
          <div className="nudge-abandon">
            <p className="nudge-abandon-hint">
              This game has been idle for {waitLabel}. You can declare it
              abandoned — neither player wins or loses.
            </p>
            <button
              className="nudge-btn abandon"
              onClick={onDeclareAbandoned}
              disabled={isSubmitting}
            >
              Declare Abandoned
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

export default NudgeModal;
