/**
 * Zaps the two players sent each other during a game, for the end screen, the
 * result card and the game thread.
 *
 * Counts public zap receipts (kind 9735) tagged with the game's address, plus
 * the signed-in player's own local zap records for the game, so zaps from a
 * wallet that never published a receipt still count on the sender's side.
 */

import { fetchEvents, getDiscoveryRelayUrls } from "./client";
import { getGameThreadAddress, type GameThreadContext } from "./share";
import {
  extractBolt11AmountSats,
  loadLocalZapMetadata,
  paymentHashOf,
  type LocalZapMeta,
} from "../wallet/zapHistory";

export interface PlayerZapTotal {
  sats: number;
  count: number;
}

export interface GameZapTotals {
  sats: number;
  count: number;
  /** Keyed by the sender's lowercase hex pubkey. */
  bySender: Record<string, PlayerZapTotal>;
}

/** The parts of a zap receipt this module needs. */
interface ReceiptLike {
  id?: string;
  created_at?: number;
  tags: string[][];
}

export interface GameZap {
  id: string;
  /** Lowercase hex pubkeys. */
  sender: string;
  recipient: string;
  sats: number;
  comment?: string;
  /** Unix seconds; 0 when unknown. */
  createdAt: number;
  /** Posts the zap names, if any. */
  noteIds: string[];
  /** Known only from this browser, by an older version that didn't save the post. */
  noteUnknown?: boolean;
}

interface CountedZap {
  id?: string;
  comment?: string;
  createdAt?: number;
  noteIds?: string[];
  noteUnknown?: boolean;
  sender: string;
  recipient?: string;
  sats: number;
  paymentHash?: string;
  invoice?: string;
}

interface LocalZaps {
  me: string;
  records: LocalZapMeta[];
  gameId: string;
}

/** Sender, recipient and amount of a receipt, or null when it can't be read. */
export function readGameZapReceipt(event: ReceiptLike): CountedZap | null {
  const desc = event.tags.find((t) => t[0] === "description")?.[1];
  if (!desc) return null;
  let zapReq: { pubkey?: unknown; tags?: unknown; content?: unknown; created_at?: unknown };
  try {
    zapReq = JSON.parse(desc);
  } catch {
    return null;
  }
  if (typeof zapReq.pubkey !== "string") return null;
  const reqTags = Array.isArray(zapReq.tags) ? (zapReq.tags as string[][]) : [];

  const invoice = event.tags.find((t) => t[0] === "bolt11")?.[1]?.trim().toLowerCase();
  let sats = extractBolt11AmountSats(invoice);
  if (!sats) {
    const msats = parseInt(reqTags.find((t) => t[0] === "amount")?.[1] ?? "", 10);
    if (Number.isFinite(msats) && msats > 0) sats = Math.floor(msats / 1000);
  }
  if (!sats || sats <= 0) return null;

  const preimage = event.tags.find((t) => t[0] === "preimage")?.[1]?.trim().toLowerCase();
  const recipient =
    event.tags.find((t) => t[0] === "p")?.[1] ?? reqTags.find((t) => t[0] === "p")?.[1];
  const noteIds = [...event.tags, ...reqTags].filter((t) => t[0] === "e" && t[1]).map((t) => t[1]);
  return {
    id: event.id,
    comment: typeof zapReq.content === "string" ? zapReq.content.trim() || undefined : undefined,
    createdAt: typeof zapReq.created_at === "number" ? zapReq.created_at : event.created_at,
    noteIds: Array.from(new Set(noteIds)),
    sender: zapReq.pubkey.toLowerCase(),
    recipient: recipient?.toLowerCase(),
    sats,
    invoice: invoice || undefined,
    paymentHash: paymentHashOf({ invoice, preimage }),
  };
}

/**
 * Zaps between the two players, oldest first. Receipts are deduplicated by id and
 * payment; zaps to anyone else (or to yourself) are ignored. `local` adds the
 * signed-in player's own zaps to the opponent that have no public receipt.
 */
