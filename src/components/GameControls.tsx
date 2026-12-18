import { TbHandFingerRight } from "react-icons/tb";
import "./GameControls.css";
import SwapText from "./motion/SwapText";

interface GameControlsProps {
  canPlay: boolean;
  canPass: boolean;
  canExchange: boolean;
  isLoading: boolean;
  isMyTurn: boolean;
  gameOver: boolean;
  canNudge?: boolean;
  nudgeDisabled?: boolean;
  nudgeLabel?: string;
  nudgeTitle?: string;
  waitingLabel?: string;
  pendingScore?: number;
  scorePop?: { id: number; points: number } | null;
  onPlay: () => void;
  onNudge?: () => void;
  onPass: () => void;
  onExchange: () => void;
  onClear: () => void;
  onShuffle: () => void;
}

export function GameControls({
  canPlay,
  canPass,
  canExchange,
  isLoading,
  isMyTurn,
  gameOver,
  canNudge = false,
  nudgeDisabled = false,
  nudgeLabel,
  nudgeTitle,
  waitingLabel = "Waiting for opponent",
  pendingScore,
  scorePop = null,
  onPlay,
  onNudge,
  onPass,
  onExchange,
  onClear,
  onShuffle,
}: GameControlsProps) {
  const showNudge = !isMyTurn && !gameOver && canNudge && Boolean(onNudge);

  return (
    <div className="game-controls">
      <div className="controls-left">
        <button
          className="control-btn secondary"
          onClick={onShuffle}
          disabled={isLoading}
          title="Shuffle tiles in rack"
        >
          Shuffle
        </button>
        <button
          className="control-btn secondary"
          onClick={onClear}
          disabled={isLoading || !isMyTurn || gameOver}
          title="Return tiles to rack"
        >
          Clear
        </button>
      </div>

      <div className="controls-center">
        {pendingScore !== undefined && pendingScore > 0 && (
          <div className="pending-score">+{pendingScore}</div>
        )}
        <div className="play-btn-wrap">
          {scorePop && (
            <span key={scorePop.id} className="play-score-pop">
              +{scorePop.points}
            </span>
          )}
          {showNudge ? (
            <button
              className="control-btn play-btn nudge-btn"
              onClick={onNudge}
              disabled={isLoading || nudgeDisabled}
              title={nudgeTitle ?? "Send a nudge to your opponent"}
            >
              <TbHandFingerRight className="nudge-btn-icon" aria-hidden="true" />
              <SwapText text={nudgeLabel ?? "Nudge opponent"} />
            </button>
          ) : (
            <button
              className="control-btn primary play-btn"
              onClick={onPlay}
              disabled={!canPlay || isLoading}
            >
              <SwapText
                text={
                  isLoading
                    ? "Playing..."
                    : gameOver
                      ? "Game Over"
                      : isMyTurn
                        ? "Play Turn"
                        : waitingLabel
                }
              />
            </button>
          )}
        </div>
      </div>

      <div className="controls-right">
        <button
          className="control-btn secondary"
          onClick={onExchange}
          disabled={!canExchange || isLoading}
          title="Swap tiles from rack"
        >
          Swap
        </button>
        <button
          className="control-btn secondary"
          onClick={onPass}
          disabled={!canPass || isLoading}
          title="Skip your turn"
        >
          Pass
        </button>
      </div>
    </div>
  );
}

export default GameControls;
