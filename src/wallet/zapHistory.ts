/**
 * Wallet history zap enrichment.
 *
 * Matches wallet payments (Spark, NWC, Bitcoin Connect) to Nostr zap metadata
 * so every zap row can show the counterparty's avatar, handle, and zap message:
 *
 * 1. Local outgoing zap records saved when `zapUser()` sends a zap (instant,
 *    works even if a recipient's LNURL server never publishes kind 9735).
 * 2. Incoming zap notifications already in `notificationStore` (instant).
 * 3. Nostr kind 9735 zap receipts queried from relays for both incoming (`#p`)
 *    and outgoing (`#P`) zaps, matched by preimage, BOLT11 payment_hash,
 *    invoice string, or unique (direction, amount, timestamp) fallback.
 */

import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { nip19 } from "nostr-tools";
import { fetchEvents, getDiscoveryRelayUrls } from "../nostr/client";
import { gameAddressOf, gameIdFromAddress } from "../nostr/threadReply";
import { getNotifications } from "../stores/notificationStore";
import { DEFAULT_RELAYS } from "../types/nostr";
import type { Transaction } from "../types/wallet";

const LOCAL_ZAP_META_PREFIX = "wwz_tx_zap_meta_v1_";
const MAX_LOCAL_ZAP_META = 300;
const HEX_64_RE = /^[a-f0-9]{64}$/i;
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const FALLBACK_WINDOW_SECS = 120;
const RECEIPT_CACHE_TTL_MS = 3 * 60 * 1000;

export interface LocalZapMeta {
  type: "incoming" | "outgoing";
  pubkey: string;
  comment?: string;
  gameId?: string;
  /** The post that was zapped, or null when it wasn't on one. Missing in older records. */
  noteId?: string | null;
  amountSats: number;
  timestamp: number;
  invoice?: string;
  paymentHash?: string;
  preimage?: string;
}

export interface ParsedZapReceipt {
  direction: "incoming" | "outgoing";
  counterpartyPubkey: string;
  comment?: string;
  gameId?: string;
  bolt11?: string;
  preimage?: string;
  paymentHash?: string;
  amountSats?: number;
  createdAt: number;
}

/**
 * Extract the 32-byte payment_hash (64-char lowercase hex) from a BOLT11 invoice.
 * Parses the bech32 `p` (type 1, 52 five-bit words) tagged field without needing
 * a full BOLT11 dependency.
 */
export function extractBolt11PaymentHash(
  bolt11: string | undefined,
): string | undefined {
  if (!bolt11) return undefined;
  const cleaned = bolt11.trim().replace(/^lightning:/i, "").toLowerCase();
  const sep = cleaned.lastIndexOf("1");
  // Minimum data: 7 (timestamp) + 104 (signature) + 6 (checksum) = 117 chars
  if (sep < 2 || cleaned.length - sep - 1 < 117) return undefined;

  const dataPart = cleaned.slice(sep + 1);
  // Strip trailing 104-char signature + 6-char checksum
  const payloadLen = dataPart.length - 110;
  if (payloadLen <= 7) return undefined;

  const words = new Uint8Array(payloadLen);
  for (let i = 0; i < payloadLen; i++) {
    const idx = BECH32_CHARSET.indexOf(dataPart[i]);
    if (idx === -1) return undefined;
    words[i] = idx;
  }

  // Skip 35-bit (7-word) timestamp and walk tagged fields
  let i = 7;
  while (i + 3 <= words.length) {
    const tag = words[i];
    const dataLen = (words[i + 1] << 5) | words[i + 2];
    i += 3;
    if (i + dataLen > words.length) break;

    // Tag 1 = `p` (payment_hash), 52 five-bit words = 260 bits -> 32 bytes
    if (tag === 1 && dataLen === 52) {
      const out = new Uint8Array(32);
      let acc = 0;
      let bits = 0;
      let byteIdx = 0;
      for (let j = 0; j < 52 && byteIdx < 32; j++) {
        acc = (acc << 5) | words[i + j];
        bits += 5;
        while (bits >= 8 && byteIdx < 32) {
          bits -= 8;
          out[byteIdx++] = (acc >> bits) & 0xff;
        }
      }
      return bytesToHex(out);
    }

    i += dataLen;
  }

  return undefined;
}

