/** The pictures in a reply being written: thumbnails, each with its alt text. */
import { useEffect, useRef, useState } from "react";
import { TbTrash, TbX } from "react-icons/tb";
import {
  ALT_MAX,
  removeStagedImages,
  updateStagedImage,
  type StagedImage,
} from "../composer/stagedImages";
import "./ComposerImages.css";

const RING_R = 8;
const RING_C = 2 * Math.PI * RING_R;

function AltEditor({
  image,
  onChange,
  onClose,
}: {
  image: StagedImage;
  onChange: (alt: string) => void;
  onClose: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const used = image.alt.length / ALT_MAX;
  return (
    <div className="ci-alt">
      <div className="ci-alt-head">
        <img src={image.preview} alt="" className="ci-alt-thumb" />
        <span className="ci-alt-hint">
          Describe this image for anyone who may not be able to see it.
        </span>
        {image.alt && (
          <button
            type="button"
            className="ci-alt-remove"
            aria-label="Remove the description"
            title="Remove the description"
            onClick={() => {
              onChange("");
              onClose();
            }}
          >
            <TbTrash aria-hidden />
          </button>
        )}
      </div>
      <textarea
        ref={field}
        className="ci-alt-text"
        value={image.alt}
        maxLength={ALT_MAX}
        rows={3}
        placeholder="What does the image show?"
        aria-label="Image description"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          // Close this, not the dialog around the composer.
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent.stopImmediatePropagation();
          onClose();
        }}
      />
      <div className={`ci-alt-foot${used >= 0.9 ? " near" : ""}`}>
        <svg viewBox="0 0 20 20" className="ci-alt-ring" aria-hidden="true">
          <circle cx="10" cy="10" r={RING_R} />
          <circle
            cx="10"
            cy="10"
            r={RING_R}
            className="fill"
            strokeDasharray={RING_C}
            strokeDashoffset={RING_C * (1 - used)}
            transform="rotate(-90 10 10)"
          />
        </svg>
        <span className="ci-alt-count">{ALT_MAX - image.alt.length}</span>
        <button type="button" className="ci-alt-save" onClick={onClose}>
          Save description
        </button>
      </div>
    </div>
  );
}

export default function ComposerImages({
  draftKey,
  images,
  adding,
  disabled,
}: {
  draftKey: string;
  images: StagedImage[];
  /** How many pictures are still being prepared. */
  adding: number;
  disabled: boolean;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const open = disabled ? undefined : images.find((i) => i.id === editing);
  if (images.length === 0 && adding === 0) return null;
  return (
    <>
      <ul className="ci-strip" aria-label="Images in this post">
        {images.map((image, i) => (
          <li key={image.id} className="ci-thumb">
            <img src={image.preview} alt={image.alt || `Image ${i + 1}`} />
            <button
              type="button"
              className={`ci-chip${image.alt.trim() ? " done" : ""}`}
              disabled={disabled}
              aria-expanded={open?.id === image.id}
              aria-label={
                image.alt.trim()
                  ? `Edit the description of image ${i + 1}`
                  : `Describe image ${i + 1}`
              }
              title={image.alt.trim() || "Add a description"}
              onClick={() => setEditing(open?.id === image.id ? null : image.id)}
            >
              {image.alt.trim() ? "✓ ALT" : "+ ALT"}
            </button>
            <button
              type="button"
              className="ci-remove"
              disabled={disabled}
              aria-label={`Remove image ${i + 1}`}
              title="Remove"
              onClick={() => removeStagedImages(draftKey, [image.id])}
            >
              <TbX aria-hidden />
            </button>
          </li>
        ))}
        {Array.from({ length: adding }, (_, i) => (
          <li key={`adding${i}`} className="ci-thumb t-skeleton" aria-label="Adding image" />
        ))}
      </ul>
      {open && (
        <AltEditor
          key={open.id}
          image={open}
          onChange={(alt) => updateStagedImage(draftKey, open.id, { alt })}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
