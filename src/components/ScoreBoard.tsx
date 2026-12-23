import { useEffect, useState } from "react";
import { TbDoorExit } from "react-icons/tb";
import { fetchProfile } from "../nostr/profiles";
import { isComputerPlayerId } from "../practice/practiceStore";
import type { NostrProfile } from "../types/nostr";
import PlayerProfileModal from "./PlayerProfileModal";
import UserAvatar from "./UserAvatar";
import "./ScoreBoard.css";
import PopNumber from "./motion/PopNumber";

interface Player {
  pubkey: string;
  score: number;
  isActive: boolean;
}

interface ScoreBoardProps {
  player1: Player;
  player2: Player;
  tilesRemaining: number;
  currentUserPubkey: string;
  walletConnected: boolean;
  /** Label shown for the local computer opponent in Practice mode. */
  practiceOpponentLabel?: string;
  practiceOpponentPicture?: string | null;
  onShare?: () => void;
  onForfeit?: () => void;
  onShowRules?: () => void;
  onShowHistory?: () => void;
  moveCount?: number;
  onShowRelays?: () => void;
  onShowThread?: () => void;
  threadPostCount?: number;
  /** Posts you haven't seen; the badge. */
  threadUnreadCount?: number;
  onRefresh?: () => void;
  forfeitDisabled?: boolean;
  onBackToLobby?: () => void;
  /** Number of other active games waiting on your turn. */
  otherWaitingGamesCount?: number;
  onZapUser?: (pubkey: string, amount: number, message: string) => void;
  onOpenWalletSettings?: () => void;
}

function truncatePubkey(pubkey: string): string {
  if (pubkey.length <= 10) return pubkey;
  return `${pubkey.slice(0, 6)}…${pubkey.slice(-4)}`;
}

