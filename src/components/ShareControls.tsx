import { nip19 } from "nostr-tools";
import { getShareToNostrDefault } from "../settings/appSettings";
import { MEDIA_SLOT } from "../nostr/moveCardPost";
import type { ShareMode } from "../nostr/share";
import { displayUrl } from "../utils/displayUrl";
import "./ShareControls.css";

/**
 * Turn-time sharing is either a post in the game's thread (the first share
 * starts the thread, later ones reply to it) or nothing at all.
 */
export const TURN_SHARE_OPTIONS: { value: ShareMode; label: string }[] = [
  { value: "public-thread", label: "Post to game thread" },
  { value: "none", label: "Don't share" },
];

/** Saved defaults from older versions may name modes that are no longer offered. */
export function savedTurnShareMode(): ShareMode {
  return getShareToNostrDefault() ? "public-thread" : "none";
}

export function ShareToggle({
  value,
  onChange,
  disabled,
}: {
  value: ShareMode;
  onChange: (mode: ShareMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="share-toggle" role="radiogroup" aria-label="Share">
      {TURN_SHARE_OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          className={`share-toggle-option${value === option.value ? " active" : ""}`}
          onClick={() => onChange(option.value)}
          disabled={disabled}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const URL_PATTERN = /(https?:\/\/\S+)/;

/** Post preview text with any link shown as a compact card instead of a long URL. */
export function SharePreviewBody({
  text,
  contentClassName,
}: {
  text: string;
  contentClassName: string;
}) {
  const parts = text.split(URL_PATTERN);
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) {
          const trimmed = part.replace(/\n+$/, "");
          return trimmed ? (
            <pre key={i} className={`${contentClassName} share-preview-text`}>
              {trimmed}
            </pre>
          ) : null;
        }
        let host = part;
        try {
          host = new URL(part).host.replace(/^www\./, "");
        } catch {
          // Keep the raw text if it isn't a parseable URL.
        }
        return (
          <div key={i} className="share-link-card" title={part}>
            <img src="/assets/wwz_social_image.png" alt="" className="share-link-card-image" />
            <div className="share-link-card-text">
              <div className="share-link-card-title">Words With Zaps</div>
              <div className="share-link-card-url">{host} · game link</div>
            </div>
          </div>
        );
      })}
    </>
  );
}


const NOTE_PART = /(https?:\/\/\S+|wwz-media-slot:\/\/\S+|nostr:npub1[02-9ac-hj-np-z]+|#[A-Za-z0-9_]+)/;

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function mentionName(npub: string, names: Record<string, string>): string {
  try {
    const decoded = nip19.decode(npub);
    if (decoded.type === "npub" && names[decoded.data]) return names[decoded.data];
  } catch {
    // Fall through to the short key.
  }
  return `${npub.slice(0, 10)}…${npub.slice(-4)}`;
}

/**
 * A note shown the way a Nostr client will show it, before the player signs
 * it: their name and picture, the exact text with mentions as names, the
 * attached image where its link sits, the game link as a card when
 * `gameLink` is given, and other links shortened the way clients show them.
 */
export function NotePreview({
  text,
  authorName,
  authorPicture,
  mentionNames = {},
  image,
  gameLink,
  meta = "now · via Words With Zaps",
}: {
  text: string;
  authorName: string;
  authorPicture?: string | null;
  /** Display names by hex pubkey, for `nostr:npub` mentions. */
  mentionNames?: Record<string, string>;
  /** Shown where MEDIA_SLOT is in the text. */
  image?: { src: string; alt: string } | null;
  gameLink?: string;
  /** Subtitle line under the author name. */
  meta?: string;
}) {
  const parts = text.split(NOTE_PART);
  const isBlock = (part: string | undefined) =>
    Boolean(part && (part.startsWith(MEDIA_SLOT) || (gameLink && part === gameLink)));
  return (
    <div className="note-preview">
      <div className="note-preview-header">
        <img
          className="note-preview-avatar"
          src={authorPicture || "/assets/default-avatar.png"}
          alt=""
          onError={(event) => {
            event.currentTarget.src = "/assets/default-avatar.png";
          }}
        />
        <div className="note-preview-who">
          <div className="note-preview-name">{authorName}</div>
          <div className="note-preview-meta">{meta}</div>
        </div>
      </div>
      <div className="note-preview-body">
        {parts.map((part, i) => {
          if (i % 2 === 0) {
            // Blocks bring their own spacing; drop the blank lines around them.
            let textPart = part;
            if (isBlock(parts[i - 1])) textPart = textPart.replace(/^\n+/, "");
            if (isBlock(parts[i + 1])) textPart = textPart.replace(/\n+$/, "");
            return textPart ? <span key={i}>{textPart}</span> : null;
          }
          if (part.startsWith(MEDIA_SLOT)) {
            return image ? (
              <img key={i} className="note-preview-image" src={image.src} alt={image.alt} />
            ) : null;
          }
          if (gameLink && part === gameLink) {
            return (
              <div key={i} className="share-link-card note-preview-block" title={part}>
                <img src="/assets/wwz_social_image.png" alt="" className="share-link-card-image" />
                <div className="share-link-card-text">
                  <div className="share-link-card-title">Words With Zaps</div>
                  <div className="share-link-card-url">{hostOf(part)} · game link</div>
                </div>
              </div>
            );
          }
          if (part.startsWith("nostr:")) {
            return (
              <span key={i} className="note-preview-mention">
                @{mentionName(part.slice(6), mentionNames)}
              </span>
            );
          }
          if (part.startsWith("#")) {
            return (
              <span key={i} className="note-preview-tag">
                {part}
              </span>
            );
          }
          return (
            <span key={i} className="note-preview-link" title={part}>
              {displayUrl(part)}
            </span>
          );
        })}
      </div>
    </div>
  );
}
