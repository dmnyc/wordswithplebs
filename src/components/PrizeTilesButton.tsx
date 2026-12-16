import { useSyncExternalStore } from "react";
import { getPrizeLedger, subscribePrizeLedger } from "../prizes/prizeStore";
import { PrizeTileFilledIcon } from "./icons/PrizeTileIcons";
import "./PrizeTilesButton.css";

/** The nav bar's prize tiles button, dotted while there are new ones. */
export function PrizeTilesButton({ onOpen }: { onOpen: () => void }) {
  const unseen = useSyncExternalStore(subscribePrizeLedger, () => getPrizeLedger().unseen.length);
  const label = unseen > 0 ? `Prize tiles, ${unseen} new` : "Prize tiles";
  return (
    <button type="button" className="prize-tiles-btn" onClick={onOpen} aria-label={label} title="Prize tiles">
      <PrizeTileFilledIcon className="prize-tiles-btn-icon" />
      {unseen > 0 && <span className="prize-tiles-btn-dot" aria-hidden="true" />}
    </button>
  );
}

export default PrizeTilesButton;