/** Parse amount in sats from a BOLT11 invoice string (lnbc...). */
export function extractBolt11AmountSats(
  bolt11: string | undefined,
): number | undefined {
  if (!bolt11) return undefined;
  const lower = bolt11.trim().replace(/^lightning:/i, "").toLowerCase();
  const match = lower.match(/^lnbc(\d+)([munp]?)1/);
  if (!match) return undefined;

  const num = parseInt(match[1], 10);
  if (!Number.isFinite(num)) return undefined;
  switch (match[2]) {
    case "":
      return num * 100_000_000;
    case "m":
      return num * 100_000;
    case "u":
      return num * 100;
    case "n":
      return Math.floor(num / 10);
    case "p":
      return Math.floor(num / 10_000);
    default:
      return undefined;
  }
}

/** Derive SHA-256 payment_hash (hex) from a 32-byte hex preimage. */
export function paymentHashFromPreimage(
  preimage: string | undefined,
): string | undefined {
  if (!preimage) return undefined;
  const clean = preimage.trim().toLowerCase();
  if (!HEX_64_RE.test(clean)) return undefined;
  try {
    return bytesToHex(sha256(hexToBytes(clean)));
  } catch {
    return undefined;
  }
}

/** Best-effort normalized payment hash from any available transaction fields. */
export function paymentHashOf(input: {
  paymentHash?: string;
  invoice?: string;
  preimage?: string;
}): string | undefined {
  const direct = input.paymentHash?.trim().toLowerCase();
  if (direct && HEX_64_RE.test(direct)) return direct;
  return (
    extractBolt11PaymentHash(input.invoice) ||
    paymentHashFromPreimage(input.preimage)
  );
}

/**
 * Strip raw JSON-encoded NIP-57 zap request blobs so they never render verbatim
 * as a human-readable payment description.
 */
export function sanitizeDescription(
  description: string | undefined,
): string | undefined {
  if (!description) return undefined;
  const trimmed = description.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && parsed.kind === 9734) {
        const content =
          typeof parsed.content === "string" ? parsed.content.trim() : "";
        return content || undefined;
      }
    } catch {
      // Plain text that happens to be wrapped in braces
    }
  }
  return trimmed;
}

// --- Local outgoing zap metadata store ---

function storageKeyFor(ownerPubkey: string): string {
  return `${LOCAL_ZAP_META_PREFIX}${ownerPubkey.toLowerCase()}`;
}

export function loadLocalZapMetadata(ownerPubkey: string): LocalZapMeta[] {
  if (!ownerPubkey || typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(storageKeyFor(ownerPubkey));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LocalZapMeta[]) : [];
  } catch {
    return [];
  }
}

