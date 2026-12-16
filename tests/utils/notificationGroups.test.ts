import { describe, expect, it } from "vitest";
import {
  dayLabel,
  filterNotifications,
  getNotificationGameHeaderInfo,
  groupNotifications,
} from "../../src/utils/notificationGroups";
import type { Notification } from "../../src/stores/notificationStore";
import type { GameSummary } from "../../src/nostr/games";

const NOW = new Date(2026, 11, 8, 15, 0, 0); // Tue Dec 8 2026, 3 pm local
const NOW_SEC = Math.floor(NOW.getTime() / 1000);
const at = (daysAgo: number, hour = 12) =>
  Math.floor(new Date(2026, 11, 8 - daysAgo, hour).getTime() / 1000);

const n = (over: Partial<Notification>): Notification => ({
  id: Math.random().toString(36).slice(2),
  type: "zap",
  fromPubkey: "a",
  createdAt: at(0),
  read: true,
  ...over,
});

const game = (over: Partial<GameSummary> = {}): GameSummary => ({
  gameId: "0fc976ec-2544-4786-985c-c586aafa2a7f",
  eventId: "ev1",
  status: "active",
  players: ["me", "opp"],
  playerOne: "me",
  playerTwo: "opp",
  opponentPubkey: "opp",
  activePlayer: "me",
  turnIndex: 8,
  p1Score: 337,
  p2Score: 174,
  lastMoveWord: "ET",
  lastMoveScore: 7,
  lastMovePlayer: "opp",
  updatedAt: NOW_SEC - 600,
  ...over,
});

describe("dayLabel", () => {
  it("names recent days and dates further back", () => {
    expect(dayLabel(at(0, 1), NOW)).toBe("Today");
    expect(dayLabel(at(1, 23), NOW)).toBe("Yesterday");
    expect(dayLabel(at(3), NOW)).toBe(
      new Date(2026, 11, 5).toLocaleDateString(undefined, { weekday: "long" }),
    );
    expect(dayLabel(at(30), NOW)).toBe(
      new Date(2026, 10, 8).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    );
  });
});

describe("groupNotifications", () => {
  it("groups by person, most recent conversation first, items split by day", () => {
    const groups = groupNotifications(
      [
        n({ fromPubkey: "alice", createdAt: at(2), amount: 21 }),
        n({ fromPubkey: "bob", createdAt: at(0, 9), type: "thread", gameId: "g2", read: false }),
        n({ fromPubkey: "alice", createdAt: at(0, 14), type: "thread", gameId: "g1", read: false }),
        n({ fromPubkey: "alice", createdAt: at(0, 10), amount: 100, gameId: "g1" }),
      ],
      NOW,
    );

    expect(groups.map((g) => g.pubkey)).toEqual(["alice", "bob"]);
    const alice = groups[0];
    expect(alice.unread).toBe(1);
    expect(alice.zapCount).toBe(2);
    expect(alice.zapTotal).toBe(121);
    expect(alice.postCount).toBe(1);
    expect(alice.gameIds).toEqual(["g1"]);
    expect(alice.days.map((d) => [d.label, d.items.length])).toEqual([
      ["Today", 2],
      [dayLabel(at(2), NOW), 1],
    ]);
    expect(alice.days[0].items[0].type).toBe("thread");
  });
});

describe("filterNotifications", () => {
  const plainZap = n({ id: "z1", type: "zap", amount: 21 });
  const gameZap = n({ id: "z2", type: "zap", amount: 100, gameId: "g1" });
  const post = n({ id: "p1", type: "thread", gameId: "g1", content: "gg" });
  const all = [plainZap, gameZap, post];
  const ids = (list: Notification[]) => list.map((x) => x.id);

  it("All shows everything", () => {
    expect(ids(filterNotifications(all, "all"))).toEqual(["z1", "z2", "p1"]);
  });
  it("Zaps shows every zap, from a game or not", () => {
    expect(ids(filterNotifications(all, "zaps"))).toEqual(["z1", "z2"]);
  });
  it("Posts shows only posts in game threads, never zaps", () => {
    expect(ids(filterNotifications(all, "posts"))).toEqual(["p1"]);
  });
});

describe("getNotificationGameHeaderInfo", () => {
  it("builds player-oriented score, turn pill, last move, and 4-char id for active games", () => {
    const info = getNotificationGameHeaderInfo(
      game(),
      "0fc976ec-2544-4786-985c-c586aafa2a7f",
      "me",
      NOW_SEC,
    );
    expect(info).toEqual({
      gameId: "0fc976ec-2544-4786-985c-c586aafa2a7f",
      shortId: "#0fc9",
      myScore: 337,
      opponentScore: 174,
      statusLabel: "Your turn",
      statusTone: "turn",
      lastMoveText: "Played ET (+7)",
      updatedText: "10m ago",
    });
  });

  it("flips score for player two and marks waiting when opponent is active", () => {
    const info = getNotificationGameHeaderInfo(
      game({
        playerOne: "opp",
        playerTwo: "me",
        activePlayer: "opp",
        p1Score: 174,
        p2Score: 337,
        lastMoveWord: "MOAT",
        lastMoveScore: 18,
        lastMovePlayer: "me",
      }),
      "0fc976ec-2544-4786-985c-c586aafa2a7f",
      "me",
      NOW_SEC,
    );
    expect(info.myScore).toBe(337);
    expect(info.opponentScore).toBe(174);
    expect(info.statusLabel).toBe("Waiting");
    expect(info.statusTone).toBe("waiting");
    expect(info.lastMoveText).toBe("You played MOAT (+18)");
  });

  it("shows outcome pill and short date for ended games", () => {
    const won = getNotificationGameHeaderInfo(
      game({ status: "completed", winner: "me", updatedAt: at(1, 14) }),
      "0fc976ec-2544-4786-985c-c586aafa2a7f",
      "me",
      NOW_SEC,
    );
    expect(won.statusLabel).toBe("Won");
    expect(won.statusTone).toBe("ended");
    expect(won.lastMoveText).toBeNull();
    expect(won.updatedText).toBe("Dec 7");

    const tied = getNotificationGameHeaderInfo(
      game({ status: "completed", winner: undefined, p1Score: 250, p2Score: 250 }),
      "0fc976ec-2544-4786-985c-c586aafa2a7f",
      "me",
      NOW_SEC,
    );
    expect(tied.statusLabel).toBe("Tied");
    expect(tied.statusTone).toBe("ended");

    const resigned = getNotificationGameHeaderInfo(
      game({ status: "deleted", deletedBy: "me", winner: undefined }),
      "0fc976ec-2544-4786-985c-c586aafa2a7f",
      "me",
      NOW_SEC,
    );
    expect(resigned.statusLabel).toBe("Resigned");
    expect(resigned.statusTone).toBe("ended");
  });

  it("falls back cleanly with a 6-char id when the game summary is not cached yet", () => {
    const info = getNotificationGameHeaderInfo(
      undefined,
      "0fc976ec-2544-4786-985c-c586aafa2a7f",
      "me",
      NOW_SEC,
    );
    expect(info).toEqual({
      gameId: "0fc976ec-2544-4786-985c-c586aafa2a7f",
      shortId: "#0fc976",
      myScore: null,
      opponentScore: null,
      statusLabel: null,
      statusTone: null,
      lastMoveText: null,
      updatedText: null,
    });
  });
});
