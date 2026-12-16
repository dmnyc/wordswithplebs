/**
 * Dev-only playground for the notifications panel. Open with
 * ?demo=notifications on the dev server; add &open=1 to open the panel on
 * load (handy for screenshots). Uses the real NavBar and panel with fake zaps,
 * game thread posts and cached fake profiles. Opening a game only logs it;
 * posting a reply really publishes, so leave the composer alone unless you
 * mean it.
 *
 * Resize to a phone width (480px or less) to see the full-screen sheet.
 */
import { useEffect, useState } from "react";
import NavBar from "../components/NavBar";
import { cacheProfile } from "../nostr/profiles";
import {
  addNotification,
  addNotifications,
  clearNotifications,
  type Notification,
} from "../stores/notificationStore";
import { setModeration } from "../stores/moderationStore";
import { NDKUser } from "@nostr-dev-kit/ndk";
import { setCurrentUser } from "../nostr/client";
import { saveCachedGames } from "../nostr/games";

const PLAYERS = [
  { name: "AncapCrab", amount: 1, content: "Sure is 😂" },
  { name: "Tico 🇨🇷", amount: 21, content: "☀️ Jungle awaits you" },
  { name: "nami", amount: 20, content: "nice 🫲" },
  { name: "Sergio", amount: 33 },
  { name: "Sergio", amount: 33 },
  { name: "Wordsmith", amount: 2100, content: "That triple word score was brutal" },
  { name: "satoshi_fan", amount: 21 },
  { name: "Plebeian", amount: 50, content: "GG! That last play with QUIXOTIC on the triple word was unreal. Rematch tomorrow?" },
  { name: "nostr_nerd", amount: 21, content: "Your move 👀" },
  { name: "zapper", amount: 5 },
] as const;

const pubkeyFor = (name: string) =>
  Array.from(name)
    .map((c) => c.codePointAt(0)!.toString(16))
    .join("")
    .padEnd(64, "0")
    .slice(0, 64);

let nextId = 0;
// StrictMode runs effects twice in dev; only auto-open once.
let autoOpened = false;

const POSTS = [
  { name: "Plebeian", content: "Your move! I left you a triple word lane, use it wisely 😏", hoursAgo: 0.5 },
  {
    name: "Plebeian",
    content:
      "I just played QUIXOTIC for 98 points in #WordsWithZaps.\n\nhttps://www.wordswithzaps.top/?gameId=6859c383-4126-4f67-a07e-58c1cb5e1984&p=ee6ea13ab9fe5c4a68eaf9b1a34fe014a66b40117c50ee2a614f4cda959b6e74\n\nStrategy notes: https://example.com/blog/2026/12/how-to-find-bingos-on-a-crowded-board?ref=nostr",
    hoursAgo: 30,
  },
  { name: "Tico 🇨🇷", content: "Pura vida! Nice opener #wordswithzaps", hoursAgo: 3 },
  { name: "Wordsmith", content: "How did you even see QUIXOTIC there", hoursAgo: 50 },
  { name: "nami", content: "Final board 👇\nhttps://wordswithzaps.top/wwz_gamestr.png", hoursAgo: 1 },
] as const;

function sampleNotifications(): Notification[] {
  const now = Math.floor(Date.now() / 1000);
  const zaps: Notification[] = PLAYERS.map((p, i) => ({
    id: `demo-${nextId++}`,
    type: "zap",
    fromPubkey: pubkeyFor(p.name),
    amount: p.amount,
    content: "content" in p ? p.content : undefined,
    // Every third zap has no game tag: a "From an opponent" label when it's
    // from someone in the saved game list (Tico, Plebeian), else a plain zap.
    gameId: i % 3 === 1 ? undefined : `demo-game-${p.name}`,
    createdAt: now - (i + 1) * 5400,
    read: i > 2,
  }));
  const posts: Notification[] = POSTS.map((p, i) => {
    const eventId = (nextId++).toString(16).padStart(64, "e");
    return {
      id: `thread_${eventId}`,
      type: "thread",
      fromPubkey: pubkeyFor(p.name),
      content: p.content,
      gameId: `demo-game-${p.name}`,
      // The poster started the game, so they're never judged as spam, even
      // when you don't follow them (nami).
      gameAddress: `30078:${pubkeyFor(p.name)}:wordswithzaps_v1_demo-game-${p.name}`,
      eventId,
      tags: [["e", "f".repeat(64), "", "root", pubkeyFor(p.name)]],
      createdAt: now - Math.round(p.hoursAgo * 3600),
      read: i > 0,
    };
  });
  const bait: Notification[] = [0, 1, 2].map((i) => ({
    id: `demo-${nextId++}`,
    type: "thread",
    fromPubkey: pubkeyFor("airdropper"),
    content: BAIT,
    gameId: "demo-game-Plebeian",
    eventId: (nextId++).toString(16).padStart(64, "d"),
    tags: [["e", "f".repeat(64), "", "root"]],
    createdAt: now - (i + 1) * 1800,
    read: false,
  }));
  return [...zaps, ...posts, ...bait];
}

