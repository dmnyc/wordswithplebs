import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  EDGE_DELAY_MS,
  HOLD_MS,
  HOLD_RADIUS,
  SMALL_SQUARE,
  edgeVelocity,
  notifyBoardMoved,
  registerBoardDragZoom,
} from "../utils/dragZoom";
import { BOARD_SIZE } from "../engine/constants";
import "./ZoomableBoard.css";

interface ZoomableBoardProps {
  children: ReactNode;
  gameId: string;
  /** The player has tiles on the board that aren't played yet. */
  placing?: boolean;
}

const MIN_SCALE = 1;
const MAX_SCALE = 3;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SCALE = 2;
const DRAG_SCALE = 2;
const DRAG_ZOOM_MS = 180;
const MOVE_THRESHOLD = 5;
const ZOOM_HINT_KEY = "wwz_zoom_hint_seen";

/** Show the zoom tips once per device, and only where fingers are the pointer. */
function shouldShowZoomHint(): boolean {
  try {
    return (
      window.matchMedia("(pointer: coarse)").matches && !localStorage.getItem(ZOOM_HINT_KEY)
    );
  } catch {
    return false;
  }
}

function getTouchDistance(t1: React.Touch, t2: React.Touch): number {
  const dx = t1.clientX - t2.clientX;
  const dy = t1.clientY - t2.clientY;
  return Math.sqrt(dx * dx + dy * dy);
}