export function listGameZaps(
  receipts: ReceiptLike[],
  players: [string, string],
  local: LocalZaps | null = null,
): GameZap[] {
  const [a, b] = players.map((p) => p.toLowerCase());
  const other: Record<string, string> = { [a]: b, [b]: a };
  const seenIds = new Set<string>();
  const seenPayments = new Set<string>();
  const zaps: CountedZap[] = [];

  const paymentKeys = (z: { paymentHash?: string; invoice?: string }) =>
    [z.paymentHash, z.invoice].filter(Boolean) as string[];

  for (const ev of receipts) {
    if (ev.id) {
      if (seenIds.has(ev.id)) continue;
      seenIds.add(ev.id);
    }
    const z = readGameZapReceipt(ev);
    if (!z || !(z.sender in other) || z.recipient !== other[z.sender]) continue;
    const keys = paymentKeys(z);
    if (keys.some((k) => seenPayments.has(k))) continue;
    keys.forEach((k) => seenPayments.add(k));
    zaps.push(z);
  }

  if (local) {
    const me = local.me.toLowerCase();
    const opponent = other[me];
    if (opponent) {
      for (const r of local.records) {
        if (r.type !== "outgoing" || r.gameId !== local.gameId) continue;
        if (r.pubkey.toLowerCase() !== opponent || !(r.amountSats > 0)) continue;
        const z: CountedZap = {
          sender: me,
          comment: r.comment?.trim() || undefined,
          createdAt: r.timestamp,
          noteIds: r.noteId ? [r.noteId] : [],
          noteUnknown: r.noteId === undefined,
          sats: r.amountSats,
          paymentHash: paymentHashOf({ paymentHash: r.paymentHash, invoice: r.invoice, preimage: r.preimage }),
          invoice: r.invoice?.toLowerCase(),
        };
        const keys = paymentKeys(z);
        // Without a payment key there's no way to tell it from a receipt.
        if (keys.length === 0 || keys.some((k) => seenPayments.has(k))) continue;
        keys.forEach((k) => seenPayments.add(k));
        zaps.push(z);
      }
    }
  }

  return zaps
    .map((z, i) => ({
      id: z.id ?? z.paymentHash ?? z.invoice ?? `zap_${i}`,
      sender: z.sender,
      recipient: other[z.sender],
      sats: z.sats,
      comment: z.comment,
      createdAt: z.createdAt ?? 0,
      noteIds: z.noteIds ?? [],
      noteUnknown: z.noteUnknown || undefined,
    }))
    .sort((x, y) => x.createdAt - y.createdAt);
}

/** Totals for the zaps `listGameZaps` finds. */
export function summarizeGameZaps(
  receipts: ReceiptLike[],
  players: [string, string],
  local: LocalZaps | null = null,
): GameZapTotals {
  const totals: GameZapTotals = { sats: 0, count: 0, bySender: {} };
  for (const z of listGameZaps(receipts, players, local)) {
    totals.sats += z.sats;
    totals.count += 1;
    const t = (totals.bySender[z.sender] ??= { sats: 0, count: 0 });
    t.sats += z.sats;
    t.count += 1;
  }
  return totals;
}

async function fetchReceiptsAndLocal(
  context: GameThreadContext,
  myPubkey: string,
): Promise<[ReceiptLike[], [string, string], LocalZaps] | null> {
  const { gameId, playerOne, playerTwo } = context;
  if (!playerTwo) return null;
  const relayUrls = await getDiscoveryRelayUrls([playerOne, playerTwo]).catch(() => []);
  const receipts = await fetchEvents(
    { kinds: [9735], "#a": [getGameThreadAddress(gameId, playerOne)], limit: 500 },
    { relayUrls, timeoutMs: 5000 },
  ).catch(() => []);
  return [
    receipts,
    [playerOne, playerTwo],
    { me: myPubkey, records: loadLocalZapMetadata(myPubkey), gameId },
  ];
}

/** Fetch and total the zaps the two players sent each other in a game. */
export async function fetchGameZapTotals(
  context: GameThreadContext,
  myPubkey: string,
): Promise<GameZapTotals> {
  const found = await fetchReceiptsAndLocal(context, myPubkey);
  return found ? summarizeGameZaps(...found) : { sats: 0, count: 0, bySender: {} };
}

/** Fetch the zaps the two players sent each other in a game, oldest first. */
export async function fetchGameZaps(
  context: GameThreadContext,
  myPubkey: string,
): Promise<GameZap[]> {
  const found = await fetchReceiptsAndLocal(context, myPubkey);
  return found ? listGameZaps(...found) : [];
}

/**
 * The zaps that get their own line in the thread: those not already counted on
 * a post shown there. `myPostZaps` is what this browser remembers zapping on
 * each post, for telling older local records apart.
 */
export function zapsOutsidePosts(
  zaps: GameZap[],
  postIds: ReadonlySet<string>,
  myPostZaps: Readonly<Record<string, number>> = {},
): GameZap[] {
  const zappedOnPosts = Object.entries(myPostZaps)
    .filter(([id, sats]) => postIds.has(id) && sats > 0)
    .map(([, sats]) => sats);
  return zaps.filter((z) => {
    if (z.noteIds.some((id) => postIds.has(id))) return false;
    return !(z.noteUnknown && zappedOnPosts.some((sats) => sats >= z.sats));
  });
}

/** A zap's message without the game link that turn zaps carry. */
export function zapLineComment(comment: string | undefined): string {
  return (comment ?? "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
}