// The store persists to localStorage, which the real app shares on localhost.
// Keep the real notifications and put them back when the demo page closes.
const STORAGE_KEY = "wwz_notifications_v1";
const savedNotifications = localStorage.getItem(STORAGE_KEY);
window.addEventListener("pagehide", () => {
  if (savedNotifications === null) localStorage.removeItem(STORAGE_KEY);
  else localStorage.setItem(STORAGE_KEY, savedNotifications);
});

for (const p of PLAYERS) {
  cacheProfile({ pubkey: pubkeyFor(p.name), name: p.name, displayName: p.name });
}
cacheProfile({ pubkey: pubkeyFor("airdropper"), name: "airdropper", displayName: "Free Tokens" });

// Moderation: "zapper" is muted, the players are followed, and a stranger
// posting airdrop bait lands in the collapsed "likely spam" group.
setModeration(
  "f".repeat(64),
  [["p", pubkeyFor("zapper")]],
  // nami isn't followed, so their image post starts blurred.
  PLAYERS.map((p) => pubkeyFor(p.name)).filter(
    (pk) => pk !== pubkeyFor("zapper") && pk !== pubkeyFor("nami"),
  ),
);
// A demo "you" with a saved game list, so zaps from past opponents get the
// "From an opponent" label. The list is put back when the page closes.
const DEMO_ME = "f".repeat(64);
const GAMES_KEY = `wwz_lobby_games_${DEMO_ME}`;
const savedGames = localStorage.getItem(GAMES_KEY);
window.addEventListener("pagehide", () => {
  if (savedGames === null) localStorage.removeItem(GAMES_KEY);
  else localStorage.setItem(GAMES_KEY, savedGames);
});
setCurrentUser(new NDKUser({ pubkey: DEMO_ME }));
saveCachedGames(
  DEMO_ME,
  ["Tico 🇨🇷", "Plebeian"].map((name, i) => ({
    gameId: `demo-past-${i}`,
    opponentPubkey: pubkeyFor(name),
    players: [DEMO_ME, pubkeyFor(name)],
    updatedAt: 0,
    eventId: "",
  })),
);
const BAIT = "✅ Airdrop is live! 👉 https://claim.example/free Claim your free tokens.";

export default function NotificationsDemo() {
  const [seeded] = useState(() => {
    clearNotifications();
    addNotifications(sampleNotifications());
    return true;
  });

  useEffect(() => {
    if (!seeded || autoOpened) return;
    if (new URLSearchParams(window.location.search).get("open") === "1") {
      autoOpened = true;
      document.querySelector<HTMLButtonElement>(".notification-bell-btn")?.click();
    }
  }, [seeded]);

  const addZap = () => {
    const p = PLAYERS[Math.floor(Math.random() * PLAYERS.length)];
    addNotification({
      id: `demo-${nextId++}`,
      type: "zap",
      fromPubkey: pubkeyFor(p.name),
      amount: p.amount,
      content: "content" in p ? p.content : undefined,
      createdAt: Math.floor(Date.now() / 1000),
      read: false,
    });
  };

  return (
    <div className="app">
      <NavBar
        user={null}
        onDisconnect={() => {}}
        onBackToLobby={() => {}}
        onOpenAbout={() => {}}
        onOpenPrizeTiles={() => {}}
        onOpenRules={() => {}}
        onOpenWalletSettings={() => {}}
        walletConnected
        walletBalance={1}
        walletType="spark"
        connectionMethod="nip07"
        relayCount={5}
        onOpenGame={(gameId, pubkey, options) => console.info("[demo] open game", gameId, pubkey, options)}
      />
      <div style={{ padding: 24, color: "#ccc", display: "grid", gap: 12, maxWidth: 520 }}>
        <h1 style={{ margin: 0, fontSize: 20 }}>Notifications demo</h1>
        <p style={{ margin: 0 }}>
          Real NavBar and panel with fake zaps and game posts. The player
          “zapper” is muted, and a stranger’s airdrop bait goes to “likely
          spam”. Use the bell, or the buttons
          below. At 480px wide or less the panel opens as a full-screen sheet.
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" onClick={addZap}>Add zap</button>
          <button type="button" onClick={() => addNotifications(sampleNotifications())}>
            Add 10 zaps
          </button>
          <button type="button" onClick={clearNotifications}>Clear</button>
        </div>
      </div>
    </div>
  );
}
