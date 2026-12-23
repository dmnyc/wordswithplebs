import { useEffect, useMemo, useRef, useState } from "react";
import AmountInput from "./AmountInput";
import Modal from "./Modal";
import "./ZapNudgeModal.css";

const PRESET_AMOUNTS = [21, 50, 100, 500, 1000];

interface ProfileZapModalProps {
  open: boolean;
  recipientName: string;
  walletConnected: boolean;
  onZap: (amount: number, message: string) => void;
  onClose: () => void;
  onOpenWalletSettings?: () => void;
}

export function ProfileZapModal({
  open,
  recipientName,
  walletConnected,
  onZap,
  onClose,
  onOpenWalletSettings,
}: ProfileZapModalProps) {
  const [selectedAmount, setSelectedAmount] = useState<number | "custom">(21);
  const [customAmount, setCustomAmount] = useState("");
  const [message, setMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const customInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setSelectedAmount(21);
      setCustomAmount("");
      setMessage("");
      setIsSubmitting(false);
    }
  }, [open]);

  const customAmountValue = useMemo(() => {
    const parsed = parseInt(customAmount, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }, [customAmount]);

  const resolvedAmount = useMemo(() => {
    if (selectedAmount === "custom") return customAmountValue;
    return selectedAmount;
  }, [customAmountValue, selectedAmount]);

  const customAmountInvalid =
    selectedAmount === "custom" && customAmountValue <= 0;

  const canSubmit =
    walletConnected && resolvedAmount > 0 && !customAmountInvalid;

  const handleSubmit = () => {
    if (!canSubmit || isSubmitting) return;
    setIsSubmitting(true);
    onZap(resolvedAmount, message || `Zap from Words With Zaps!`);
    onClose();
  };

  return (
    <Modal
      open={open}
      title={`Zap ${recipientName}`}
      titleClassName="title-yellow"
      onClose={onClose}
    >
      <div className="zap-section">
        <h3>Amount (sats)</h3>
        <div className="zap-amounts">
          {PRESET_AMOUNTS.map((amt) => (
            <button
              key={amt}
              type="button"
              className={`zap-amount-btn ${selectedAmount === amt ? "active" : ""}`}
              onClick={() => setSelectedAmount(amt)}
              disabled={!walletConnected}
            >
              {amt}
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
              disabled={!walletConnected}
            />
          ) : (
            <button
              type="button"
              className="zap-amount-btn"
              onClick={() => {
                setSelectedAmount("custom");
                requestAnimationFrame(() => customInputRef.current?.focus());
              }}
              disabled={!walletConnected}
            >
              Custom
            </button>
          )}
        </div>
        {selectedAmount === "custom" && customAmountInvalid && (
          <p className="zap-custom-error-line">Enter a valid amount.</p>
        )}
        {!walletConnected && (
          <div className="zap-hint" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="zap-btn tertiary"
              onClick={onOpenWalletSettings}
              style={{ width: "100%", padding: "10px 16px" }}
            >
              Connect wallet to send zaps
            </button>
          </div>
        )}
      </div>

      <div className="zap-section">
        <h3>Message (optional)</h3>
        <input
          type="text"
          className="zap-custom-input"
          style={{ width: "100%" }}
          placeholder="Add a message..."
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={200}
        />
      </div>

      <div className="zap-actions">
        <button type="button" className="zap-btn secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="zap-btn primary"
          onClick={handleSubmit}
          disabled={!canSubmit || isSubmitting}
        >
          {isSubmitting
            ? "Sending..."
            : `Zap ${resolvedAmount > 0 ? resolvedAmount + " sats" : ""}`}
        </button>
      </div>
    </Modal>
  );
}

export default ProfileZapModal;
