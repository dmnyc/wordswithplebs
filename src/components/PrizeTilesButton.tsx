import { useSyncExternalStore } from "react";
import { getPrizeLedger, subscribePrizeLedger } from "../prizes/prizeStore";
import "./PrizeTilesButton.css";

/** A yellow rounded square with a star knocked out of it. */
function PrizeTileIcon() {
  return (
    <svg className="prize-tiles-btn-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fillRule="evenodd"
        fill="currentColor"
        d="M7 2h10a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5zM12 6.4l1.53 4.1 4.37.18-3.43 2.72 1.17 4.22L12 15.2l-3.64 2.42 1.17-4.22-3.43-2.72 4.37-.18z"
      />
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
