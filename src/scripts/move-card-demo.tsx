/**
 * Dev-only preview of the image attached to move posts. Open
 * http://localhost:<port>/?demo=movecard to see a few moves drawn with the
 * real renderer (short word, long word with a blank, a bingo, a bonus word,
 * a zap square).
 * Add &editor=1 to open the turn editor with the first one, as a player
 * sees it before signing.
 */
import { useEffect, useState } from "react";
import { ZapNudgeModal } from "../components/ZapNudgeModal";
import { buildTurnShareText } from "../utils/turnShareText";
import type { BoardTile } from "../types/game";
import { CanvasBlockedError, type ImageStatus } from "../utils/canvasReadback";
import {
  renderMoveCard,
  renderChallengeCard,
  renderResultCard,
  moveCardAlt,
  type MoveCardData,
  type ChallengeCardData,
  type ResultCardData,
} from "../utils/moveCard";

const BASE: Record<string, string | BoardTile> = {
  "4,7": "K",
  "5,7": { letter: "I", isBlank: true },
  "6,7": "T",
  "7,7": "E",
  "3,8": "B",
  "4,8": "A",
  "5,8": "S",
  "6,8": "E",
};

const SAMPLES: MoveCardData[] = [
  {
    // A bingo under BASE, with the C played as a blank.
    word: "QUIXOTIC",
    points: 98,
    board: {
      ...BASE,
      ...Object.fromEntries(
        Array.from("QUIXOTI").map((ch, i) => [`${i + 2},9`, ch]),
      ),
      "9,9": { letter: "C", isBlank: true },
    },
    placed: Array.from({ length: 8 }, (_, i) => ({ x: i + 2, y: 9 })),
    playerName: "Daniel",
    opponentName: "Tico 🇨🇷",
    playerScore: 152,
    opponentScore: 119,
    bingo: true,
  },
  {
    word: "ZAP",
    points: 34,
    board: { ...BASE, "8,6": "Z", "8,7": "A", "8,8": "P" },
    placed: [
      { x: 8, y: 6 },
      { x: 8, y: 7 },
      { x: 8, y: 8 },
    ],
    playerName: "Daniel",
    opponentName: "A very long display name that will not fit",
    playerScore: 61,
    opponentScore: 74,
  },
  {
    word: "BITCOIN",
    points: 76,
    board: {
      ...BASE,
      "3,9": "I",
      "3,10": "T",
      "3,11": "C",
      "3,12": { letter: "O", isBlank: true },
      "3,13": "I",
      "3,14": "N",
    },
    placed: [9, 10, 11, 12, 13, 14].map((y) => ({ x: 3, y })),
    playerName: "nami",
    opponentName: "Daniel",
    playerScore: 140,
    opponentScore: 140,
    bonusWords: ["BITCOIN"],
  },
  {
    // A word down from the top-left corner, covering its zap square.
    word: "LUV",
    points: 30,
    board: { ...BASE, "0,0": "L", "0,1": "U", "0,2": "V", "1,2": "I", "2,2": "S" },
    placed: [0, 1, 2].map((y) => ({ x: 0, y })),
    playerName: "Daniel",
    opponentName: "nodesy",
    playerScore: 313,
    opponentScore: 298,
    zapBonus: 21,
  },
];
const DEMO_OPPONENT = "a".repeat(64);
const DEMO_NPUB = "npub1424242424242424242424242424242424242424242424242424qamrcaj";
const DEMO_LINK = "https://www.wordswithzaps.top/?gameId=6bf81bf9-219d-4e13-a900-dafc75dae915";

