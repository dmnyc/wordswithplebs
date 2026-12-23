import { useState, useSyncExternalStore } from "react";
import { mediaKind } from "../utils/noteContent";
import ImageLightbox from "./ImageLightbox";
import { gameIdOfLink, shortLinkLabel } from "../utils/shareUrl";
import { getCurrentUser } from "../nostr/client";
import { getUserGamesSnapshot, subscribeUserGames } from "../stores/userGamesStore";
import { getGameScorePreview, type GameScorePreview } from "../utils/userGames";
import "./NoteLink.css";

interface NoteLinkProps {
  url: string;
  /** Show images and videos inline. Off for likely spam. */
  showMedia?: boolean;
  /** The image's description, from the note's imeta tag. */
  alt?: string;
  /** Plain text instead of a link (likely spam). */
  linkify?: boolean;
  /** Blur media until tapped: the author isn't someone you follow. */
  blur?: boolean;
  /** Open a game link in the app instead of a new tab. */
  onOpenGame?: (gameId: string) => void;
  /** The game on screen: a link to it says so instead of offering to open it. */
  currentGameId?: string;
  /** Live score for the game currently on screen (preferred over cached summaries). */
  currentGameScore?: GameScorePreview | null;
  /** Optional display name lookup for an opponent pubkey (returns undefined if unknown). */
  resolveName?: (pubkey: string) => string | undefined;
}

// Media you've chosen to show stays shown for the rest of the visit, even as
// the bell closes and reopens.
const revealed = new Set<string>();

interface GameLinkCardProps {
  url: string;
  gameId: string;
  here: boolean;
  onOpenGame?: (gameId: string) => void;
  currentGameScore?: GameScorePreview | null;
  resolveName?: (pubkey: string) => string | undefined;
}

function GameLinkCard({
  url,
  gameId,
  here,
  onOpenGame,
  currentGameScore,
  resolveName,
}: GameLinkCardProps) {
  const { games } = useSyncExternalStore(
    subscribeUserGames,
    getUserGamesSnapshot,
    getUserGamesSnapshot,
  );
  const myPubkey = getCurrentUser()?.pubkey;
  const score =
    (here && currentGameScore) ||
    (() => {
      const summary = games.find((g) => g.gameId === gameId);
      return summary ? getGameScorePreview(summary, myPubkey) : null;
    })();
  const opponentName =
    score?.opponentName ||
    (score?.opponentPubkey ? resolveName?.(score.opponentPubkey) : undefined);

  const statusLabel = score
    ? score.isEnded
      ? "Final"
      : score.isMyTurn
        ? "Your turn"
        : "Waiting"
    : null;

  const body = (
    <>
      <span className="note-game-tile" aria-hidden="true">
        Z
      </span>
      <span className="note-game-text">
        <span className="note-game-title">
          {score && opponentName ? (
            <>
              <span className="note-game-vs">You vs</span>{" "}
              <span className="note-game-opponent">{opponentName}</span>
            </>
          ) : here ? (
            "This game"
          ) : (
            "Words With Zaps game"
          )}
        </span>
        {score ? (
          <span className="note-game-meta">
            <span className="note-game-score">
              {!opponentName && <span className="note-game-vs">You </span>}
              <span className="note-game-score-num mine">{score.myScore}</span>
              <span className="note-game-score-dash">–</span>
              <span className="note-game-score-num">{score.opponentScore}</span>
            </span>
            {statusLabel && (
              <span
                className={`note-game-pill ${
                  score.isEnded ? "ended" : score.isMyTurn ? "turn" : "waiting"
                }`}
              >
                {statusLabel}
              </span>
            )}
          </span>
        ) : (
          <span className="note-game-id">#{gameId.slice(0, 8)}</span>
        )}
      </span>
      {!here && (
        <svg
          className="note-game-chevron"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="9 18 15 12 9 6" />
        </svg>
      )}
    </>
  );
  if (here) {
    return (
      <span className="note-game-link here" title="You're looking at this game">
        {body}
      </span>
    );
  }
  return (
    <a
      className="note-game-link"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={url}
      onClick={(event) => {
        if (!onOpenGame) return;
        event.preventDefault();
        onOpenGame(gameId);
      }}
    >
      {body}
    </a>
  );
}

/**
 * A link in a note: an image or video shown inline when it points at one,
 * otherwise a short link. Images open in a lightbox. Media from people you
 * don't follow is blurred until you tap it. Media that fails to load falls
 * back to the link.
 */
export default function NoteLink({
  url,
  alt,
  showMedia = true,
  linkify = true,
  blur = false,
  onOpenGame,
  currentGameId,
  currentGameScore,
  resolveName,
}: NoteLinkProps) {
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(() => revealed.has(url));
  const [lightbox, setLightbox] = useState(false);
  const label = shortLinkLabel(url);
  if (!linkify) return <span>{url}</span>;

  const kind = showMedia && !failed ? mediaKind(url) : null;
  const hidden = blur && !shown;
  const reveal = () => {
    revealed.add(url);
    setShown(true);
  };

  if (kind === "image") {
    return (
      <>
        <button
          type="button"
          className={`note-media${hidden ? " blurred" : ""}`}
          aria-label={hidden ? "Show image from someone you don't follow" : alt ? `View image: ${alt}` : "View image"}
          onClick={hidden ? reveal : () => setLightbox(true)}
        >
          <img
            src={url}
            alt={alt ?? ""}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
          />
          {hidden && <span className="note-media-veil">Not followed · Tap to show</span>}
        </button>
        {lightbox && <ImageLightbox url={url} alt={alt} onClose={() => setLightbox(false)} />}
      </>
    );
  }
  if (kind === "video") {
    return (
      <span className={`note-media${hidden ? " blurred" : ""}`}>
        <video
          src={url}
          controls={!hidden}
          muted
          playsInline
          preload="metadata"
          onError={() => setFailed(true)}
        />
        {hidden && (
          <button type="button" className="note-media-veil" onClick={reveal}>
            Not followed · Tap to show
          </button>
        )}
      </span>
    );
  }
  // A link to a game reads as the game, not a wall of ids.
  const gameId = gameIdOfLink(url);
  if (gameId) {
    return (
      <GameLinkCard
        url={url}
        gameId={gameId}
        here={gameId === currentGameId}
        onOpenGame={onOpenGame}
        currentGameScore={currentGameScore}
        resolveName={resolveName}
      />
    );
  }

  return (
    <a href={url} target="_blank" rel="noopener noreferrer" title={url}>
      {label}
    </a>
  );
}
