import { useEffect, useRef, useState } from "react";
import { nip19 } from "nostr-tools";
import { TbCheck, TbCopy } from "react-icons/tb";
import type { Transaction } from "../types/wallet";
import { getCachedProfile } from "../nostr/profiles";
import { splitNoteContent } from "../utils/noteContent";
import { shortLinkLabel } from "../utils/shareUrl";
import { extractBolt11PaymentHash } from "../wallet/zapHistory";

/**
 * A zap or payment message. Long links are shown short, and can be opened
 * when `links` is on; mentions read as names instead of keys.
 */
export function PaymentMessage({ text, links = false }: { text: string; links?: boolean }) {
  return (
    <>
      {splitNoteContent(text).map((part, i) => {
        if (part.type === "text") return part.text;
        if (part.type === "mention") {
          const profile = getCachedProfile(part.pubkey);
          const name = profile?.displayName || profile?.name;
          return (
            <span key={i}>@{name ?? `${nip19.npubEncode(part.pubkey).slice(0, 10)}…`}</span>
          );
        }
        const label = shortLinkLabel(part.url);
        if (!links) return label;
        return (
          <a
            key={i}
            href={part.url}
            target="_blank"
            rel="noopener noreferrer"
            title={part.url}
            onClick={(e) => e.stopPropagation()}
          >
            {label}
          </a>
        );
      })}
    </>
  );
}

const shorten = (value: string) =>
  value.length > 30 ? `${value.slice(0, 14)}…${value.slice(-10)}` : value;

function CopyRow({ label, value }: { label: string; value: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus("idle"), 1800);
  };

  return (
    <div className="transaction-field">
      <span className="transaction-field-label">{label}</span>
      <button
        type="button"
        className={`transaction-field-copy${status === "copied" ? " copied" : ""}`}
        title={value}
        aria-label={`Copy ${label.toLowerCase()}`}
        onClick={(e) => {
          e.stopPropagation();
          void copy();
        }}
      >
        <span className="transaction-field-value" aria-live="polite">
          {status === "copied"
            ? "Copied"
            : status === "failed"
              ? "Couldn't copy"
              : shorten(value)}
        </span>
        {status === "copied" ? <TbCheck /> : <TbCopy />}
      </button>
    </div>
  );
}

/** The ids and codes a payment carries, in the order they're listed. */
export function transactionFields(tx: Transaction): { label: string; value: string }[] {
  const paymentHash = tx.paymentHash || extractBolt11PaymentHash(tx.invoice);
  let npub: string | undefined;
  try {
    npub = tx.zapPubkey && nip19.npubEncode(tx.zapPubkey);
  } catch {
    // Not a valid key: leave it out.
  }
  // Wallets without a payment id of their own reuse the hash or the invoice.
  const ownId = [paymentHash, tx.invoice, tx.preimage, tx.txId].includes(tx.id)
    ? undefined
    : tx.id;
  const fields: [string, string | undefined][] = [
    [tx.type === "incoming" ? "From" : "To", npub],
    ["Lightning address", tx.lnAddress],
    ["Bitcoin address", tx.onchainAddress],
    ["Payment hash", paymentHash],
    ["Preimage", tx.preimage],
    ["Invoice", tx.invoice],
    ["Transaction ID", tx.txId],
    ["Payment ID", ownId],
  ];
  return fields.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}

/** Copyable fields for an opened payment. */
export function TransactionFields({ tx }: { tx: Transaction }) {
  const fields = transactionFields(tx);
  if (fields.length === 0) return null;
  return (
    <div className="transaction-fields">
      {fields.map(({ label, value }) => (
        <CopyRow key={label} label={label} value={value} />
      ))}
    </div>
  );
}
