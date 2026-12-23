import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { nip19 } from "nostr-tools";
import {
  TbBolt,
  TbBoltFilled,
  TbCornerUpLeft,
  TbHeart,
  TbHeartFilled,
  TbMessageCircle,
  TbMessageCircleFilled,
  TbQuote,
  TbRepeat,
} from "react-icons/tb";
import Modal from "./Modal";
import UserAvatar from "./UserAvatar";
import { fetchProfile } from "../nostr/profiles";
import { useIsAnonymous } from "../stores/anonymousStore";
import ThreadComposer from "./ThreadComposer";
import NoteLink from "./NoteLink";
import NoteZapForm from "./NoteZapForm";
import ProfileOverlay from "./ProfileOverlay";
import { EmojiButton, EmojiPanel } from "./EmojiPicker";
import {
  fetchGameThreadPosts,
  getGameThreadAddress,
  publishShareMessage,
  publishThreadReply,
  type GameThreadContext,
  type GameThreadPost,
  type GameThreadState,
} from "../nostr/share";
import {
  fetchGameZaps,
  zapLineComment,
  zapsOutsidePosts,
  type GameZap,
} from "../nostr/gameZapTotals";
import { QUICK_REACTIONS, publishReaction } from "../nostr/reactions";
import { judgeNotes, loadSpamModel, spamModelReady } from "../nostr/spam";
import {
  applyOptimisticReaction,
  applyOptimisticRepost,
  applyOptimisticZap,
  fetchThreadEngagement,
  publishQuotePost,
  publishRepost,
  type NoteEngagement,
} from "../nostr/threadEngagement";
import {
  forgetReaction,
  forgetRepost,
  getNoteActions,
  recordReaction,
  recordRepost,
  subscribeToNoteActions,
  syncZap,
} from "../stores/noteActionsStore";
import { withoutMuted } from "../utils/threadModeration";
import { parentOf } from "../nostr/threadReply";
import type { MediaAttachment } from "../nostr/moveCardPost";
import { imageAlts, isBlockLink, splitNoteContent, trimAroundBlocks } from "../utils/noteContent";
import { nostrClientById, noteLinkIn } from "../utils/nostrClients";
import { getDefaultNostrClient, subscribeAppSettings } from "../settings/appSettings";
import type { NostrProfile } from "../types/nostr";
import type { GameScorePreview } from "../utils/userGames";
import { getModeration, subscribeToModeration } from "../stores/moderationStore";
import "./GameThreadModal.css";

interface GameThreadModalProps {
  open: boolean;
  onClose: () => void;
  gameContext?: GameThreadContext;
  currentGameScore?: GameScorePreview | null;
  gameThread: GameThreadState | null;
  myPubkey: string;
  opponentPubkey?: string;
  onThreadUpdated: (thread: GameThreadState) => void;
  onToast?: (message: string, tone?: "success" | "error" | "info") => void;
  /** Opens at this post, centered and highlighted, instead of the newest. */
  focusPostId?: string;
}

/** How long a post opened from a notification stays highlighted. */
const FOCUS_HIGHLIGHT_MS = 2400;

type ThreadPostView = GameThreadPost & { pending?: boolean };
type ComposeTarget =
  | { kind: "reply"; post: ThreadPostView }
  | { kind: "quote"; post: ThreadPostView };
type OpenPostTray = { postId: string; kind: "react" | "zap" | "repost" };

function formatWhen(createdAt: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - createdAt);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(createdAt * 1000).toLocaleDateString();
}

