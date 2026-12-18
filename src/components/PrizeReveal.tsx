import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { PRIZE_FAMILIES, levelLabel, prizeById, type PrizeFamilyId } from "../prizes/catalog";
import { getPrizeLedger, markPrizesSeen, subscribePrizeLedger } from "../prizes/prizeStore";
import PrizeShareModal from "./PrizeShareModal";
import PrizeTile from "./PrizeTile";
import "./PrizeReveal.css";

/** Tiles shown at once (one row); the rest are counted below them. */
const MAX_SHOWN = 3;

/**
 * Newly earned prize tiles to reveal while `open`. Each is marked seen as
 * soon as it's shown, and stays in the list until the next time it opens,
 * so the tiles stay put while the end screen animates out.
 */
export function usePrizeReveal(open: boolean): string[] {
  const ledger = useSyncExternalStore(subscribePrizeLedger, getPrizeLedger);
  const [shown, setShown] = useState<string[]>([]);
  const shownRef = useRef<string[]>([]);
  const wasOpen = useRef(false);

  useEffect(() => {
    // Collect while open: the final move's prize tiles can land a moment
    // after the end screen does.
    if (open && !wasOpen.current) shownRef.current = [];
    wasOpen.current = open;
    if (!open) return;
    const added = ledger.unseen.filter((id) => !shownRef.current.includes(id));
    if (added.length > 0) shownRef.current = [...shownRef.current, ...added];
    setShown(shownRef.current);
    if (added.length > 0) markPrizesSeen(added);
  }, [open, ledger.unseen]);

  return shown;
}

/** The highest new level per family, in catalog order. */
export function revealTiles(ids: string[]) {
  const best = new Map<string, number>();
  for (const id of ids) {
    const found = prizeById(id);
    if (!found) continue;
    best.set(found.family.id, Math.max(best.get(found.family.id) ?? 0, found.level));
  }
  return PRIZE_FAMILIES.filter((f) => best.has(f.id)).map((family) => {
    const level = best.get(family.id)!;
    return { family, level, info: family.levels[level - 1] };
  });
}

/** "New prize tile" on the end screen. */
export function PrizeReveal({
  ids,
  onOpenAll,
  allowShare = true,
}: {
  ids: string[];
  onOpenAll?: () => void;
  allowShare?: boolean;
}) {
  const tiles = useMemo(() => revealTiles(ids), [ids]);
  const [sharing, setSharing] = useState<{ family: PrizeFamilyId; level: number } | null>(null);
  if (tiles.length === 0) return null;
  const visible = tiles.slice(0, MAX_SHOWN);
  const more = tiles.length - visible.length;
  return (
    <section className="prize-reveal" aria-label={tiles.length === 1 ? "New prize tile" : "New prize tiles"}>
      <span className="prize-reveal-title">{tiles.length === 1 ? "New prize tile" : "New prize tiles"}</span>
      <ul className="prize-reveal-list">
        {visible.map(({ family, level, info }, i) => (
          <li
            key={family.id}
            className="prize-reveal-item"
            style={{ "--i": i } as CSSProperties}
          >
            <PrizeTile family={family.id} level={level} size={56} className="prize-reveal-tile" />
            <span className="prize-reveal-name">{family.name}</span>
            <span className="prize-reveal-level">{levelLabel(family, level)}</span>
            <span className="prize-reveal-goal">{info.goal}</span>
            {allowShare && (
              <button
                type="button"
                className="prize-reveal-share"
                onClick={() => setSharing({ family: family.id, level })}
                aria-label={`Share ${family.name} ${levelLabel(family, level)}`}
              >
                Share
              </button>
            )}
          </li>
        ))}
      </ul>
      {onOpenAll ? (
        <button type="button" className="prize-reveal-more link" onClick={onOpenAll}>
          {more > 0 ? `and ${more} more · See all prize tiles` : "See all prize tiles"}
        </button>
      ) : (
        more > 0 && <span className="prize-reveal-more">and {more} more</span>
      )}
      {allowShare && sharing && (
        <PrizeShareModal
          open
          family={sharing.family}
          level={sharing.level}
          onClose={() => setSharing(null)}
        />
      )}
    </section>
  );
}

export default PrizeReveal;
