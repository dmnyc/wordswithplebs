/**
 * Dev-only playground for the game screen layout. Open with ?demo=layout on
 * the dev server. Renders the real menu bar, scoreboard, board, rack, controls,
 * and a toast with fake data, so board scaling and toast placement can be
 * checked at any window size. Nothing touches relays.
 *
 * With &turn=me, tap a rack tile then a square to place it; Clear flies the
 * placed tiles back to the rack and Shuffle slides the rack tiles around.
 *
 *   &toast=0   hide the toast
 *   &turn=me   show the "Play Turn" state instead of waiting, with the
 *              opponent's last tiles (BASE) glowing
 */
import { useState } from "react";
import NavBar from "../components/NavBar";
import ScoreBoard from "../components/ScoreBoard";
import Board from "../components/Board";
import Rack from "../components/Rack";
import ZoomableBoard from "../components/ZoomableBoard";
import GameControls from "../components/GameControls";
import AppToast from "../components/motion/AppToast";
import type { BoardTile, TilePlacement } from "../types/game";
import type { RackReturnFlight } from "../utils/rackMotion";
import "../components/GameView.css";

const ME = "a".repeat(64);
const OPPONENT = "b".repeat(64);
// The I in KITE is a played blank, to show how blanks look on the board.
const BOARD: Record<string, string | BoardTile> = {
  "4,7": "K",
  "5,7": { letter: "I", isBlank: true },
  "6,7": "T",
  "7,7": "E",
  "3,8": "B",
  "4,8": "A",
  "5,8": "S",
  "6,8": "E",
};
const LAST_MOVE = new Set(["3,8", "4,8", "5,8", "6,8"]);
const noop = () => {};
const START_RACK = ["U", "I", "E", "BLANK", "S", "O", "I"];
// Pre-placed so Clear has something to send home: a column down from BASE.
const START_PLACEMENTS: TilePlacement[] = [
  { letter: "S", x: 7, y: 8 },
  { letter: "O", x: 7, y: 9 },
  { letter: "U", x: 7, y: 10 },
];

function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export default function LayoutDemo() {
  const params = new URLSearchParams(window.location.search);
  const showToast = params.get("toast") !== "0";
  const myTurn = params.get("turn") === "me";
  const [rack, setRack] = useState(START_RACK);
  const [placements, setPlacements] = useState<TilePlacement[]>(
    myTurn ? START_PLACEMENTS : [],
  );
  const [selected, setSelected] = useState<number | null>(null);
  const [shuffleKey, setShuffleKey] = useState(0);
  const [returnFlight, setReturnFlight] = useState<RackReturnFlight | null>(null);

  // Same derivation as GameView: rack tiles not on the board.
  const available = [...rack];
  for (const p of placements) {
    const i = available.indexOf(p.isBlank ? "BLANK" : p.letter);
    if (i !== -1) available.splice(i, 1);
  }

  const placeTile = (x: number, y: number) => {
    if (selected === null) return;
    const letter = available[selected];
    setPlacements((prev) => [...prev, { letter: letter === "BLANK" ? "A" : letter, x, y, isBlank: letter === "BLANK" }]);
    setSelected(null);
  };

  const clear = () => {
    const tiles = placements.flatMap((p) => {
      const cell = document.querySelector<HTMLElement>(`[data-cell="${p.x},${p.y}"]`);
      if (!cell) return [];
      const { left, top, width, height } = cell.getBoundingClientRect();
      return [{ letter: p.isBlank ? "BLANK" : p.letter, rect: { left, top, width, height } }];
    });
    if (tiles.length) setReturnFlight((prev) => ({ key: (prev?.key ?? 0) + 1, tiles }));
    setPlacements([]);
    setSelected(null);
  };

  return (
    <div className="app game-mode">
      <NavBar
        user={null}
        onDisconnect={noop}
        onBackToLobby={noop}
        onOpenAbout={noop}
        onOpenWalletSettings={noop}
        walletConnected
        walletBalance={21000}
        walletType="spark"
        connectionMethod="nip07"
        relayCount={5}
        collapsible
      />
      <div className="game-view">
        <div className="game-header">
          <ScoreBoard
            player1={{ pubkey: OPPONENT, score: 52, isActive: !myTurn }}
            player2={{ pubkey: ME, score: 19, isActive: myTurn }}
            tilesRemaining={77}
            currentUserPubkey={ME}
            walletConnected
            onShowRules={noop}
            onShowRelays={noop}
            onShowThread={noop}
            threadPostCount={3}
            onRefresh={noop}
            onShare={noop}
            onForfeit={noop}
            onBackToLobby={noop}
          />
        </div>
        <ZoomableBoard gameId="layout-demo">
          <Board
            board={BOARD}
            pendingPlacements={placements}
            selectedTileIndex={selected}
            onPlaceTile={placeTile}
            onRemoveTile={noop}
            onMoveTile={noop}
            disabled={!myTurn}
            highlightCoords={myTurn ? LAST_MOVE : undefined}
          />
        </ZoomableBoard>
        <Rack
          tiles={available}
          selectedTile={selected}
          onSelectTile={setSelected}
          shuffleKey={shuffleKey}
          returnFlight={returnFlight}
          onReturnTile={noop}
          onReorder={noop}
          disabled={!myTurn}
        />
        <GameControls
          canPlay={false}
          canPass={myTurn}
          canExchange={myTurn}
          isLoading={false}
          isMyTurn={myTurn}
          gameOver={false}
          onPlay={noop}
          onPass={noop}
          onExchange={noop}
          onClear={clear}
          onShuffle={() => {
            setShuffleKey((k) => k + 1);
            setRack(shuffle);
          }}
        />
      </div>
      {showToast && (
        <AppToast
          message="Posting your move to the game thread…"
          tone="info"
          closing={false}
        />
      )}
    </div>
  );
}
