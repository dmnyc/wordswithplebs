import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { PRIZE_FAMILIES, levelLabel, prizeById } from "../prizes/catalog";
import { nextStep } from "../prizes/nextStep";
import { computeProgress, earnedLevels } from "../prizes/rules";
import { getPrizeLedger, markPrizesSeen, subscribePrizeLedger } from "../prizes/prizeStore";
import type { PrizeFamilyId } from "../prizes/catalog";
import type { PrizeLedger } from "../prizes/ledger";
import Modal from "./Modal";
import PrizeShareModal from "./PrizeShareModal";
import PrizeTile from "./PrizeTile";
import "./PrizeTilesModal.css";

interface PrizeTilesModalProps {
  open: boolean;
  onClose: () => void;
  /** Shown instead of the signed-in player's ledger (demos). */
  ledger?: PrizeLedger;
}

const TOTAL_LEVELS = PRIZE_FAMILIES.reduce((sum, f) => sum + f.levels.length, 0);

/** Every prize tile family: what you've earned and what's next. */
export function PrizeTilesModal({ open, onClose, ledger: ledgerOverride }: PrizeTilesModalProps) {
  const storeLedger = useSyncExternalStore(subscribePrizeLedger, getPrizeLedger);
  const ledger = ledgerOverride ?? storeLedger;
  const progress = useMemo(() => computeProgress(ledger), [ledger]);
  const levels = useMemo(() => earnedLevels(ledger.earned), [ledger.earned]);
  const earnedCount = PRIZE_FAMILIES.reduce((sum, f) => sum + levels[f.id], 0);
  // The tile being shared: a family at its highest earned level.
  const [sharing, setSharing] = useState<{ family: PrizeFamilyId; level: number } | null>(null);

  // Families with prize tiles new since you last looked are marked "New"
  // while it's open; opening it counts as seeing them.
  const [newFamilies, setNewFamilies] = useState<Set<string>>(() => new Set());
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) setNewFamilies(new Set());
    wasOpen.current = open;
    if (!open || ledger.unseen.length === 0) return;
    const families = ledger.unseen.map((id) => prizeById(id)?.family.id).filter((f): f is NonNullable<typeof f> => !!f);
    setNewFamilies((prev) => new Set([...prev, ...families]));
    if (!ledgerOverride) markPrizesSeen(ledger.unseen);
  }, [open, ledger.unseen, ledgerOverride]);

  return (
    <Modal open={open} title="Prize tiles" onClose={onClose} className="prize-tiles-modal" expandKey="prizes">
      <p className="prize-tiles-summary">
        <strong>{earnedCount}</strong> of {TOTAL_LEVELS} earned
      </p>

      <ul className="prize-tiles-list">
        {PRIZE_FAMILIES.map((family) => {
          const earned = levels[family.id];
          const step = nextStep(family, progress[family.id], earned);
          return (
            <li key={family.id} className={`prize-family${earned > 0 ? " earned" : ""}`}>
              <span className="prize-family-tile-wrap">
                <PrizeTile
                  family={family.id}
                  level={earned}
                  lockedLevel={earned + 1}
                  size={56}
                  className="prize-family-tile"
                />
                {newFamilies.has(family.id) && <span className="prize-family-new">New</span>}
              </span>
              <div className="prize-family-body">
                <div className="prize-family-head">
                  <span className="prize-family-title">
                    <span className="prize-family-name">{family.name}</span>
                    {earned > 0 && (
                      <span className="prize-family-level-label">{levelLabel(family, earned)}</span>
                    )}
                    {earned > 0 && (
                      <button
                        type="button"
                        className="prize-family-share"
                        onClick={() => setSharing({ family: family.id, level: earned })}
                        aria-label={`Share ${levelLabel(family, earned)} of ${family.name}`}
                      >
                        Share
                      </button>
                    )}
                  </span>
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
                      <b>Next: {levelLabel(family, earned + 1)}.</b> {step.next.goal}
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
        Practice games on Easy count only toward Wordsmith and Get Good.
      </p>
      <p className="prize-tiles-honor">
        Prize tiles are counted on your device from your own games, so this is the honor system.
        Cheating is possible, and it makes you a bad person.
      </p>
      {sharing && (
        <PrizeShareModal
          open={open && sharing !== null}
          family={sharing.family}
          level={sharing.level}
          onClose={() => setSharing(null)}
        />
      )}
    </Modal>
  );
}

export default PrizeTilesModal;
