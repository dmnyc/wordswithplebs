/**
 * Zooms the board in while a finger drags a tile over it.
 *
 * On a phone a zoomed-out square is about half as wide as the tile held above
 * it, so holding the tile still zooms the board in around the square it's aimed
 * at. Tiles (touchDrag) report where they're aimed; the board (ZoomableBoard)
 * registers itself here to act on it.
 */

export interface BoardDragZoom {
  /** The aim point of a dragged tile moved over the board. */
  aim(x: number, y: number): void;
  /** The tile left the board (e.g. went back over the rack). */
  leave(): void;
  /** The drag finished, dropped or not. */
  end(): void;
}

let board: BoardDragZoom | null = null;
let onBoardMoved: (() => void) | null = null;

export function registerBoardDragZoom(zoom: BoardDragZoom): () => void {
  board = zoom;
  return () => {
    if (board === zoom) board = null;
  };
}

/** Start a drag. `moved` runs whenever the board shifts under a still finger. */
export function startDragZoom(moved: () => void): void {
  onBoardMoved = moved;
}

export function aimDragZoom(x: number, y: number, overBoard: boolean): void {
  if (overBoard) board?.aim(x, y);
  else board?.leave();
}

export function endDragZoom(): void {
  onBoardMoved = null;
  board?.end();
}

export function notifyBoardMoved(): void {
  onBoardMoved?.();
}

/** Zoom only when squares are smaller than a fingertip needs (px). */
export const SMALL_SQUARE = 36;
/** Hold the tile this still (px) for this long (ms) to zoom in. */
export const HOLD_RADIUS = 12;
export const HOLD_MS = 180;
/** Holding this close to an edge (px) for this long (ms) slides the board. */
export const EDGE = 36;
export const EDGE_DELAY_MS = 300;
/** Sliding speed right at the edge, in px per ms. */
const EDGE_SPEED = 0.35;

/**
 * How fast to slide along one axis for an aim point at `pos` in a view `size`
 * wide: positive near the start (content moves toward the finger), negative
 * near the end, 0 in the middle.
 */
export function edgeVelocity(pos: number, size: number): number {
  const near = (gap: number) => Math.min(1, Math.max(0, 1 - gap / EDGE));
  return EDGE_SPEED * (near(pos) - near(size - pos)) || 0;
}
