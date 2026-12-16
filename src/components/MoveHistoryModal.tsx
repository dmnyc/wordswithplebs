import { useEffect, useMemo, useRef, useState } from "react";
import Modal from "./Modal";
import UserAvatar from "./UserAvatar";
import type { GameState } from "../types/game";
import {
  buildGameHistoryReport,
  computeBracketedMoveTimeBounds,
  formatMoveTimeRange,
  formatMoveTimestamp,
  inferMoveTimestampsFromThreadPosts,
  inferMoveTimestampsFromZaps,
  type MoveBonusBadge,
  type MoveHistoryRow,
} from "../utils/moveHistory";
import {
  fetchGameThreadPosts,
  fetchGameZapTimestamps,
  type GameThreadContext,
  type GameThreadPost,
  type GameThreadState,
  type GameZapTimestamp,
} from "../nostr/share";
import { OSTRICH_PATH } from "../utils/moveCard";
import "./MoveHistoryModal.css";

interface MoveHistoryModalProps {
  open: boolean;
  onClose: () => void;
  gameState: GameState;
  myPubkey: string;
  myPicture?: string | null;
  opponentLabel: string;
  opponentPicture?: string | null;
  gameThreadContext?: GameThreadContext;
  gameThread?: GameThreadState | null;
}

type PlayerFilter = "all" | "me" | "opponent";

function BonusBadgeIcon({ type }: { type: MoveBonusBadge["type"] }) {
  if (type === "bonus-bitcoin") {
    return (
      <span className="mh-badge-glyph bitcoin" aria-hidden="true">
        ₿
      </span>
    );
  }
  if (type === "bonus-nostr") {
    return (
      <svg
        className="mh-badge-svg nostr"
        viewBox="17.5 16 33 36"
        aria-hidden="true"
      >
        <path d={OSTRICH_PATH} fill="currentColor" />
      </svg>
    );
  }
  if (type === "zap" || type === "zapathon") {
    return (
      <svg
        className="mh-badge-svg bolt"
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d="M13 2L4.5 13.5H11L10 22L19.5 10.5H13L13 2Z" />
      </svg>
    );
  }
  return null;
}

