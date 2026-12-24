/**
 * The image attached to a move post: the word as tiles, the points, the
 * score after the move, and the board with the new tiles lit. Drawn on a
 * canvas (1200×630, the usual social card shape) from game data only, so it
 * looks the same on every device. Your rack is never shown.
 */
import { fetchStillImage } from "./firstFrame";
import type { BoardTile } from "../types/game";
import {
  BINGO_BONUS,
  BOARD_SIZE,
  LETTER_VALUES,
  NOSTR_BONUS_WORDS,
  getMultiplier,
} from "../engine/constants";
import { assertCanvasReadback } from "./canvasReadback";

export const MOVE_CARD_WIDTH = 1200;
export const MOVE_CARD_HEIGHT = 630;

export interface BoardBonusMove {
  bonusWords?: string[];
  bonusWordCoords?: string[];
}

export interface MoveCardData {
  word: string;
  points: number;
  /** The board after the move ("x,y" → letter or blank tile). */
  board: Record<string, string | BoardTile>;
  /** Where this move's tiles went. */
  placed: { x: number; y: number }[];
  playerName: string;
  opponentName: string;
  /** Profile picture URLs, drawn when the card is rendered with avatars. */
  playerPicture?: string;
  opponentPicture?: string;
  playerScore: number;
  opponentScore: number;
  bingo?: boolean;
  /** Points from zap squares this move covered (not the opening word's center square). */
  zapBonus?: number;
  bonusWords?: string[];
  /** Previously played bonus words on the board so they stay highlighted on later turn snapshots. */
  boardBonusMoves?: BoardBonusMove[];
}

/**
 * 2.0 bonus-word colors, from the prize tile families: Orange Pilled for
 * Bitcoin words, Purple Pilled for Nostr words. Drawn in the bonus-word metal
 * (fillBonusMetal), not the prize tiles' own anodized recipe.
 */
const BONUS_STYLE = {
  bitcoin: { base: "#f7931a", chip: "rgba(247, 147, 26, 0.16)", label: "#ffb347" },
  nostr: { base: "#8a5cf6", chip: "rgba(138, 92, 246, 0.2)", label: "#c39bff" },
} as const;
export type BonusKind = keyof typeof BONUS_STYLE;
/**
 * How bonus-word tiles are drawn: "flat" (today: solid orange or purple, like
 * the cream tiles' soft gradient) or "metal" (2.0: the bonus-word metal).
 */
export type BonusFinish = "flat" | "metal";

// The Nostr ostrich ("nostrich") by SovrynMatt, released by its author as free
// to use: https://github.com/SovrynMatt/Nostr-Website-Button-Design
// Path data via the copy in Primal web's qr_nostrich.svg. viewBox "17.5 16 33 36".
export const OSTRICH_PATH =
  "M42.869 27.8014C43.0326 27.8695 43.1934 27.915 43.3311 27.915C43.4443 27.915 43.5418 27.885 43.656 27.85C43.8176 27.8004 44.0126 27.7405 44.3325 27.7405C44.686 27.7405 44.8679 27.7616 45.0551 27.7833C45.2538 27.8063 45.4584 27.83 45.8801 27.83C47.8829 27.3825 47.974 25.6819 47.974 25.6819C47.974 24.1357 47.5193 23.7328 46.994 23.2674C46.8974 23.1818 46.7984 23.0941 46.6995 22.9968C45.425 22.1017 44.6056 21.2962 44.3325 20.3116C43.8952 18.7349 44.3325 18.074 44.5146 17.8055C44.5406 17.7672 44.5666 17.7233 44.5945 17.6764C44.7617 17.3945 44.9958 17 45.6981 17C46.238 17 46.6989 17.3498 47.0807 17.6397C47.2782 17.7896 47.4546 17.9235 47.6098 17.9845C47.7915 18.056 48.1473 18.1417 48.515 18.2303C49.0685 18.3637 49.6489 18.5035 49.7036 18.6111C49.7578 18.6643 49.6831 18.7492 49.6137 18.8281C49.5664 18.8819 49.5216 18.9328 49.5216 18.9691C49.5216 19.0062 49.5528 19.0586 49.5894 19.12C49.6412 19.2069 49.7036 19.3117 49.7036 19.4166C49.7036 19.5353 48.8236 19.4966 48.2037 19.4694C47.8885 19.4555 47.6405 19.4446 47.6098 19.4589C47.5901 19.4681 47.5191 19.4755 47.418 19.486C47.0529 19.5241 46.2959 19.6031 46.1532 19.9536C46.0622 20.4012 46.3353 20.6697 46.4264 20.7592C46.4438 20.7764 46.5084 20.8233 46.6077 20.8955C47.0253 21.1992 48.0578 21.9501 48.7933 22.8178C49.6284 23.803 49.6208 24.713 49.6139 25.5476C49.6132 25.6228 49.6126 25.6974 49.6126 25.7714C49.6126 26.6664 49.0664 27.651 48.5202 28.4565C47.974 29.262 47.0636 30.2466 45.8801 30.7836C44.8787 31.2311 44.9698 31.6786 44.9698 31.6786V32.8422L44.9661 32.8436C44.8733 35.0832 43.0354 36.8699 38.7794 36.8699C38.7488 36.8699 38.7184 36.8697 38.688 36.8694L38.6883 36.8699L38.6498 36.8689C38.5919 36.8679 38.5343 36.8664 38.4771 36.8643L38.0916 36.854C37.9254 36.9079 37.7739 36.9959 37.6869 37.1384C37.4138 37.5859 36.7766 37.9439 36.7766 37.9439C36.7766 37.9439 36.5035 38.0334 36.3214 38.2124C36.1393 38.3914 35.6841 39.1075 35.7752 39.197C35.8662 39.2865 39.0525 38.2124 39.0525 38.2124C39.0525 38.2124 41.3284 37.4069 42.0566 37.4069C42.082 37.4069 42.1096 37.4061 42.1393 37.4053C42.4295 37.3972 42.9098 37.3839 43.2401 38.0334C43.5132 38.4809 44.3325 39.6445 44.3325 39.6445C44.3325 39.6445 44.8787 40.3605 44.6056 40.629C44.4236 40.7185 43.7863 40.45 43.5132 40.1815C43.4222 40.092 43.3311 39.9727 43.2401 39.8533C43.058 39.6147 42.876 39.376 42.6939 39.376C42.6114 39.4165 42.641 39.5855 42.6727 39.7666C42.7109 39.9855 42.7523 40.2221 42.6028 40.271C42.5937 40.271 42.5837 40.2719 42.5727 40.2729C42.4736 40.2818 42.2933 40.2979 41.9656 39.734C41.8746 39.555 41.8746 39.3984 41.8746 39.2753C41.8746 39.1522 41.8746 39.0627 41.7835 39.018C41.5104 38.8837 40.1449 39.2865 40.1449 39.2865C40.1449 39.2865 36.1393 40.5395 35.9572 40.629C35.9277 40.6435 35.8803 40.6755 35.819 40.7167C35.5019 40.93 34.8139 41.3928 34.3186 40.9871C33.7997 40.5619 33.9381 39.8944 34.0313 39.445C34.0362 39.4214 34.0409 39.3983 34.0455 39.376C34.1365 38.9285 34.7738 37.7649 34.7738 37.7649V37.4399L33.1351 38.0334C33.1351 38.0334 30.313 40.092 30.222 40.271C30.1942 40.3257 30.1664 40.4053 30.1335 40.4997C30.0584 40.7148 29.9566 41.0068 29.7668 41.2556C29.4937 41.6136 28.6744 41.7926 28.6744 41.7926L24.7598 46.8943C24.7598 46.8943 24.1226 47.9684 23.9405 48.2369C23.7584 48.5054 23.0302 49.1319 23.0302 49.1319C23.0302 49.1319 22.3929 49.848 22.0288 50.6535C22.0288 50.6535 21.6646 51.3695 21.4826 50.743C21.3005 49.848 21.6646 49.0424 21.8467 48.6844C21.9257 48.5291 22.0389 48.4075 22.1344 48.3049C22.259 48.1711 22.3534 48.0697 22.3019 47.9684C22.2171 47.885 22.0927 47.957 21.9657 48.0305C21.82 48.1149 21.6708 48.2013 21.5736 48.0579C21.5515 48.0252 21.3915 47.6104 22.0288 47.0131C22.0288 47.0131 22.3019 46.6258 23.3033 46.4468C23.8495 46.2678 24.1226 45.7308 24.1226 45.7308C24.1226 45.7308 27.3999 41.2556 27.4909 41.0766C27.5202 41.019 27.5307 40.9058 27.5435 40.7668C27.5705 40.4738 27.6081 40.0663 27.8551 39.8235C28.1869 39.4972 28.5672 39.4088 28.8194 39.3502C28.9131 39.3284 28.9892 39.3107 29.0385 39.2865C29.2206 39.197 31.3144 37.3174 31.3144 37.3174L31.9517 36.5119L31.8715 36.2359C31.3284 36.1399 30.8572 36.0475 30.5861 35.9748C29.5853 35.7065 28.039 35.2593 26.8558 34.3654C26.4908 34.3404 25.958 34.3596 25.3061 34.5427C25.3061 34.5427 24.1226 34.7218 23.0302 35.5273C23.0293 35.5279 23.0277 35.5293 23.0252 35.5315C22.9794 35.5716 22.6614 35.8493 22.575 35.1693C22.575 35.1387 22.5723 35.1056 22.5693 35.0675C22.5545 34.8829 22.5306 34.5842 22.7571 33.9162C22.7571 33.8266 22.6968 33.6173 21.9377 34.3637C21.8569 34.4432 21.7801 34.5384 21.7039 34.6331C21.5225 34.8581 21.3437 35.0799 21.1184 35.0798C21.0274 35.0797 20.7543 34.9903 20.7543 34.3638C20.7543 34.0165 20.8941 33.6692 21.0033 33.3981C21.0911 33.1801 21.159 33.0115 21.1184 32.9317C21.0748 32.8459 20.7599 32.986 20.4234 33.1356C20.0573 33.2984 19.6657 33.4725 19.5708 33.3792C19.4798 33.2896 19.2977 32.7527 20.3901 31.2311C20.6632 30.8731 21.5736 29.799 23.0302 29.62C24.2932 29.4648 24.5295 29.646 24.748 29.8137C24.7815 29.8394 24.8146 29.8647 24.8509 29.8885C24.9627 29.9618 25.1354 29.9751 25.3006 29.9653C25.2624 29.8752 25.0407 29.3364 25.124 29.1725C25.1772 29.0679 25.417 29.0856 25.8615 29.1183C26.1775 29.1416 26.5972 29.1725 27.1268 29.1725C28.4013 29.1725 29.5847 28.6355 29.5847 28.6355L33.2257 26.9309C34.373 26.3189 35.8516 25.9504 37.4654 25.9504C39.7432 25.9504 41.7115 26.6845 42.869 27.8014Z";