function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 10)}…${npub.slice(-4)}`;
  } catch {
    return `${pubkey.slice(0, 8)}…`;
  }
}

export function GameThreadModal({
  open,
  onClose,
  gameContext,
  currentGameScore,
  gameThread,
  myPubkey,
  opponentPubkey,
  onThreadUpdated,
  onToast,
  focusPostId,
}: GameThreadModalProps) {
  const isAnonymous = useIsAnonymous(myPubkey);
  const nostrClientId = useSyncExternalStore(subscribeAppSettings, getDefaultNostrClient);
  const { follows, mute } = useSyncExternalStore(subscribeToModeration, getModeration);
  const noteActions = useSyncExternalStore(subscribeToNoteActions, () =>
    getNoteActions(myPubkey),
  );
  const [allPosts, setPosts] = useState<ThreadPostView[]>([]);
  const [spamModel, setSpamModel] = useState<"unloaded" | "ready" | "unavailable">(() =>
    spamModelReady() ? "ready" : "unloaded",
  );
  // Follows whether the opened post is in there until you open or close it.
  const [spamToggled, setSpamToggled] = useState<boolean | null>(null);
  const [gameZaps, setGameZaps] = useState<GameZap[]>([]);
  const [engagement, setEngagement] = useState<Record<string, NoteEngagement>>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<Record<string, NostrProfile | null>>(
    {},
  );
  const [composeTarget, setComposeTarget] = useState<ComposeTarget | null>(null);
  const [openTray, setOpenTray] = useState<OpenPostTray | null>(null);
  const [customEmojiFor, setCustomEmojiFor] = useState<string | null>(null);
  const [expandedZaps, setExpandedZaps] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<{ postId: string; text: string } | null>(
    null,
  );
  const [repostingId, setRepostingId] = useState<string | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  // The post to bring into view, until it's shown and you take over scrolling.
  const focusRef = useRef<string | undefined>(undefined);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [profileFor, setProfileFor] = useState<string | null>(null);
  const engagementSeqRef = useRef(0);

  // Muted posts are gone. Strangers' posts that nspam takes for spam move to a
  // collapsed group. You, the players and people you follow are never judged.
  const playerOne = gameContext?.playerOne;
  const playerTwo = gameContext?.playerTwo;
  const { unmutedPosts, strangerPosts } = useMemo(() => {
    const players = new Set(
      [playerOne, playerTwo, opponentPubkey].filter((pk): pk is string => !!pk),
    );
    const unmuted = withoutMuted(allPosts, mute, myPubkey, players);
    return {
      unmutedPosts: unmuted,
      strangerPosts: unmuted.filter(
        (p) => p.pubkey !== myPubkey && !players.has(p.pubkey) && !follows?.has(p.pubkey),
      ),
    };
  }, [allPosts, mute, myPubkey, playerOne, playerTwo, opponentPubkey, follows]);
  const needsSpamModel = open && spamModel === "unloaded" && strangerPosts.length > 0;
  useEffect(() => {
    if (!needsSpamModel) return;
    let live = true;
    loadSpamModel().then((ok) => {
      if (live) setSpamModel(ok ? "ready" : "unavailable");
    });
    return () => {
      live = false;
    };
  }, [needsSpamModel]);
  // Who each post answers. The post itself names its author best; the tag's
  // word for it stands in when that post isn't here.
  const repliesTo = useMemo(() => {
    const authorOf = new Map(allPosts.map((p) => [p.id, p.pubkey]));
    const out = new Map<string, { id: string; pubkey: string }>();
    for (const post of allPosts) {
      const parent = parentOf(post.tags);
      if (!parent) continue;
      const pubkey = authorOf.get(parent.id) ?? parent.pubkey;
      // Adding to your own last post isn't answering anyone.
      if (pubkey && pubkey !== post.pubkey) out.set(post.id, { id: parent.id, pubkey });
    }
    return out;
  }, [allPosts]);
  const { posts, spamPosts } = useMemo(() => {
    const spamIds =
      spamModel === "ready"
        ? judgeNotes(strangerPosts.map((p) => ({ ...p, kind: 1 })))
        : new Set<string>();
    return {
      posts: unmutedPosts.filter((p) => !spamIds.has(p.id)),
      spamPosts: unmutedPosts.filter((p) => spamIds.has(p.id)),
    };
  }, [unmutedPosts, strangerPosts, spamModel]);
  // Links from strangers aren't live until they've been checked.
  const uncheckedIds = useMemo(
    () => new Set(spamModel === "unloaded" ? strangerPosts.map((p) => p.id) : []),
    [spamModel, strangerPosts],
  );
  const showSpam = spamToggled ?? spamPosts.some((p) => p.id === focusPostId);

  // Everyone in the thread, newest poster first, as the first @mention picks.
  const mentionCandidates = useMemo(() => {
    const order: string[] = [];
    for (const post of [...posts].reverse()) {
      if (post.pubkey !== myPubkey && !order.includes(post.pubkey)) order.push(post.pubkey);
    }
    if (opponentPubkey && !order.includes(opponentPubkey)) order.push(opponentPubkey);
    return order.map((pk) => profiles[pk]).filter((p): p is NostrProfile => !!p);
  }, [posts, profiles, myPubkey, opponentPubkey]);
  const requestedProfiles = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const threadRef = useRef(gameThread);
  threadRef.current = gameThread;

  const gameAddress = useMemo(
    () =>
      gameContext
        ? getGameThreadAddress(gameContext.gameId, gameContext.playerOne)
        : undefined,
    [gameContext],
  );

  const loadEngagement = useCallback(
    (targetPosts: ThreadPostView[], thread: GameThreadState | null) => {
      const ids = targetPosts.filter((p) => !p.pending).map((p) => p.id);
      if (ids.length === 0) return;
      const authors = Array.from(
        new Set(
          [
            gameContext?.playerOne,
            gameContext?.playerTwo,
            ...targetPosts.map((p) => p.pubkey),
          ].filter(Boolean) as string[],
        ),
      );
      const seq = ++engagementSeqRef.current;
      fetchThreadEngagement(ids, {
        authors,
        relayHint: thread?.relayHint,
        myPubkey,
      })
        .then((next) => {
          if (mountedRef.current && engagementSeqRef.current === seq) {
            setEngagement(next);
            if (myPubkey) {
              for (const [postId, stats] of Object.entries(next)) {
                if (stats.myZapSats > 0) {
                  syncZap(myPubkey, postId, stats.myZapSats);
                }
              }
            }
          }
        })
        .catch(() => {
          // Non-fatal: keep existing engagement state
        });
    },
    [gameContext?.playerOne, gameContext?.playerTwo, myPubkey],
  );

  const load = useCallback(async () => {
    if (!gameContext) return;
    setLoading(true);
    setLoadError(null);
    // Zaps are extra: posts never wait on them or fail with them.
    fetchGameZaps(gameContext, myPubkey)
      .then((zaps) => {
        if (mountedRef.current) setGameZaps(zaps);
      })
      .catch(() => {});
    try {
      const result = await fetchGameThreadPosts(gameContext, threadRef.current);
      setPosts((prev) => {
        // Keep optimistic posts the relays haven't returned yet.
        const ids = new Set(result.posts.map((p) => p.id));
        const stillPending = prev.filter((p) => p.pending && !ids.has(p.id));
        return [...result.posts, ...stillPending];
      });
      if (result.thread) onThreadUpdated(result.thread);
      loadEngagement(result.posts, result.thread ?? threadRef.current);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't load the thread");
    } finally {
      setLoading(false);
    }
  }, [gameContext, loadEngagement, myPubkey, onThreadUpdated]);

  useEffect(() => {
    if (open) {
      void load();
    } else {
      setOpenTray(null);
      setCustomEmojiFor(null);
      setActionError(null);
      setSpamToggled(null);
    }
  }, [open, load]);

  // Posts and the zaps that aren't on one, in the order they happened.
  const zapLines = useMemo(
    () => zapsOutsidePosts(gameZaps, new Set(unmutedPosts.map((p) => p.id)), noteActions.zaps),
    [gameZaps, unmutedPosts, noteActions.zaps],
  );
  const timeline = useMemo(() => {
    const items: ({ zap: GameZap } | { post: ThreadPostView })[] = [];
    let next = 0;
    for (const post of posts) {
      while (next < zapLines.length && zapLines[next].createdAt < post.created_at) {
        items.push({ zap: zapLines[next++] });
      }
      items.push({ post });
    }
    for (; next < zapLines.length; next++) items.push({ zap: zapLines[next] });
    return items;
  }, [posts, zapLines]);
  // Until the posts are in, there's no telling which zaps belong to one.
  const showList = unmutedPosts.length > 0 || !loading;

  // Fetch names and avatars for everyone in the thread, including mentions and zappers.
  useEffect(() => {
    const wanted = new Set<string>();
    for (const zap of zapLines) wanted.add(zap.sender).add(zap.recipient);
    for (const post of unmutedPosts) {
      wanted.add(post.pubkey);
      const answered = repliesTo.get(post.id);
      if (answered) wanted.add(answered.pubkey);
      for (const seg of splitNoteContent(post.content)) {
        if (seg.type === "mention") wanted.add(seg.pubkey);
      }
      const stats = engagement[post.id];
      if (stats) {
        for (const z of stats.zaps) {
          if (z.senderPubkey) wanted.add(z.senderPubkey);
        }
      }
    }
    for (const pk of wanted) {
      if (requestedProfiles.current.has(pk)) continue;
      requestedProfiles.current.add(pk);
      fetchProfile(pk)
        .then((profile) => {
          if (mountedRef.current && profile) {
            setProfiles((prev) => ({ ...prev, [pk]: profile }));
          }
        })
        .catch(() => {});
    }
  }, [unmutedPosts, engagement, zapLines, repliesTo]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Opens at the newest post and stays there as posts, names and images load,
  // until you scroll up to read; scrolling back down (or posting) re-pins it.
  // Opened at a post (from a notification), it holds that post centered
  // instead, once it has loaded, until you scroll, tap or type.
  // The modal renders a moment after `open`, so this waits for the list.
  useEffect(() => {
    if (!open) return;
    pinnedRef.current = true;
    focusRef.current = focusPostId;
    let highlighted = false;
    let highlightTimer = 0;
    let scroller: HTMLElement | null = null;
    let observer: ResizeObserver | null = null;
    let frame = 0;
    // Where the view was last left. The scroll event from our own jump lands
    // a frame later, when names and images may have made the list taller, so
    // "far from the bottom" alone would read as you scrolling away. Only a
    // move up from where it was counts as leaving.
    let lastTop = 0;
    const onScroll = () => {
      if (!scroller) return;
      const top = scroller.scrollTop;
      if (scroller.scrollHeight - top - scroller.clientHeight < 48) pinnedRef.current = true;
      else if (top < lastTop - 4) pinnedRef.current = false;
      lastTop = top;
    };
    const release = () => {
      focusRef.current = undefined;
    };
    const centerFocus = (): boolean => {
      const id = focusRef.current;
      if (!scroller || !id) return false;
      const post = scroller.querySelector<HTMLElement>(`[data-post-id="${CSS.escape(id)}"]`);
      if (!post) return false;
      const offset = post.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const centered = scroller.scrollTop + offset - (scroller.clientHeight - post.offsetHeight) / 2;
      scroller.scrollTop = Math.max(0, centered);
      lastTop = scroller.scrollTop;
      pinnedRef.current = false;
      if (!highlighted) {
        highlighted = true;
        setHighlightId(id);
        highlightTimer = window.setTimeout(() => setHighlightId(null), FOCUS_HIGHLIGHT_MS);
      }
      return true;
    };
    const stick = () => {
      if (!scroller) return;
      if (centerFocus()) return;
      if (!pinnedRef.current) return;
      scroller.scrollTop = scroller.scrollHeight;
      lastTop = scroller.scrollTop;
    };
    const attach = () => {
      const end = listEndRef.current;
      scroller = end?.closest<HTMLElement>(".thread-scroll") ?? null;
      if (!end || !scroller) {
        frame = requestAnimationFrame(attach);
        return;
      }
      stick();
      scroller.addEventListener("scroll", onScroll, { passive: true });
      for (const type of ["wheel", "touchstart", "pointerdown", "keydown"] as const) {
        scroller.addEventListener(type, release, { passive: true });
      }
      observer = new ResizeObserver(stick);
      for (const child of Array.from(scroller.children)) observer.observe(child);
    };
    attach();
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(highlightTimer);
      setHighlightId(null);
      observer?.disconnect();
      scroller?.removeEventListener("scroll", onScroll);
      for (const type of ["wheel", "touchstart", "pointerdown", "keydown"] as const) {
        scroller?.removeEventListener(type, release);
      }
    };
  }, [open, focusPostId]);

  const nameFor = (pubkey: string) => {
    if (pubkey.toLowerCase() === myPubkey.toLowerCase()) return "You";
    const p = profiles[pubkey];
    return p?.displayName || p?.name || shortNpub(pubkey);
  };

  /** Bring another post in the thread into view and light it up for a moment. */
  const jumpTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(jumpTimer.current), []);
  const jumpToPost = (id: string) => {
    const scroller = listEndRef.current?.closest<HTMLElement>(".thread-scroll");
    const post = scroller?.querySelector<HTMLElement>(`[data-post-id="${CSS.escape(id)}"]`);
    if (!scroller || !post) return;
    pinnedRef.current = false;
    const offset = post.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroller.scrollTo({
      top: scroller.scrollTop + offset - Math.max(0, (scroller.clientHeight - post.offsetHeight) / 2),
      behavior: calm ? "auto" : "smooth",
    });
    setHighlightId(id);
    window.clearTimeout(jumpTimer.current);
    jumpTimer.current = window.setTimeout(() => setHighlightId(null), FOCUS_HIGHLIGHT_MS);
  };

  const toggleTray = (postId: string, kind: OpenPostTray["kind"]) => {
    setActionError(null);
    setCustomEmojiFor(null);
    setOpenTray((prev) =>
      prev?.postId === postId && prev.kind === kind ? null : { postId, kind },
    );
  };

  const toggleZapsExpanded = (postId: string) => {
    setExpandedZaps((prev) => {
      const next = new Set(prev);
      if (next.has(postId)) next.delete(postId);
      else next.add(postId);
      return next;
    });
  };

  const handleReact = useCallback(
    (post: ThreadPostView, emoji: string) => {
      if (!myPubkey) return;
      const prevReaction = noteActions.reactions[post.id];
      const prevEngagement = engagement[post.id];
      setActionError(null);
      setOpenTray(null);
      setCustomEmojiFor(null);
      recordReaction(myPubkey, post.id, emoji);
      setEngagement((prev) => ({
        ...prev,
        [post.id]: applyOptimisticReaction(prev[post.id], emoji, myPubkey),
      }));
      publishReaction(
        { id: post.id, pubkey: post.pubkey, relay: post.relay },
        emoji,
      ).catch((err) => {
        if (prevReaction) recordReaction(myPubkey, post.id, prevReaction);
        else forgetReaction(myPubkey, post.id);
        setEngagement((prev) => {
          const next = { ...prev };
          if (prevEngagement) next[post.id] = prevEngagement;
          else delete next[post.id];
          return next;
        });
        setActionError({
          postId: post.id,
          text: err instanceof Error ? err.message : "Couldn't send reaction",
        });
      });
    },
    [engagement, myPubkey, noteActions.reactions],
  );

  const handleRepost = useCallback(
    async (post: ThreadPostView) => {
      if (!myPubkey || repostingId === post.id) return;
      const alreadyReposted = Boolean(
        engagement[post.id]?.repostedByMe || noteActions.reposts[post.id],
      );
      if (alreadyReposted) {
        setOpenTray(null);
        return;
      }
      const prevEngagement = engagement[post.id];
      setActionError(null);
      setOpenTray(null);
      setRepostingId(post.id);
      recordRepost(myPubkey, post.id);
      setEngagement((prev) => ({
        ...prev,
        [post.id]: applyOptimisticRepost(prev[post.id], myPubkey),
      }));
      try {
        await publishRepost({
          id: post.id,
          pubkey: post.pubkey,
          relay: post.relay,
          rawEvent: post.rawEvent,
        });
        onToast?.("Reposted!", "success");
      } catch (err) {
        forgetRepost(myPubkey, post.id);
        setEngagement((prev) => {
          const next = { ...prev };
          if (prevEngagement) next[post.id] = prevEngagement;
          else delete next[post.id];
          return next;
        });
        setActionError({
          postId: post.id,
          text: err instanceof Error ? err.message : "Couldn't repost note",
        });
      } finally {
        setRepostingId((curr) => (curr === post.id ? null : curr));
      }
    },
    [engagement, myPubkey, noteActions.reposts, onToast, repostingId],
  );

  const handlePost = useCallback(
    async (text: string, media: MediaAttachment[]) => {
      if (composeTarget?.kind === "quote") {
        const targetPost = composeTarget.post;
        const result = await publishQuotePost({
          text,
          media,
          target: {
            id: targetPost.id,
            pubkey: targetPost.pubkey,
            relay: targetPost.relay,
            rawEvent: targetPost.rawEvent,
          },
        });
        onToast?.("Quote post published!", "success");
        return { relays: result.relays };
      }

      if (!gameContext) throw new Error("This game has no thread yet");
      let eventId: string | undefined;
      let relays: string[] = [];
      let tags: string[][] = [];
      if (composeTarget?.kind === "reply") {
        const replyTo = composeTarget.post;
        // Answer one post: it is the parent, its thread the root.
        const result = await publishThreadReply({
          text,
          media,
          parent: { id: replyTo.id, pubkey: replyTo.pubkey, tags: replyTo.tags },
          gameId: gameContext.gameId,
          gameAddress,
        });
        eventId = result.eventId;
        relays = result.relays;
        tags = result.tags;
      } else {
        const result = await publishShareMessage({
          text,
          media,
          shareMode: "public-thread",
          recipientPubkey: opponentPubkey || "",
          gameContext,
          gameThread: threadRef.current,
        });
        if (result.thread) onThreadUpdated(result.thread);
        eventId = result.eventId;
        relays = result.relays ?? [];
        tags = result.tags ?? [];
      }
      if (eventId && relays.length > 0) {
        const posted: ThreadPostView = {
          id: eventId,
          pubkey: myPubkey,
          content: text,
          created_at: Math.floor(Date.now() / 1000),
          tags,
          pending: true,
        };
        // Your own post always scrolls into view.
        pinnedRef.current = true;
        setPosts((prev) =>
          prev.some((p) => p.id === posted.id) ? prev : [...prev, posted],
        );
        onToast?.("Replied in the game thread", "success");
      }
      return { relays };
    },
    [composeTarget, gameAddress, gameContext, myPubkey, onThreadUpdated, onToast, opponentPubkey],
  );

  const rootId = gameThread?.rootEventId;
  const client = nostrClientById(nostrClientId);
  const rootLink = rootId
    ? noteLinkIn(client, {
        id: rootId,
        relays: gameThread?.relayHint ? [gameThread.relayHint] : undefined,
        author: gameThread?.rootAuthor,
      })
    : null;

  const composerDraftKey =
    composeTarget?.kind === "quote"
      ? `quote_${composeTarget.post.id}`
      : `game_${gameContext?.gameId ?? "none"}${composeTarget?.kind === "reply" ? `_${composeTarget.post.id}` : ""}`;

  const composerPlaceholder =
    composeTarget?.kind === "quote"
      ? `Add a comment to quote ${nameFor(composeTarget.post.pubkey)}…`
      : composeTarget?.kind === "reply"
        ? `Public reply to ${nameFor(composeTarget.post.pubkey)}…`
        : posts.length
          ? "Public reply in the thread…"
          : "Start the public game thread…";

  // Likely spam is only for reading: no live links, media or actions.
  const renderPost = (post: ThreadPostView, isSpam = false) => {
    const mine = post.pubkey === myPubkey;
    const plainLinks = isSpam || uncheckedIds.has(post.id);
    const alts = imageAlts(post.tags);
    const answered = repliesTo.get(post.id);
    const answeredHere = answered && posts.some((p) => p.id === answered.id);
    const answeredName =
      answered && (answered.pubkey === myPubkey ? "you" : nameFor(answered.pubkey));
    const stats = engagement[post.id];
    const localReaction = noteActions.reactions[post.id];
    const localZapSats = noteActions.zaps[post.id] ?? 0;
    const localReposted = Boolean(noteActions.reposts[post.id]);

    const reactions = stats?.reactions ?? [];
    const myReaction =
      localReaction || reactions.find((r) => r.mine)?.emoji;
    const displayReactions =
      localReaction && !reactions.some((r) => r.emoji === localReaction)
        ? [
            ...reactions,
            {
              emoji: localReaction,
              count: 1,
              mine: true,
              pubkeys: [myPubkey.toLowerCase()],
            },
          ]
        : reactions;

    const zapTotalSats = Math.max(stats?.zapTotalSats ?? 0, localZapSats);
    const zapCount = stats?.zapCount ?? (localZapSats > 0 ? 1 : 0);
    const zappedByMe = Boolean((stats?.myZapSats ?? 0) > 0 || localZapSats > 0);
    const repostCount = Math.max(
      stats?.repostCount ?? 0,
      localReposted ? 1 : 0,
    );
    const repostedByMe = Boolean(stats?.repostedByMe || localReposted);
    const zapsExpanded = expandedZaps.has(post.id);
    const activeTray = openTray?.postId === post.id ? openTray.kind : null;
    const replyingHere =
      composeTarget?.kind === "reply" && composeTarget.post.id === post.id;
    const quotingHere =
      composeTarget?.kind === "quote" && composeTarget.post.id === post.id;
    const hasEngagementRow =
      displayReactions.length > 0 || zapTotalSats > 0;

    return (
      <li
        key={post.id}
        data-post-id={post.id}
        className={`thread-post${mine ? " mine" : ""}${highlightId === post.id ? " focused" : ""}`}
      >
        <button
          type="button"
          className="thread-avatar-btn"
          aria-label={`View ${nameFor(post.pubkey)}'s profile`}
          title="View profile"
          onClick={() => setProfileFor(post.pubkey)}
        >
          <UserAvatar src={profiles[post.pubkey]?.picture} className="thread-avatar" />
        </button>
        <div className="thread-post-body">
          <div className="thread-post-meta">
            <button
              type="button"
              className="thread-author"
              onClick={() => setProfileFor(post.pubkey)}
            >
              {nameFor(post.pubkey)}
            </button>
            <span className="thread-when">
              {post.pending ? "Posted" : formatWhen(post.created_at)}
            </span>
          </div>
          {answered && (
            <div className="thread-reply-to">
              <TbCornerUpLeft aria-hidden />
              {answeredHere ? (
                <button
                  type="button"
                  title="Go to that post"
                  onClick={() => jumpToPost(answered.id)}
                >
                  Replying to <strong>{answeredName}</strong>
                </button>
              ) : (
                <span>
                  Replying to <strong>{answeredName}</strong>
                </span>
              )}
            </div>
          )}
          <div className="thread-content">
            {trimAroundBlocks(
              splitNoteContent(post.content),
              (url) => !plainLinks && isBlockLink(url),
            ).map((seg, i) =>
              seg.type === "text" ? (
                <span key={i}>{seg.text}</span>
              ) : seg.type === "link" ? (
                <NoteLink
                  key={i}
                  url={seg.url}
                  alt={alts.get(seg.url)}
                  linkify={!plainLinks}
                showMedia={!plainLinks}
                blur={post.pubkey !== myPubkey && !follows?.has(post.pubkey)}
                  currentGameId={gameContext?.gameId}
                  currentGameScore={currentGameScore}
                  resolveName={(pk) => profiles[pk]?.displayName || profiles[pk]?.name || undefined}
                />
              ) : (
                <button
                  key={i}
                  type="button"
                  className="thread-mention"
                  onClick={() => setProfileFor(seg.pubkey)}
                >
                  @{seg.pubkey === myPubkey ? "you" : nameFor(seg.pubkey)}
                </button>
              ),
            )}
          </div>

          {hasEngagementRow && !isSpam && (
            <div className="thread-engagement">
              {zapTotalSats > 0 && (
                <button
                  type="button"
                  className={`thread-engagement-pill zap${zapsExpanded ? " active" : ""}`}
                  aria-expanded={zapsExpanded}
                  title={
                    stats?.zaps.length
                      ? "Show received zaps"
                      : `${zapTotalSats.toLocaleString()} sats zapped`
                  }
                  onClick={() => {
                    if (stats?.zaps.length) toggleZapsExpanded(post.id);
                  }}
                >
                  <TbBoltFilled aria-hidden />
                  <span>
                    {zapTotalSats.toLocaleString()} sat
                    {zapTotalSats === 1 ? "" : "s"}
                    {zapCount > 1 ? ` · ${zapCount}` : ""}
                  </span>
                </button>
              )}
              {displayReactions.map((r) => (
                <button
                  key={r.emoji}
                  type="button"
                  className={`thread-engagement-pill reaction${r.mine ? " mine" : ""}`}
                  disabled={post.pending || r.mine}
                  title={
                    r.mine
                      ? `You reacted ${r.emoji}`
                      : `React with ${r.emoji}`
                  }
                  onClick={() => handleReact(post, r.emoji)}
                >
                  <span className="thread-engagement-emoji">{r.emoji}</span>
                  <span>{r.count}</span>
                </button>
              ))}
            </div>
          )}

          {zapsExpanded && stats && stats.zaps.length > 0 && (
            <ul className="thread-zaps-list" aria-label="Received zaps">
              {stats.zaps.map((z) => (
                <li key={z.id} className="thread-zap-row">
                  <button
                    type="button"
                    className="thread-zap-sender"
                    onClick={() => z.senderPubkey && setProfileFor(z.senderPubkey)}
                    disabled={!z.senderPubkey}
                  >
                    <UserAvatar
                      src={profiles[z.senderPubkey]?.picture}
                      className="thread-zap-avatar"
                    />
                    <span className="thread-zap-name">
                      {z.senderPubkey ? nameFor(z.senderPubkey) : "Someone"}
                    </span>
                  </button>
                  <span className="thread-zap-amount">
                    ⚡ {z.amountSats.toLocaleString()}
                  </span>
                  {z.comment && (
                    <span className="thread-zap-comment">
                      {z.comment.replace(/\s+/g, " ").trim()}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {!isSpam && !post.pending && (
            <div className="thread-post-actions">
              {!isAnonymous && (
                <button
                  type="button"
                  className={`thread-action${replyingHere ? " active" : ""}`}
                  aria-pressed={replyingHere}
                  aria-label={`Reply to ${nameFor(post.pubkey)}`}
                  title="Reply"
                  onClick={() => {
                    setOpenTray(null);
                    setComposeTarget(
                      replyingHere ? null : { kind: "reply", post },
                    );
                  }}
                >
                  {replyingHere ? <TbMessageCircleFilled /> : <TbMessageCircle />}
                </button>
              )}

              <button
                type="button"
                className={`thread-action${repostedByMe ? " lit" : ""}${activeTray === "repost" || quotingHere ? " active" : ""}`}
                aria-expanded={activeTray === "repost"}
                aria-label={
                  repostedByMe
                    ? "Reposted or quote post"
                    : "Repost or quote post"
                }
                title="Repost / Quote post"
                onClick={() => toggleTray(post.id, "repost")}
              >
                <TbRepeat />
                {repostCount > 0 && (
                  <span className="thread-action-count">
                    {repostCount.toLocaleString()}
                  </span>
                )}
              </button>

              <button
                type="button"
                className={`thread-action${myReaction ? " lit" : ""}${activeTray === "react" ? " active" : ""}`}
                aria-expanded={activeTray === "react"}
                aria-label={
                  myReaction
                    ? `You reacted ${myReaction}. React again`
                    : "React"
                }
                title={myReaction ? `You reacted ${myReaction}` : "React"}
                onClick={() => toggleTray(post.id, "react")}
              >
                {myReaction ? <TbHeartFilled /> : <TbHeart />}
                {myReaction && myReaction !== "❤️" && myReaction !== "+" && (
                  <span className="thread-action-emoji">{myReaction}</span>
                )}
              </button>

              {!mine && !isAnonymous && (
                <button
                  type="button"
                  className={`thread-action${zappedByMe ? " lit" : ""}${activeTray === "zap" ? " active" : ""}`}
                  aria-expanded={activeTray === "zap"}
                  aria-label={
                    zappedByMe
                      ? `You zapped this post. Zap ${nameFor(post.pubkey)} again`
                      : `Zap ${nameFor(post.pubkey)}`
                  }
                  title={
                    zappedByMe
                      ? `Zap ${nameFor(post.pubkey)} again`
                      : `Zap ${nameFor(post.pubkey)}`
                  }
                  onClick={() => toggleTray(post.id, "zap")}
                >
                  {zappedByMe ? <TbBoltFilled /> : <TbBolt />}
                  {zapTotalSats > 0 && (
                    <span className="thread-action-count">
                      {zapTotalSats.toLocaleString()}
                    </span>
                  )}
                </button>
              )}
            </div>
          )}

          {actionError?.postId === post.id && (
            <p className="thread-action-error">{actionError.text}</p>
          )}

          {activeTray === "repost" && (
            <div
              className="thread-repost-menu"
              role="group"
              aria-label="Repost or quote post"
            >
              <button
                type="button"
                className={`thread-repost-choice${repostedByMe ? " done" : ""}`}
                disabled={repostedByMe || repostingId === post.id}
                onClick={() => void handleRepost(post)}
              >
                <TbRepeat aria-hidden />
                <span>
                  {repostingId === post.id
                    ? "Reposting…"
                    : repostedByMe
                      ? "Reposted"
                      : "Repost"}
                </span>
              </button>
              {!isAnonymous && (
                <button
                  type="button"
                  className="thread-repost-choice"
                  onClick={() => {
                    setOpenTray(null);
                    setComposeTarget({ kind: "quote", post });
                  }}
                >
                  <TbQuote aria-hidden />
                  <span>Quote post</span>
                </button>
              )}
            </div>
          )}

          {activeTray === "react" && (
            <div className="thread-reactions-wrap">
              <div
                className="thread-reactions-tray"
                role="group"
                aria-label="Reactions"
              >
                {QUICK_REACTIONS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    className={`thread-reaction-btn${myReaction === emoji ? " mine" : ""}`}
                    aria-label={`React ${emoji}`}
                    onClick={() => handleReact(post, emoji)}
                  >
                    {emoji}
                  </button>
                ))}
                <EmojiButton
                  open={customEmojiFor === post.id}
                  onToggle={() =>
                    setCustomEmojiFor((curr) =>
                      curr === post.id ? null : post.id,
                    )
                  }
                />
              </div>
              {customEmojiFor === post.id && (
                <EmojiPanel
                  onPick={(emoji) => handleReact(post, emoji)}
                  onClose={() => setCustomEmojiFor(null)}
                />
              )}
            </div>
          )}

          {activeTray === "zap" && myPubkey && !mine && (
            <div className="thread-zap-tray">
              <NoteZapForm
                myPubkey={myPubkey}
                recipientPubkey={post.pubkey}
                recipientName={nameFor(post.pubkey)}
                eventId={post.id}
                gameId={gameContext?.gameId}
                gameAddress={gameAddress}
                onZapped={(sats, message) => {
                  setEngagement((prev) => ({
                    ...prev,
                    [post.id]: applyOptimisticZap(prev[post.id], {
                      senderPubkey: myPubkey,
                      amountSats: sats,
                      comment: message,
                    }),
                  }));
                  onToast?.(
                    `Sent ${sats.toLocaleString()} sat${sats === 1 ? "" : "s"}!`,
                    "success",
                  );
                }}
                onDone={() => setOpenTray(null)}
              />
            </div>
          )}
        </div>
      </li>
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Public game thread"
      expandKey="thread"
      className="game-thread-modal"
      footer={
        isAnonymous ? (
          <p className="thread-anonymous-note">
            Anonymous players can&apos;t chat. To join in, choose Keep this
            account from the menu.
          </p>
        ) : (
          <ThreadComposer
            mentionCandidates={mentionCandidates}
            draftKey={composerDraftKey}
            placeholder={composerPlaceholder}
            context={
              composeTarget ? (
                <>
                  {composeTarget.kind === "quote" ? "Quoting " : "Replying to "}
                  <strong>{nameFor(composeTarget.post.pubkey)}</strong>:{" "}
                  {composeTarget.post.content.slice(0, 80)}
                </>
              ) : undefined
            }
            onCancelContext={composeTarget ? () => setComposeTarget(null) : undefined}
            disabled={!gameContext && composeTarget?.kind !== "quote"}
            autoFocus={Boolean(composeTarget)}
            onPost={handlePost}
            onPosted={() => setComposeTarget(null)}
          />
        )
      }
    >
      <div className="thread-toolbar">
        <span className="thread-count">
          {loading && unmutedPosts.length === 0
            ? "Loading…"
            : `${posts.length} post${posts.length === 1 ? "" : "s"}`}
          {showList && zapLines.length > 0 &&
            ` · ${zapLines.length} zap${zapLines.length === 1 ? "" : "s"}`}
        </span>
        <div className="thread-toolbar-actions">
          {rootLink && (
            <a href={rootLink} target="_blank" rel="noopener noreferrer">
              Open in {client.name}
            </a>
          )}
          <button
            type="button"
            className="thread-refresh"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      <div className="thread-scroll">
        {loadError && <div className="thread-error">{loadError}</div>}

      {!loading && posts.length === 0 && spamPosts.length === 0 && zapLines.length === 0 && !loadError && (
        <div className="thread-empty">
          No posts yet. When you share a move to the game thread, it shows up
          here, along with any replies.
        </div>
      )}

      {loading && unmutedPosts.length === 0 && !loadError && <ThreadSkeleton />}

      <ol className="thread-list">
        {showList && timeline.map((item) => {
          if ("zap" in item) {
            const { zap } = item;
            const comment = zapLineComment(zap.comment);
            const toMe = zap.recipient === myPubkey.toLowerCase();
            return (
              <li key={zap.id} className="thread-zap-line">
                <TbBoltFilled className="thread-zap-line-icon" aria-hidden="true" />
                <div className="thread-zap-line-body">
                  <button type="button" onClick={() => setProfileFor(zap.sender)}>
                    {nameFor(zap.sender)}
                  </button>{" "}
                  zapped{" "}
                  <button type="button" onClick={() => setProfileFor(zap.recipient)}>
                    {toMe ? "you" : nameFor(zap.recipient)}
                  </button>{" "}
                  <strong>
                    {zap.sats.toLocaleString()} sat{zap.sats === 1 ? "" : "s"}
                  </strong>
                  {zap.createdAt > 0 && (
                    <span className="thread-when"> · {formatWhen(zap.createdAt)}</span>
                  )}
                  {comment && <p className="thread-zap-line-comment">{comment}</p>}
                </div>
              </li>
            );
          }
          return renderPost(item.post);
        })}
      </ol>
      {spamPosts.length > 0 && (
        <div className="thread-spam">
          <button
            type="button"
            className="thread-spam-toggle"
            aria-expanded={showSpam}
            onClick={() => setSpamToggled(!showSpam)}
          >
            {spamPosts.length} likely spam
            <span aria-hidden="true">{showSpam ? " ▾" : " ▸"}</span>
          </button>
          {showSpam && (
            <ol className="thread-list">{spamPosts.map((post) => renderPost(post, true))}</ol>
          )}
        </div>
      )}
      <div ref={listEndRef} />
      </div>
      {profileFor && (
        <ProfileOverlay
          pubkey={profileFor}
          profile={profiles[profileFor] ?? null}
          gameId={gameContext?.gameId}
          gameAddress={gameAddress}
          onClose={() => setProfileFor(null)}
        />
      )}
    </Modal>
  );
}

export default GameThreadModal;

/** Placeholder posts while the thread loads for the first time. */
export function ThreadSkeleton() {
  return (
    <ol className="thread-list thread-skeleton" aria-busy="true" aria-label="Loading posts">
      {[
        [0.9, 0.55],
        [0.75],
        [0.85, 0.4],
      ].map((lines, i) => (
        <li key={i} className="thread-post" aria-hidden="true">
          <span className="t-skeleton t-skeleton--circle thread-skeleton-avatar" />
          <div className="thread-post-body">
            <div className="thread-skeleton-meta">
              <span className="t-skeleton thread-skeleton-name" />
              <span className="t-skeleton thread-skeleton-when" />
            </div>
            {lines.map((width, j) => (
              <span
                key={j}
                className="t-skeleton thread-skeleton-line"
                style={{ width: `${width * 100}%` }}
              />
            ))}
            {i === 0 && <span className="t-skeleton thread-skeleton-media" />}
          </div>
        </li>
      ))}
    </ol>
  );
}
