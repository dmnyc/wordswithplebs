import { useEffect, useMemo, useRef, useState } from "react";
import type { Achievement } from "../utils/achievements";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import AmountInput from "./AmountInput";
import "./AchievementModal.css";

interface AchievementModalProps {
  achievement: Achievement;
  opponentName: string;
  walletConnected: boolean;
  /** Resolves to whether the zap was sent. */
  onZap: (amount: number, message: string) => Promise<boolean>;
  onClose: () => void;
  onOpenWalletSettings?: () => void;
}

/** How long "Zap sent!" shows before the window closes. */
const SENT_CLOSE_MS = 1200;

const PRESET_AMOUNTS = [21, 50, 100, 500];

const ACHIEVEMENT_ICONS: Record<
  Achievement["type"],
  string | JSX.Element | null
> = {
  bingo: (
    <img
      src="/assets/zapathon.svg"
      alt="Zapathon"
      className="achievement-badge-zapathon"
    />
  ),
  "bonus-word": (
    <img
      src="/assets/bonus_word.svg"
      alt="Bonus Word"
      className="achievement-badge-bonus-word"
    />
  ),
  "zap-bonus": (
    <img
      src="/assets/bolt-yellow.svg"
      alt=""
      className="achievement-badge-bolt"
    />
  ),
  "double-word": "2x",
  "high-score": null,
};

const ACHIEVEMENT_ZAP_MESSAGES: Record<Achievement["type"], string> = {
  bingo: "Nice job on the #Zapathon! ⚡️ #WordsWithZaps",
  "bonus-word": "Nice bonus word! 2x score! ⚡️ #WordsWithZaps",
  "zap-bonus": "Nice job hitting the Zap Square! ⚡️ #WordsWithZaps",
  "double-word": "Nice job on the Double Word Score! ⚡️ #WordsWithZaps",
  "high-score": "Nice word score! ⚡️ #WordsWithZaps",
};

export function AchievementModal({
  achievement,
  opponentName,
  walletConnected,
  onZap,
  onClose,
  onOpenWalletSettings,
}: AchievementModalProps) {
  useBodyScrollLock(true);
  const [selectedAmount, setSelectedAmount] = useState<number | "custom">(21);
  const [customAmount, setCustomAmount] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isSent, setIsSent] = useState(false);
  const isBusy = isSending || isSent;
  // Anonymous players have no wallet and can't set one up.
  const canZap = walletConnected || Boolean(onOpenWalletSettings);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!isSent) return;
    const timer = setTimeout(() => onCloseRef.current(), SENT_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [isSent]);
  const defaultMessage = ACHIEVEMENT_ZAP_MESSAGES[achievement.type];
  const [zapMessage, setZapMessage] = useState(defaultMessage);

  useEffect(() => {
    setZapMessage(defaultMessage);
  }, [defaultMessage]);

  const customAmountValue = useMemo(() => {
    const parsed = parseInt(customAmount, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [customAmount]);

  const resolvedAmount = useMemo(() => {
    if (selectedAmount === "custom") return customAmountValue;
    return selectedAmount;
  }, [selectedAmount, customAmountValue]);

  const handleZap = async () => {
    if (resolvedAmount <= 0 || isBusy) return;
    setIsSending(true);
    try {
      const message = zapMessage.trim() || defaultMessage;
      if (await onZap(resolvedAmount, message)) setIsSent(true);
    } finally {
      setIsSending(false);
    }
  };

  // Format the word display (handle multiple words separated by comma)
  const displayWord = achievement.word.split(",")[0].trim().toUpperCase();
  return (
    <div className="achievement-overlay" onClick={onClose}>
      <div className="achievement-modal" onClick={(e) => e.stopPropagation()}>
        <div className="achievement-burst" />

        <div className="achievement-badge">
          <div
            className={`achievement-badge-icon ${achievement.type === "bingo" || achievement.type === "bonus-word" ? achievement.type : ""}`}
          >
            {ACHIEVEMENT_ICONS[achievement.type] ?? (
              <img src="/wow.svg" alt="Wow" className="achievement-badge-img" />
            )}
          </div>
        </div>

        <p className="achievement-intro">
          <strong>{opponentName}</strong>{" "}
          {achievement.type === "bingo"
            ? "played a Zapathon!"
            : achievement.type === "bonus-word"
              ? "found a Bonus Word!"
              : "played an awesome word!"}
        </p>

        <div className="achievement-word-display">
          <p className="achievement-word">{displayWord}</p>
          <p className="achievement-score">{achievement.score} points</p>
        </div>

        {achievement.type !== "bingo" && (
          <p className="achievement-type">{achievement.message}</p>
        )}

        {canZap && (
          <div className="achievement-zap-section">
            <h3>Send a congratulatory zap?</h3>

            {!walletConnected ? (
              <div className="achievement-wallet-cta">
                <p className="achievement-wallet-hint">
                  Connect a wallet to send zaps
                </p>
                {onOpenWalletSettings && (
                  <button
                    className="achievement-btn wallet"
                    onClick={onOpenWalletSettings}
                    type="button"
                  >
                    Connect Wallet
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="achievement-zap-presets">
                  {PRESET_AMOUNTS.map((amount) => (
                    <button
                      key={amount}
                      className={`achievement-zap-btn ${selectedAmount === amount ? "active" : ""}`}
                      onClick={() => setSelectedAmount(amount)}
                      type="button"
                      disabled={isBusy}
                    >
                      <img
                        src="/assets/bolt-yellow.svg"
                        alt=""
                        className="achievement-bolt"
                      />
                      {amount}
                    </button>
                  ))}
                </div>

                <div className="achievement-custom-row">
                  <AmountInput
                    className="achievement-custom-input"
                    placeholder="Custom amount"
                    aria-label="Custom zap amount in sats"
                    value={customAmount}
                    onValueChange={(value) => {
                      setCustomAmount(value);
                      setSelectedAmount("custom");
                    }}
                    onFocus={() => setSelectedAmount("custom")}
                    disabled={isBusy}
                  />
                </div>

                <div className="achievement-message">
                  <label
                    className="achievement-message-label"
                    htmlFor="zapMessage"
                  >
                    Zap message
                  </label>
                  <textarea
                    id="zapMessage"
                    className="achievement-message-input"
                    rows={3}
                    value={zapMessage}
                    onChange={(event) => setZapMessage(event.target.value)}
                    disabled={isBusy}
                  />
                  <p className="achievement-message-hint">
                    Sent with your zap, followed by the game link.
                  </p>
                </div>
              </>
            )}
          </div>
        )}

        <div className="achievement-actions">
          <button
            className="achievement-btn skip"
            onClick={onClose}
          >
            {isBusy || !canZap ? "Close" : "Skip"}
          </button>
          {walletConnected && (
            <button
              className="achievement-btn zap"
              onClick={handleZap}
              disabled={resolvedAmount <= 0 || isBusy}
            >
              {isSent ? (
                "Zap sent!"
              ) : isSending ? (
                "Sending..."
              ) : resolvedAmount > 0 ? (
                <>
                  Send{" "}
                  <img
                    src="/assets/bolt.svg"
                    alt=""
                    className="achievement-bolt"
                  />
                  {resolvedAmount}
                </>
              ) : (
                "Zap"
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default AchievementModal;
