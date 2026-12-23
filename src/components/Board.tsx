import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  BOARD_SIZE,
  CENTER_POSITION,
  getMultiplier,
  MultiplierType,
} from "../engine/constants";
import type { TilePlacement } from "../types/game";
import Tile from "./Tile";
import { onTouchDrop, type TouchDragOptions } from "../utils/touchDrag";
import "./Board.css";

interface BoardTile {
  letter: string;
  isBlank?: boolean;
}

interface BoardProps {
  board: Record<string, string | BoardTile>;
  pendingPlacements: TilePlacement[];
  selectedTileIndex: number | null;
  onPlaceTile: (x: number, y: number) => void;
  onRemoveTile: (x: number, y: number) => void;
  onMoveTile: (fromX: number, fromY: number, toX: number, toY: number) => void;
  disabled?: boolean;
  isFirstMove?: boolean;
  highlightCoords?: Set<string>;
  /** The computer is putting tiles down: highlighted ones drop in. */
  opponentPlacing?: boolean;
  /** Bonus-word tiles and their family (Bitcoin orange, Nostr purple). */
  bonusWordCoords?: Map<string, "bitcoin" | "nostr">;
}

function getCellClass(multiplier: MultiplierType): string {
  switch (multiplier) {
    case "DW":
      return "cell-dw";
    case "QL":
      return "cell-ql";
    case "DL":
      return "cell-dl";
    case "ZAP":
      return "cell-zap";
    default:
      return "";
  }
}

function getCellLabel(multiplier: MultiplierType): ReactNode {
  switch (multiplier) {
    case "DW":
      return "DW";
    case "QL":
      return "QL";
    case "DL":
      return "DL";
    case "ZAP":
      return (
        <img
          src="/assets/bolt-yellow.svg"
          alt=""
          className="cell-bolt"
          aria-hidden="true"
        />
      );
    default:
      return "";
  }
}

interface CellHandlers {
  dragOver: (e: React.DragEvent, x: number, y: number) => void;
  dragLeave: (e: React.DragEvent) => void;
  drop: (e: React.DragEvent, x: number, y: number) => void;
  click: (x: number, y: number) => void;
  pendingDragStart: (e: React.DragEvent<HTMLDivElement>, x: number, y: number) => void;
  /** Touch drag options for the pending tile on square (x, y). */
  pendingTouchDrag: (x: number, y: number) => TouchDragOptions;
}

interface BoardCellProps {
  x: number;
  y: number;
  letter?: string;
  isPlacedBlank: boolean;
  pendingLetter?: string;
  pendingIsBlank?: boolean;
  isDraggedOver: boolean;
  isTapTarget: boolean;
  isHighlighted: boolean;
  bonusWord?: "bitcoin" | "nostr";
  isFirstMove: boolean;
  handlers: CellHandlers;
}

/**
 * One board square. Memoized with plain props so a drag, hover, or new pending
 * tile re-renders only the squares it touches, not all 225.
 */
const BoardCell = memo(function BoardCell({
  x,
  y,
  letter,
  isPlacedBlank,
  pendingLetter,
  pendingIsBlank,
  isDraggedOver,
  isTapTarget,
  isHighlighted,
  bonusWord,
  isFirstMove,
  handlers,
}: BoardCellProps) {
  const multiplier = getMultiplier(x, y);
  const isCenter = x === CENTER_POSITION.x && y === CENTER_POSITION.y;
  return (
    <div
      data-cell={`${x},${y}`}
      className={`board-cell ${getCellClass(multiplier)} ${isCenter ? "cell-center" : ""} ${isCenter && isFirstMove ? "cell-center-glow" : ""} ${isDraggedOver ? "drag-over" : ""} ${isTapTarget ? "tap-target" : ""}`}
      onDragOver={(e) => handlers.dragOver(e, x, y)}
      onDragLeave={handlers.dragLeave}
      onDrop={(e) => handlers.drop(e, x, y)}
      onClick={() => handlers.click(x, y)}
    >
      {letter ? (
        <Tile
          letter={letter}
          isBlank={isPlacedBlank}
          isPlaced
          isHighlighted={isHighlighted}
          bonusWord={bonusWord}
        />
      ) : pendingLetter ? (
        <Tile
          letter={pendingLetter}
          isBlank={pendingIsBlank}
          onDragStart={(e) => handlers.pendingDragStart(e, x, y)}
          touchDrag={handlers.pendingTouchDrag(x, y)}
        />
      ) : (
        <span className="cell-label">{getCellLabel(multiplier)}</span>
      )}
    </div>
  );
});

