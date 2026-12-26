import { useState } from "react";
import { TbPencil, TbX } from "react-icons/tb";
import {
  MUTE_REASONS,
  MUTE_REASON_MAX,
  cleanMuteReason,
  muteReasonLabel,
  presetReason,
} from "../utils/muteReason";
import "./MuteReason.css";

interface MuteReasonProps {
  /** The saved reason, or "" for none. */
  reason: string;
  asking: boolean;
  /** Something else is being saved, so the reason can't be edited yet. */
  disabled: boolean;
  onAsk: () => void;
  /** "" takes the reason out. */
  onPick: (reason: string) => void;
  onClose: () => void;
}

/** Why someone is muted, on their profile card: the saved reason, or the question. */
export function MuteReason({ reason, asking, disabled, onAsk, onPick, onClose }: MuteReasonProps) {
  if (asking) return <ReasonPicker reason={reason} onPick={onPick} onClose={onClose} />;
  return (
    <div className="mute-reason-line">
      <span className="mute-reason-saved" dir="auto">
        {reason ? `Mute reason: ${muteReasonLabel(reason)}` : "No mute reason"}
      </span>
      <button type="button" onClick={onAsk} disabled={disabled}>
        {reason ? "Change" : "Add"}
      </button>
    </div>
  );
}

function ReasonPicker({ reason, onPick, onClose }: Pick<MuteReasonProps, "reason" | "onPick" | "onClose">) {
  const preset = presetReason(reason);
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState(preset ? "" : reason);
  const typed = cleanMuteReason(text);

  return (
    <div className="mute-reason" role="group" aria-label="Reason for muting">
      <div className="mute-reason-head">
        <p className="mute-reason-question">Why? (optional)</p>
        <button type="button" className="mute-reason-close" onClick={onClose} aria-label="Close without a reason">
          <TbX aria-hidden="true" />
        </button>
      </div>
      <p className="mute-reason-note">Encrypted, so only you can read it.</p>
      <div className="mute-reason-chips mute-reason-presets">
        {MUTE_REASONS.map((r) => (
          <button key={r.value} type="button" aria-pressed={preset === r} onClick={() => onPick(r.value)}>
            {r.label}
          </button>
        ))}
      </div>
      {typing ? (
        <form
          className="mute-reason-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed) onPick(typed);
          }}
        >
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              // Back to the choices, without closing the profile card.
              e.preventDefault();
              e.stopPropagation();
              setTyping(false);
            }}
            maxLength={MUTE_REASON_MAX}
            placeholder="Reason"
            aria-label="Reason"
            dir="auto"
            autoFocus
          />
          <button type="submit" disabled={!typed}>
            Save
          </button>
        </form>
      ) : (
        <div className="mute-reason-chips">
          <button type="button" aria-pressed={!!reason && !preset} onClick={() => setTyping(true)}>
            <TbPencil aria-hidden="true" />
            Enter a reason
          </button>
          {reason && (
            <button type="button" onClick={() => onPick("")}>
              No reason
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default MuteReason;
