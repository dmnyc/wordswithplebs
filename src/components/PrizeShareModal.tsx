import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { PRIZE_FAMILY_BY_ID, type PrizeFamilyId } from "../prizes/catalog";
import { getCurrentUser } from "../nostr/client";
import { MEDIA_SLOT, uploadSnapshot, withMediaLine } from "../nostr/moveCardPost";
import { publishPrizePost } from "../nostr/prizeShare";
import { fetchProfile } from "../nostr/profiles";
import { CanvasBlockedError, type ImageStatus } from "../utils/canvasReadback";
import { prizeCardAlt, prizeFullName, prizeShareText, renderPrizeCard } from "../utils/prizeCard";
import { PUBLIC_APP_ORIGIN } from "../utils/shareUrl";
import Modal from "./Modal";
import { NotePreview } from "./ShareControls";
import "./PrizeShareModal.css";

interface PrizeShareModalProps {
  open: boolean;
  family: PrizeFamilyId;
  level: number;
  onClose: () => void;
}

/**
 * Share one earned prize tile as a note: editable text, the prize card
 * image, and a preview of exactly what will be posted. The image uploads
 * only when the player posts.
 */
export function PrizeShareModal({ open, family, level, onClose }: PrizeShareModalProps) {
  const fam = PRIZE_FAMILY_BY_ID[family];
  const link = PUBLIC_APP_ORIGIN;
  const [text, setText] = useState(() => prizeShareText({ family, level }, link));
  const [author, setAuthor] = useState<{ name: string; picture: string | null }>({ name: "", picture: null });
  const [image, setImage] = useState<{ png: Blob; src: string; alt: string } | null>(null);
  const [imageStatus, setImageStatus] = useState<ImageStatus>("none");
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fresh text and state each time it opens for a tile.
  useEffect(() => {
    if (!open) return;
    setText(prizeShareText({ family, level }, link));
    setPosted(false);
    setError(null);
  }, [open, family, level, link]);

  const pubkey = getCurrentUser()?.pubkey;
  useEffect(() => {
    if (!open || !pubkey) return;
    let canceled = false;
    fetchProfile(pubkey)
      .then((p) => {
        if (!canceled) setAuthor({ name: p?.displayName || p?.name || "", picture: p?.picture || null });
      })
      .catch(() => {});
    return () => {
      canceled = true;
    };
  }, [open, pubkey]);

  useEffect(() => {
    if (!open) return;
    let canceled = false;
    let src: string | null = null;
    const card = { family, level, playerName: author.name || "A player" };
    setImage(null);
    setImageStatus("drawing");
    renderPrizeCard(card)
      .then((png) => {
        if (canceled) return;
        src = URL.createObjectURL(png);
        setImage({ png, src, alt: prizeCardAlt(card) });
        setImageStatus("ready");
      })
      .catch((err) => {
        console.warn("Prize card not drawn:", err);
        if (!canceled) setImageStatus(err instanceof CanvasBlockedError ? "blocked" : "failed");
      });
    return () => {
      canceled = true;
      if (src) URL.revokeObjectURL(src);
    };
  }, [open, family, level, author.name]);

  const withImage = imageStatus === "ready" && Boolean(image);
  const empty = text.trim().length === 0;

  const handlePost = async () => {
    if (posting || empty) return;
    setPosting(true);
    setError(null);
    let media = null;
    if (withImage && image) {
      try {
        media = await uploadSnapshot(image.png, { description: "Words With Zaps: prize tile", alt: image.alt });
      } catch (err) {
        const reason = err instanceof Error ? err.message : "unknown error";
        setError(`The image didn't upload (${reason}). Nothing was posted.`);
        setPosting(false);
        return;
      }
    }
    try {
      await publishPrizePost(media ? withMediaLine(text, media.url, link) : text, media);
      setPosted(true);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "unknown error";
      setError(`The post didn't go out (${reason}).`);
    } finally {
      setPosting(false);
    }
  };

  const footer = posted ? (
    <button type="button" className="prize-share-post" onClick={onClose}>
      Done
    </button>
  ) : (
    <button
      type="button"
      className="prize-share-post"
      onClick={handlePost}
      disabled={posting || empty || imageStatus === "drawing"}
    >
      {posting ? "Posting…" : "Post"}
    </button>
  );

  return createPortal(
    <Modal
      open={open}
      title={`Share ${prizeFullName(fam, Math.min(level, fam.levels.length))}`}
      onClose={posting ? () => {} : onClose}
      className="prize-share-modal"
      footer={footer}
    >
      {posted ? (
        <p className="prize-share-done" role="status">
          Posted. Your followers will see it in their feeds.
        </p>
      ) : (
        <>
          <label className="prize-share-label" htmlFor="prize-share-text">
            Post text
          </label>
          <textarea
            id="prize-share-text"
            className="prize-share-input"
            rows={6}
            maxLength={600}
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={posting}
          />
          <div className="prize-share-preview">
            <div className="prize-share-preview-title">Post preview</div>
            <NotePreview
              text={withImage ? withMediaLine(text, MEDIA_SLOT, link) : text}
              authorName={author.name || "You"}
              authorPicture={author.picture}
              image={withImage ? image : null}
            />
            {imageStatus === "drawing" && <p className="prize-share-note">Drawing the image…</p>}
            {imageStatus === "failed" && (
              <p className="prize-share-note">The image couldn&apos;t be drawn, so this post is text only.</p>
            )}
            {imageStatus === "blocked" && (
              <p className="prize-share-note">
                Your browser&apos;s fingerprinting protection blocks the image, so this post is text only.
              </p>
            )}
          </div>
          {error && (
            <p className="prize-share-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </Modal>,
    document.body,
  );
}

export default PrizeShareModal;
