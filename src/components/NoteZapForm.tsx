import { useState } from "react";
import { TbX } from "react-icons/tb";
import { useWallet } from "../hooks/useWallet";
import { recordZap } from "../stores/noteActionsStore";
import AmountInput from "./AmountInput";

// Sidecar's presets and limits.
export const ZAP_PRESETS = [21, 100, 1000] as const;
const MAX_MESSAGE = 200;

interface NoteZapFormProps {
  myPubkey: string;
  recipientPubkey: string;
  recipientName: string;
  eventId: string;
  gameId?: string;
  gameAddress?: string;
  onZapped?: (sats: number, message: string) => void;
  onDone: () => void;
}

/**
 * Zap a game thread post from the bell or thread: an amount (or a preset), an
 * optional message, then Send. The zap request names the post (`e`) and the
 * game (`a`), so it lands as a game zap. Errors keep what you typed.
 */
export default function NoteZapForm({
  myPubkey,
  recipientPubkey,
  recipientName,
  eventId,
  gameId,
  gameAddress,
  onZapped,
  onDone,
}: NoteZapFormProps) {
  const { zapUser, state: walletState, bitcoinConnectConnected } = useWallet();
  const connected = walletState.connected || bitcoinConnectConnected;
  const [amount, setAmount] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sats = Math.floor(Number(amount));
  const valid = Number.isFinite(sats) && sats > 0;

  const closeButton = (
    <button
      type="button"
      className="note-zap-close"
      aria-label="Close zap form"
      title="Close"
      disabled={sending}
      onClick={onDone}
    >
      <TbX aria-hidden="true" />
    </button>
  );

  if (!connected) {
    return (
      <div className="note-zap-form">
        <div className="note-zap-head">
          <p className="note-zap-note">Connect a wallet to zap {recipientName}.</p>
          {closeButton}
        </div>
      </div>
    );
  }

  const send = async () => {
    if (!valid || sending) return;
    setSending(true);
    setError(null);
    const trimmedMessage = message.trim();
    try {
      await zapUser({
        recipientPubkey,
        amountSats: sats,
        gameId: gameId ?? "",
        gameAddress,
        eventId,
        moveDescription: trimmedMessage,
      });
      recordZap(myPubkey, eventId, sats);
      onZapped?.(sats, trimmedMessage);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Zap failed");
      setSending(false);
    }
  };

  return (
    <form
      className="note-zap-form"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div className="note-zap-head">
        <span className="note-zap-title">Zap {recipientName}</span>
        {closeButton}
      </div>
      <div className="note-zap-amounts">
        <AmountInput
          className="note-zap-amount"
          maxLength={7}
          placeholder="Amount"
          aria-label="Amount in sats"
          value={amount}
          autoFocus
          disabled={sending}
          onValueChange={setAmount}
        />
        {ZAP_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            className={`note-zap-preset${sats === preset ? " active" : ""}`}
            disabled={sending}
            onClick={() => setAmount(String(preset))}
          >
            {preset.toLocaleString()}
          </button>
        ))}
      </div>
      <input
        className="note-zap-message"
        type="text"
        placeholder="Message (optional)"
        aria-label="Message"
        maxLength={MAX_MESSAGE}
        value={message}
        disabled={sending}
        onChange={(event) => setMessage(event.target.value)}
      />
      {error && <p className="note-zap-error">{error}</p>}
      <button type="submit" className="note-zap-send" disabled={!valid || sending}>
        {sending
          ? `Zapping ${sats.toLocaleString()} sats…`
          : valid
            ? `Send ${sats.toLocaleString()} sats`
            : "Send zap"}
      </button>
    </form>
  );
}