function getTouchMidpoint(t1: React.Touch, t2: React.Touch) {
  return {
    x: (t1.clientX + t2.clientX) / 2,
    y: (t1.clientY + t2.clientY) / 2,
  };
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function ZoomableBoard({ children, gameId, placing = false }: ZoomableBoardProps) {
  const [isTouchDevice] = useState(
    () =>
      typeof navigator !== "undefined" &&
      (navigator.maxTouchPoints > 0 || "ontouchstart" in window),
  );

  const [showHint, setShowHint] = useState(shouldShowZoomHint);
  const dismissHint = useCallback(() => {
    setShowHint(false);
    try {
      localStorage.setItem(ZOOM_HINT_KEY, "1");
    } catch {
      /* It shows again next time. */
    }
  }, []);

  // Transform state — only updated on gesture end or throttled for re-render
  const [scale, setScale] = useState(1);
  const [translate, setTranslate] = useState({ x: 0, y: 0 });
  const [animating, setAnimating] = useState(false);

  // Refs for gesture tracking (no re-renders during active gesture)
  const scaleRef = useRef(1);
  const translateRef = useRef({ x: 0, y: 0 });
  const isPinchingRef = useRef(false);
  const isPanningRef = useRef(false);
  const hasMovedRef = useRef(false);
  const lastPinchDistRef = useRef(0);
  const lastPanPosRef = useRef({ x: 0, y: 0 });
  const lastTapTimeRef = useRef(0);
  const touchCountRef = useRef(0);
  const layerTimerRef = useRef<ReturnType<typeof setTimeout>>();
  // Zoomed in by dragging a tile (not by the player), so it zooms back out.
  const autoZoomedRef = useRef(false);
  const tileDraggingRef = useRef(false);
  const placingRef = useRef(placing);
  placingRef.current = placing;

  const containerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);

  // Reset zoom when game changes
  useEffect(() => {
    autoZoomedRef.current = false;
    scaleRef.current = 1;
    translateRef.current = { x: 0, y: 0 };
    setScale(1);
    setTranslate({ x: 0, y: 0 });
  }, [gameId]);

  const applyTransform = useCallback(() => {
    if (!innerRef.current) return;
    const s = scaleRef.current;
    const t = translateRef.current;
    const style = innerRef.current.style;
    style.transform = `scale(${s}) translate(${t.x}px, ${t.y}px)`;
    // Moving is smoother as a layer, but a layer left on stretches the
    // zoomed-out board, so drop it when still and the tiles draw sharp.
    style.willChange = "transform";
    clearTimeout(layerTimerRef.current);
    layerTimerRef.current = setTimeout(() => {
      style.willChange = "";
    }, 220);
  }, []);

  const commitState = useCallback(() => {
    setScale(scaleRef.current);
    setTranslate({ ...translateRef.current });
  }, []);

  const clampPan = useCallback((tx: number, ty: number, s: number) => {
    if (!containerRef.current || !innerRef.current) return { x: tx, y: ty };
    const container = containerRef.current.getBoundingClientRect();
    const board = innerRef.current.children[0];
    if (!(board instanceof HTMLElement)) return { x: tx, y: ty };

    // Layout size ignores the current zoom. Measuring the board on screen here
    // would mix the old zoom with the new one and pull it to the top-left.
    const scaledW = board.offsetWidth * s;
    const scaledH = board.offsetHeight * s;

    // With transform-origin: 0 0, translate(0,0) shows top-left.
    // To see bottom-right, need negative translate.
    // Range: -(scaledW - containerW)/s .. 0
    if (scaledW <= container.width) {
      tx = 0;
    } else {
      const minTx = -(scaledW - container.width) / s;
      tx = clamp(tx, minTx, 0);
    }
    if (scaledH <= container.height) {
      ty = 0;
    } else {
      const minTy = -(scaledH - container.height) / s;
      ty = clamp(ty, minTy, 0);
    }
    return { x: tx, y: ty };
  }, []);

  const resetZoom = useCallback(() => {
    autoZoomedRef.current = false;
    scaleRef.current = 1;
    translateRef.current = { x: 0, y: 0 };
    setAnimating(true);
    commitState();
    applyTransform();
    setTimeout(() => setAnimating(false), 200);
  }, [applyTransform, commitState]);

  // Zoom in while a dragged tile is held still over the board.
  useEffect(() => {
    if (!isTouchDevice) return;
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    let holdAt: { x: number; y: number } | null = null;
    let aimAt: { x: number; y: number } | null = null;
    let edgeSince = 0;
    let lastFrame = 0;

    const zoomIn = () => {
      const container = containerRef.current;
      const inner = innerRef.current?.children[0];
      if (!container || !aimAt || !(inner instanceof HTMLElement)) return;
      if (scaleRef.current > 1 || inner.offsetWidth / BOARD_SIZE >= SMALL_SQUARE) return;
      const rect = container.getBoundingClientRect();
      // This point of the board stays where it is while everything grows.
      const cx = aimAt.x - rect.left;
      const cy = aimAt.y - rect.top;
      const started = performance.now();
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      autoZoomedRef.current = true;
      setAnimating(false);
      cancelAnimationFrame(frame);
      const step = (now: number) => {
        const p = still ? 1 : clamp((now - started) / DRAG_ZOOM_MS, 0, 1);
        const s = 1 + (DRAG_SCALE - 1) * (1 - (1 - p) ** 3);
        scaleRef.current = s;
        translateRef.current = clampPan(cx / s - cx, cy / s - cy, s);
        applyTransform();
        notifyBoardMoved();
        if (p < 1) {
          frame = requestAnimationFrame(step);
          return;
        }
        commitState();
        edgeSince = 0;
        lastFrame = now;
        frame = tileDraggingRef.current ? requestAnimationFrame(slide) : 0;
      };
      frame = requestAnimationFrame(step);
    };

    // Runs during a drag on a zoomed-in board: slide it when held at an edge.
    // The delay lets a tile from the rack cross the bottom edge without sliding.
    const slide = (now: number) => {
      const elapsed = Math.min(50, now - lastFrame);
      lastFrame = now;
      const container = containerRef.current;
      if (container && aimAt && autoZoomedRef.current) {
        const rect = container.getBoundingClientRect();
        const vx = edgeVelocity(aimAt.x - rect.left, rect.width);
        const vy = edgeVelocity(aimAt.y - rect.top, rect.height);
        if (!vx && !vy) edgeSince = 0;
        else if (!edgeSince) edgeSince = now;
        else if (now - edgeSince >= EDGE_DELAY_MS) {
          const s = scaleRef.current;
          const from = translateRef.current;
          const to = clampPan(from.x + (vx * elapsed) / s, from.y + (vy * elapsed) / s, s);
          if (to.x !== from.x || to.y !== from.y) {
            translateRef.current = to;
            applyTransform();
            notifyBoardMoved();
          }
        }
      } else {
        edgeSince = 0;
      }
      frame = requestAnimationFrame(slide);
    };

    const stopHold = () => {
      clearTimeout(holdTimer);
      holdAt = null;
    };

    const unregister = registerBoardDragZoom({
      aim(x, y) {
        aimAt = { x, y };
        if (!tileDraggingRef.current) {
          tileDraggingRef.current = true;
          containerRef.current?.classList.add("tile-dragging");
          if (autoZoomedRef.current && !frame) {
            edgeSince = 0;
            lastFrame = performance.now();
            frame = requestAnimationFrame(slide);
          }
        }
        if (scaleRef.current > 1) return;
        if (!holdAt || Math.hypot(x - holdAt.x, y - holdAt.y) > HOLD_RADIUS) {
          stopHold();
          holdAt = { x, y };
          holdTimer = setTimeout(zoomIn, HOLD_MS);
        }
      },
      leave() {
        aimAt = null;
        stopHold();
      },
      end() {
        const wasDragging = tileDraggingRef.current;
        tileDraggingRef.current = false;
        containerRef.current?.classList.remove("tile-dragging");
        aimAt = null;
        stopHold();
        cancelAnimationFrame(frame);
        frame = 0;
        if (!wasDragging) return;
        if (autoZoomedRef.current && scaleRef.current < DRAG_SCALE) {
          // Dropped before it finished zooming: they had their square already.
          resetZoom();
          return;
        }
        commitState();
        // Give the drop a moment to land; nothing on the board means zoom out.
        setTimeout(() => {
          if (autoZoomedRef.current && !placingRef.current && !tileDraggingRef.current) {
            resetZoom();
          }
        }, 60);
      },
    });
    return () => {
      unregister();
      stopHold();
      cancelAnimationFrame(frame);
    };
  }, [isTouchDevice, applyTransform, clampPan, commitState, resetZoom]);

  // Played, cleared or taken back: show the whole board again.
  useEffect(() => {
    if (!placing && autoZoomedRef.current && !tileDraggingRef.current) resetZoom();
  }, [placing, resetZoom]);

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    touchCountRef.current = e.touches.length;

    if (e.touches.length === 2) {
      // Pinch start: from here the zoom is the player's own.
      autoZoomedRef.current = false;
      isPinchingRef.current = true;
      hasMovedRef.current = true;
      lastPinchDistRef.current = getTouchDistance(e.touches[0], e.touches[1]);
      setAnimating(false);
      e.preventDefault();
    } else if (e.touches.length === 1) {
      // Potential pan or tap
      isPanningRef.current = false;
      hasMovedRef.current = false;
      lastPanPosRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
      };
    }
  }, []);

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (e.touches.length === 2) {
        // Pinch zoom
        isPinchingRef.current = true;
        const dist = getTouchDistance(e.touches[0], e.touches[1]);
        const prev = lastPinchDistRef.current;
        if (prev > 0) {
          const delta = dist / prev;
          const newScale = clamp(
            scaleRef.current * delta,
            MIN_SCALE,
            MAX_SCALE,
          );

          // Zoom toward pinch midpoint
          if (containerRef.current) {
            const rect = containerRef.current.getBoundingClientRect();
            const mid = getTouchMidpoint(e.touches[0], e.touches[1]);
            // Point in container coordinates
            const cx = mid.x - rect.left;
            const cy = mid.y - rect.top;
            // Point in board (untransformed) coordinates
            const oldS = scaleRef.current;
            const bx = cx / oldS - translateRef.current.x;
            const by = cy / oldS - translateRef.current.y;
            // New translate so that the same board point stays under the midpoint
            const newTx = cx / newScale - bx;
            const newTy = cy / newScale - by;

            scaleRef.current = newScale;
            translateRef.current = clampPan(newTx, newTy, newScale);
          } else {
            scaleRef.current = newScale;
          }
          applyTransform();
        }
        lastPinchDistRef.current = dist;
        e.preventDefault();
      } else if (e.touches.length === 1 && !isPinchingRef.current) {
        const dx = e.touches[0].clientX - lastPanPosRef.current.x;
        const dy = e.touches[0].clientY - lastPanPosRef.current.y;
        const moved =
          Math.abs(dx) > MOVE_THRESHOLD || Math.abs(dy) > MOVE_THRESHOLD;

        if (moved) {
          hasMovedRef.current = true;
        }

        // Pan only when zoomed
        if (scaleRef.current > 1 && hasMovedRef.current) {
          isPanningRef.current = true;
          setAnimating(false);
          const s = scaleRef.current;
          const newTx = translateRef.current.x + dx / s;
          const newTy = translateRef.current.y + dy / s;
          translateRef.current = clampPan(newTx, newTy, s);
          applyTransform();
          lastPanPosRef.current = {
            x: e.touches[0].clientX,
            y: e.touches[0].clientY,
          };
          e.preventDefault();
        }
      }
    },
    [applyTransform, clampPan],
  );

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      if (isPinchingRef.current && e.touches.length < 2) {
        // Pinch ended
        isPinchingRef.current = false;
        lastPinchDistRef.current = 0;
        // Snap to 1x if close
        if (scaleRef.current < 1.1) {
          scaleRef.current = 1;
          translateRef.current = { x: 0, y: 0 };
          setAnimating(true);
          applyTransform();
          setTimeout(() => setAnimating(false), 200);
        }
        commitState();
        return;
      }

      if (isPanningRef.current) {
        isPanningRef.current = false;
        commitState();
        return;
      }

      // Single tap — check for double-tap
      if (!hasMovedRef.current && touchCountRef.current === 1) {
        const now = Date.now();
        const elapsed = now - lastTapTimeRef.current;
        if (elapsed < DOUBLE_TAP_MS && elapsed > 50) {
          // Double-tap: toggle zoom
          autoZoomedRef.current = false;
          e.preventDefault();
          setAnimating(true);
          if (scaleRef.current > 1) {
            scaleRef.current = 1;
            translateRef.current = { x: 0, y: 0 };
          } else {
            const touch = e.changedTouches[0];
            if (containerRef.current && touch) {
              const rect = containerRef.current.getBoundingClientRect();
              const cx = touch.clientX - rect.left;
              const cy = touch.clientY - rect.top;
              const newS = DOUBLE_TAP_SCALE;
              // Zoom toward tap point
              const bx = cx / scaleRef.current - translateRef.current.x;
              const by = cy / scaleRef.current - translateRef.current.y;
              const newTx = cx / newS - bx;
              const newTy = cy / newS - by;
              scaleRef.current = newS;
              translateRef.current = clampPan(newTx, newTy, newS);
            } else {
              scaleRef.current = DOUBLE_TAP_SCALE;
            }
          }
          applyTransform();
          commitState();
          setTimeout(() => setAnimating(false), 200);
          lastTapTimeRef.current = 0;
        } else {
          lastTapTimeRef.current = now;
        }
      }
    },
    [applyTransform, clampPan, commitState],
  );

  // Zooming in means they've got it.
  useEffect(() => {
    if (showHint && scale > 1) dismissHint();
  }, [showHint, scale, dismissHint]);

  // Desktop: render children directly
  if (!isTouchDevice) {
    return <>{children}</>;
  }

  return (
    <div
      ref={containerRef}
      className="zoomable-board-container"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      <div
        ref={innerRef}
        className={`zoomable-board-inner${animating ? " animating" : ""}`}
        style={{
          transform: `scale(${scale}) translate(${translate.x}px, ${translate.y}px)`,
        }}
      >
        {children}
      </div>
      {showHint && (
        <div className="zoom-hint" role="dialog" aria-label="Zooming the board">
          <div className="zoom-hint-pinch" aria-hidden="true">
            <i />
            <i />
          </div>
          <p className="zoom-hint-title">Get a closer look</p>
          <ul className="zoom-hint-list">
            <li>
              <b>Pinch</b> to zoom in or out
            </li>
            <li>
              <b>Double-tap</b> to zoom in, and again to zoom out
            </li>
            <li>
              <b>Drag</b> to move around while zoomed in
            </li>
          </ul>
          <button type="button" className="zoom-hint-btn" onClick={dismissHint}>
            Got it
          </button>
        </div>
      )}
      {scale > 1 && (
        <button
          className="zoom-reset-btn"
          onClick={resetZoom}
          type="button"
          aria-label="Reset zoom"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
            <line x1="8" y1="11" x2="14" y2="11" />
          </svg>
        </button>
      )}
    </div>
  );
}

export default ZoomableBoard;