export const bonusKind = (word: string): BonusKind =>
  NOSTR_BONUS_WORDS.has(word.toUpperCase()) ? "nostr" : "bitcoin";

/**
 * Bonus runs for all previously played bonus words on a board, used by both
 * the live board and turn/result snapshot cards so earlier bonus words stay
 * highlighted on every subsequent turn. A tile whose word has since grown
 * (RELAY to RELAYS) keeps its move's bounding run and first bonus word's family.
 */
export function bonusRunsOnBoard(
  board: MoveCardData["board"],
  moves: BoardBonusMove[],
): Map<string, BonusRun> {
  const runsMap = new Map<string, BonusRun>();
  for (const m of moves) {
    if (!m.bonusWordCoords?.length) continue;
    const placed = m.bonusWordCoords
      .map((c) => {
        const [x, y] = c.split(",").map(Number);
        return { x, y };
      })
      .filter((p) => Number.isInteger(p.x) && Number.isInteger(p.y));
    if (!placed.length) continue;
    const runs = bonusCells({
      word: "",
      points: 0,
      board,
      placed,
      playerName: "",
      opponentName: "",
      playerScore: 0,
      opponentScore: 0,
      bonusWords: m.bonusWords,
    });
    const fallbackKind = bonusKind(m.bonusWords?.[0] ?? "");
    const xs = placed.map((p) => p.x);
    const ys = placed.map((p) => p.y);
    const fallbackRun: BonusRun = {
      kind: fallbackKind,
      x0: Math.min(...xs),
      y0: Math.min(...ys),
      x1: Math.max(...xs),
      y1: Math.max(...ys),
    };
    for (const c of m.bonusWordCoords) {
      if (!runsMap.has(c)) runsMap.set(c, runs.get(c) ?? fallbackRun);
    }
  }
  return runsMap;
}

/**
 * Which family each bonus tile on the board belongs to, for the game board.
 */
export function bonusKindsOnBoard(
  board: MoveCardData["board"],
  moves: BoardBonusMove[],
): Map<string, BonusKind> {
  const kinds = new Map<string, BonusKind>();
  for (const [coord, run] of bonusRunsOnBoard(board, moves)) {
    kinds.set(coord, run.kind);
  }
  return kinds;
}

