/**
 * The image posted with a shared prize tile: 1200×630 like the move card,
 * with the tile where the board goes and its name, level and goal on the
 * right. The tile is redrawn here to match PrizeTile.css, since a canvas
 * can't draw the CSS one.
 */
import { PRIZE_FAMILY_BY_ID, type PrizeFamily, type PrizeFamilyId } from "../prizes/catalog";
import { PRIZE_SYMBOLS, type PrizeSymbolKey } from "../prizes/symbols";
import { assertCanvasReadback } from "./canvasReadback";
import {
  BG,
  FONT,
  MOVE_CARD_HEIGHT,
  MOVE_CARD_WIDTH,
  MUTED,
  YELLOW,
  drawFooter,
  loadImage,
  mix,
  roundRect,
} from "./moveCard";

export interface PrizeCardData {
  family: PrizeFamilyId;
  /** 1–4. */
  level: number;
  playerName: string;
}

function familyAndLevel(d: PrizeCardData) {
  const family = PRIZE_FAMILY_BY_ID[d.family];
  const level = Math.max(1, Math.min(d.level, family.levels.length));
  return { family, level, info: family.levels[level - 1] };
}

/** "Challenger Level 2", or "Shuffler (Get Good Level 1)" for named levels. */
export function prizeFullName(family: PrizeFamily, level: number): string {
  const name = family.levels[level - 1].name;
  return name.startsWith(family.name) ? name : `${name} (${family.name} Level ${level})`;
}

/** Alt text for the image, for screen readers and the imeta tag. */
export function prizeCardAlt(d: PrizeCardData): string {
  const { family, level, info } = familyAndLevel(d);
  return `${d.playerName} earned the ${prizeFullName(family, level)} prize tile in Words With Zaps. ${info.goal}`;
}

/** The post's starting text. The player can edit it before posting. */
export function prizeShareText(d: Omit<PrizeCardData, "playerName">, link: string): string {
  const { family, level, info } = familyAndLevel({ ...d, playerName: "" });
  return `I earned the ${prizeFullName(family, level)} prize tile in #WordsWithZaps.\n\n${info.goal}\n\n${link}`;
}

// ---------------------------------------------------------------------------
// The tile.

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** A CSS linear-gradient(<deg>, …) over a box, as a canvas gradient. */
function cssLinear(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  deg: number,
  stops: [number, string][],
): CanvasGradient {
  const a = (deg * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const g = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
  for (const [at, color] of stops) g.addColorStop(at, color);
  return g;
}

/** A CSS radial-gradient(<rx> <ry> at <px> <py>, color 0%, transparent <end>). */
function fillRadial(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  at: [number, number],
  radii: [number, number],
  color: string,
  end: number,
) {
  ctx.save();
  ctx.translate(x + at[0] * size, y + at[1] * size);
  ctx.scale(radii[0] * size, radii[1] * size);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, color);
  g.addColorStop(end, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(-4, -4, 8, 8);
  ctx.restore();
}

/** A rounded rectangle added to the current path (no beginPath). */
function addRoundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** CSS `inset 0 <dy> 0 color`: a thin crescent along the top edge. */
function insetTopLine(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  dy: number,
  color: string,
) {
  ctx.save();
  ctx.beginPath();
  addRoundRect(ctx, x, y, w, h, r);
  ctx.clip();
  ctx.beginPath();
  addRoundRect(ctx, x, y, w, h, r);
  addRoundRect(ctx, x, y + dy, w, h, r);
  ctx.fillStyle = color;
  ctx.fill("evenodd");
  ctx.restore();
}

const SYMBOL_COLOR: Record<number, string> = { 1: "#24282e", 2: "#ffffff", 3: "#2a2140" };

/** The level's symbol as a standalone SVG, in the color the tile gives it. */
export function prizeSymbolSvg(family: PrizeFamily, level: number, width: number, height: number): string {
  const key: PrizeSymbolKey = family.levels[level - 1].symbol ?? family.symbol;
  const symbol = PRIZE_SYMBOLS[key];
  const legendary = level === 4;
  const [vx, vy, vw, vh] = symbol.viewBox.split(/\s+/).map(Number);
  const paint = legendary ? "url(#irid)" : SYMBOL_COLOR[level];
  const defs = legendary
    ? `<defs><linearGradient id="irid" gradientUnits="userSpaceOnUse" x1="${vx}" y1="${vy}" x2="${vx + vw}" y2="${vy + vh}">` +
      '<stop offset="0" stop-color="#fff"/><stop offset=".3" stop-color="#cfe9ff"/><stop offset=".55" stop-color="#e7d2ff"/>' +
      '<stop offset=".8" stop-color="#ffe3b8"/><stop offset="1" stop-color="#c8f5e0"/></linearGradient></defs>'
    : "";
  const paintAttrs =
    symbol.style === "line"
      ? `fill="none" stroke="${paint}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"`
      : `fill="${paint}"`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${symbol.viewBox}" width="${width}" height="${height}">` +
    `${defs}<g ${paintAttrs}>${symbol.body}</g></svg>`
  );
}

