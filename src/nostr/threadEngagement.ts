/**
 * Per-note engagement in game threads: fetching/aggregating reactions (NIP-25),
 * zaps (NIP-57), and reposts (NIP-18), plus publishing reposts and quote posts.
 */
import { assertCanWritePosts } from "../stores/anonymousStore";
import { imetaTag, type MediaAttachment } from "./moveCardPost";
import { nip19 } from "nostr-tools";
import {
  createEvent,
  fetchEvents,
  fetchUserReadRelays,
  getCurrentUser,
  getDiscoveryRelayUrls,
  publishEvent,
} from "./client";
import { writeRelayHints } from "./relayHints";
import { firstHint, hashtagTags, isRelayHint } from "./threadReply";
import { parseBolt11Amount } from "./zapReceipts";
import { mentionedPubkeys } from "../utils/mentions";

export interface ThreadNoteReaction {
  emoji: string;
  count: number;
  mine: boolean;
  pubkeys: string[];
}

export interface ThreadNoteZap {
  id: string;
  senderPubkey: string;
  amountSats: number;
  comment?: string;
  createdAt: number;
}

export interface NoteEngagement {
  reactions: ThreadNoteReaction[];
  zaps: ThreadNoteZap[];
  zapTotalSats: number;
  zapCount: number;
  myZapSats: number;
  repostCount: number;
  repostedByMe: boolean;
  reposters: string[];
}

export interface EngagementEventLike {
  id: string;
  kind?: number;
  pubkey: string;
  content: string;
  created_at?: number;
  tags: string[][];
}

export function emptyNoteEngagement(): NoteEngagement {
  return {
    reactions: [],
    zaps: [],
    zapTotalSats: 0,
    zapCount: 0,
    myZapSats: 0,
    repostCount: 0,
    repostedByMe: false,
    reposters: [],
  };
}

/** Normalize NIP-25 reaction content: "" or "+" becomes "❤️", "-" is skipped. */
export function normalizeReactionEmoji(content: string): string | null {
  const trimmed = content.trim();
  if (!trimmed || trimmed === "+") return "❤️";
  if (trimmed === "-") return null;
  return trimmed;
}

function targetEventIdFromTags(
  tags: string[][],
  postIdSet: Set<string>,
  preferLast: boolean,
): string | undefined {
  const eTags = tags.filter((t) => t[0] === "e" && typeof t[1] === "string" && t[1]);
  if (preferLast) {
    for (let i = eTags.length - 1; i >= 0; i--) {
      if (postIdSet.has(eTags[i][1])) return eTags[i][1];
    }
    return undefined;
  }
  for (const tag of eTags) {
    if (postIdSet.has(tag[1])) return tag[1];
  }
  return undefined;
}

/**
 * Aggregate kind 7 reactions, kind 9735 zap receipts, and kind 6 reposts
 * across a set of thread post IDs.
 */
