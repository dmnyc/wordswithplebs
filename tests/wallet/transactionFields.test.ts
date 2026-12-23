import { describe, expect, it } from "vitest";
import { nip19 } from "nostr-tools";
import { transactionFields } from "../../src/components/TransactionDetails";
import type { Transaction } from "../../src/types/wallet";

const HASH = "ab".repeat(32);
const base: Transaction = { id: HASH, type: "incoming", amountSats: 21, timestamp: 1, status: "succeeded" };
const labels = (tx: Transaction) => transactionFields(tx).map((f) => f.label);

describe("transactionFields", () => {
  it("lists every id a Lightning zap carries, in full", () => {
    const from = "cd".repeat(32);
    const fields = transactionFields({
      ...base,
      id: "spark-1",
      zapPubkey: from,
      lnAddress: "me@example.com",
      paymentHash: HASH,
      preimage: "ef".repeat(32),
      invoice: "lnbc1xyz",
    });
    expect(fields).toEqual([
      { label: "From", value: nip19.npubEncode(from) },
      { label: "Lightning address", value: "me@example.com" },
      { label: "Payment hash", value: HASH },
      { label: "Preimage", value: "ef".repeat(32) },
      { label: "Invoice", value: "lnbc1xyz" },
      { label: "Payment ID", value: "spark-1" },
    ]);
  });

  it("doesn't repeat the payment hash as an id", () => {
    expect(labels({ ...base, paymentHash: HASH })).toEqual(["Payment hash"]);
  });

  it("shows where an on-chain withdrawal went", () => {
    expect(
      labels({ ...base, id: "p", type: "outgoing", txId: HASH, onchainAddress: "bc1qxyz" }),
    ).toEqual(["Bitcoin address", "Transaction ID", "Payment ID"]);
  });
});
