import type { Notification } from "../stores/notificationStore";
import type { GameSummary } from "../nostr/games";
import {
  formatLobbyGameMeta,
  getGameScorePreview,
  isGameEnded,
} from "./userGames";

export interface NotificationGameHeaderInfo {
  gameId: string;
  shortId: string;
  myScore: number | null;
  opponentScore: number | null;
  statusLabel: string | null;
  statusTone: "turn" | "waiting" | "ended" | null;
  lastMoveText: string | null;
  updatedText: string | null;
}

/**
 * Build compact game metadata for a notification group header (or multi-game
 * item badge) so multiple games with the same opponent are easy to tell apart.
 */
export function getNotificationGameHeaderInfo(
  summary: GameSummary | undefined,
  gameId: string,
  myPubkey: string | null | undefined,
  nowSec: number = Math.floor(Date.now() / 1000),
): NotificationGameHeaderInfo {
  const shortId = `#${gameId.slice(0, summary ? 4 : 6)}`;
  if (!summary) {
    return {
      gameId,
      shortId,
      myScore: null,
      opponentScore: null,
      statusLabel: null,
      statusTone: null,
      lastMoveText: null,
      updatedText: null,
    };
  }

  const score = getGameScorePreview(summary, myPubkey);
  const lobbyMeta = formatLobbyGameMeta(summary, myPubkey, nowSec);
  const ended = score ? score.isEnded : isGameEnded(summary);

  let statusLabel: string | null = null;
  let statusTone: "turn" | "waiting" | "ended" | null = null;
  if (ended) {
    statusLabel = lobbyMeta.moveText ?? "Final";
    statusTone = "ended";
  } else if (score) {
    statusLabel = score.isMyTurn ? "Your turn" : "Waiting";
    statusTone = score.isMyTurn ? "turn" : "waiting";
  }

  return {
    gameId,
    shortId,
    myScore: score ? score.myScore : null,
    opponentScore: score ? score.opponentScore : null,
    statusLabel,
    statusTone,
    lastMoveText: ended ? null : lobbyMeta.moveText,
    updatedText: lobbyMeta.timeText,
  };
}

export interface NotificationDay {
  label: string;
  items: Notification[];
}

export interface NotificationGroup {
  /** The other player: who zapped or posted. */
  pubkey: string;
  latestAt: number;
  unread: number;
  zapCount: number;
  zapTotal: number;
  postCount: number;
  /** Games this person's activity is about, newest first. */
  gameIds: string[];
  /** Newest first, split by day. */
  days: NotificationDay[];
  items: Notification[];
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "Today", "Yesterday", a weekday within the week, else a date. */
export function dayLabel(createdAt: number, now: Date = new Date()): string {
  const when = new Date(createdAt * 1000);
  const days = Math.round((startOfDay(now) - startOfDay(when)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return when.toLocaleDateString(undefined, { weekday: "long" });
  return when.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(when.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/**
 * Group notifications by the person they came from, the most recent
 * conversation first, each person's items newest first and split by day.
 */
export function groupNotifications(
  notifications: Notification[],
  now: Date = new Date(),
): NotificationGroup[] {
  const byPerson = new Map<string, Notification[]>();
  for (const n of notifications) {
    const list = byPerson.get(n.fromPubkey);
    if (list) list.push(n);
    else byPerson.set(n.fromPubkey, [n]);
  }

  const groups: NotificationGroup[] = [];
  for (const [pubkey, list] of byPerson) {
    const items = [...list].sort((a, b) => b.createdAt - a.createdAt);
    const days: NotificationDay[] = [];
    for (const item of items) {
      const label = dayLabel(item.createdAt, now);
      const last = days[days.length - 1];
      if (last?.label === label) last.items.push(item);
      else days.push({ label, items: [item] });
    }
    const gameIds: string[] = [];
    for (const item of items) {
      if (item.gameId && !gameIds.includes(item.gameId)) gameIds.push(item.gameId);
    }
    const zaps = items.filter((n) => n.type === "zap");
    groups.push({
      pubkey,
      latestAt: items[0]?.createdAt ?? 0,
      unread: items.filter((n) => !n.read).length,
      zapCount: zaps.length,
      zapTotal: zaps.reduce((sum, n) => sum + (n.amount ?? 0), 0),
      postCount: items.length - zaps.length,
      gameIds,
      days,
      items,
    });
  }
  return groups.sort((a, b) => b.latestAt - a.latestAt);
}

/**
 * The bell's tabs, which never overlap: "zaps" is every zap, "posts" is every
 * post in your game threads, and "all" is both.
 */
export type NotificationFilter = "all" | "zaps" | "posts";

export const NOTIFICATION_FILTERS: { id: NotificationFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "zaps", label: "Zaps" },
  { id: "posts", label: "Posts" },
];

export function matchesFilter(n: Notification, filter: NotificationFilter): boolean {
  if (filter === "zaps") return n.type === "zap";
  if (filter === "posts") return n.type === "thread";
  return true;
}

export function filterNotifications(
  notifications: Notification[],
  filter: NotificationFilter,
): Notification[] {
  return filter === "all" ? notifications : notifications.filter((n) => matchesFilter(n, filter));
}

const FILTER_KEY = "wwz_notification_filter";

/** The last tab picked, so the bell opens where you left it. */
export function savedNotificationFilter(): NotificationFilter {
  try {
    const v = localStorage.getItem(FILTER_KEY);
    if (v === "zaps" || v === "posts") return v;
    // The old Games tab is now Posts.
    if (v === "games") return "posts";
  } catch {
    /* storage blocked */
  }
  return "all";
}

export function saveNotificationFilter(filter: NotificationFilter): void {
  try {
    localStorage.setItem(FILTER_KEY, filter);
  } catch {
    /* storage blocked */
  }
}