export function aggregateThreadEngagement(
  events: EngagementEventLike[],
  postIds: string[],
  myPubkey?: string | null,
): Record<string, NoteEngagement> {
  const postIdSet = new Set(postIds);
  const me = myPubkey?.toLowerCase();

  const reactionMap = new Map<string, Map<string, Set<string>>>();
  const zapMap = new Map<string, Map<string, ThreadNoteZap>>();
  const repostMap = new Map<string, Set<string>>();

  for (const ev of events) {
    if (!ev.id) continue;
    const tags = Array.isArray(ev.tags) ? ev.tags : [];

    if (ev.kind === 7) {
      const targetId = targetEventIdFromTags(tags, postIdSet, true);
      if (!targetId || !ev.pubkey) continue;
      const emoji = normalizeReactionEmoji(ev.content || "");
      if (!emoji) continue;
      let byEmoji = reactionMap.get(targetId);
      if (!byEmoji) {
        byEmoji = new Map();
        reactionMap.set(targetId, byEmoji);
      }
      let pubkeys = byEmoji.get(emoji);
      if (!pubkeys) {
        pubkeys = new Set();
        byEmoji.set(emoji, pubkeys);
      }
      pubkeys.add(ev.pubkey.toLowerCase());
      continue;
    }

    if (ev.kind === 6) {
      const targetId = targetEventIdFromTags(tags, postIdSet, false);
      if (!targetId || !ev.pubkey) continue;
      let reposters = repostMap.get(targetId);
      if (!reposters) {
        reposters = new Set();
        repostMap.set(targetId, reposters);
      }
      reposters.add(ev.pubkey.toLowerCase());
      continue;
    }

    if (ev.kind === 9735) {
      const descriptionTag = tags.find((t) => t[0] === "description");
      if (!descriptionTag?.[1]) continue;
      try {
        const zapRequest = JSON.parse(descriptionTag[1]) as {
          pubkey?: string;
          content?: string;
          tags?: string[][];
        };
        const reqTags = Array.isArray(zapRequest.tags) ? zapRequest.tags : [];
        const targetId =
          targetEventIdFromTags(tags, postIdSet, false) ??
          targetEventIdFromTags(reqTags, postIdSet, false);
        if (!targetId) continue;

        let amountSats: number | undefined;
        const bolt11Tag = tags.find((t) => t[0] === "bolt11");
        if (bolt11Tag?.[1]) {
          amountSats = parseBolt11Amount(bolt11Tag[1]);
        }
        if (!amountSats) {
          const amountTag = reqTags.find((t) => t[0] === "amount");
          if (amountTag?.[1]) {
            const parsed = Math.floor(parseInt(amountTag[1], 10) / 1000);
            if (Number.isFinite(parsed) && parsed > 0) amountSats = parsed;
          }
        }
        if (!amountSats || amountSats <= 0) continue;

        const senderPubkey = (zapRequest.pubkey || "").toLowerCase();
        const comment = (zapRequest.content || "").trim() || undefined;
        let byId = zapMap.get(targetId);
        if (!byId) {
          byId = new Map();
          zapMap.set(targetId, byId);
        }
        if (!byId.has(ev.id)) {
          byId.set(ev.id, {
            id: ev.id,
            senderPubkey,
            amountSats,
            comment,
            createdAt: ev.created_at || 0,
          });
        }
      } catch {
        // Ignore malformed zap receipts
      }
    }
  }

  const out: Record<string, NoteEngagement> = {};
  for (const postId of postIds) {
    const byEmoji = reactionMap.get(postId);
    const byZapId = zapMap.get(postId);
    const repostersSet = repostMap.get(postId);
    if (!byEmoji && !byZapId && !repostersSet) continue;

    const reactions: ThreadNoteReaction[] = byEmoji
      ? Array.from(byEmoji.entries())
          .map(([emoji, pubkeys]) => ({
            emoji,
            count: pubkeys.size,
            mine: Boolean(me && pubkeys.has(me)),
            pubkeys: Array.from(pubkeys),
          }))
          .sort((a, b) => {
            if (b.count !== a.count) return b.count - a.count;
            if (a.emoji === "❤️") return -1;
            if (b.emoji === "❤️") return 1;
            return 0;
          })
      : [];

    const zaps: ThreadNoteZap[] = byZapId
      ? Array.from(byZapId.values()).sort((a, b) => {
          if (b.amountSats !== a.amountSats) return b.amountSats - a.amountSats;
          return b.createdAt - a.createdAt;
        })
      : [];

    let zapTotalSats = 0;
    let myZapSats = 0;
    for (const zap of zaps) {
      zapTotalSats += zap.amountSats;
      if (me && zap.senderPubkey === me) {
        myZapSats += zap.amountSats;
      }
    }

    const reposters = repostersSet ? Array.from(repostersSet) : [];
    out[postId] = {
      reactions,
      zaps,
      zapTotalSats,
      zapCount: zaps.length,
      myZapSats,
      repostCount: reposters.length,
      repostedByMe: Boolean(me && repostersSet?.has(me)),
      reposters,
    };
  }

  return out;
}

/**
 * Fetch reactions (kind 7), zap receipts (kind 9735), and reposts (kind 6)
 * for all posts in a game thread.
 */