/** The symbol's box in tile units (PrizeTile.css): 30×28, wide ones 38×16. */
function symbolBox(family: PrizeFamily, level: number): [number, number] {
  const key: PrizeSymbolKey = family.levels[level - 1].symbol ?? family.symbol;
  return PRIZE_SYMBOLS[key].style === "wide" ? [38, 16] : [30, 28];
}

function loadSvg(svg: string): Promise<HTMLImageElement | null> {
  return loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
}

/**
 * Draw an earned prize tile (level 1–4) with its top-left corner at x, y,
 * the same as PrizeTile.css at that size. `symbol` is the level's symbol,
 * from prizeSymbolSvg at the box size.
 */
export function drawPrizeTile(
  ctx: CanvasRenderingContext2D,
  family: PrizeFamily,
  level: number,
  symbol: HTMLImageElement | null,
  x: number,
  y: number,
  size: number,
) {
  // Sizes scale with the tile (52px is the design size); shadows, rings and
  // highlight lines stay in plain px, as box-shadow does in PrizeTile.css.
  const u = size / 52;
  const r = 7 * u;
  const { c, a, b } = family.color;

  // Outer shadow (legendary: the gold ring and its glow instead).
  ctx.save();
  if (level === 4) {
    ctx.shadowColor = "rgba(255, 204, 0, 0.4)";
    ctx.shadowBlur = 12;
    roundRect(ctx, x - 1.5, y - 1.5, size + 3, size + 3, r + 1.5);
    ctx.fillStyle = "rgba(255, 204, 0, 0.9)";
    ctx.fill();
  } else {
    ctx.shadowColor = level === 1 ? "rgba(0, 0, 0, 0.55)" : level === 2 ? "rgba(0, 0, 0, 0.65)" : "rgba(0, 0, 0, 0.6)";
    ctx.shadowBlur = level === 1 ? 5 : 6;
    ctx.shadowOffsetY = 2;
    roundRect(ctx, x, y, size, size, r);
    ctx.fillStyle = "#000";
    ctx.fill();
  }
  ctx.restore();

  ctx.save();
  roundRect(ctx, x, y, size, size, r);
  ctx.clip();

  // Material.
  const lin = (deg: number, stops: [number, string][]) => cssLinear(ctx, x, y, size, size, deg, stops);
  if (level === 1) {
    ctx.fillStyle = lin(145, [
      [0, "#f2f4f7"],
      [0.3, "#c4cad2"],
      [0.6, "#7d848e"],
      [0.84, "#dde1e6"],
      [1, "#5a6068"],
    ]);
    ctx.fillRect(x, y, size, size);
    ctx.fillStyle = lin(135, [
      [0, rgba(a, 0.55)],
      [0.34, rgba(a, 0)],
      [0.62, rgba(b, 0.45)],
      [0.88, rgba(b, 0)],
    ]);
    ctx.fillRect(x, y, size, size);
  } else if (level === 2) {
    ctx.fillStyle = lin(145, [
      [0, mix(c, 0.55, "white")],
      [0.28, c],
      [0.6, mix(c, 0.4, "black")],
      [0.84, mix(c, 0.8, "white")],
      [1, mix(c, 0.25, "black")],
    ]);
    ctx.fillRect(x, y, size, size);
  } else if (level === 3) {
    ctx.fillStyle = lin(145, [
      [0, "#ffffff"],
      [0.18, "#cfe9ff"],
      [0.36, "#e7d2ff"],
      [0.54, "#ffe3b8"],
      [0.72, "#c8f5e0"],
      [0.88, "#d9d4ff"],
      [1, "#a9a1c9"],
    ]);
    ctx.fillRect(x, y, size, size);
  } else {
    ctx.fillStyle = lin(145, [
      [0, "#4b4e54"],
      [0.32, "#1d1e21"],
      [0.6, "#0b0b0c"],
      [0.84, "#2a2c30"],
      [1, "#060606"],
    ]);
    ctx.fillRect(x, y, size, size);
    fillRadial(ctx, x, y, size, [1, 1], [1, 0.8], "rgba(255, 214, 150, 0.28)", 0.55);
    fillRadial(ctx, x, y, size, [0, 0], [1.2, 0.9], "rgba(207, 233, 255, 0.35)", 0.5);
  }

  // The level strip and its pips.
  const sh = 9 * u;
  const sy = y + size - sh;
  ctx.fillStyle =
    level === 2
      ? cssLinear(ctx, x, sy, size, sh, 180, [[0, "#eef1f5"], [1, "#8b929c"]])
      : level === 4
        ? cssLinear(ctx, x, sy, size, sh, 90, [
            [0, "#cfe9ff"],
            [0.25, "#e7d2ff"],
            [0.5, "#ffe3b8"],
            [0.75, "#c8f5e0"],
            [1, "#d9d4ff"],
          ])
        : cssLinear(ctx, x, sy, size, sh, 180, [[0, c], [1, mix(c, 0.55, "black")]]);
  ctx.fillRect(x, sy, size, sh);
  ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
  ctx.fillRect(x, sy, size, 1);
  const pip = 3.5 * u;
  const gap = 3 * u;
  const pipsW = level * pip + (level - 1) * gap;
  ctx.fillStyle = level === 2 ? mix(c, 0.6, "black") : level === 4 ? "#2a2140" : "rgba(255, 255, 255, 0.92)";
  for (let i = 0; i < level; i++) {
    ctx.beginPath();
    ctx.arc(x + (size - pipsW) / 2 + i * (pip + gap) + pip / 2, sy + sh / 2, pip / 2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Symbol: centered, 4 units above the middle (the CSS margin-top: -8).
  if (symbol && symbol.naturalWidth > 0) {
    const [bw, bh] = symbolBox(family, level).map((v) => v * u);
    ctx.save();
    if (level === 2) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
      ctx.shadowBlur = 1;
      ctx.shadowOffsetY = 1;
    }
    ctx.drawImage(symbol, x + (size - bw) / 2, y + size / 2 - 4 * u - bh / 2, bw, bh);
    ctx.restore();
  }

  // Sheen streak at 115°, soft light.
  ctx.globalCompositeOperation = "soft-light";
  ctx.fillStyle = lin(115, [
    [0.3, "rgba(255, 255, 255, 0)"],
    [0.45, "rgba(255, 255, 255, 0.45)"],
    [0.58, "rgba(255, 255, 255, 0)"],
  ]);
  ctx.fillRect(x, y, size, size);
  ctx.restore();

  // Inset top highlight.
  if (level < 4) {
    const alpha = level === 1 ? 0.75 : level === 2 ? 0.5 : 0.9;
    insetTopLine(ctx, x, y, size, size, r, 1, `rgba(255, 255, 255, ${alpha})`);
  }
}

// ---------------------------------------------------------------------------
// The card.

function fitFont(ctx: CanvasRenderingContext2D, text: string, weight: number, max: number, min: number, width: number) {
  let px = max;
  ctx.font = `${weight} ${px}px ${FONT}`;
  while (px > min && ctx.measureText(text).width > width) {
    px -= 2;
    ctx.font = `${weight} ${px}px ${FONT}`;
  }
  return px;
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > width) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, width: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= width || !line) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = ellipsize(ctx, `${kept[maxLines - 1]} ${lines.slice(maxLines).join(" ")}`, width);
    return kept;
  }
  return lines;
}

