import { useSyncExternalStore } from "react";
import { getPrizeLedger, subscribePrizeLedger } from "../prizes/prizeStore";
import "./PrizeTilesButton.css";

/** A prize tile, drawn as a line icon: a tile with a star and its level strip. */
function PrizeTileIcon() {
  return (
    <svg
      className="prize-tiles-btn-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" />
      <path d="M3.5 16.5h17" />
      <path d="M12 6.6l1.1 2.2 2.4.35-1.75 1.7.42 2.4L12 12.1l-2.17 1.15.42-2.4-1.75-1.7 2.4-.35z" />
    </svg>
  );
}

/** The nav bar's prize tiles button, dotted while there are new ones. */
export function PrizeTilesButton({ onOpen }: { onOpen: () => void }) {
  const unseen = useSyncExternalStore(subscribePrizeLedger, () => getPrizeLedger().unseen.length);
  const label = unseen > 0 ? `Prize tiles, ${unseen} new` : "Prize tiles";
  return (
    <button type="button" className="prize-tiles-btn" onClick={onOpen} aria-label={label} title="Prize tiles">
      <PrizeTileIcon />
      {unseen > 0 && <span className="prize-tiles-btn-dot" aria-hidden="true" />}
    </button>
  );
}

export default PrizeTilesButton;