export function MoveHistoryModal({
  open,
  onClose,
  gameState,
  myPubkey,
  myPicture,
  opponentLabel,
  opponentPicture,
  gameThreadContext,
  gameThread,
}: MoveHistoryModalProps) {
  const [filter, setFilter] = useState<PlayerFilter>("all");
  const [newestFirst, setNewestFirst] = useState(true);
  const [cachedBackfill, setCachedBackfill] = useState<{
    gameId: string;
    posts: GameThreadPost[];
    zaps: GameZapTimestamp[];
  } | null>(null);
  const fetchedKeyRef = useRef<string | null>(null);

  const report = useMemo(() => buildGameHistoryReport(gameState), [gameState]);
  const hasMissingTimestamps = useMemo(
    () => report.rows.some((row) => typeof row.timestamp !== "number"),
    [report.rows],
  );

  // Recover timestamps for legacy moves (played before per-move timestamps
  // were stored in GameState) from the game's public thread posts and zaps.
  const backfillFetchKey = gameThreadContext
    ? `${gameThreadContext.gameId}:${gameThread?.postCount ?? 0}`
    : null;

  useEffect(() => {
    if (!open || !hasMissingTimestamps || !gameThreadContext || !backfillFetchKey) {
      return;
    }
    if (fetchedKeyRef.current === backfillFetchKey) return;

    let canceled = false;
    Promise.all([
      fetchGameThreadPosts(gameThreadContext, gameThread ?? null).catch(() => ({
        posts: [] as GameThreadPost[],
        thread: gameThread ?? null,
      })),
      fetchGameZapTimestamps(gameThreadContext).catch(
        () => [] as GameZapTimestamp[],
      ),
    ]).then(([threadResult, zaps]) => {
      if (canceled) return;
      fetchedKeyRef.current = backfillFetchKey;
      setCachedBackfill({
        gameId: gameThreadContext.gameId,
        posts: threadResult.posts,
        zaps,
      });
    });

    return () => {
      canceled = true;
    };
  }, [open, hasMissingTimestamps, gameThreadContext, gameThread, backfillFetchKey]);

  const threadPosts =
    cachedBackfill?.gameId === gameState.meta.gameId ? cachedBackfill.posts : [];
  const gameZaps =
    cachedBackfill?.gameId === gameState.meta.gameId ? cachedBackfill.zaps : [];

  const { inferredTimestamps, bracketedBounds } = useMemo(() => {
    if (!hasMissingTimestamps) {
      return {
        inferredTimestamps: new Map<number, number>(),
        bracketedBounds: new Map<number, { minTs: number; maxTs: number }>(),
      };
    }

    const fromPosts =
      threadPosts.length > 0
        ? inferMoveTimestampsFromThreadPosts(report.rows, threadPosts)
        : new Map<number, number>();
    const fromZaps =
      gameZaps.length > 0
        ? inferMoveTimestampsFromZaps(report.rows, fromPosts, gameZaps)
        : new Map<number, number>();

    const combined = new Map<number, number>(fromPosts);
    for (const [turn, ts] of fromZaps) {
      if (!combined.has(turn)) combined.set(turn, ts);
    }

    const bounds = computeBracketedMoveTimeBounds(report.rows, combined);
    return { inferredTimestamps: combined, bracketedBounds: bounds };
  }, [hasMissingTimestamps, report.rows, threadPosts, gameZaps]);

  const isPlayerOne = gameState.meta.playerOne === myPubkey;
  const opponentPubkey = isPlayerOne
    ? gameState.meta.playerTwo
    : gameState.meta.playerOne;
  const mySummary = isPlayerOne ? report.p1Summary : report.p2Summary;
  const oppSummary = isPlayerOne ? report.p2Summary : report.p1Summary;
  const myScore = isPlayerOne
    ? gameState.scoring.p1Score
    : gameState.scoring.p2Score;
  const oppScore = isPlayerOne
    ? gameState.scoring.p2Score
    : gameState.scoring.p1Score;

  const visibleRows = useMemo(() => {
    const filtered = report.rows.filter((row) => {
      if (filter === "me") return row.player === myPubkey;
      if (filter === "opponent") return row.player === opponentPubkey;
      return true;
    });
    return newestFirst ? [...filtered].reverse() : filtered;
  }, [report.rows, filter, myPubkey, opponentPubkey, newestFirst]);

  const myAdj = report.endAdjustment
    ? isPlayerOne
      ? report.endAdjustment.p1Delta
      : report.endAdjustment.p2Delta
    : 0;
  const oppAdj = report.endAdjustment
    ? isPlayerOne
      ? report.endAdjustment.p2Delta
      : report.endAdjustment.p1Delta
    : 0;

  const renderRow = (row: MoveHistoryRow) => {
    const isMe = row.player === myPubkey;
    const playerName = isMe ? "You" : opponentLabel;
    const playerPic = isMe ? myPicture : opponentPicture;
    const exactTs = row.timestamp ?? inferredTimestamps.get(row.turnNumber);
    const formattedTime = formatMoveTimestamp(exactTs);
    const bounds = !formattedTime ? bracketedBounds.get(row.turnNumber) : undefined;
    const formattedRange = bounds
      ? formatMoveTimeRange(bounds.minTs, bounds.maxTs)
      : null;
    const showWordScores =
      row.words.length > 1 && row.words.every((w) => typeof w.score === "number");

    return (
      <li
        key={`${row.turnNumber}-${row.player}`}
        className={`mh-row ${isMe ? "is-me" : "is-opponent"} ${row.kind !== "move" ? "is-muted" : ""}`}
      >
        <div className="mh-turn-col" aria-label={`Turn ${row.turnNumber}`}>
          <span className="mh-turn-num">#{row.turnNumber}</span>
        </div>

        <div className="mh-main-col">
          <div className="mh-meta-line">
            <UserAvatar src={playerPic} className="mh-avatar" />
            <span className={`mh-player-name ${isMe ? "is-me" : ""}`}>
              {playerName}
            </span>
            {formattedTime ? (
              <time
                className="mh-time"
                dateTime={formattedTime.iso}
                title={formattedTime.full}
              >
                {formattedTime.label}
              </time>
            ) : formattedRange ? (
              <span
                className="mh-time is-range"
                title={formattedRange.full}
              >
                {formattedRange.label}
              </span>
            ) : null}
          </div>

          {row.kind === "move" ? (
            <div className="mh-words">
              {row.words.map((item, idx) => (
                <span
                  key={`${item.word}-${idx}`}
                  className={`mh-word-chip${
                    item.isBonus
                      ? ` is-bonus kind-${item.family ?? "bitcoin"}`
                      : ""
                  }`}
                >
                  {item.isBonus && (
                    <BonusBadgeIcon
                      type={
                        item.family === "nostr"
                          ? "bonus-nostr"
                          : "bonus-bitcoin"
                      }
                    />
                  )}
                  <span className="mh-word-text">{item.word}</span>
                  {showWordScores && typeof item.score === "number" && (
                    <span className="mh-word-pts">{item.score}</span>
                  )}
                </span>
              ))}
            </div>
          ) : (
            <div className="mh-action-label">
              {row.kind === "exchange"
                ? `Swapped ${row.exchangeCount ?? 0} tile${row.exchangeCount === 1 ? "" : "s"}`
                : "Passed turn"}
            </div>
          )}

          {row.bonuses.length > 0 && (
            <div className="mh-bonuses">
              {row.bonuses.map((bonus, idx) => (
                <span
                  key={`${bonus.type}-${bonus.label}-${idx}`}
                  className={`mh-bonus-badge type-${bonus.type}`}
                  title={bonus.detail ? `${bonus.label} (${bonus.detail})` : bonus.label}
                >
                  <BonusBadgeIcon type={bonus.type} />
                  <span>{bonus.label}</span>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="mh-score-col">
          <span className={`mh-points ${row.score > 0 ? "positive" : "zero"}`}>
            {row.score > 0 ? `+${row.score}` : "0"}
          </span>
          {typeof row.playerTotalAfter === "number" && (
            <span
              className="mh-running-total"
              title={`${playerName}'s score after turn ${row.turnNumber}`}
            >
              {row.playerTotalAfter}
            </span>
          )}
        </div>
      </li>
    );
  };

  return (
    <Modal
      open={open}
      title="Move History"
      onClose={onClose}
      expandKey="history"
      className="move-history-modal"
    >
      <div className="mh-body">
        <div className="mh-summary-grid">
          <div className="mh-summary-card is-me">
            <div className="mh-summary-top">
              <UserAvatar src={myPicture} className="mh-summary-avatar" />
              <span className="mh-summary-name">You</span>
              <span className="mh-summary-score">{myScore}</span>
            </div>
            <div className="mh-summary-stats">
              <span>
                {mySummary.wordsPlayed} word
                {mySummary.wordsPlayed === 1 ? "" : "s"}
              </span>
              {mySummary.bonusWords > 0 && (
                <span className="mh-stat-bonus">
                  {mySummary.bonusWords} bonus
                </span>
              )}
              {mySummary.zapathons > 0 && (
                <span className="mh-stat-zap">
                  {mySummary.zapathons} zapathon
                  {mySummary.zapathons === 1 ? "" : "s"}
                </span>
              )}
            </div>
          </div>

          <div className="mh-summary-card is-opponent">
            <div className="mh-summary-top">
              <UserAvatar src={opponentPicture} className="mh-summary-avatar" />
              <span className="mh-summary-name" title={opponentLabel}>
                {opponentLabel}
              </span>
              <span className="mh-summary-score">{oppScore}</span>
            </div>
            <div className="mh-summary-stats">
              <span>
                {oppSummary.wordsPlayed} word
                {oppSummary.wordsPlayed === 1 ? "" : "s"}
              </span>
              {oppSummary.bonusWords > 0 && (
                <span className="mh-stat-bonus">
                  {oppSummary.bonusWords} bonus
                </span>
              )}
              {oppSummary.zapathons > 0 && (
                <span className="mh-stat-zap">
                  {oppSummary.zapathons} zapathon
                  {oppSummary.zapathons === 1 ? "" : "s"}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="mh-controls">
          <div className="mh-filters" role="tablist" aria-label="Filter moves">
            <button
              type="button"
              role="tab"
              aria-selected={filter === "all"}
              className={`mh-filter-btn ${filter === "all" ? "active" : ""}`}
              onClick={() => setFilter("all")}
            >
              All ({report.rows.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === "me"}
              className={`mh-filter-btn ${filter === "me" ? "active" : ""}`}
              onClick={() => setFilter("me")}
            >
              You ({mySummary.turns})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === "opponent"}
              className={`mh-filter-btn ${filter === "opponent" ? "active" : ""}`}
              onClick={() => setFilter("opponent")}
            >
              <span className="mh-filter-name">{opponentLabel}</span> (
              {oppSummary.turns})
            </button>
          </div>

          {report.rows.length > 1 && (
            <button
              type="button"
              className="mh-sort-btn"
              onClick={() => setNewestFirst((prev) => !prev)}
              title={
                newestFirst
                  ? "Showing newest first. Click to show oldest first."
                  : "Showing oldest first. Click to show newest first."
              }
            >
              {newestFirst ? "Newest ↓" : "Oldest ↑"}
            </button>
          )}
        </div>

        {!report.isComplete && report.rows.length > 0 && (
          <p className="mh-truncation-note">
            Showing the most recent {report.rows.length} turns stored for this
            game.
          </p>
        )}

        {report.endAdjustment && filter === "all" && newestFirst && (
          <div className="mh-end-adjustment">
            <span className="mh-end-label">End-of-game rack adjustment</span>
            <div className="mh-end-deltas">
              <span>
                You {myAdj >= 0 ? `+${myAdj}` : myAdj}
              </span>
              <span className="mh-end-sep" aria-hidden="true">
                ·
              </span>
              <span>
                {opponentLabel} {oppAdj >= 0 ? `+${oppAdj}` : oppAdj}
              </span>
            </div>
          </div>
        )}

        {visibleRows.length === 0 ? (
          <div className="mh-empty">
            {report.rows.length === 0
              ? "No moves played yet. Play the first word on the center ⚡ square!"
              : "No turns for this player yet."}
          </div>
        ) : (
          <ol className="mh-list">{visibleRows.map(renderRow)}</ol>
        )}

        {report.endAdjustment && filter === "all" && !newestFirst && (
          <div className="mh-end-adjustment">
            <span className="mh-end-label">End-of-game rack adjustment</span>
            <div className="mh-end-deltas">
              <span>
                You {myAdj >= 0 ? `+${myAdj}` : myAdj}
              </span>
              <span className="mh-end-sep" aria-hidden="true">
                ·
              </span>
              <span>
                {opponentLabel} {oppAdj >= 0 ? `+${oppAdj}` : oppAdj}
              </span>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

export default MoveHistoryModal;
