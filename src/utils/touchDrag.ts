/**
 * Touch drag for tiles.
 *
 * Mobile browsers don't run HTML5 drag-and-drop reliably, so on touch we move
 * a floating copy of the tile ourselves and hand the drop to the board or rack
 * through a DOM event. Desktop keeps using native drag-and-drop.
 *
 * Drop targets mark themselves with `data-cell="x,y"` (board squares) or
 * `data-rack-slot="i"` (rack slots), inside a container that listens for
 * TOUCH_DROP_EVENT.
 */

import { aimDragZoom, endDragZoom, startDragZoom } from "./dragZoom";
import { isPointInRackDragZone } from "./rackMotion";

export type TileDragPayload =
  | { source: "rack"; index: number }
  | { source: "board"; x: number; y: number };

export interface TouchDragRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const TOUCH_DROP_EVENT = "wwz-touch-drop";

export interface TouchDropDetail {
  payload: TileDragPayload;
  clientX?: number;
  clientY?: number;
  ghostRect?: TouchDragRect | null;
}

export interface TouchDragMoveInfo {
  clientX: number;
  clientY: number;
  overBoard: boolean;
}

export interface TouchDragEndInfo {
  dropped: boolean;
  clientX: number;
  clientY: number;
  ghostRect: TouchDragRect | null;
}

export interface TouchDragOptions {
  payload: TileDragPayload;
  /** Called when the finger starts dragging. Return false to cancel. */
  onStart?: () => boolean | void;
  /** Called as the finger moves during an active drag. */
  onMove?: (info: TouchDragMoveInfo) => void;
  /** Called when the drag ends, dropped or not (after drop dispatch). */
  onEnd?: (info: TouchDragEndInfo) => void;
}

/** Movement (px) before a touch counts as a drag rather than a tap. */
const DRAG_THRESHOLD = 6;
/** How far above the finger the lifted tile floats, so the finger doesn't hide it. */
const LIFT = 40;
/** The lift just above the rack, small enough to aim at the board's last row. */
const LIFT_AT_RACK = 8;

/**
 * Lift for a finger at `y`. The rack sits right below the board, so with a full
 * lift the finger would be on the rack before the tile reached the last row.
 * The tile sinks toward the finger over the last stretch above the rack.
 */
export function liftAt(y: number, rackTop: number | null): number {
  if (rackTop === null) return LIFT;
  const gap = rackTop - y;
  const t = Math.min(1, gap >= 0 ? gap / 60 : -gap / 20);
  return LIFT_AT_RACK + (LIFT - LIFT_AT_RACK) * t;
}
const DROP_SELECTOR = "[data-cell], [data-rack-slot], [data-rack]";

/**
 * Native HTML5 drag on phones and tablets can fight the touch drag (iOS starts
 * its own drag on a long press), so tiles only use it with a mouse or trackpad.
 */
export const nativeDragEnabled =
  typeof window === "undefined" ||
  typeof window.matchMedia !== "function" ||
  !window.matchMedia("(hover: none) and (pointer: coarse)").matches;

/** Directions to look for a square, straight ones first. */
const NEARBY = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];

function findDropTarget(x: number, y: number): HTMLElement | null {
  const el = document.elementFromPoint(x, y);
  if (!(el instanceof Element)) return null;
  const target = el.closest<HTMLElement>(DROP_SELECTOR);
  if (target || !el.closest(".board")) return target;
  // On the board but between squares (or on its border): use the nearest one.
  for (const r of [2, 4, 7, 10, 14, 20, 28]) {
    for (const [dx, dy] of NEARBY) {
      const near = document
        .elementFromPoint(x + dx * r, y + dy * r)
        ?.closest<HTMLElement>("[data-cell]");
      if (near) return near;
    }
  }
  return null;
}

interface Highlight {
  el: HTMLElement;
  classes: string[];
}