export interface PrizeCardImages {
  logo: HTMLImageElement | null;
  symbol: HTMLImageElement | null;
}

/** Tile edge on the card, in px. */
const CARD_TILE = 500;

export function drawPrizeCard(ctx: CanvasRenderingContext2D, d: PrizeCardData, img: PrizeCardImages) {
  const { family, level, info } = familyAndLevel(d);
  const W = MOVE_CARD_WIDTH;
  const H = MOVE_CARD_HEIGHT;
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);

  // The tile, where the board sits on a move card.
  drawPrizeTile(ctx, family, level, img.symbol, 45 + (540 - CARD_TILE) / 2, (H - CARD_TILE) / 2, CARD_TILE);

  // Right column, as on the move card.
  const rx = 655;
  const rw = W - rx - 50;
  const markY = 52;
  let textX = rx;
  if (img.logo && img.logo.naturalWidth > 0) {
    const lw = (40 * img.logo.naturalWidth) / img.logo.naturalHeight;
    ctx.drawImage(img.logo, rx, markY, lw, 40);
    textX = rx + lw + 16;
  }
  ctx.fillStyle = "#f5f5f5";
  ctx.font = `700 26px ${FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("Words With Zaps", textX, markY + 21);

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = MUTED;
  ctx.font = `600 18px ${FONT}`;
  ctx.fillText(ellipsize(ctx, `${d.playerName.toUpperCase()} EARNED`, rw), rx, 162);

  // Get Good levels have their own names (Shuffler, Word Nerd, Genius).
  const title = info.name.startsWith(family.name) ? family.name : info.name;
  ctx.fillStyle = family.color.a;
  fitFont(ctx, title, 700, 72, 40, rw);
  ctx.fillText(ellipsize(ctx, title, rw), rx, 234);

  ctx.fillStyle = YELLOW;
  ctx.font = `700 44px ${FONT}`;
  ctx.fillText(`Level ${level}`, rx, 297);

  ctx.fillStyle = "#d0d0d0";
  ctx.font = `500 26px ${FONT}`;
  wrapLines(ctx, info.goal, rw, 5).forEach((line, i) => ctx.fillText(line, rx, 360 + i * 34));

  drawFooter(ctx, rx, rx + rw, H - 30);
}

/** Render the card to a PNG. Waits for the app font so the text matches. */
export async function renderPrizeCard(d: PrizeCardData): Promise<Blob> {
  try {
    await Promise.all([document.fonts.load(`700 40px "Space Grotesk"`), document.fonts.load(`600 20px "Space Grotesk"`)]);
  } catch {
    // Falls back to the system font.
  }
  const { family, level } = familyAndLevel(d);
  const u = CARD_TILE / 52;
  const [bw, bh] = symbolBox(family, level).map((v) => Math.round(v * u * 2));
  const [logo, symbol] = await Promise.all([
    loadImage("/assets/wwz_logo_abbr_horiz.png"),
    loadSvg(prizeSymbolSvg(family, level, bw, bh)),
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = MOVE_CARD_WIDTH;
  canvas.height = MOVE_CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas not available");
  drawPrizeCard(ctx, d, { logo, symbol });
  assertCanvasReadback();
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not draw the prize tile image"))), "image/png"),
  );
}
