import { useEffect, useMemo, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import AmountInput from "./AmountInput";
import "./CreatorZapPanel.css";

const CREATOR_LIGHTNING_ADDRESS = "daniel@breez.tips";

interface CreatorZapPanelProps {
  /** Resets the form each time this becomes true (the Support tab is shown). */
  active: boolean;
  walletConnected: boolean;
  /** Called after a successful zap. */
  onSent: () => void;
  onSendZap: (amount: number) => Promise<void>;
}

/** The Support tab of the About dialog: QR code plus zap from the connected wallet. */
export function CreatorZapPanel({
  active,
  walletConnected,
  onSent,
  onSendZap,
}: CreatorZapPanelProps) {
  const [customAmount, setCustomAmount] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    setCustomAmount("");
    setIsSending(false);
    setError(null);
  }, [active]);

  const amount = useMemo(() => {
    const parsed = parseInt(customAmount, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [customAmount]);

  const qrValue = useMemo(() => `lightning:${CREATOR_LIGHTNING_ADDRESS}`, []);

  const handleSend = async () => {
    if (!walletConnected || amount <= 0) return;
    setIsSending(true);
    setError(null);
    try {
      await onSendZap(amount);
      onSent();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Zap failed";
      setError(message);
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="creator-zap-body">
      <div className="creator-qr">
        <QRCodeSVG
          value={qrValue}
          size={160}
          level="M"
          bgColor="#ffffff"
          fgColor="#000000"
          imageSettings={{
            src: "/favicon.svg",
            height: 32,
            width: 32,
            excavate: true,
          }}
        />
      </div>
      <div className="creator-address">{CREATOR_LIGHTNING_ADDRESS}</div>
      <p className="creator-hint">Scan the code to zap from another wallet.</p>

      <div className="creator-zap-inline">
        <AmountInput
          className="creator-zap-input"
          placeholder="sats"
          aria-label="Zap amount in sats"
          value={customAmount}
          onValueChange={setCustomAmount}
        />
        <button
          className="creator-zap-btn"
          type="button"
          onClick={handleSend}
          disabled={!walletConnected || isSending || amount <= 0}
        >
          {isSending ? "Sending..." : "Zap"}
        </button>
      </div>
      {error && <p className="creator-error">{error}</p>}
      <p className="creator-hint">
        {walletConnected
          ? "Send from your connected wallet."
          : "Connect a wallet to zap from here."}
      </p>
    </div>
  );
}

export default CreatorZapPanel;