/**
 * What to highlight for a drop on `target`, or null for nothing:
 * - an empty board square;
 * - for a board tile over the rack, the whole rack (it goes back to its spot).
 * Rack-to-rack reordering highlights are driven magnetically by Rack itself.
 */
function highlightFor(
  target: HTMLElement,
  payload: TileDragPayload,
): Highlight | null {
  if (target.hasAttribute("data-cell")) {
    return target.querySelector(".tile")
      ? null
      : { el: target, classes: ["drag-over"] };
  }
  if (payload.source === "board") {
    const rack = target.closest<HTMLElement>("[data-rack]");
    return rack ? { el: rack, classes: ["drag-over"] } : null;
  }
  return null;
}

/**
 * Dropping rack tile `from` on slot `to` puts it at index `to`, so it lands
 * after that slot's tile when moving right and before it when moving left.
 */
export function rackDropSide(from: number, to: number) {
  return to > from ? "drop-after" : "drop-before";
}

/**
 * On-screen width of a tile on the board, pinch zoom included, or null when
 * there's no board. Board tiles are their square minus 4px (Tile.css).
 */
export function boardTileSize(): number | null {
  const cell = document.querySelector<HTMLElement>("[data-cell]");
  if (!cell?.offsetWidth) return null;
  const zoom = cell.getBoundingClientRect().width / cell.offsetWidth;
  return Math.max(0, (cell.offsetWidth - 4) * zoom);
}

/**
 * Resize a copy of a tile (a drag preview, outside the board) to `size` px,
 * with letter and value in the board's proportions.
 */
export function sizeTileCopy(copy: HTMLElement, size: number): void {
  copy.style.width = `${size}px`;
  copy.style.height = `${size}px`;
  const letter = copy.querySelector<HTMLElement>(".tile-letter");
  const value = copy.querySelector<HTMLElement>(".tile-value");
  if (letter) letter.style.fontSize = `${size * 0.54}px`;
  if (value) value.style.fontSize = `${size * 0.24}px`;
}

/**
 * Attaches touch drag to a tile element. Returns a cleanup function.
 * `getOptions` is read on every touch, so callers can pass fresh props.
 */