/** Where a bonus word lies on the board, in cells (inclusive). */
export interface BonusRun {
  kind: BonusKind;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Board cells that belong to a bonus word on this move card: both words formed
 * on this turn (`d.bonusWords` + `d.placed`) and any earlier bonus words passed
 * via `d.boardBonusMoves`.
 */
export function bonusCells(d: MoveCardData): Map<string, BonusRun> {
  const cells = new Map<string, BonusRun>();
  const wanted = new Set((d.bonusWords ?? []).map((w) => w.toUpperCase()));
  if (wanted.size) {
    for (const p of d.placed) {
      for (const [dx, dy] of [
        [1, 0],
        [0, 1],
      ]) {
        let x = p.x;
        let y = p.y;
        while (tileAt(d.board, x - dx, y - dy)) {
          x -= dx;
          y -= dy;
        }
        const run: string[] = [];
        const x0 = x;
        const y0 = y;
        let word = "";
        for (let t = tileAt(d.board, x, y); t; t = tileAt(d.board, x, y)) {
          run.push(`${x},${y}`);
          word += t.letter.toUpperCase();
          x += dx;
          y += dy;
        }
        if (run.length > 1 && wanted.has(word)) {
          const info: BonusRun = { kind: bonusKind(word), x0, y0, x1: x - dx, y1: y - dy };
          run.forEach((c) => {
            if (!cells.has(c)) cells.set(c, info);
          });
        }
      }
    }
  }
  if (d.boardBonusMoves?.length) {
    for (const [coord, run] of bonusRunsOnBoard(d.board, d.boardBonusMoves)) {
      if (!cells.has(coord)) cells.set(coord, run);
    }
  }
  return cells;
}

export const FONT = '"Space Grotesk", "IBM Plex Sans", system-ui, sans-serif';
/** The real tiles' face (Tile.css): bold Helvetica Neue, then Helvetica, then Arial. */
const TILE_FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
export const BG = "#121212";
export const YELLOW = "#ffcc00";
export const MUTED = "#8a8a8a";

/** "with a Zapathon bonus of 42 and the bonus word SATS ", or nothing. */
function achievementsAlt(d: Pick<MoveCardData, "bingo" | "zapBonus" | "bonusWords">): string {
  const parts = [
    ...(d.bingo ? [`a Zapathon bonus of ${BINGO_BONUS}`] : []),
    ...((d.zapBonus ?? 0) > 0 ? [`a zap square bonus of ${d.zapBonus}`] : []),
    ...(d.bonusWords ?? []).map((w) => `the bonus word ${w.toUpperCase()}`),
  ];
  const last = parts.pop();
  if (!last) return "";
  return `with ${parts.length > 0 ? `${parts.join(", ")} and ` : ""}${last} `;
}

/** Alt text for the image, for screen readers and the imeta tag. */
export function moveCardAlt(d: MoveCardData): string {
  return (
    `${d.playerName} played ${d.word} for ${d.points} point${d.points === 1 ? "" : "s"} ` +
    achievementsAlt(d) +
    `in Words With Zaps. Score: ${d.playerName} ${d.playerScore}, ${d.opponentName} ${d.opponentScore}.`
  );
}

const tileAt = (board: MoveCardData["board"], x: number, y: number) => {
  const t = board[`${x},${y}`];
  if (!t) return null;
  return typeof t === "string" ? { letter: t, isBlank: false } : { letter: t.letter, isBlank: !!t.isBlank };
};

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** CSS color-mix(in srgb, color p%, other) for #rrggbb colors. */
export function mix(color: string, p: number, other: "white" | "black"): string {
  const t = other === "white" ? 255 : 0;
  const c = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return `rgb(${c.map((v) => Math.round(v * p + t * (1 - p))).join(", ")})`;
}

/** A rectangle a light falls across, in canvas pixels. */
interface LightFrame {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A CSS-style linear gradient at `deg` (0 = up, 90 = right) across a frame. */
function cssGradient(ctx: CanvasRenderingContext2D, f: LightFrame, deg: number): CanvasGradient {
  const a = (deg * Math.PI) / 180;
  const vx = Math.sin(a);
  const vy = -Math.cos(a);
  const half = (Math.abs(f.w * vx) + Math.abs(f.h * vy)) / 2;
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  return ctx.createLinearGradient(cx - vx * half, cy - vy * half, cx + vx * half, cy + vy * half);
}

/**
 * Bonus-word metal (docs/STYLE_GUIDE.md, Materials): a banded diagonal in one
 * color, lighter and brighter than the prize tiles' anodized level, with a
 * sheen and a top highlight. Used only for Bitcoin and Nostr bonus-word tiles. Connected tiles share one light source: `light` is the
 * whole word, so the bands and sheen run across it and each tile shows its
 * own slice, rather than every tile restarting the same highlight.
 */
function fillBonusMetal(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  s: number,
  r: number,
  base: string,
  light: LightFrame = { x, y, w: s, h: s },
) {
  const g = cssGradient(ctx, light, 145);
  // Two bright bands with a short, shallow dip between them, so the middle
  // stays clean instead of going muddy.
  g.addColorStop(0, mix(base, 0.6, "white"));
  g.addColorStop(0.24, base);
  g.addColorStop(0.46, mix(base, 0.78, "black"));
  g.addColorStop(0.68, mix(base, 0.62, "white"));
  g.addColorStop(0.86, base);
  g.addColorStop(1, mix(base, 0.6, "black"));
  roundRect(ctx, x, y, s, s, r);
  ctx.fillStyle = g;
  ctx.fill();

  ctx.save();
  roundRect(ctx, x, y, s, s, r);
  ctx.clip();
  // The light streak (115deg), soft-light like the sheet's ::after.
  const sheen = cssGradient(ctx, light, 115);
  sheen.addColorStop(0.3, "rgba(255, 255, 255, 0)");
  sheen.addColorStop(0.45, "rgba(255, 255, 255, 0.4)");
  sheen.addColorStop(0.58, "rgba(255, 255, 255, 0)");
  ctx.globalCompositeOperation = "soft-light";
  ctx.fillStyle = sheen;
  ctx.fillRect(x, y, s, s);
  ctx.globalCompositeOperation = "source-over";
  // Inset top highlight.
  ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
  ctx.fillRect(x, y, s, Math.max(1, s * 0.03));
  ctx.restore();
}

function fillGradient(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, from: string, to: string) {
  const g = ctx.createLinearGradient(x, y, x + s, y + s);
  g.addColorStop(0, from);
  g.addColorStop(1, to);
  ctx.fillStyle = g;
}

type Chip = { text: string; kind?: BonusKind; bolt?: boolean };

/** What the move earned, biggest first. */
function achievementChips(
  d: Pick<MoveCardData, "bingo" | "zapBonus" | "bonusWords">,
  bonusColors = true,
): Chip[] {
  return [
    ...(d.bingo ? [{ text: `Zapathon +${BINGO_BONUS}`, bolt: true }] : []),
    ...((d.zapBonus ?? 0) > 0 ? [{ text: `Zap square +${d.zapBonus}`, bolt: true }] : []),
    ...(d.bonusWords ?? []).map((w): Chip =>
      bonusColors
        ? { text: `${bonusKind(w) === "nostr" ? "Nostr" : "Bitcoin"} word ${w.toUpperCase()}`, kind: bonusKind(w) }
        : { text: `Bonus word ${w.toUpperCase()}` },
    ),
  ];
}

const CHIP_GAP = 8;

/** A row of labels from `x`, or centered on `cx`. Labels that don't fit are left out. */
function drawChips(
  ctx: CanvasRenderingContext2D,
  chips: Chip[],
  at: { x: number; y: number } | { cx: number; y: number },
  maxWidth: number,
) {
  const textFont = `700 17px ${FONT}`;
  ctx.font = textFont;
  const row: { chip: Chip; icon: number; w: number }[] = [];
  let total = 0;
  for (const chip of chips) {
    const icon = chip.kind || chip.bolt ? 22 : 0;
    const w = ctx.measureText(chip.text).width + 26 + icon;
    const next = total + (row.length > 0 ? CHIP_GAP : 0) + w;
    if (next > maxWidth) break;
    row.push({ chip, icon, w });
    total = next;
  }
  let x = "cx" in at ? at.cx - total / 2 : at.x;
  const y = at.y;
  ctx.textAlign = "left";
  for (const { chip, icon, w } of row) {
    roundRect(ctx, x, y, w, 32, 8);
    // Solid underneath, so the challenge card's lightning can't show through.
    ctx.fillStyle = BG;
    ctx.fill();
    ctx.fillStyle = chip.kind ? BONUS_STYLE[chip.kind].chip : "rgba(255, 204, 0, 0.14)";
    ctx.fill();
    const ink = chip.kind ? BONUS_STYLE[chip.kind].label : YELLOW;
    if (chip.kind === "nostr") {
      ctx.save();
      ctx.translate(x + 10, y + 7);
      ctx.scale(18 / 33, 18 / 33);
      ctx.translate(-17.5, -16);
      ctx.fillStyle = ink;
      ctx.fill(new Path2D(OSTRICH_PATH));
      ctx.restore();
    } else if (chip.bolt) {
      bolt(ctx, x + 19, y + 16, 20, ink);
    } else if (chip.kind === "bitcoin") {
      ctx.fillStyle = ink;
      ctx.font = `700 19px ${FONT}`;
      ctx.textBaseline = "middle";
      ctx.fillText("₿", x + 11, y + 17);
      ctx.font = textFont;
    }
    ctx.fillStyle = ink;
    ctx.textBaseline = "middle";
    ctx.fillText(chip.text, x + 13 + icon, y + 17);
    x += w + CHIP_GAP;
  }
}

function bolt(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) {
  const s = size / 24;
  ctx.save();
  ctx.translate(cx - 12 * s, cy - 12 * s);
  ctx.scale(s, s);
  ctx.beginPath();
  ctx.moveTo(13, 2);
  ctx.lineTo(4, 14);
  ctx.lineTo(11, 14);
  ctx.lineTo(10, 22);
  ctx.lineTo(19, 10);
  ctx.lineTo(12, 10);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

/** One tile: cream (or lit yellow for this move's tiles), letter and value. */
function drawTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  letter: string,
  opts: { isBlank?: boolean; lit?: boolean; bonus?: BonusKind; light?: LightFrame; finish?: BonusFinish } = {},
) {
  const r = Math.max(2, size * 0.12);
  const bonus = opts.bonus ? BONUS_STYLE[opts.bonus] : null;
  if (bonus && opts.finish === "metal") {
    fillBonusMetal(ctx, x, y, size, r, bonus.base, opts.light);
  } else if (bonus) {
    // Flat: the family color with the same soft top-left to bottom-right
    // shading as the cream tiles.
    roundRect(ctx, x, y, size, size, r);
    fillGradient(ctx, x, y, size, bonus.base, mix(bonus.base, 0.86, "black"));
    ctx.fill();
  } else {
    roundRect(ctx, x, y, size, size, r);
    if (opts.lit) fillGradient(ctx, x, y, size, "#ffdb33", "#e0b000");
    else if (opts.isBlank) fillGradient(ctx, x, y, size, "#fbf8ef", "#efe9d8");
    else fillGradient(ctx, x, y, size, "#f5f0e0", "#e8e0c8");
    ctx.fill();
  }

  // White letters with a small drop shadow on bonus tiles.
  ctx.save();
  if (bonus) {
    ctx.shadowColor = opts.finish === "metal" ? "rgba(0, 0, 0, 0.3)" : "rgba(0, 0, 0, 0.22)";
    ctx.shadowOffsetY = Math.max(1, size * 0.02);
    ctx.shadowBlur = Math.max(1, size * 0.02);
  }
  ctx.fillStyle = bonus ? "#ffffff" : opts.isBlank && !opts.lit ? "#1f6f8b" : "#1a1a1a";
  // Sized and placed like Tile.css: 20px letter centered on a 36px tile.
  ctx.font = `700 ${Math.round(size * 0.556)}px ${TILE_FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(letter.toUpperCase(), x + size / 2, y + size * 0.52);

  if (!opts.isBlank) {
    const value = LETTER_VALUES[letter.toUpperCase()] ?? 0;
    ctx.fillStyle = bonus ? "rgba(255, 255, 255, 0.85)" : "#4a4a4a";
    // 9px value, 3px from the right and 2px from the bottom of a 36px tile.
    ctx.font = `700 ${Math.max(7, Math.round(size * 0.25))}px ${TILE_FONT}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(String(value), x + size * (1 - 3 / 36), y + size * (1 - 4 / 36));
  }
  ctx.restore();
}

const SQUARE_COLORS: Record<string, [string, string, string]> = {
  DW: ["#5c3a3a", "#4a2e2e", "#d08a8a"],
  QL: ["#1a4a5c", "#143a48", "#7fc4dc"],
  DL: ["#3a4a5c", "#2e3e4a", "#9fb4c8"],
  ZAP: ["#4a3a10", "#3a2a08", YELLOW],
};

function drawBoard(
  ctx: CanvasRenderingContext2D,
  d: MoveCardData,
  x0: number,
  y0: number,
  size: number,
  bonus: Map<string, BonusRun>,
  finish: BonusFinish = "flat",
) {
  roundRect(ctx, x0 - 10, y0 - 10, size + 20, size + 20, 14);
  ctx.fillStyle = "#0b0b0b";
  ctx.fill();

  const gap = 2;
  const cell = (size - gap * (BOARD_SIZE - 1)) / BOARD_SIZE;
  const lit = new Set(d.placed.map((p) => `${p.x},${p.y}`));
  const center = Math.floor(BOARD_SIZE / 2);

  for (let y = 0; y < BOARD_SIZE; y++) {
    for (let x = 0; x < BOARD_SIZE; x++) {
      const cx = x0 + x * (cell + gap);
      const cy = y0 + y * (cell + gap);
      const tile = tileAt(d.board, x, y);
      if (tile) {
        const run = bonus.get(`${x},${y}`);
        const isLit = lit.has(`${x},${y}`);
        drawTile(ctx, cx, cy, cell, tile.letter, {
          isBlank: tile.isBlank,
          lit: isLit,
          bonus: run?.kind,
          // The whole word is the light's frame.
          light: run && {
            x: x0 + run.x0 * (cell + gap),
            y: y0 + run.y0 * (cell + gap),
            w: (run.x1 - run.x0) * (cell + gap) + cell,
            h: (run.y1 - run.y0) * (cell + gap) + cell,
          },
          finish,
        });
        // A tile this move put on a zap square keeps a small bolt in its
        // corner, so the card shows where the zap square bonus came from.
        if (isLit && (d.zapBonus ?? 0) > 0 && getMultiplier(x, y) === "ZAP") {
          bolt(ctx, cx + cell * 0.2, cy + cell * 0.22, cell * 0.32, run ? "#ffffff" : "#1a1a1a");
        }
        continue;
      }
      const m = getMultiplier(x, y);
      const isCenter = x === center && y === center;
      roundRect(ctx, cx, cy, cell, cell, 3);
      if (isCenter) fillGradient(ctx, cx, cy, cell, "#f5c518", "#d4a912");
      else if (m && SQUARE_COLORS[m]) fillGradient(ctx, cx, cy, cell, SQUARE_COLORS[m][0], SQUARE_COLORS[m][1]);
      else ctx.fillStyle = "#1e1e1e";
      ctx.fill();
      if (isCenter) {
        bolt(ctx, cx + cell / 2, cy + cell / 2, cell * 0.6, "#1a1a1a");
      } else if (m === "ZAP") {
        bolt(ctx, cx + cell / 2, cy + cell / 2, cell * 0.55, YELLOW);
      } else if (m) {
        ctx.fillStyle = SQUARE_COLORS[m]?.[2] ?? MUTED;
        ctx.font = `700 ${Math.round(cell * 0.3)}px ${FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(m, cx + cell / 2, cy + cell / 2 + 1);
      }
    }
  }
}

/**
 * The played word's tiles, read off the board along the line of the move,
 * so a blank shows as a blank. Falls back to the plain letters.
 */
export function wordTiles(d: MoveCardData): { letter: string; isBlank: boolean }[] {
  const plain = Array.from(d.word.toUpperCase()).map((letter) => ({ letter, isBlank: false }));
  if (d.placed.length === 0) return plain;
  const run = (dx: number, dy: number) => {
    let { x, y } = d.placed[0];
    while (tileAt(d.board, x - dx, y - dy)) {
      x -= dx;
      y -= dy;
    }
    const out: { letter: string; isBlank: boolean }[] = [];
    for (let t = tileAt(d.board, x, y); t; t = tileAt(d.board, x, y)) {
      out.push({ letter: t.letter.toUpperCase(), isBlank: t.isBlank });
      x += dx;
      y += dy;
    }
    return out;
  };
  const target = d.word.toUpperCase();
  for (const [dx, dy] of [
    [1, 0],
    [0, 1],
  ]) {
    const tiles = run(dx, dy);
    if (tiles.map((t) => t.letter).join("") === target) return tiles;
  }
  return plain;
}

/** Shorten a name with an ellipsis until it fits. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  const chars = Array.from(text);
  while (chars.length > 1 && ctx.measureText(chars.join("") + "…").width > max) chars.pop();
  return chars.join("") + "…";
}

/** Footer: the hashtag on the left edge, the site on the right edge. */
export function drawFooter(ctx: CanvasRenderingContext2D, left: number, right: number, y: number) {
  ctx.fillStyle = MUTED;
  ctx.font = `500 16px ${FONT}`;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillText("#WordsWithZaps", left, y);
  ctx.textAlign = "right";
  ctx.fillText("wordswithzaps.top", right, y);
  ctx.textAlign = "left";
}

/** Loaded profile pictures; null means "draw the initial instead". */
export interface CardAvatars {
  player: HTMLImageElement | null;
  opponent: HTMLImageElement | null;
}

/**
 * A round avatar. With no usable picture (none set, slow, broken, or a host
 * that doesn't allow cross-origin use), a gray disc with the name's initial.
 */
function drawAvatar(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  name: string,
  cx: number,
  cy: number,
  size: number,
) {
  const r = size / 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  if (img && img.naturalWidth > 0) {
    ctx.clip();
    // Cover: crop the picture's center to a square.
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = (img.naturalWidth - side) / 2;
    const sy = (img.naturalHeight - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, cx - r, cy - r, size, size);
  } else {
    ctx.fillStyle = "#3a3a3a";
    ctx.fill();
    ctx.fillStyle = "#cfcfcf";
    ctx.font = `700 ${Math.round(size * 0.46)}px ${FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const initial = [...name.trim()][0]?.toUpperCase() ?? "?";
    ctx.fillText(initial, cx, cy + size * 0.03);
  }
  ctx.restore();
  // A thin ring so dark pictures don't melt into the background.
  ctx.beginPath();
  ctx.arc(cx, cy, r - 0.5, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  ctx.stroke();
}

/**
 * Draw the whole card. `logo` is the compact WWZ tile logo. `avatars` (a
 * proposal, off by default) puts each player's picture beside their name.
 * `bonusColors` colors Bitcoin words orange and Nostr words purple, on the
 * board, in the word and in the chips: "flat" today, "metal" for 2.0. Off
 * here unless asked for; renderMoveCard turns "flat" on.
 */
export function drawMoveCard(
  ctx: CanvasRenderingContext2D,
  d: MoveCardData,
  logo?: HTMLImageElement | null,
  options: { bonusColors?: BonusFinish | false; avatars?: CardAvatars } = {},
) {
  const finish = options.bonusColors || "flat";
  const av = options.avatars;
  const bonus = options.bonusColors ? bonusCells(d) : new Map<string, BonusRun>();
  const W = MOVE_CARD_WIDTH;
  const H = MOVE_CARD_HEIGHT;
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);

  // Board, left.
  const boardSize = 540;
  const by = (H - boardSize) / 2;
  drawBoard(ctx, d, 45, by, boardSize, bonus, finish);

  // Right column.
  const rx = 655;
  const rw = W - rx - 50;

  // Wordmark.
  const markY = 52;
  let textX = rx;
  if (logo && logo.naturalWidth > 0) {
    // WWZ tiles, then the name beside them.
    const lw = (40 * logo.naturalWidth) / logo.naturalHeight;
    ctx.drawImage(logo, rx, markY, lw, 40);
    textX = rx + lw + 16;
  }
  ctx.fillStyle = "#f5f5f5";
  ctx.font = `700 26px ${FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("Words With Zaps", textX, markY + 21);
  ctx.textAlign = "left";

  // "PLAYED", then the word as tiles.
  ctx.fillStyle = MUTED;
  ctx.font = `600 18px ${FONT}`;
  ctx.textBaseline = "alphabetic";
  let playedX = rx;
  if (av) {
    drawAvatar(ctx, av.player, d.playerName, rx + 14, 152, 28);
    playedX = rx + 38;
  }
  ctx.fillText(`${fit(ctx, d.playerName.toUpperCase(), rw - 90 - (playedX - rx))} PLAYED`, playedX, 158);

  const letters = wordTiles(d);
  const wordKind =
    options.bonusColors && (d.bonusWords ?? []).some((w) => w.toUpperCase() === d.word.toUpperCase())
      ? bonusKind(d.word)
      : undefined;
  const gap = 8;
  const tile = Math.min(76, (rw - gap * (letters.length - 1)) / letters.length);
  const rowLight = { x: rx, y: 176, w: letters.length * (tile + gap) - gap, h: tile };
  letters.forEach((t, i) => {
    drawTile(ctx, rx + i * (tile + gap), 176, tile, t.letter, {
      isBlank: t.isBlank,
      bonus: wordKind,
      light: rowLight,
      finish,
    });
  });

  // Points.
  const pointsY = 176 + tile + 108;
  ctx.fillStyle = YELLOW;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = `700 104px ${FONT}`;
  const pts = `+${d.points.toLocaleString()}`;
  ctx.fillText(pts, rx - 4, pointsY);
  const ptsW = ctx.measureText(pts).width;
  ctx.font = `600 30px ${FONT}`;
  ctx.fillText(d.points === 1 ? "point" : "points", rx + ptsW + 12, pointsY);

  drawChips(ctx, achievementChips(d, Boolean(options.bonusColors)), { x: rx, y: pointsY + 26 }, rw);

  // Score after the move.
  ctx.textBaseline = "alphabetic";
  const sides: [string, number, boolean][] = [
    [d.playerName, d.playerScore, d.playerScore >= d.opponentScore],
    [d.opponentName, d.opponentScore, d.opponentScore > d.playerScore],
  ];
  if (av) {
    // With pictures: one full-width row per player, so long names still fit.
    const pics = [av.player, av.opponent];
    const rowH = 48;
    const top = H - 66 - rowH * 2 - 8;
    sides.forEach(([name, score, leads], i) => {
      const y = top + i * (rowH + 8);
      roundRect(ctx, rx, y, rw, rowH, 10);
      ctx.fillStyle = leads ? "rgba(255, 204, 0, 0.1)" : "rgba(255, 255, 255, 0.05)";
      ctx.fill();
      drawAvatar(ctx, pics[i], name, rx + 10 + 16, y + rowH / 2, 32);
      ctx.font = `700 28px ${FONT}`;
      ctx.textBaseline = "middle";
      const scoreText = score.toLocaleString();
      const scoreW = ctx.measureText(scoreText).width;
      ctx.fillStyle = leads ? YELLOW : "#f5f5f5";
      ctx.textAlign = "right";
      ctx.fillText(scoreText, rx + rw - 16, y + rowH / 2 + 1);
      ctx.textAlign = "left";
      ctx.font = `600 19px ${FONT}`;
      ctx.fillStyle = "#cfcfcf";
      const nameX = rx + 10 + 32 + 12;
      ctx.fillText(fit(ctx, name, rx + rw - 16 - scoreW - 20 - nameX), nameX, y + rowH / 2 + 1);
    });
    ctx.textBaseline = "alphabetic";
  } else {
    const scoreY = H - 92;
    const half = (rw - 16) / 2;
    sides.forEach(([name, score, leads], i) => {
      const x = rx + i * (half + 16);
      roundRect(ctx, x, scoreY - 44, half, 62, 10);
      ctx.fillStyle = leads ? "rgba(255, 204, 0, 0.1)" : "rgba(255, 255, 255, 0.05)";
      ctx.fill();
      ctx.font = `700 30px ${FONT}`;
      const scoreText = score.toLocaleString();
      const scoreW = ctx.measureText(scoreText).width;
      ctx.fillStyle = leads ? YELLOW : "#f5f5f5";
      ctx.textAlign = "right";
      ctx.fillText(scoreText, x + half - 14, scoreY - 2);
      ctx.textAlign = "left";
      ctx.font = `600 18px ${FONT}`;
      ctx.fillStyle = "#cfcfcf";
      ctx.fillText(fit(ctx, name, half - scoreW - 40), x + 14, scoreY - 6);
    });
  }

  drawFooter(ctx, rx, rx + rw, H - 30);
}

export function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** How long a card waits for a profile picture before drawing the initial. */
const AVATAR_TIMEOUT_MS = 4000;

/**
 * Load a profile picture for the card, or null. Loaded with CORS so it can't
 * taint the canvas: a host that doesn't allow it just fails, and the card
 * draws the initial. An animated GIF is read only up to its first frame, so a
 * huge one still arrives in time. Gives up after `timeoutMs` so a slow host
 * can't hold up the preview.
 */
export async function loadAvatar(
  src: string | undefined,
  timeoutMs = AVATAR_TIMEOUT_MS,
): Promise<HTMLImageElement | null> {
  if (!src || !/^https:\/\//i.test(src)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(await fetchStillImage(src, controller.signal));
    const img = await loadImage(objectUrl);
    // Decoded before the object URL goes away, so drawing can't come up empty.
    await img?.decode().catch(() => undefined);
    return img;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/** Render the card to a PNG. Waits for the app font so the text matches. */
export async function renderMoveCard(
  d: MoveCardData,
  // Bitcoin and Nostr words are colored by default, flat until 2.0's metal.
  options: { bonusColors?: BonusFinish | false; avatars?: boolean } = {},
): Promise<Blob> {
  try {
    await Promise.all([
      document.fonts.load(`700 40px "Space Grotesk"`),
      document.fonts.load(`600 20px "Space Grotesk"`),
    ]);
  } catch {
    // Falls back to the system font.
  }
  const [logo, player, opponent] = await Promise.all([
    loadImage("/assets/wwz_logo_abbr_horiz.png"),
    options.avatars ? loadAvatar(d.playerPicture) : null,
    options.avatars ? loadAvatar(d.opponentPicture) : null,
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = MOVE_CARD_WIDTH;
  canvas.height = MOVE_CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas not available");
  drawMoveCard(ctx, d, logo, {
    bonusColors: options.bonusColors ?? "flat",
    avatars: options.avatars ? { player, opponent } : undefined,
  });
  assertCanvasReadback();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not draw the move image"))), "image/png"),
  );
}

// ---------------------------------------------------------------------------
// Challenge and result cards (proposals). Same 1200×630 canvas, palette, tiles
// and avatars as the move card, laid out for what the post is about.

export interface CardPlayer {
  name: string;
  picture?: string;
  score?: number;
}

export interface ChallengeCardData {
  challenger: CardPlayer;
  opponent: CardPlayer;
  /** The opening word, or a pass or swap. */
  opening:
    | {
        kind: "move";
        word: string;
        points: number;
        letters?: { letter: string; isBlank: boolean }[];
        /** A Bitcoin or Nostr bonus word: drawn in bonus-word metal. */
        bonus?: boolean;
        bingo?: boolean;
        bonusWords?: string[];
      }
    | { kind: "pass" | "swap" };
}

export interface ResultCardData {
  outcome: "won" | "tied";
  /** The poster (the winner, or either player in a tie). */
  me: CardPlayer & { score: number };
  opponent: CardPlayer & { score: number };
  board: MoveCardData["board"];
  /** Bonus words played during the game so they stay highlighted on the final board. */
  boardBonusMoves?: BoardBonusMove[];
  bestWord?: { word: string; points: number; bonus?: boolean };
  wordsPlayed?: number;
  /** Zaps the two players sent each other; drawn as a pill when count > 0. */
  zaps?: { sats: number; count: number };
}

type CardImages = {
  logo: HTMLImageElement | null;
  a: HTMLImageElement | null;
  b: HTMLImageElement | null;
  /** The app's tile background, 1200×630 (card_tile_bg.png). */
  bg?: HTMLImageElement | null;
};

/** The W W Z lockup with the name, centered on `cx` or starting at `x`. */
function drawLockup(ctx: CanvasRenderingContext2D, logo: HTMLImageElement | null, at: { x?: number; cx?: number; y: number }) {
  ctx.font = `700 26px ${FONT}`;
  const lw = logo && logo.naturalWidth > 0 ? (40 * logo.naturalWidth) / logo.naturalHeight : 0;
  const textW = ctx.measureText("Words With Zaps").width;
  const total = lw + (lw ? 16 : 0) + textW;
  const x = at.cx !== undefined ? at.cx - total / 2 : (at.x ?? 0);
  if (lw && logo) ctx.drawImage(logo, x, at.y, lw, 40);
  ctx.fillStyle = "#f5f5f5";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("Words With Zaps", x + lw + (lw ? 16 : 0), at.y + 21);
}

/** Small letter-spaced label. */
function drawLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, align: CanvasTextAlign = "left") {
  ctx.font = `700 18px ${FONT}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  if ("letterSpacing" in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "3px";
  ctx.fillText(text, x, y);
  if ("letterSpacing" in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "0px";
}

/** A row of word tiles with the points after it, centered on `cx` or from `x`. */
function drawWordWithPoints(
  ctx: CanvasRenderingContext2D,
  letters: { letter: string; isBlank: boolean }[],
  points: number,
  at: { x?: number; cx?: number; y: number },
  tile: number,
  maxW: number,
  bonus?: BonusKind,
  finish: BonusFinish = "flat",
) {
  const gap = Math.round(tile * 0.12);
  ctx.font = `700 ${Math.round(tile * 0.72)}px ${FONT}`;
  const pts = `+${points}`;
  const ptsW = ctx.measureText(pts).width;
  const size = Math.min(tile, (maxW - ptsW - 18 - gap * (letters.length - 1)) / letters.length);
  const rowW = letters.length * (size + gap) - gap;
  const total = rowW + 18 + ptsW;
  const x0 = at.cx !== undefined ? at.cx - total / 2 : (at.x ?? 0);
  const light = { x: x0, y: at.y, w: rowW, h: size };
  letters.forEach((t, i) =>
    drawTile(ctx, x0 + i * (size + gap), at.y, size, t.letter, { isBlank: t.isBlank, light, bonus, finish }),
  );
  ctx.fillStyle = YELLOW;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(pts, x0 + rowW + 18, at.y + size / 2 + 2);
}

/**
 * Set a bold font that fits `text` in `max`: step the size down to `min`
 * first, and only cut with "…" if it still doesn't fit. Returns the text.
 */
function fitName(ctx: CanvasRenderingContext2D, text: string, max: number, size: number, min: number): string {
  let px = size;
  ctx.font = `700 ${px}px ${FONT}`;
  while (px > min && ctx.measureText(text).width > max) {
    px -= 1;
    ctx.font = `700 ${px}px ${FONT}`;
  }
  return fit(ctx, text, max);
}

const plainLetters = (word: string) => [...word.toUpperCase()].map((letter) => ({ letter, isBlank: false }));

/**
 * The zap bolt from the app's zap animation (ZapAnimation.tsx): a thin jagged
 * stroke from the top edge to the bottom edge, leaning, with a white
 * core and a soft yellow-and-white glow. Fixed points, so every card matches.
 */
function drawZapBolt(ctx: CanvasRenderingContext2D, cx: number, H: number) {
  // The bolt leans: it enters `lean` px right of center at the top and leaves
  // `lean` px left of center at the bottom, zigzagging around that diagonal.
  const lean = 95;
  const at = (t: number, jitter: number): [number, number] => [cx + lean - 2 * lean * t + jitter, t * H];
  const main = [
    at(0, 0),
    at(0.12, 20),
    at(0.27, -16),
    at(0.4, 18),
    at(0.55, -22),
    at(0.7, 14),
    at(0.85, -14),
    at(1, 0),
  ];
  const line = (pts: [number, number][]) => {
    const p = new Path2D();
    pts.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
    return p;
  };
  const stroke = (p: Path2D, width: number, core: number, glow: number) => {
    ctx.shadowColor = "rgba(255, 204, 0, 0.8)";
    ctx.shadowBlur = glow;
    ctx.strokeStyle = YELLOW;
    ctx.lineWidth = width;
    ctx.stroke(p);
    ctx.shadowColor = "rgba(255, 255, 255, 0.35)";
    ctx.shadowBlur = glow * 2;
    ctx.stroke(p);
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
    ctx.lineWidth = core;
    ctx.stroke(p);
  };
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  stroke(line(main), 4, 1.5, 8);
  ctx.restore();
}

export function drawChallengeCard(
  ctx: CanvasRenderingContext2D,
  d: ChallengeCardData,
  img: CardImages,
  finish: BonusFinish = "flat",
) {
  const W = MOVE_CARD_WIDTH;
  const H = MOVE_CARD_HEIGHT;
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);
  if (img.bg && img.bg.naturalWidth > 0) {
    // The app's tile background, darkened like body in index.css.
    ctx.drawImage(img.bg, 0, 0, W, H);
    const shade = ctx.createLinearGradient(0, 0, 0, H);
    shade.addColorStop(0, "rgba(0, 0, 0, 0.2)");
    shade.addColorStop(1, "rgba(0, 0, 0, 0.35)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, W, H);
  }

  // A soft yellow glow behind the VS.
  const glow = ctx.createRadialGradient(W / 2, 285, 0, W / 2, 285, 420);
  glow.addColorStop(0, "rgba(255, 204, 0, 0.1)");
  glow.addColorStop(1, "rgba(255, 204, 0, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // The zap bolt, top to bottom, behind everything else.
  drawZapBolt(ctx, W / 2, H);

  // The full WORDS WITH ZAPS tile logo across the top.
  if (img.logo && img.logo.naturalWidth > 0) {
    const lw = 1000;
    const lh = (lw * img.logo.naturalHeight) / img.logo.naturalWidth;
    ctx.drawImage(img.logo, (W - lw) / 2, 42, lw, lh);
  } else {
    drawLockup(ctx, null, { cx: W / 2, y: 44 });
  }

  // The two players, facing each other. Names get half the card each.
  const avatar = 150;
  const cy = 270;
  const cols = [W / 2 - 300, W / 2 + 300];
  const people = [d.challenger, d.opponent];
  const pics = [img.a, img.b];
  people.forEach((p, i) => {
    // A warm halo behind each player.
    const halo = ctx.createRadialGradient(cols[i], cy, avatar / 2 - 10, cols[i], cy, avatar / 2 + 95);
    halo.addColorStop(0, `rgba(255, 204, 0, ${i === 1 ? 0.16 : 0.1})`);
    halo.addColorStop(1, "rgba(255, 204, 0, 0)");
    ctx.fillStyle = halo;
    ctx.fillRect(cols[i] - 200, cy - 200, 400, 400);

    drawAvatar(ctx, pics[i], p.name, cols[i], cy, avatar);
    ctx.save();
    ctx.shadowColor = "rgba(255, 204, 0, 0.5)";
    ctx.shadowBlur = i === 1 ? 10 : 6;
    ctx.beginPath();
    ctx.arc(cols[i], cy, avatar / 2 + 5, 0, Math.PI * 2);
    ctx.strokeStyle = i === 1 ? YELLOW : "rgba(255, 255, 255, 0.3)";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
    const name = fitName(ctx, p.name, 540, 30, 20);
    ctx.fillStyle = "#f5f5f5";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(name, cols[i], cy + avatar / 2 + 52);
    drawLabel(ctx, i === 0 ? "CHALLENGER" : "YOUR MOVE", cols[i], cy + avatar / 2 + 84, i === 0 ? MUTED : YELLOW, "center");
  });

  // VS centered on each player's whole block: ring top to label baseline.
  const blockTop = cy - avatar / 2 - 5;
  const blockBottom = cy + avatar / 2 + 84;
  ctx.font = `700 76px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";
  ctx.fillText("VS", W / 2, (blockTop + blockBottom) / 2 + 3);

  // The opening.
  const oy = 494;
  if (d.opening.kind === "move") {
    drawWordWithPoints(
      ctx,
      d.opening.letters ?? plainLetters(d.opening.word),
      d.opening.points,
      { cx: W / 2, y: oy },
      52,
      760,
      d.opening.bonus ? bonusKind(d.opening.word) : undefined,
      finish,
    );
    drawChips(ctx, achievementChips(d.opening), { cx: W / 2, y: oy + 62 }, 760);
  } else {
    ctx.font = `700 28px ${FONT}`;
    ctx.fillStyle = "#cfcfcf";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const spaced = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
    if ("letterSpacing" in ctx) spaced.letterSpacing = "6px";
    // Nudge right by half the trailing letter space so it stays centered.
    ctx.fillText(d.opening.kind === "swap" ? "SWAP" : "PASS", W / 2 + 3, oy + 24);
    if ("letterSpacing" in ctx) spaced.letterSpacing = "0px";
  }

  drawFooter(ctx, 100, W - 100, H - 26);
}

export function drawResultCard(
  ctx: CanvasRenderingContext2D,
  d: ResultCardData,
  img: CardImages,
  finish: BonusFinish = "flat",
) {
  const W = MOVE_CARD_WIDTH;
  const H = MOVE_CARD_HEIGHT;
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);

  // The final board, left.
  const boardSize = 540;
  const bonus = d.boardBonusMoves?.length
    ? bonusRunsOnBoard(d.board, d.boardBonusMoves)
    : new Map<string, BonusRun>();
  drawBoard(
    ctx,
    { word: "", points: 0, board: d.board, placed: [], playerName: "", opponentName: "", playerScore: 0, opponentScore: 0 },
    45,
    (H - boardSize) / 2,
    boardSize,
    bonus,
    finish,
  );

  const rx = 655;
  const rw = W - rx - 50;
  drawLockup(ctx, img.logo, { x: rx, y: 52 });

  const won = d.outcome === "won";
  drawLabel(ctx, won ? "WINNER" : "TIED GAME", rx, 150, won ? YELLOW : "#cfcfcf");

  if (won) {
    // The winner, big.
    const av = 84;
    drawAvatar(ctx, img.a, d.me.name, rx + av / 2, 176 + av / 2, av);
    ctx.beginPath();
    ctx.arc(rx + av / 2, 176 + av / 2, av / 2 + 4, 0, Math.PI * 2);
    ctx.strokeStyle = YELLOW;
    ctx.lineWidth = 3;
    ctx.stroke();
    const name = fitName(ctx, d.me.name, rw - av - 24, 36, 22);
    ctx.fillStyle = "#f5f5f5";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(name, rx + av + 22, 176 + av / 2 + 2);
  } else {
    // Both players, one row each.
    [d.me, d.opponent].forEach((p, i) => {
      const y = 170 + i * 52;
      drawAvatar(ctx, i === 0 ? img.a : img.b, p.name, rx + 22, y + 22, 44);
      const name = fitName(ctx, p.name, rw - 64, 26, 20);
      ctx.fillStyle = "#f5f5f5";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(name, rx + 60, y + 23);
    });
  }

  // Final score.
  const sy = 352;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.font = `700 92px ${FONT}`;
  const a = d.me.score.toLocaleString();
  const b = d.opponent.score.toLocaleString();
  ctx.fillStyle = won ? YELLOW : "#f5f5f5";
  ctx.fillText(a, rx - 4, sy);
  let x = rx - 4 + ctx.measureText(a).width;
  ctx.fillStyle = "#5a5a5a";
  ctx.font = `600 64px ${FONT}`;
  ctx.fillText(" – ", x, sy - 8);
  x += ctx.measureText(" – ").width;
  ctx.font = `700 92px ${FONT}`;
  ctx.fillStyle = "#f5f5f5";
  ctx.fillText(b, x, sy);

  if (won) {
    // Who they beat.
    ctx.font = `600 20px ${FONT}`;
    ctx.fillStyle = MUTED;
    ctx.textBaseline = "middle";
    ctx.fillText("vs", rx, sy + 36);
    drawAvatar(ctx, img.b, d.opponent.name, rx + 44, sy + 35, 28);
    ctx.fillStyle = "#cfcfcf";
    ctx.fillText(fit(ctx, d.opponent.name, rw - 70), rx + 66, sy + 36);
  }

  if (d.wordsPlayed) {
    // On the same row as BEST WORD, at the right edge.
    drawLabel(ctx, `${d.wordsPlayed} WORDS PLAYED`, rx + rw, sy + 96, MUTED, "right");
  }
  if (d.bestWord) {
    drawLabel(ctx, "BEST WORD", rx, sy + 96, MUTED);
    drawWordWithPoints(
      ctx,
      plainLetters(d.bestWord.word),
      d.bestWord.points,
      { x: rx, y: sy + 112 },
      46,
      rw,
      d.bestWord.bonus ? bonusKind(d.bestWord.word) : undefined,
      finish,
    );
  }
  if (d.zaps && d.zaps.count > 0) {
    // "⚡ 12 zaps · 4,210 sats exchanged", between the best word and the footer.
    const text = `${zapCountLabel(d.zaps.count)} · ${d.zaps.sats.toLocaleString()} sats exchanged`;
    ctx.font = `700 18px ${FONT}`;
    const icon = 24;
    const pw = Math.min(ctx.measureText(text).width + 28 + icon, rw);
    const ph = 38;
    const py = 530;
    roundRect(ctx, rx, py, pw, ph, 10);
    ctx.fillStyle = "rgba(255, 204, 0, 0.14)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 204, 0, 0.4)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    bolt(ctx, rx + 14 + 10, py + ph / 2, 20, YELLOW);
    ctx.fillStyle = "#ffd86b";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(fit(ctx, text, pw - 28 - icon), rx + 14 + icon, py + ph / 2 + 1);
  }
  drawFooter(ctx, rx, rx + rw, H - 30);
}

const zapCountLabel = (n: number) => `${n.toLocaleString()} ${n === 1 ? "zap" : "zaps"}`;

export function challengeCardAlt(d: ChallengeCardData): string {
  const opening =
    d.opening.kind === "move"
      ? `opened with ${d.opening.word.toUpperCase()} for ${d.opening.points} points ${achievementsAlt(d.opening)}`.trimEnd()
      : d.opening.kind === "swap"
        ? "opened with a tile swap"
        : "opened with a pass";
  return `${d.challenger.name} challenged ${d.opponent.name} to Words With Zaps and ${opening}.`;
}

export function resultCardAlt(d: ResultCardData): string {
  const score = `${d.me.score} to ${d.opponent.score}`;
  const best = d.bestWord ? ` Best word: ${d.bestWord.word.toUpperCase()} (${d.bestWord.points} points).` : "";
  const zaps =
    d.zaps && d.zaps.count > 0
      ? ` ${zapCountLabel(d.zaps.count)}, ${d.zaps.sats.toLocaleString()} sats exchanged.`
      : "";
  return d.outcome === "won"
    ? `${d.me.name} beat ${d.opponent.name} ${score} in Words With Zaps.${best}${zaps}`
    : `${d.me.name} and ${d.opponent.name} tied ${score} in Words With Zaps.${best}${zaps}`;
}

async function renderCard(
  draw: (ctx: CanvasRenderingContext2D, img: CardImages) => void,
  pics: [string?, string?],
  logoSrc = "/assets/wwz_logo_abbr_horiz.png",
  bgSrc?: string,
) {
  try {
    await Promise.all([document.fonts.load(`700 40px "Space Grotesk"`), document.fonts.load(`600 20px "Space Grotesk"`)]);
  } catch {
    // Falls back to the system font.
  }
  const [logo, a, b, bg] = await Promise.all([
    loadImage(logoSrc),
    loadAvatar(pics[0]),
    loadAvatar(pics[1]),
    bgSrc ? loadImage(bgSrc) : null,
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = MOVE_CARD_WIDTH;
  canvas.height = MOVE_CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas not available");
  draw(ctx, { logo, a, b, bg });
  assertCanvasReadback();
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not draw the snapshot"))), "image/png"),
  );
}

export const renderChallengeCard = (d: ChallengeCardData, finish: BonusFinish = "flat") =>
  renderCard(
    (ctx, img) => drawChallengeCard(ctx, d, img, finish),
    [d.challenger.picture, d.opponent.picture],
    // 2× PNG of wwz_logo_full_horiz.svg (the SVG embeds images, which can
    // block canvas export in Safari).
    "/assets/wwz_logo_full_horiz.png",
    // The body background (black_tile_bg.svg), pre-drawn at card size.
    "/assets/card_tile_bg.png",
  );

export const renderResultCard = (d: ResultCardData, finish: BonusFinish = "flat") =>
  renderCard((ctx, img) => drawResultCard(ctx, d, img, finish), [d.me.picture, d.opponent.picture]);
