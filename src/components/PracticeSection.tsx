import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { TbCheck, TbLock } from "react-icons/tb";
import type { PracticeDifficulty } from "../prizes/ledger";
import { getPrizeLedger, subscribePrizeLedger } from "../prizes/prizeStore";
import {
  getComputerLabel,
  getComputerName,
  getComputerPicture,
  getDefaultPracticeDifficulty,
  getDifficultyStatuses,
  loadPracticeSession,
  subscribePracticeSession,
  type PracticeSessionData,
} from "../practice/practiceStore";
import UserAvatar from "./UserAvatar";
import "./PracticeSection.css";

interface PracticeSectionProps {
  pubkey: string;
  onStartPractice: (difficulty: PracticeDifficulty) => void;
  onResumePractice: (session: PracticeSessionData) => void;
}

export function PracticeSection({
  pubkey,
  onStartPractice,
  onResumePractice,
}: PracticeSectionProps) {
  const ledger = useSyncExternalStore(subscribePrizeLedger, getPrizeLedger);
  const statuses = useMemo(() => getDifficultyStatuses(ledger), [ledger]);
  const defaultDifficulty = useMemo(
    () => getDefaultPracticeDifficulty(ledger),
    [ledger],
  );
  const [selected, setSelected] = useState<PracticeDifficulty>(defaultDifficulty);
  const [savedSession, setSavedSession] = useState<PracticeSessionData | null>(
    () => loadPracticeSession(pubkey),
  );

  useEffect(() => {
    setSavedSession(loadPracticeSession(pubkey));
    return subscribePracticeSession(() => {
      setSavedSession(loadPracticeSession(pubkey));
    });
  }, [pubkey]);

  // Keep selection valid if unlocked difficulties change (e.g. ledger finishes loading).
  useEffect(() => {
    const current = statuses.find((s) => s.difficulty === selected);
    if (!current?.unlocked) {
      setSelected(defaultDifficulty);
    }
  }, [statuses, selected, defaultDifficulty]);

  const activeSaved =
    savedSession && savedSession.state.meta.status === "active"
      ? savedSession
      : null;

  const savedScores = useMemo(() => {
    if (!activeSaved) return null;
    const isP1 = activeSaved.state.meta.playerOne === pubkey;
    return {
      my: isP1
        ? activeSaved.state.scoring.p1Score
        : activeSaved.state.scoring.p2Score,
      computer: isP1
        ? activeSaved.state.scoring.p2Score
        : activeSaved.state.scoring.p1Score,
    };
  }, [activeSaved, pubkey]);

  const anyBeaten = statuses.some((s) => s.beaten);

  return (
    <section className="practice-section" aria-label="Practice">
      <div className="practice-header">
        <h2>Practice</h2>
        <span className="practice-subtitle">Play offline against the computer</span>
      </div>

      {activeSaved && savedScores && (
        <div className="practice-resume-card">
          <UserAvatar
            src={getComputerPicture(activeSaved.difficulty)}
            className="practice-avatar"
          />
          <div className="practice-resume-info">
            <span className="practice-resume-title">
              {getComputerLabel(activeSaved.difficulty)}
            </span>
            <span className="practice-resume-meta">
              In progress · {savedScores.my} – {savedScores.computer}
            </span>
          </div>
          <button
            type="button"
            className="practice-resume-btn"
            onClick={() => onResumePractice(activeSaved)}
          >
            Resume
          </button>
        </div>
      )}

      {/* One Practice game at a time: pick an opponent once this one is over. */}
      {activeSaved ? (
        <p className="practice-one-game">
          Finish or forfeit this game to start a new one.
        </p>
      ) : (
        <>
          <div
            className="practice-difficulties"
            role="radiogroup"
            aria-label="Practice difficulty"
          >
            {statuses.map((item) => {
              const isSelected = selected === item.difficulty;
              return (
                <button
                  key={item.difficulty}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  disabled={!item.unlocked}
                  className={`practice-diff-btn ${isSelected ? "selected" : ""} ${
                    !item.unlocked ? "locked" : ""
                  } ${item.beaten ? "beaten" : ""}`}
                  title={
                    item.unlocked
                      ? `Play ${getComputerLabel(item.difficulty)}`
                      : item.unlockHint
                  }
                  onClick={() => {
                    if (item.unlocked) setSelected(item.difficulty);
                  }}
                >
                  <UserAvatar
                    src={getComputerPicture(item.difficulty)}
                    className="practice-avatar"
                  />
                  <span className="practice-diff-top">
                    <span className="practice-diff-name">{getComputerName(item.difficulty)}</span>
                    {!item.unlocked ? (
                      <TbLock className="practice-diff-icon locked" aria-hidden="true" />
                    ) : item.beaten ? (
                      <TbCheck className="practice-diff-icon beaten" aria-hidden="true" />
                    ) : null}
                  </span>
                  <span className="practice-diff-level">{item.label}</span>
                  <span className="practice-diff-status">
                    {!item.unlocked
                      ? item.unlockHint
                      : item.beaten
                        ? "Beaten"
                        : !anyBeaten && item.difficulty === "easy"
                          ? "Start here"
                          : "Unlocked"}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            className="practice-start-btn"
            onClick={() => onStartPractice(selected)}
          >
            {`Play ${getComputerName(selected)}`}
          </button>
        </>
      )}
    </section>
  );
}

export default PracticeSection;