export function attachTouchDrag(
  el: HTMLElement,
  getOptions: () => TouchDragOptions | null,
): () => void {
  let touchId: number | null = null;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let dragging = false;
  let ghost: HTMLElement | null = null;
  let highlighted: Highlight | null = null;
  // Outline of the target square drawn above the lifted tile, which would
  // otherwise cover the square's own highlight.
  let marker: HTMLElement | null = null;
  let active: TouchDragOptions | null = null;
  let suppressClickUntil = 0;
  // The lifted copy is the source tile's size, growing to the board tile's
  // size over a scaled-up board so it doesn't jump when it lands. It never
  // shrinks: on phones board tiles are tiny and the copy must stay visible
  // above the finger.
  let sourceSize = 0;
  let boardSize: number | null = null;
  let ghostSize = 0;
  let rackTop: number | null = null;

  const sizeGhost = (overBoard: boolean) => {
    if (!ghost) return;
    const size = overBoard && boardSize ? Math.max(boardSize, sourceSize) : sourceSize;
    if (!size || Math.abs(size - ghostSize) < 0.5) return;
    ghostSize = size;
    sizeTileCopy(ghost, size);
  };

  const findTouch = (list: TouchList) => {
    for (let i = 0; i < list.length; i++) {
      if (list[i].identifier === touchId) return list[i];
    }
    return null;
  };

  const placeMarker = () => {
    if (!marker || !highlighted) return;
    const r = highlighted.el.getBoundingClientRect();
    marker.style.transform = `translate(${r.left}px, ${r.top}px)`;
    marker.style.width = `${r.width}px`;
    marker.style.height = `${r.height}px`;
  };

  const setHighlight = (target: HTMLElement | null) => {
    const next = target && active ? highlightFor(target, active.payload) : null;
    if (
      next?.el === highlighted?.el &&
      next?.classes.join() === highlighted?.classes.join()
    ) {
      placeMarker();
      return;
    }
    highlighted?.el.classList.remove(...highlighted.classes);
    next?.el.classList.add(...next.classes);
    highlighted = next;
    sizeGhost(Boolean(next?.el.hasAttribute("data-cell")));

    if (next?.el.hasAttribute("data-cell")) {
      if (!marker) {
        marker = document.createElement("div");
        marker.className = "tile-drop-marker";
        marker.setAttribute("aria-hidden", "true");
        document.body.appendChild(marker);
      }
      placeMarker();
    } else {
      marker?.remove();
      marker = null;
    }
  };

  // Aim with the lifted tile, except over the rack: there the lifted tile sits
  // over the board, so aim with the finger to keep rack moves on the rack.
  const targetAt = (x: number, y: number) => {
    const underFinger = findDropTarget(x, y);
    if (underFinger?.closest("[data-rack]")) return underFinger;
    return findDropTarget(x, y - liftAt(y, rackTop)) ?? underFinger;
  };

  // The board zoomed or slid under a still finger: aim again.
  const onBoardMoved = () => {
    if (!dragging) return;
    boardSize = boardTileSize();
    setHighlight(targetAt(lastX, lastY));
    sizeGhost(Boolean(highlighted?.el.hasAttribute("data-cell")));
  };

  const moveGhost = (x: number, y: number) => {
    if (!ghost) return;
    ghost.style.transform = `translate(${x}px, ${y - liftAt(y, rackTop)}px) translate(-50%, -50%) scale(1.25)`;
  };

  const captureGhostRect = (): TouchDragRect | null => {
    if (!ghost) return null;
    const r = ghost.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };

  const beginDrag = (x: number, y: number) => {
    if (!active || active.onStart?.() === false) {
      reset();
      return;
    }
    dragging = true;
    startDragZoom(onBoardMoved);
    sourceSize = el.getBoundingClientRect().width;
    boardSize = boardTileSize();
    rackTop = document.querySelector("[data-rack]")?.getBoundingClientRect().top ?? null;
    ghostSize = 0;
    ghost = el.cloneNode(true) as HTMLElement;
    ghost.classList.remove("dragging", "highlighted", "bonus-word");
    ghost.classList.add("tile-touch-ghost");
    ghost.removeAttribute("draggable");
    ghost.setAttribute("aria-hidden", "true");
    document.body.appendChild(ghost);
    sizeGhost(Boolean(el.closest("[data-cell]")));
    moveGhost(x, y);
    el.classList.add("dragging");
    navigator.vibrate?.(10);
  };

  const cleanupVisuals = () => {
    setHighlight(null);
    ghost?.remove();
    ghost = null;
    if (dragging) {
      el.classList.remove("dragging");
    }
  };

  const reset = (endInfo?: TouchDragEndInfo) => {
    const wasDragging = dragging;
    const prevActive = active;
    cleanupVisuals();
    dragging = false;
    touchId = null;
    active = null;
    if (wasDragging) {
      prevActive?.onEnd?.(
        endInfo ?? {
          dropped: false,
          clientX: lastX,
          clientY: lastY,
          ghostRect: null,
        },
      );
      endDragZoom();
    }
  };

  const onTouchStart = (e: TouchEvent) => {
    if (touchId !== null || e.touches.length > 1) {
      // A second finger means a pinch, not a drag.
      if (!dragging) reset();
      return;
    }
    const options = getOptions();
    if (!options) return;
    const touch = e.changedTouches[0];
    touchId = touch.identifier;
    startX = touch.clientX;
    startY = touch.clientY;
    lastX = startX;
    lastY = startY;
    active = options;
  };

  const onTouchMove = (e: TouchEvent) => {
    if (touchId === null) return;
    const touch = findTouch(e.changedTouches);
    if (!touch) return;
    lastX = touch.clientX;
    lastY = touch.clientY;

    if (!dragging) {
      if (e.touches.length > 1) {
        reset();
        return;
      }
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      beginDrag(touch.clientX, touch.clientY);
      if (!dragging) return;
    }

    // Keep the page and the zoomable board from scrolling or panning.
    e.preventDefault();
    e.stopPropagation();
    moveGhost(touch.clientX, touch.clientY);
    const target = targetAt(touch.clientX, touch.clientY);
    setHighlight(target);
    const overBoard = Boolean(target?.hasAttribute("data-cell"));
    aimDragZoom(touch.clientX, touch.clientY - liftAt(touch.clientY, rackTop), overBoard);
    active?.onMove?.({
      clientX: touch.clientX,
      clientY: touch.clientY,
      overBoard,
    });
  };

  const onTouchEnd = (e: TouchEvent) => {
    if (touchId === null) return;
    const touch = findTouch(e.changedTouches);
    if (!touch) return;
    lastX = touch.clientX;
    lastY = touch.clientY;

    if (dragging) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickUntil = Date.now() + 400;
      const payload = active?.payload;
      const prevActive = active;
      const ghostRect = captureGhostRect();
      let target =
        e.type === "touchend" ? targetAt(touch.clientX, touch.clientY) : null;
      // Keep horizontal rack reorders locked to the rack even if the thumb
      // drifts slightly above or below the rack row.
      if (!target && e.type === "touchend" && payload?.source === "rack") {
        const rackEl = document.querySelector<HTMLElement>("[data-rack]");
        if (
          rackEl &&
          isPointInRackDragZone(
            touch.clientX,
            touch.clientY,
            rackEl.getBoundingClientRect(),
          )
        ) {
          target = rackEl;
        }
      }

      cleanupVisuals();
      dragging = false;
      touchId = null;
      active = null;

      const dropped = Boolean(target && payload);
      if (target && payload) {
        target.dispatchEvent(
          new CustomEvent<TouchDropDetail>(TOUCH_DROP_EVENT, {
            bubbles: true,
            detail: {
              payload,
              clientX: touch.clientX,
              clientY: touch.clientY,
              ghostRect,
            },
          }),
        );
      }
      prevActive?.onEnd?.({
        dropped,
        clientX: touch.clientX,
        clientY: touch.clientY,
        ghostRect,
      });
      endDragZoom();
      return;
    }
    reset();
  };

  // A finished drag shouldn't also count as a tap on the tile.
  const onClick = (e: MouseEvent) => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  el.addEventListener("touchstart", onTouchStart, { passive: true });
  el.addEventListener("touchmove", onTouchMove, { passive: false });
  el.addEventListener("touchend", onTouchEnd, { passive: false });
  el.addEventListener("touchcancel", onTouchEnd, { passive: false });
  el.addEventListener("click", onClick, true);

  return () => {
    reset();
    el.removeEventListener("touchstart", onTouchStart);
    el.removeEventListener("touchmove", onTouchMove);
    el.removeEventListener("touchend", onTouchEnd);
    el.removeEventListener("touchcancel", onTouchEnd);
    el.removeEventListener("click", onClick, true);
  };
}

/** Listens for touch drops inside `el`. Returns a cleanup function. */
export function onTouchDrop(
  el: HTMLElement,
  handler: (
    payload: TileDragPayload,
    target: HTMLElement,
    detail: TouchDropDetail,
  ) => void,
): () => void {
  const listener = (e: Event) => {
    const detail = (e as CustomEvent<TouchDropDetail>).detail;
    if (detail?.payload && e.target instanceof HTMLElement) {
      handler(detail.payload, e.target, detail);
    }
  };
  el.addEventListener(TOUCH_DROP_EVENT, listener);
  return () => el.removeEventListener(TOUCH_DROP_EVENT, listener);
}