export function recordOutgoingZap(
  ownerPubkey: string,
  entry: Omit<LocalZapMeta, "type" | "paymentHash"> & { paymentHash?: string },
): void {
  if (!ownerPubkey || !entry.pubkey || typeof localStorage === "undefined") {
    return;
  }
  try {
    const paymentHash = paymentHashOf({
      paymentHash: entry.paymentHash,
      invoice: entry.invoice,
      preimage: entry.preimage,
    });
    const full: LocalZapMeta = {
      type: "outgoing",
      pubkey: entry.pubkey,
      comment: entry.comment?.trim() || undefined,
      gameId: entry.gameId || undefined,
      amountSats: entry.amountSats,
      timestamp: entry.timestamp,
      invoice: entry.invoice?.trim().toLowerCase() || undefined,
      paymentHash,
      preimage: entry.preimage?.trim().toLowerCase() || undefined,
    };

    const existing = loadLocalZapMetadata(ownerPubkey);
    const deduped = existing.filter((item) => {
      if (full.paymentHash && item.paymentHash === full.paymentHash) {
        return false;
      }
      if (full.preimage && item.preimage === full.preimage) return false;
      if (full.invoice && item.invoice === full.invoice) return false;
      return true;
    });
    const next = [full, ...deduped]
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, MAX_LOCAL_ZAP_META);
    localStorage.setItem(storageKeyFor(ownerPubkey), JSON.stringify(next));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

// --- Kind 9735 zap receipt parsing & matching ---

export function parseZapReceipt(
  event: { tags: string[][]; created_at?: number },
  myPubkey: string,
): ParsedZapReceipt | null {
  const me = myPubkey.toLowerCase();
  const descTag = event.tags.find((t) => t[0] === "description");
  if (!descTag?.[1]) return null;

  let zapReq: {
    pubkey?: string;
    content?: string;
    tags?: string[][];
    created_at?: number;
  };
  try {
    zapReq = JSON.parse(descTag[1]);
  } catch {
    return null;
  }

  const sender = zapReq.pubkey?.toLowerCase();
  if (!sender || !HEX_64_RE.test(sender)) return null;

  const recipientTag =
    event.tags.find((t) => t[0] === "p") ||
    zapReq.tags?.find((t) => t[0] === "p");
  const recipient = recipientTag?.[1]?.toLowerCase();
  if (!recipient || !HEX_64_RE.test(recipient)) return null;

  let direction: "incoming" | "outgoing";
  let counterpartyPubkey: string;
  if (recipient === me && sender !== me) {
    direction = "incoming";
    counterpartyPubkey = sender;
  } else if (sender === me && recipient !== me) {
    direction = "outgoing";
    counterpartyPubkey = recipient;
  } else if (sender === me && recipient === me) {
    direction = "incoming";
    counterpartyPubkey = me;
  } else {
    return null;
  }

  const bolt11 = event.tags
    .find((t) => t[0] === "bolt11")?.[1]
    ?.trim()
    .toLowerCase();
  const preimage = event.tags
    .find((t) => t[0] === "preimage")?.[1]
    ?.trim()
    .toLowerCase();
  const paymentHash = paymentHashOf({ invoice: bolt11, preimage });

  let amountSats = extractBolt11AmountSats(bolt11);
  if (!amountSats) {
    const amountTag = zapReq.tags?.find((t) => t[0] === "amount");
    if (amountTag?.[1]) {
      const msats = parseInt(amountTag[1], 10);
      if (Number.isFinite(msats) && msats > 0) {
        amountSats = Math.floor(msats / 1000);
      }
    }
  }

  const gameAddress =
    gameAddressOf(event.tags) ??
    gameAddressOf(Array.isArray(zapReq.tags) ? zapReq.tags : []);
  const gameId = gameIdFromAddress(gameAddress);
  const comment =
    typeof zapReq.content === "string" && zapReq.content.trim()
      ? zapReq.content.trim()
      : undefined;

  return {
    direction,
    counterpartyPubkey,
    comment,
    gameId,
    bolt11: bolt11 || undefined,
    preimage: preimage && HEX_64_RE.test(preimage) ? preimage : undefined,
    paymentHash,
    amountSats,
    createdAt: event.created_at || zapReq.created_at || 0,
  };
}

/**
 * Pure, deterministic matching of parsed zap receipts onto wallet transactions.
 *
 * Match order:
 * 1. Exact preimage
 * 2. Exact payment_hash (direct, parsed from BOLT11, or SHA-256 of preimage)
 * 3. Exact BOLT11 invoice string
 * 4. 1-to-1 closest timestamp match within ±120s for identical direction & sats
 *    (only when neither side carries conflicting hashes)
 */
export function matchZapReceiptsToTransactions(
  transactions: Transaction[],
  receipts: ParsedZapReceipt[],
): Transaction[] {
  if (transactions.length === 0 || receipts.length === 0) return transactions;

  const byPreimage = new Map<string, ParsedZapReceipt>();
  const byPaymentHash = new Map<string, ParsedZapReceipt>();
  const byBolt11 = new Map<string, ParsedZapReceipt>();

  for (const r of receipts) {
    if (r.preimage && !byPreimage.has(r.preimage)) {
      byPreimage.set(r.preimage, r);
    }
    if (r.paymentHash && !byPaymentHash.has(r.paymentHash)) {
      byPaymentHash.set(r.paymentHash, r);
    }
    if (r.bolt11 && !byBolt11.has(r.bolt11)) {
      byBolt11.set(r.bolt11, r);
    }
  }

  const usedReceipts = new Set<ParsedZapReceipt>();
  const results = transactions.map((tx) => ({ ...tx }));
  const txHashes = results.map((tx) => paymentHashOf(tx));

  const applyReceipt = (idx: number, receipt: ParsedZapReceipt) => {
    const tx = results[idx];
    if (!tx.zapPubkey) tx.zapPubkey = receipt.counterpartyPubkey;
    if (!tx.zapComment && receipt.comment) tx.zapComment = receipt.comment;
    if (!tx.zapGameId && receipt.gameId) tx.zapGameId = receipt.gameId;
    usedReceipts.add(receipt);
  };

  // Pass 1: cryptographic / exact matches (preimage, paymentHash, bolt11)
  for (let i = 0; i < results.length; i++) {
    const tx = results[i];
    if (tx.isSwap || tx.asset === "token") continue;
    if (tx.zapPubkey && tx.zapComment) continue;

    const pre = tx.preimage?.trim().toLowerCase();
    const hash = txHashes[i];
    const inv = tx.invoice?.trim().toLowerCase();

    const matched =
      (pre && byPreimage.get(pre)) ||
      (hash && byPaymentHash.get(hash)) ||
      (inv && byBolt11.get(inv));

    if (matched && matched.direction === tx.type) {
      applyReceipt(i, matched);
    }
  }

  // Pass 2: 1-to-1 fallback on (direction, amountSats, closest timestamp <= 120s)
  type Candidate = { txIdx: number; receipt: ParsedZapReceipt; diff: number };
  const candidates: Candidate[] = [];

  for (let i = 0; i < results.length; i++) {
    const tx = results[i];
    if (tx.isSwap || tx.asset === "token") continue;
    if (tx.zapPubkey && tx.zapComment) continue;
    if (!tx.amountSats || tx.amountSats <= 0) continue;

    const txHash = txHashes[i];
    for (const r of receipts) {
      if (usedReceipts.has(r)) continue;
      if (r.direction !== tx.type) continue;
      if (r.amountSats !== tx.amountSats) continue;
      // Never cross-match to a different person when counterparty is already known
      if (
        tx.zapPubkey &&
        r.counterpartyPubkey.toLowerCase() !== tx.zapPubkey.toLowerCase()
      ) {
        continue;
      }
      // Never match two items that both carry hashes that disagree
      if (txHash && r.paymentHash && txHash !== r.paymentHash) continue;
      const diff = Math.abs(tx.timestamp - r.createdAt);
      if (diff <= FALLBACK_WINDOW_SECS) {
        candidates.push({ txIdx: i, receipt: r, diff });
      }
    }
  }

  candidates.sort((a, b) => a.diff - b.diff);
  const matchedTxIndices = new Set<number>();
  for (const c of candidates) {
    if (matchedTxIndices.has(c.txIdx) || usedReceipts.has(c.receipt)) continue;
    matchedTxIndices.add(c.txIdx);
    applyReceipt(c.txIdx, c.receipt);
  }

  return results;
}

/**
 * Instantly enrich transactions using local outgoing zap metadata + already
 * stored incoming zap notifications (0ms, no network).
 */
export function applyLocalZapMetadata(
  ownerPubkey: string | undefined,
  transactions: Transaction[],
): Transaction[] {
  if (!ownerPubkey || transactions.length === 0) return transactions;

  const localEntries = loadLocalZapMetadata(ownerPubkey);
  const localReceipts: ParsedZapReceipt[] = localEntries.map((item) => ({
    direction: item.type,
    counterpartyPubkey: item.pubkey,
    comment: item.comment,
    gameId: item.gameId,
    bolt11: item.invoice,
    preimage: item.preimage,
    paymentHash: item.paymentHash,
    amountSats: item.amountSats,
    createdAt: item.timestamp,
  }));

  // Also leverage already-received incoming zap notifications from the bell
  for (const n of getNotifications()) {
    if (n.type !== "zap" || !n.fromPubkey || !n.amount) continue;
    localReceipts.push({
      direction: "incoming",
      counterpartyPubkey: n.fromPubkey,
      comment: n.content || undefined,
      gameId: n.gameId,
      amountSats: n.amount,
      createdAt: n.createdAt,
    });
  }

  return matchZapReceiptsToTransactions(transactions, localReceipts);
}

// --- Session receipt cache + Nostr kind 9735 enrichment ---

interface ReceiptCacheEntry {
  pubkey: string;
  fetchedAt: number;
  since: number;
  until: number;
  receipts: ParsedZapReceipt[];
}

let receiptCache: ReceiptCacheEntry | null = null;

export function clearZapReceiptCache(): void {
  receiptCache = null;
}

/**
 * Query Nostr relays for kind 9735 zap receipts covering the given transactions
 * and enrich them with counterparty pubkey, zap comment, and game id.
 */
export async function enrichTransactionsWithZapReceipts(
  myPubkey: string,
  transactions: Transaction[],
  options: { forceRefresh?: boolean } = {},
): Promise<Transaction[]> {
  if (!myPubkey || transactions.length === 0) return transactions;

  // Apply instant local sources first
  const locallyEnriched = applyLocalZapMetadata(myPubkey, transactions);

  // Only hit relays for non-swap BTC transactions still missing zap info
  const candidates = locallyEnriched.filter(
    (tx) => !tx.isSwap && tx.asset !== "token" && (!tx.zapPubkey || !tx.zapComment),
  );
  if (candidates.length === 0) return locallyEnriched;

  const timestamps = candidates
    .map((tx) => tx.timestamp)
    .filter((ts) => ts > 0);
  if (timestamps.length === 0) return locallyEnriched;

  const minTs = Math.max(0, Math.min(...timestamps) - 300);
  const maxTs = Math.max(...timestamps) + 300;
  const now = Date.now();

  if (
    !options.forceRefresh &&
    receiptCache &&
    receiptCache.pubkey === myPubkey &&
    now - receiptCache.fetchedAt < RECEIPT_CACHE_TTL_MS &&
    receiptCache.since <= minTs &&
    receiptCache.until >= maxTs
  ) {
    return matchZapReceiptsToTransactions(
      locallyEnriched,
      receiptCache.receipts,
    );
  }

  const needsIncoming = candidates.some((tx) => tx.type === "incoming");
  const needsOutgoing = candidates.some((tx) => tx.type === "outgoing");

  try {
    const discovery = await getDiscoveryRelayUrls([myPubkey]).catch(
      () => DEFAULT_RELAYS,
    );
    const relayUrls = Array.from(new Set([...discovery, ...DEFAULT_RELAYS]));
    const queryLimit = Math.min(200, Math.max(60, candidates.length * 4));

    const queries: Promise<Array<{ id?: string; tags: string[][]; created_at?: number }>>[] = [];
    if (needsIncoming) {
      queries.push(
        fetchEvents(
          { kinds: [9735], "#p": [myPubkey], since: minTs, until: maxTs, limit: queryLimit },
          { relayUrls, timeoutMs: 4500 },
        ).catch(() => []),
      );
    }
    if (needsOutgoing) {
      queries.push(
        fetchEvents(
          { kinds: [9735], "#P": [myPubkey], since: minTs, until: maxTs, limit: queryLimit },
          { relayUrls, timeoutMs: 4500 },
        ).catch(() => []),
      );
    }

    const batches = await Promise.all(queries);
    const seenIds = new Set<string>();
    const parsed: ParsedZapReceipt[] = [];

    for (const batch of batches) {
      for (const ev of batch) {
        if (ev.id) {
          if (seenIds.has(ev.id)) continue;
          seenIds.add(ev.id);
        }
        const receipt = parseZapReceipt(ev, myPubkey);
        if (receipt) parsed.push(receipt);
      }
    }

    // Merge with any previously cached receipts for the same user
    const prior =
      receiptCache && receiptCache.pubkey === myPubkey
        ? receiptCache.receipts
        : [];
    const mergedReceipts = [...parsed, ...prior];
    receiptCache = {
      pubkey: myPubkey,
      fetchedAt: now,
      since:
        receiptCache && receiptCache.pubkey === myPubkey
          ? Math.min(receiptCache.since, minTs)
          : minTs,
      until:
        receiptCache && receiptCache.pubkey === myPubkey
          ? Math.max(receiptCache.until, maxTs)
          : maxTs,
      receipts: mergedReceipts,
    };

    return matchZapReceiptsToTransactions(locallyEnriched, mergedReceipts);
  } catch {
    return locallyEnriched;
  }
}

// --- Display name & handle formatting ---

export function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 10)}…${npub.slice(-4)}`;
  } catch {
    return `${pubkey.slice(0, 8)}…`;
  }
}

/**
 * Format a Nostr counterparty's display name and secondary handle (`nip05` or `@name`).
 */
export function formatWalletCounterparty(
  profile:
    | { displayName?: string; name?: string; nip05?: string }
    | undefined,
  pubkey: string,
): { primary: string; handle?: string } {
  const displayName = profile?.displayName?.trim() || "";
  const name = profile?.name?.trim() || "";
  const rawNip05 = profile?.nip05?.trim() || "";
  const cleanNip05 = rawNip05.startsWith("_@") ? rawNip05.slice(2) : rawNip05;

  const primary = displayName || name || shortNpub(pubkey);

  let handle: string | undefined;
  if (cleanNip05 && cleanNip05.toLowerCase() !== primary.toLowerCase()) {
    handle = cleanNip05;
  } else if (
    displayName &&
    name &&
    name.toLowerCase() !== displayName.toLowerCase()
  ) {
    handle = `@${name}`;
  } else if (!displayName && name) {
    handle = `@${name}`;
  }

  // Avoid showing `alice` and `@alice` as duplicates when no displayName/nip05 exists
  if (handle && handle.toLowerCase() === `@${primary.toLowerCase()}`) {
    handle = undefined;
  }

  return { primary, handle };
}