export function ScoreBoard({
  player1,
  player2,
  tilesRemaining,
  currentUserPubkey,
  walletConnected,
  practiceOpponentLabel,
  practiceOpponentPicture,
  onShare,
  onForfeit,
  onShowRules,
  onShowHistory,
  moveCount = 0,
  onShowRelays,
  onShowThread,
  threadPostCount = 0,
  threadUnreadCount = 0,
  onRefresh,
  forfeitDisabled = false,
  onBackToLobby,
  otherWaitingGamesCount = 0,
  onZapUser,
  onOpenWalletSettings,
}: ScoreBoardProps) {
  const [profiles, setProfiles] = useState<Record<string, NostrProfile | null>>(
    {},
  );
  const [profileModalPubkey, setProfileModalPubkey] = useState<string | null>(
    null,
  );

  useEffect(() => {
    const pubkeys = [player1.pubkey, player2.pubkey].filter(
      (pk) => !isComputerPlayerId(pk),
    );
    let canceled = false;
    pubkeys.forEach(async (pubkey) => {
      try {
        const profile = await fetchProfile(pubkey);
        if (!canceled) {
          setProfiles((prev) => ({ ...prev, [pubkey]: profile }));
        }
      } catch {
        if (!canceled) {
          setProfiles((prev) => ({ ...prev, [pubkey]: null }));
        }
      }
    });
    return () => {
      canceled = true;
    };
  }, [player1.pubkey, player2.pubkey]);

  // The opponent's picture beside their name, where the scoreboard has room
  // (hidden by a container query when it is narrow). Same target as the name.
  const opponentAvatar = (pubkey: string) => {
    if (pubkey === currentUserPubkey) return null;
    if (isComputerPlayerId(pubkey)) {
      return (
        <span className="player-avatar-static" aria-hidden="true">
          <UserAvatar src={practiceOpponentPicture} className="player-avatar" />
        </span>
      );
    }
    return (
      <button
        className="player-avatar-btn"
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => setProfileModalPubkey(pubkey)}
      >
        <UserAvatar src={profiles[pubkey]?.picture} className="player-avatar" />
      </button>
    );
  };

  const getDisplayName = (pubkey: string) => {
    if (pubkey === currentUserPubkey) return "You";
    if (isComputerPlayerId(pubkey)) return practiceOpponentLabel || "Computer";
    const profile = profiles[pubkey];
    return profile?.displayName || profile?.name || truncatePubkey(pubkey);
  };

  const renderPlayerName = (pubkey: string) => {
    const name = getDisplayName(pubkey);
    if (isComputerPlayerId(pubkey)) {
      return (
        <span className="player-name static" title={name}>
          {name}
        </span>
      );
    }
    return (
      <button
        className="player-name"
        type="button"
        onClick={() => setProfileModalPubkey(pubkey)}
      >
        {name}
      </button>
    );
  };

  const backLabel =
    otherWaitingGamesCount > 0
      ? `All games (${otherWaitingGamesCount} waiting on your turn)`
      : "All games";
  const backBadgeText =
    otherWaitingGamesCount > 99 ? "99+" : String(otherWaitingGamesCount);

  return (
    <div className="scoreboard">
      {/* Row 1: Scores */}
      <div className="scoreboard-scores">
        {onBackToLobby && (
          <button
            className="back-btn"
            onClick={onBackToLobby}
            title={backLabel}
            aria-label={backLabel}
            type="button"
          >
            <svg
              className="action-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="19" y1="12" x2="5" y2="12" />
              <polyline points="12 19 5 12 12 5" />
            </svg>
            {otherWaitingGamesCount > 0 && (
              <span className="back-turn-badge" aria-hidden="true">
                {backBadgeText}
              </span>
            )}
          </button>
        )}
        <div className={`player-score ${player1.isActive ? "active" : ""}`}>
          {opponentAvatar(player1.pubkey)}
          {renderPlayerName(player1.pubkey)}
          <PopNumber className="player-points" value={player1.score} />
        </div>

        {/* Tiles in center - visible on both desktop and mobile */}
        <div className="tiles-remaining tiles-center" title="Tiles in bag">
          <svg
            className="tiles-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <rect x="3" y="3" width="7" height="7" rx="1" />
            <rect x="14" y="3" width="7" height="7" rx="1" />
            <rect x="3" y="14" width="7" height="7" rx="1" />
            <rect x="14" y="14" width="7" height="7" rx="1" />
          </svg>
          <span className="tiles-count">{tilesRemaining}</span>
        </div>

        <div className={`player-score ${player2.isActive ? "active" : ""}`}>
          {opponentAvatar(player2.pubkey)}
          {renderPlayerName(player2.pubkey)}
          <PopNumber className="player-points" value={player2.score} />
        </div>

        {/* Actions - desktop only */}
        <div className="scoreboard-actions actions-desktop">
          {onShowThread && (
            <button
              className="thread-btn"
              onClick={onShowThread}
              title="Game thread"
              aria-label={
                threadUnreadCount > 0
                  ? `Game thread, ${threadUnreadCount} new`
                  : threadPostCount > 0
                    ? `Game thread, ${threadPostCount} post${threadPostCount === 1 ? "" : "s"}`
                    : "Game thread"
              }
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.9-.9L3 21l1.9-5.1A8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4z" />
              </svg>
              {threadUnreadCount > 0 && (
                <span className="thread-count-badge">
                  {threadUnreadCount > 99 ? "99+" : threadUnreadCount}
                </span>
              )}
            </button>
          )}
          {onShowHistory && (
            <button
              className="history-btn"
              onClick={onShowHistory}
              title={
                moveCount > 0
                  ? `Move history (${moveCount} turn${moveCount === 1 ? "" : "s"})`
                  : "Move history"
              }
              aria-label={
                moveCount > 0
                  ? `Move history, ${moveCount} turn${moveCount === 1 ? "" : "s"}`
                  : "Move history"
              }
              type="button"
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                <path d="M3 3v5h5" />
                <path d="M12 7v5l3 2" />
              </svg>
            </button>
          )}
          {onShowRules && (
            <button
              className="rules-btn"
              onClick={onShowRules}
              title="Game rules"
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                <line x1="9" y1="7" x2="16" y2="7" />
                <line x1="9" y1="11" x2="16" y2="11" />
                <line x1="9" y1="15" x2="13" y2="15" />
              </svg>
            </button>
          )}
          {onForfeit && (
            <button
              className="forfeit-btn"
              onClick={onForfeit}
              disabled={forfeitDisabled}
              title="Forfeit game"
            >
              <TbDoorExit className="forfeit-icon" aria-hidden="true" />
            </button>
          )}
          {onShowRelays && (
            <button
              className="relay-btn"
              onClick={onShowRelays}
              title="Show relays"
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M1.42 9a16 16 0 0 1 21.16 0" />
                <path d="M5.5 13a10 10 0 0 1 13 0" />
                <path d="M9.58 17a5 5 0 0 1 4.84 0" />
                <circle
                  cx="12"
                  cy="21"
                  r="1"
                  fill="currentColor"
                  stroke="none"
                />
              </svg>
            </button>
          )}
          {onRefresh && (
            <button
              className="refresh-btn"
              onClick={onRefresh}
              title="Refresh game"
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 2v6h-6" />
                <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
                <path d="M3 22v-6h6" />
                <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
              </svg>
            </button>
          )}
          {onShare && (
            <button
              className="share-btn"
              onClick={onShare}
              title="Copy game link"
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                <polyline points="16 6 12 2 8 6" />
                <line x1="12" y1="2" x2="12" y2="15" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Back + Actions (mobile only) */}
      <div className="scoreboard-status-row">
        {onBackToLobby && (
          <button
            className="back-btn"
            onClick={onBackToLobby}
            title={backLabel}
            aria-label={backLabel}
            type="button"
          >
            <svg
              className="action-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="15 18 9 12 15 6" />
            </svg>
            {otherWaitingGamesCount > 0 && (
              <span className="back-turn-badge" aria-hidden="true">
                {backBadgeText}
              </span>
            )}
          </button>
        )}
        <div className="scoreboard-actions actions-mobile">
          {onShowThread && (
            <button
              className="thread-btn"
              onClick={onShowThread}
              title="Game thread"
              aria-label={
                threadUnreadCount > 0
                  ? `Game thread, ${threadUnreadCount} new`
                  : threadPostCount > 0
                    ? `Game thread, ${threadPostCount} post${threadPostCount === 1 ? "" : "s"}`
                    : "Game thread"
              }
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.9-.9L3 21l1.9-5.1A8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4z" />
              </svg>
              {threadUnreadCount > 0 && (
                <span className="thread-count-badge">
                  {threadUnreadCount > 99 ? "99+" : threadUnreadCount}
                </span>
              )}
            </button>
          )}
          {onShowHistory && (
            <button
              className="history-btn"
              onClick={onShowHistory}
              title={
                moveCount > 0
                  ? `Move history (${moveCount} turn${moveCount === 1 ? "" : "s"})`
                  : "Move history"
              }
              aria-label={
                moveCount > 0
                  ? `Move history, ${moveCount} turn${moveCount === 1 ? "" : "s"}`
                  : "Move history"
              }
              type="button"
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                <path d="M3 3v5h5" />
                <path d="M12 7v5l3 2" />
              </svg>
            </button>
          )}
          {onShowRules && (
            <button
              className="rules-btn"
              onClick={onShowRules}
              title="Game rules"
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                <line x1="9" y1="7" x2="16" y2="7" />
                <line x1="9" y1="11" x2="16" y2="11" />
                <line x1="9" y1="15" x2="13" y2="15" />
              </svg>
            </button>
          )}
          {onForfeit && (
            <button
              className="forfeit-btn"
              onClick={onForfeit}
              disabled={forfeitDisabled}
              title="Forfeit game"
            >
              <TbDoorExit className="forfeit-icon" aria-hidden="true" />
            </button>
          )}
          {onShowRelays && (
            <button
              className="relay-btn"
              onClick={onShowRelays}
              title="Show relays"
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M1.42 9a16 16 0 0 1 21.16 0" />
                <path d="M5.5 13a10 10 0 0 1 13 0" />
                <path d="M9.58 17a5 5 0 0 1 4.84 0" />
                <circle
                  cx="12"
                  cy="21"
                  r="1"
                  fill="currentColor"
                  stroke="none"
                />
              </svg>
            </button>
          )}
          {onRefresh && (
            <button
              className="refresh-btn"
              onClick={onRefresh}
              title="Refresh game"
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 2v6h-6" />
                <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
                <path d="M3 22v-6h6" />
                <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
              </svg>
            </button>
          )}
          {onShare && (
            <button
              className="share-btn"
              onClick={onShare}
              title="Copy game link"
            >
              <svg
                className="action-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                <polyline points="16 6 12 2 8 6" />
                <line x1="12" y1="2" x2="12" y2="15" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {profileModalPubkey && (
        <PlayerProfileModal
          open={!!profileModalPubkey}
          pubkey={profileModalPubkey}
          profile={profiles[profileModalPubkey] ?? null}
          walletConnected={walletConnected}
          onZap={(pubkey, amount, message) => {
            onZapUser?.(pubkey, amount, message);
          }}
          onClose={() => setProfileModalPubkey(null)}
          onOpenWalletSettings={onOpenWalletSettings}
        />
      )}
    </div>
  );
}

export default ScoreBoard;
