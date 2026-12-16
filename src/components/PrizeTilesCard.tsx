import { useMemo, useSyncExternalStore, type CSSProperties } from "react";
import { PRIZE_FAMILIES, levelLabel } from "../prizes/catalog";
import type { PrizeLedger } from "../prizes/ledger";
import { nextStep } from "../prizes/nextStep";
import { getPrizeLedger, subscribePrizeLedger } from "../prizes/prizeStore";
import { computeProgress, earnedLevels } from "../prizes/rules";
import PrizeTile from "./PrizeTile";
import "./PrizeTilesCard.css";

const TOTAL_LEVELS = PRIZE_FAMILIES.reduce((sum, f) => sum + f.levels.length, 0);

/**
 * The lobby's prize tiles guide: every family's tile, anything new, and the
 * level you're closest to. Tapping it opens the prize tiles page.
 */
export function PrizeTilesCard({ onOpen, ledger: ledgerOverride }: { onOpen: () => void; ledger?: PrizeLedger }) {
  const storeLedger = useSyncExternalStore(subscribePrizeLedger, getPrizeLedger);
  const ledger = ledgerOverride ?? storeLedger;
  const progress = useMemo(() => computeProgress(ledger), [ledger]);
  const levels = useMemo(() => earnedLevels(ledger.earned), [ledger.earned]);
  const earnedCount = PRIZE_FAMILIES.reduce((sum, f) => sum + levels[f.id], 0);
  const newCount = ledger.unseen.length;

  // The unfinished level you're closest to (not Get Good: it has no bar).
  const closest = useMemo(() => {
    let best: { family: (typeof PRIZE_FAMILIES)[number]; step: NonNullable<ReturnType<typeof nextStep>> } | null =
      null;
    for (const family of PRIZE_FAMILIES) {
      const step = nextStep(family, progress[family.id], levels[family.id]);
      if (!step || step.ratio === null || step.ratio <= 0) continue;
      if (!best || step.ratio > (best.step.ratio ?? 0)) best = { family, step };
    }
    return best;
  }, [progress, levels]);

  return (
    <button type="button" className="prize-card" onClick={onOpen}>
      <span className="prize-card-head">
        <span className="prize-card-title">Prize tiles</span>
        <span className="prize-card-count">
          {earnedCount} of {TOTAL_LEVELS}
        </span>
        {newCount > 0 && <span className="prize-card-new">{newCount} new</span>}
        <span className="prize-card-more" aria-hidden="true">
          See all ›
        </span>
      </span>

      <span className="prize-card-tiles" aria-hidden="true">
        {PRIZE_FAMILIES.map((family) => (
          <PrizeTile
            key={family.id}
            family={family.id}
            level={levels[family.id]}
            lockedLevel={levels[family.id] + 1}
            // All nine fill the card's width: 8 gaps of 8px between them.
            size="calc((100cqi - 64px) / 9)"
          />
        ))}
      </span>

      {earnedCount === 0 ? (
        <span className="prize-card-hint">
          Earn prize tiles by playing: finish games, play all 7 tiles at once, cover corners, and
          find Bitcoin and Nostr words.
        </span>
      ) : (
        closest && (
          <span className="prize-card-next">
            <span className="prize-card-next-text">
              <b>
                Closest: {closest.family.name} {levelLabel(closest.family, levels[closest.family.id] + 1)}
              </b>
              <span>{closest.step.text}</span>
            </span>
            <span className="prize-card-bar">
              <i style={{ "--p": closest.step.ratio } as CSSProperties} />
            </span>
          </span>
        )
      )}
    </button>
  );
}

export default PrizeTilesCard;