// &bonus=1: Bitcoin and Nostr bonus words: the old yellow, flat colors (1.12)
// and the bonus-word metal (2.0).
const BONUS_SAMPLES: MoveCardData[] = [
  SAMPLES[2],
  {
    word: "RELAY",
    points: 44,
    board: {
      ...BASE,
      "8,6": "R",
      "8,7": "E",
      "8,8": "L",
      "8,9": "A",
      "8,10": "Y",
    },
    placed: [6, 7, 8, 9, 10].map((y) => ({ x: 8, y })),
    playerName: "Daniel",
    opponentName: "Seth",
    playerScore: 188,
    opponentScore: 135,
    bonusWords: ["RELAY"],
  },
  {
    word: "SATS",
    points: 30,
    board: { ...BASE, "2,9": "S", "3,9": "A", "4,9": "T", "5,9": "S" },
    placed: [2, 3, 4, 5].map((x) => ({ x, y: 9 })),
    playerName: "Daniel",
    opponentName: "Seth",
    playerScore: 218,
    opponentScore: 135,
    bonusWords: ["SATS"],
  },
];

function BonusCompare() {
  const [pairs, setPairs] = useState<string[][]>([]);
  useEffect(() => {
    Promise.all(
      BONUS_SAMPLES.map(async (s) => {
        const blobs = await Promise.all([
          renderMoveCard(s, { bonusColors: false }),
          renderMoveCard(s, { bonusColors: "flat" }),
          renderMoveCard(s, { bonusColors: "metal" }),
        ]);
        return blobs.map((b) => URL.createObjectURL(b));
      }),
    ).then(setPairs);
  }, []);
  return (
    <div style={{ padding: 24, display: "grid", gap: 28, color: "#ccc" }}>
      {pairs.map((row, i) => (
        <div key={row[0]} className="bonus-pair" style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 16 }}>
          {row.map((u, j) => (
            <figure key={u} style={{ margin: 0 }}>
              <figcaption style={{ fontSize: 14, marginBottom: 6 }}>
                {BONUS_SAMPLES[i].word}: {["old yellow", "flat (1.12)", "metal (2.0)"][j]}
              </figcaption>
              <img src={u} alt="" style={{ width: "100%", borderRadius: 10, display: "block" }} />
            </figure>
          ))}
        </div>
      ))}
    </div>
  );
}

// &avatars=1: today's card beside one with the players' pictures. The last
// sample's opponent picture can't load, to show the initial fallback.
const PIC_DANIEL = "https://api.dicebear.com/9.x/adventurer/png?seed=Daniel&size=128";
const PIC_SETH = "https://robohash.org/seth.png?size=128x128&set=set4";
const AVATAR_SAMPLES: [MoveCardData, string][] = [
  [{ ...SAMPLES[0], playerPicture: PIC_DANIEL, opponentPicture: PIC_SETH }, "both pictures"],
  [{ ...BONUS_SAMPLES[1], playerPicture: PIC_DANIEL, opponentPicture: PIC_SETH }, "both pictures"],
  [
    { ...SAMPLES[2], playerPicture: PIC_SETH, opponentPicture: "https://example.invalid/missing.png" },
    "opponent's picture won't load",
  ],
  [
    {
      ...SAMPLES[0],
      playerName: "Satoshi's Ghostwriter ⚡ Plebchain",
      opponentName: "The Honorable Professor Fiatjaf III",
      playerPicture: PIC_DANIEL,
      opponentPicture: PIC_SETH,
    },
    "long names",
  ],
];

function AvatarCompare() {
  const [pairs, setPairs] = useState<[string, string][]>([]);
  useEffect(() => {
    Promise.all(
      AVATAR_SAMPLES.map(async ([s]) => {
        // 2.0 colors wherever there's a Bitcoin or Nostr word.
        const bonusColors = "flat" as const;
        const [a, b] = await Promise.all([
          renderMoveCard(s, { bonusColors }),
          renderMoveCard(s, { bonusColors, avatars: true }),
        ]);
        return [URL.createObjectURL(a), URL.createObjectURL(b)] as [string, string];
      }),
    ).then(setPairs);
  }, []);
  return (
    <div style={{ padding: 24, display: "grid", gap: 28, color: "#ccc" }}>
      {pairs.map(([a, b], i) => (
        <div key={a} style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
          {[a, b].map((u, j) => (
            <figure key={u} style={{ margin: 0 }}>
              <figcaption style={{ fontSize: 14, marginBottom: 6 }}>
                {j === 0 ? "Today" : `With avatars: ${AVATAR_SAMPLES[i][1]}`}
              </figcaption>
              <img src={u} alt="" style={{ width: "100%", borderRadius: 10, display: "block" }} />
            </figure>
          ))}
        </div>
      ))}
    </div>
  );
}

