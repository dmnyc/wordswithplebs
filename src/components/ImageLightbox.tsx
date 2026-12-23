import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import "./ImageLightbox.css";

interface ImageLightboxProps {
  url: string;
  /** The image's description, shown under it. */
  alt?: string;
  onClose: () => void;
}

/**
 * A note's image, full size over everything. Rendered at the document root
 * (the nav's backdrop-filter traps fixed children) and marked as an overlay
 * so the bell doesn't treat clicks in it as clicks outside.
 */
export default function ImageLightbox({ url, alt, onClose }: ImageLightboxProps) {
  useBodyScrollLock(true);

  useEffect(() => {
    // Capture on window runs before the document listeners of the bell and
    // any modal underneath, so Escape closes only the lightbox.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return createPortal(
    <div
      className="image-lightbox"
      data-wwz-overlay
      role="dialog"
      aria-modal="true"
      aria-label="Image"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <img src={url} alt={alt ?? ""} referrerPolicy="no-referrer" onClick={onClose} />
      {alt && <p className="image-lightbox-alt">{alt}</p>}
      <div className="image-lightbox-bar">
        <a href={url} target="_blank" rel="noopener noreferrer">
          Open original
        </a>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
    </div>,
    document.body,
  );
}