export async function fetchThreadEngagement(
  postIds: string[],
  options: {
    authors?: string[];
    relayHint?: string;
    myPubkey?: string | null;
  } = {},
): Promise<Record<string, NoteEngagement>> {
  const uniqueIds = Array.from(new Set(postIds.filter(Boolean)));
  if (uniqueIds.length === 0) return {};

  const discovery = options.authors?.length
    ? await getDiscoveryRelayUrls(options.authors).catch(() => [])
    : [];
  const relayUrls =
    options.relayHint && isRelayHint(options.relayHint)
      ? Array.from(new Set([...discovery, options.relayHint]))
      : discovery;

  const events = await fetchEvents(
    {
      kinds: [6, 7, 9735],
      "#e": uniqueIds,
      limit: 400,
    },
    { relayUrls: relayUrls.length > 0 ? relayUrls : undefined, timeoutMs: 5000 },
  );

  return aggregateThreadEngagement(
    events.map((ev) => ({
      id: ev.id,
      kind: ev.kind,
      pubkey: ev.pubkey,
      content: ev.content,
      created_at: ev.created_at,
      tags: ev.tags,
    })),
    uniqueIds,
    options.myPubkey,
  );
}

/** Optimistically add a local reaction to a post's aggregated engagement. */
export function applyOptimisticReaction(
  prev: NoteEngagement | undefined,
  emoji: string,
  myPubkey: string,
): NoteEngagement {
  const base = prev ?? emptyNoteEngagement();
  const me = myPubkey.toLowerCase();
  const idx = base.reactions.findIndex((r) => r.emoji === emoji);
  if (idx >= 0) {
    const existing = base.reactions[idx];
    if (existing.mine) return base;
    const nextReactions = base.reactions.map((r, i) =>
      i === idx
        ? {
            ...r,
            count: r.count + 1,
            mine: true,
            pubkeys: r.pubkeys.includes(me) ? r.pubkeys : [...r.pubkeys, me],
          }
        : r,
    );
    return { ...base, reactions: nextReactions };
  }
  return {
    ...base,
    reactions: [
      ...base.reactions,
      { emoji, count: 1, mine: true, pubkeys: [me] },
    ],
  };
}

/** Optimistically add a local zap to a post's aggregated engagement. */
export function applyOptimisticZap(
  prev: NoteEngagement | undefined,
  zap: { senderPubkey: string; amountSats: number; comment?: string },
): NoteEngagement {
  const base = prev ?? emptyNoteEngagement();
  const entry: ThreadNoteZap = {
    id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    senderPubkey: zap.senderPubkey.toLowerCase(),
    amountSats: zap.amountSats,
    comment: zap.comment?.trim() || undefined,
    createdAt: Math.floor(Date.now() / 1000),
  };
  const nextZaps = [entry, ...base.zaps].sort((a, b) => {
    if (b.amountSats !== a.amountSats) return b.amountSats - a.amountSats;
    return b.createdAt - a.createdAt;
  });
  return {
    ...base,
    zaps: nextZaps,
    zapTotalSats: base.zapTotalSats + zap.amountSats,
    zapCount: base.zapCount + 1,
    myZapSats: base.myZapSats + zap.amountSats,
  };
}

/** Optimistically mark a post as reposted by the signed-in user. */
export function applyOptimisticRepost(
  prev: NoteEngagement | undefined,
  myPubkey: string,
): NoteEngagement {
  const base = prev ?? emptyNoteEngagement();
  if (base.repostedByMe) return base;
  const me = myPubkey.toLowerCase();
  return {
    ...base,
    repostCount: base.repostCount + 1,
    repostedByMe: true,
    reposters: base.reposters.includes(me) ? base.reposters : [...base.reposters, me],
  };
}

export interface NoteActionTarget {
  id: string;
  pubkey: string;
  relay?: string;
  authorRelay?: string;
  rawEvent?: string;
}

/** Build NIP-18 kind 6 repost tags for a kind 1 note. */
export function buildRepostTags(target: NoteActionTarget): string[][] {
  const hint = firstHint(target.authorRelay, target.relay);
  return [
    ["e", target.id, hint],
    hint ? ["p", target.pubkey, hint] : ["p", target.pubkey],
    ["k", "1"],
  ];
}

