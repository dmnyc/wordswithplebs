/**
 * Privacy browsers and extensions (Brave's strict fingerprinting mode, Firefox
 * with resist-fingerprinting, Tor, CanvasBlocker) can hand back noise instead
 * of what was drawn when a site reads a canvas. The picture looks right on
 * screen, but the exported PNG is garbage. We check with a few known pixels
 * before exporting, and post text only when the readback can't be trusted.
 */

/** Thrown instead of exporting a canvas the browser would fake. */
export class CanvasBlockedError extends Error {
  constructor() {
    super("The browser blocks reading canvas pixels");
    this.name = "CanvasBlockedError";
  }
}

// Opaque, saturated and far from white, so blank or noisy readbacks can't pass.
export const PROBE_COLORS: [number, number, number][] = [
  [200, 30, 60],
  [20, 180, 90],
  [40, 60, 220],
  [240, 200, 20],
];

/**
 * Brave's default mode nudges a few values by a point or two, which doesn't
 * show in the image, so allow a little slack. Faked readbacks are far off.
 */
const TOLERANCE = 8;

/** Whether RGBA data read back from the probe matches the probe colors. */
export function probeMatches(data: ArrayLike<number>): boolean {
  if (data.length < PROBE_COLORS.length * 4) return false;
  return PROBE_COLORS.every((rgb, i) => {
    const at = i * 4;
    return (
      rgb.every((v, c) => Math.abs(data[at + c] - v) <= TOLERANCE) &&
      data[at + 3] >= 255 - TOLERANCE
    );
  });
}

let trusted: boolean | null = null;

/** Draws the probe once per visit and remembers the answer. */
export function canvasReadbackWorks(): boolean {
  if (trusted !== null) return trusted;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = PROBE_COLORS.length;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return (trusted = false);
    PROBE_COLORS.forEach(([r, g, b], x) => {
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.fillRect(x, 0, 1, 1);
    });
    trusted = probeMatches(ctx.getImageData(0, 0, PROBE_COLORS.length, 1).data);
  } catch {
    trusted = false;
  }
  return trusted;
}

/** Throws CanvasBlockedError when exported pixels would be fake. */
export function assertCanvasReadback(): void {
  if (!canvasReadbackWorks()) throw new CanvasBlockedError();
}

/** A share image's state; "blocked" means the browser faked the readback. */
export type ImageStatus = "none" | "drawing" | "ready" | "failed" | "blocked";
