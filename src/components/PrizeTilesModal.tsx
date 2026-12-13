import { useMemo, useSyncExternalStore, type CSSProperties } from "react";
import { CHALLENGER_MIN_OPPONENTS, PRIZE_FAMILIES, type PrizeFamily } from "../prizes/catalog";
import { computeProgress, earnedLevels, type FamilyProgress } from "../prizes/rules";
import {
  PRIZE_LAUNCH_AT,
  PRIZE_TEST_BUILD,
  getPrizeLedger,
  subscribePrizeLedger,
} from "../prizes/prizeStore";
import type { PrizeLedger } from "../prizes/ledger";
import Modal from "./Modal";
import PrizeTile from "./PrizeTile";
import "./PrizeTilesModal.css";

interface PrizeTilesModalProps {
  open: boolean;
  onClose: () => void;
  /** Shown instead of the signed-in player's ledger (demos). */
  ledger?: PrizeLedger;
}

const TOTAL_LEVELS = PRIZE_FAMILIES.reduce((sum, f) => sum + f.levels.length, 0);

/** What's left to reach the next level, as a bar and a line of text. */
function nextStep(family: PrizeFamily, progress: FamilyProgress, earned: number) {
  if (earned >= family.levels.length) return null;
  const next = family.levels[earned];
  // Get Good is one win per difficulty: a bar would say nothing.
  if (family.id === "get-good") return { next, ratio: null, text: null };
  const value = progress.value;
  const ratio = Math.min(1, value / next.target);
  let text =
    family.id === "big-if-true"
      ? `Best move: ${value} ${value === 1 ? "point" : "points"}`
      : `${Math.min(value, next.target)} of ${next.target}`;
  if (family.id === "challenger") {
    const needed = CHALLENGER_MIN_OPPONENTS[earned];
    if (needed > 1) text += ` · ${Math.min(progress.opponents ?? 0, needed)} of ${needed} opponents`;
  }
  return { next, ratio, text };
}

/** Every prize tile family: what you've earned and what's next. */
export function PrizeTilesModal({ open, onClose, ledger: ledgerOverride }: PrizeTilesModalProps) {
  const storeLedger = useSyncExternalStore(subscribePrizeLedger, getPrizeLedger);
  const ledger = ledgerOverride ?? storeLedger;
  const progress = useMemo(() => computeProgress(ledger, PRIZE_LAUNCH_AT), [ledger]);
  const levels = useMemo(() => earnedLevels(ledger.earned), [ledger.earned]);
  const earnedCount = PRIZE_FAMILIES.reduce((sum, f) => sum + levels[f.id], 0);

  return (
    <Modal open={open} title="Prize tiles" onClose={onClose} className="prize-tiles-modal">
      <p className="prize-tiles-summary">
        <strong>{earnedCount}</strong> of {TOTAL_LEVELS} earned
        {PRIZE_TEST_BUILD && <span className="prize-tiles-test">Test build: counts all your games</span>}
      </p>

      <ul className="prize-tiles-list">
        {PRIZE_FAMILIES.map((family) => {
          const earned = levels[family.id];
          const step = nextStep(family, progress[family.id], earned);
          const current = earned > 0 ? family.levels[earned - 1] : null;
          return (
            <li key={family.id} className={`prize-family${earned > 0 ? " earned" : ""}`}>
              <PrizeTile
                family={family.id}
                level={earned}
                lockedLevel={earned + 1}
                size={56}
                className="prize-family-tile"
              />
              <div className="prize-family-body">
                <div className="prize-family-head">
                  <span className="prize-family-name">{current?.name ?? family.name}</span>
                  <span className="prize-family-levels" aria-label={`${earned} of ${family.levels.length} levels`}>
                    {family.levels.map((lvl, i) => (
                      <PrizeTile
                        key={lvl.id}
                        family={family.id}
                        level={i < earned ? i + 1 : 0}
                        lockedLevel={i + 1}
                        size={22}
                        label={i < earned ? lvl.name : `${lvl.name}, locked`}
                        className="prize-family-level"
                      />
                    ))}
                  </span>
                </div>
                <p className="prize-family-blurb">{family.blurb}</p>
                {step ? (
                  <div className="prize-family-next">
                    <span className="prize-family-goal">
                      <b>Next:</b> {step.next.name}. {step.next.goal}
                    </span>
                    {step.ratio !== null && (
                      <span className="prize-family-progress">
                        <span
                          className="prize-family-bar"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(step.ratio * 100)}
                          aria-label={`${step.next.name} progress`}
                        >
                          <i style={{ "--p": step.ratio } as CSSProperties} />
                        </span>
                        <span className="prize-family-count">{step.text}</span>
                      </span>
                    )}
                  </div>
                ) : (
                  <p className="prize-family-done">Every level earned.</p>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <p className="prize-tiles-honor">
        Prize tiles are counted on your device from your own games, so this is the honor system.
        Cheating is possible, and it makes you a bad person.
      </p>
    </Modal>
  );
}

export default PrizeTilesModal;
