import { useId, type CSSProperties } from "react";
import { PRIZE_FAMILY_BY_ID, type PrizeFamilyId } from "../prizes/catalog";
import { PRIZE_SYMBOLS, type PrizeSymbolKey } from "../prizes/symbols";
import "./PrizeTile.css";

/**
 * Level materials (docs/STYLE_GUIDE.md, "Prize tiles (2.0)"):
 * Level 1 iridescent steel, 2 anodized family color, 3 pearl,
 * 4 black legendary with a gold ring. 0 = locked slot.
 */
const MATERIAL = ["locked", "steel", "anodized", "pearl", "legendary"] as const;

interface PrizeTileProps {
  family: PrizeFamilyId;
  /** 0 = locked, 1–4 = earned level. */
  level: number;
  /** Edge length in px (default 52), or any CSS length, e.g. one that fills a row. */
  size?: number | string;
  /** For a locked tile: which level's symbol to show dimmed (Get Good differs by level). */
  lockedLevel?: number;
  className?: string;
  /** Accessible name; defaults to "<level name>" or "<family>, locked". */
  label?: string;
}

/** One prize tile: a symbol on its level's material, with a pip strip. */
export function PrizeTile({ family, level, size = 52, lockedLevel = 1, className, label }: PrizeTileProps) {
  const fam = PRIZE_FAMILY_BY_ID[family];
  const lvl = Math.max(0, Math.min(level, fam.levels.length));
  const shownLevel = lvl > 0 ? lvl : Math.max(1, Math.min(lockedLevel, fam.levels.length));
  const symbolKey: PrizeSymbolKey = fam.levels[shownLevel - 1].symbol ?? fam.symbol;
  const symbol = PRIZE_SYMBOLS[symbolKey];
  const gradientId = `prize-irid-${useId().replace(/:/g, "")}`;
  const legendary = lvl === 4;
  // Gradient in viewBox units: a bounding-box gradient vanishes on straight
  // lines (zero-height bounds), like the quill's.
  const [vx, vy, vw, vh] = symbol.viewBox.split(/\s+/).map(Number);

  const style = {
    "--prize-size": typeof size === "number" ? `${size}px` : size,
    "--c": fam.color.c,
    "--a": fam.color.a,
    "--b": fam.color.b,
  } as CSSProperties;

  const name = label ?? (lvl > 0 ? fam.levels[lvl - 1].name : `${fam.levels[shownLevel - 1].name}, locked`);

  return (
    <span
      className={`prize-tile prize-tile--${MATERIAL[lvl]}${className ? ` ${className}` : ""}`}
      style={style}
      role="img"
      aria-label={name}
    >
      <svg
        className={`prize-tile-symbol prize-tile-symbol--${symbol.style}`}
        viewBox={symbol.viewBox}
        aria-hidden="true"
        // Inline, so it wins over the class's currentColor.
        style={
          legendary
            ? symbol.style === "line"
              ? { stroke: `url(#${gradientId})` }
              : { fill: `url(#${gradientId})` }
            : undefined
        }
      >
        {legendary && (
          <defs>
            <linearGradient
              id={gradientId}
              gradientUnits="userSpaceOnUse"
              x1={vx}
              y1={vy}
              x2={vx + vw}
              y2={vy + vh}
            >
              <stop offset="0" stopColor="#fff" />
              <stop offset=".3" stopColor="#cfe9ff" />
              <stop offset=".55" stopColor="#e7d2ff" />
              <stop offset=".8" stopColor="#ffe3b8" />
              <stop offset="1" stopColor="#c8f5e0" />
            </linearGradient>
          </defs>
        )}
        {/* Static markup from src/prizes/symbols.ts only. */}
        <g dangerouslySetInnerHTML={{ __html: symbol.body }} />
      </svg>
      <span className="prize-tile-strip" aria-hidden="true">
        {Array.from({ length: lvl }, (_, i) => (
          <i key={i} />
        ))}
      </span>
    </span>
  );
}

export default PrizeTile;