/** Publish a NIP-18 kind 6 repost; rejects when no relay accepts it. */
export async function publishRepost(
  target: NoteActionTarget,
): Promise<{ eventId?: string; relays: string[] }> {
  const [readRelays, hintFor] = await Promise.all([
    fetchUserReadRelays(target.pubkey).catch(() => [] as string[]),
    writeRelayHints([target.pubkey]),
  ]);
  const tags = buildRepostTags({ ...target, authorRelay: hintFor(target.pubkey) });
  const event = createEvent(6, target.rawEvent ?? "", tags);
  const confirmed = await publishEvent(event, {
    additionalRelays: readRelays.slice(0, 6),
  });
  if (confirmed.size === 0) throw new Error("No relay accepted the repost");
  return {
    eventId: event.id,
    relays: Array.from(confirmed).map((r) => r.url),
  };
}

const HEX_64_RE = /^[0-9a-f]{64}$/i;

/**
 * Build content and NIP-18/NIP-27 tags for a standalone quote post (kind 1).
 * Intentionally omits the game's `a` tag so quote posts do not alter the
 * game thread's reply chain.
 */
export function buildQuotePost(options: {
  text: string;
  target: NoteActionTarget;
  selfPubkey?: string;
}): { content: string; tags: string[][] } {
  const { target, selfPubkey } = options;
  const hint = firstHint(target.authorRelay, target.relay);
  const nevent = nip19.neventEncode({
    id: target.id,
    relays: hint ? [hint] : undefined,
    author: HEX_64_RE.test(target.pubkey) ? target.pubkey.toLowerCase() : undefined,
  });
  const nostrRef = `nostr:${nevent}`;
  const trimmed = options.text.trim();
  const content = !trimmed
    ? nostrRef
    : trimmed.includes(nostrRef)
      ? trimmed
      : `${trimmed}\n\n${nostrRef}`;

  const qTag = ["q", target.id, hint];
  if (HEX_64_RE.test(target.pubkey)) {
    qTag.push(target.pubkey.toLowerCase());
  }

  const tags: string[][] = [qTag];
  const self = selfPubkey?.toLowerCase();
  const pSet = new Set<string>();
  const addPubkey = (pk?: string) => {
    if (pk && HEX_64_RE.test(pk) && pk.toLowerCase() !== self) {
      pSet.add(pk.toLowerCase());
    }
  };
  addPubkey(target.pubkey);
  for (const pk of mentionedPubkeys(trimmed)) addPubkey(pk);
  for (const pk of pSet) {
    tags.push(["p", pk]);
  }

  tags.push(["t", "wordswithzaps"]);
  for (const t of hashtagTags(trimmed)) {
    if (t[1] !== "wordswithzaps") tags.push(t);
  }
  tags.push(["client", "Words With Zaps"]);

  return { content, tags };
}

/** Publish a standalone kind 1 quote post referencing a thread note. */
export async function publishQuotePost(options: {
  text: string;
  target: NoteActionTarget;
  /** Images already linked in `text`. */
  media?: MediaAttachment[];
}): Promise<{ eventId?: string; relays: string[] }> {
  const selfPubkey = getCurrentUser()?.pubkey;
  assertCanWritePosts(selfPubkey);
  const [readRelays, hintFor] = await Promise.all([
    fetchUserReadRelays(options.target.pubkey).catch(() => [] as string[]),
    writeRelayHints([options.target.pubkey]),
  ]);
  const { content, tags } = buildQuotePost({
    text: options.text,
    target: { ...options.target, authorRelay: hintFor(options.target.pubkey) },
    selfPubkey,
  });
  const event = createEvent(1, content, [...tags, ...(options.media ?? []).map(imetaTag)]);
  const confirmed = await publishEvent(event, {
    additionalRelays: readRelays.slice(0, 6),
  });
  if (confirmed.size === 0) throw new Error("No relay accepted the quote post");
  return {
    eventId: event.id,
    relays: Array.from(confirmed).map((r) => r.url),
  };
}