// &cards=1: the challenge card and the end-of-game cards.
const LONG_A = "Satoshi's Ghostwriter ⚡ Plebchain";
const LONG_B = "The Honorable Professor Fiatjaf III";
const CARD_SAMPLES: [string, () => Promise<Blob>][] = [
  [
    "Challenge, opened with a word",
    () =>
      renderChallengeCard({
        challenger: { name: "Daniel", picture: PIC_DANIEL },
        opponent: { name: "Seth", picture: PIC_SETH },
        opening: { kind: "move", word: "QUIXOTIC", points: 98 },
      } satisfies ChallengeCardData),
  ],
  [
    "Challenge, opened with a Nostr word",
    () =>
      renderChallengeCard({
        challenger: { name: "Daniel", picture: PIC_DANIEL },
        opponent: { name: "Seth", picture: PIC_SETH },
        opening: { kind: "move", word: "RELAY", points: 44, bonus: true, bonusWords: ["RELAY"] },
      }),
  ],
  [
    "Challenge, opened with a Zapathon",
    () =>
      renderChallengeCard({
        challenger: { name: "Daniel", picture: PIC_DANIEL },
        opponent: { name: "Seth", picture: PIC_SETH },
        opening: { kind: "move", word: "SLINGER", points: 66, bingo: true },
      }),
  ],
  [
    "Challenge, long names, opened with a pass, no pictures",
    () =>
      renderChallengeCard({
        challenger: { name: LONG_A },
        opponent: { name: LONG_B },
        opening: { kind: "pass" },
      }),
  ],
  [
    "Challenge, opened with a tile swap",
    () =>
      renderChallengeCard({
        challenger: { name: "Daniel", picture: PIC_DANIEL },
        opponent: { name: "Seth", picture: PIC_SETH },
        opening: { kind: "swap" },
      }),
  ],
  [
    "Winner",
    () =>
      renderResultCard({
        outcome: "won",
        me: { name: "Daniel", picture: PIC_DANIEL, score: 312 },
        opponent: { name: "Seth", picture: PIC_SETH, score: 280 },
        board: SAMPLES[0].board,
        bestWord: { word: "QUIXOTIC", points: 98 },
        wordsPlayed: 23,
      } satisfies ResultCardData),
  ],
  [
    "Winner, long names",
    () =>
      renderResultCard({
        outcome: "won",
        me: { name: LONG_A, picture: PIC_DANIEL, score: 1204 },
        opponent: { name: LONG_B, picture: PIC_SETH, score: 998 },
        board: SAMPLES[0].board,
        bestWord: { word: "BITCOIN", points: 76, bonus: true },
        wordsPlayed: 31,
      }),
  ],
  [
    "Tie",
    () =>
      renderResultCard({
        outcome: "tied",
        me: { name: "Daniel", picture: PIC_DANIEL, score: 280 },
        opponent: { name: "Seth", picture: PIC_SETH, score: 280 },
        board: SAMPLES[0].board,
        bestWord: { word: "KITE", points: 14 },
        wordsPlayed: 19,
      }),
  ],
];

function ResultCards() {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    Promise.all(CARD_SAMPLES.map(([, render]) => render())).then((blobs) =>
      setUrls(blobs.map((b) => URL.createObjectURL(b))),
    );
  }, []);
  return (
    <div style={{ padding: 24, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24, color: "#ccc" }}>
      {urls.map((u, i) => (
        <figure key={u} style={{ margin: 0 }}>
          <figcaption style={{ fontSize: 14, marginBottom: 6 }}>{CARD_SAMPLES[i][0]}</figcaption>
          <img src={u} alt="" style={{ width: "100%", borderRadius: 10, display: "block" }} />
        </figure>
      ))}
    </div>
  );
}