export function Board({
  board,
  pendingPlacements,
  selectedTileIndex,
  onPlaceTile,
  onRemoveTile,
  onMoveTile,
  disabled = false,
  isFirstMove = false,
  highlightCoords,
  opponentPlacing = false,
  bonusWordCoords,
}: BoardProps) {
  const [dragOver, setDragOver] = useState<string | null>(null);
  const boardStyle = {
    ["--board-size"]: BOARD_SIZE,
  } as CSSProperties;

  const pendingByCoord = useMemo(() => {
    const map = new Map<string, TilePlacement>();
    for (const p of pendingPlacements) map.set(`${p.x},${p.y}`, p);
    return map;
  }, [pendingPlacements]);

  // Cells get one stable handlers object; it reads the latest props through a
  // ref, so changing props never changes the handlers' identity.
  const latest = useRef({
    board,
    pendingByCoord,
    selectedTileIndex,
    disabled,
    onPlaceTile,
    onRemoveTile,
    onMoveTile,
  });
  latest.current = {
    board,
    pendingByCoord,
    selectedTileIndex,
    disabled,
    onPlaceTile,
    onRemoveTile,
    onMoveTile,
  };

  // Drop a tile on square (x, y): move a pending tile from `from`, or place
  // the selected rack tile when `from` is null.
  const dropTile = (
    x: number,
    y: number,
    from: { x: number; y: number } | null,
  ) => {
    const { disabled, onMoveTile, onPlaceTile } = latest.current;
    if (disabled) return;
    if (from) onMoveTile(from.x, from.y, x, y);
    else onPlaceTile(x, y);
  };
  const dropTileRef = useRef(dropTile);
  dropTileRef.current = dropTile;

  const boardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    return onTouchDrop(el, (payload, target) => {
      const cell = target.closest<HTMLElement>("[data-cell]")?.dataset.cell;
      if (!cell) return;
      const [x, y] = cell.split(",").map(Number);
      dropTileRef.current(x, y, payload.source === "board" ? payload : null);
    });
  }, []);

  const handlers = useMemo<CellHandlers>(
    () => ({
      dragOver: (e, x, y) => {
        e.preventDefault();
        const coord = `${x},${y}`;
        setDragOver((prev) => (prev === coord ? prev : coord));
      },
      dragLeave: (e) => {
        // Moving onto the tile inside the square isn't leaving the square.
        const next = e.relatedTarget as Node | null;
        if (next && e.currentTarget.contains(next)) return;
        setDragOver(null);
      },
      drop: (e, x, y) => {
        e.preventDefault();
        setDragOver(null);

        const moveData = e.dataTransfer.getData("application/x-wwz-placement");
        if (moveData) {
          try {
            const parsed = JSON.parse(moveData) as { x: number; y: number };
            dropTile(x, y, parsed);
          } catch {
            // Fall through to place from rack
            dropTile(x, y, null);
          }
          return;
        }

        dropTile(x, y, null);
      },
      click: (x, y) => {
        const {
          disabled,
          pendingByCoord,
          board,
          selectedTileIndex,
          onRemoveTile,
          onPlaceTile,
        } = latest.current;
        if (disabled) return;

        const coord = `${x},${y}`;
        // Tap a pending tile to take it back
        if (pendingByCoord.has(coord)) {
          onRemoveTile(x, y);
          return;
        }

        // Square already has a permanent tile
        if (board[coord]) return;

        // If a tile is selected on the rack, place it here (tap-to-place)
        if (selectedTileIndex !== null) {
          onPlaceTile(x, y);
        }
      },
      pendingTouchDrag: (x, y) => ({
        payload: { source: "board", x, y },
        onStart: () => !latest.current.disabled,
      }),
      pendingDragStart: (e, x, y) => {
        if (latest.current.disabled) return;
        e.dataTransfer.setData(
          "application/x-wwz-placement",
          JSON.stringify({ x, y }),
        );
        e.dataTransfer.effectAllowed = "move";
      },
    }),
    [],
  );

  const cells = [];
  for (let y = 0; y < BOARD_SIZE; y++) {
    for (let x = 0; x < BOARD_SIZE; x++) {
      const coord = `${x},${y}`;
      const tile = board[coord];
      const pending = pendingByCoord.get(coord);

      // Extract letter and isBlank from tile (handles both string and BoardTile)
      let letter: string | undefined;
      let isPlacedBlank = false;
      if (tile) {
        if (typeof tile === "string") {
          // Legacy: old blanks were stored as "BLANK" string
          if (tile === "BLANK") {
            letter = "?"; // Show ? for legacy blanks where we don't know the letter
            isPlacedBlank = true;
          } else {
            letter = tile;
          }
        } else {
          letter = tile.letter;
          isPlacedBlank = tile.isBlank || false;
        }
      }

      cells.push(
        <BoardCell
          key={coord}
          x={x}
          y={y}
          letter={letter}
          isPlacedBlank={isPlacedBlank}
          pendingLetter={pending?.letter}
          pendingIsBlank={pending?.isBlank}
          isDraggedOver={dragOver === coord}
          // Show tap target indicator when a tile is selected and cell is empty
          isTapTarget={
            selectedTileIndex !== null && !tile && !pending && !disabled
          }
          isHighlighted={Boolean(highlightCoords?.has(coord))}
          bonusWord={bonusWordCoords?.get(coord)}
          isFirstMove={isFirstMove}
          handlers={handlers}
        />,
      );
    }
  }

  return (
    <div
      ref={boardRef}
      className={`board ${disabled ? "disabled" : ""} ${opponentPlacing ? "opponent-placing" : ""}`}
      style={boardStyle}
    >
      {cells}
    </div>
  );
}

export default Board;