export default function MoveCardDemo() {
  // Plain black page, without the app's tile background, so only the cards show.
  useEffect(() => {
    const prev = document.body.style.background;
    document.body.style.background = "#000";
    return () => {
      document.body.style.background = prev;
    };
  }, []);
  const q = new URLSearchParams(window.location.search);
  if (q.get("cards") === "1") return <ResultCards />;
  if (q.get("avatars") === "1") return <AvatarCompare />;
  return q.get("bonus") === "1" ? <BonusCompare /> : <MoveCards />;
}

// ?demo=movecard&fakecanvas=1 acts like a fingerprinting blocker: canvas reads
// return noise, so the real check in canvasReadback.ts has to catch it.
if (new URLSearchParams(window.location.search).get("fakecanvas") === "1") {
  const proto = CanvasRenderingContext2D.prototype;
  proto.getImageData = function (_sx: number, _sy: number, sw: number, sh: number) {
    const data = new Uint8ClampedArray(sw * sh * 4);
    for (let i = 0; i < data.length; i++) data[i] = Math.floor(Math.random() * 256);
    return new ImageData(data, sw, sh);
  };
}

function MoveCards() {
  const [urls, setUrls] = useState<string[]>([]);
  const [status, setStatus] = useState<ImageStatus>("drawing");
  const [editorOpen, setEditorOpen] = useState(
    () => new URLSearchParams(window.location.search).get("editor") === "1",
  );
  useEffect(() => {
    let live = true;
    Promise.all(SAMPLES.map((s) => renderMoveCard(s)))
      .then((blobs) => {
        if (!live) return;
        setUrls(blobs.map((b) => URL.createObjectURL(b)));
        setStatus("ready");
      })
      .catch((err) => {
        console.warn("Move cards not drawn:", err);
        if (live) setStatus(err instanceof CanvasBlockedError ? "blocked" : "failed");
      });
    return () => {
      live = false;
    };
  }, []);
  return (
    <div style={{ padding: 24, display: "grid", gap: 24, color: "#ccc" }}>
      <h1 style={{ color: "#ffcc00", margin: 0 }}>Move card demo</h1>
      {status === "blocked" && <p>Canvas reads are blocked, so no cards were drawn.</p>}
      {urls.map((u, i) => (
        <figure key={u} style={{ margin: 0 }}>
          <img
            src={u}
            alt={moveCardAlt(SAMPLES[i])}
            className="move-card-sample"
            style={{ width: 900, maxWidth: "100%", borderRadius: 12, display: "block" }}
          />
          <figcaption style={{ fontSize: 13, marginTop: 6 }}>{moveCardAlt(SAMPLES[i])}</figcaption>
        </figure>
      ))}
      <button type="button" onClick={() => setEditorOpen(true)} style={{ justifySelf: "start" }}>
        Open turn editor
      </button>
      <ZapNudgeModal
        open={editorOpen}
        word={SAMPLES[0].word}
        points={SAMPLES[0].points}
        myScore={SAMPLES[0].playerScore}
        opponentScore={SAMPLES[0].opponentScore}
        opponentLabel={SAMPLES[0].opponentName}
        walletConnected
        zapsDisabled={false}
        shareText={buildTurnShareText(
          { ...SAMPLES[0], isFirstMove: false, kind: "move" },
          { opponentNpub: DEMO_NPUB, opponentLabel: SAMPLES[0].opponentName, gameLink: DEMO_LINK },
        )}
        gameLink={DEMO_LINK}
        authorName={SAMPLES[0].playerName}
        mentionNames={{ [DEMO_OPPONENT]: SAMPLES[0].opponentName }}
        moveImage={urls[0] ? { src: urls[0], alt: moveCardAlt(SAMPLES[0]) } : null}
        moveImageStatus={status}
        onConfirm={async ({ includeImage }) => {
          await new Promise((r) => setTimeout(r, 600));
          if (includeImage) throw new Error("The snapshot didn't upload (demo). Nothing was posted.");
          setEditorOpen(false);
        }}
        onClose={() => setEditorOpen(false)}
      />
    </div>
  );
}
