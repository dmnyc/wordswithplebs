/**
 * The pictures in a reply being written: thumbnails, each with its alt text,
 * over a folded list of file names where one can be uploaded early for its link.
 */
import { useEffect, useId, useRef, useState } from "react";
import { TbCheck, TbChevronDown, TbCopy, TbTrash, TbUpload, TbX } from "react-icons/tb";
import {
  ALT_MAX,
  removeStagedImages,
  updateStagedImage,
  type StagedImage,
} from "../composer/stagedImages";
import { uploadStagedImage } from "../nostr/postImages";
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

/**
 * One attachment in the list: its file name and a button that uploads it now,
 * then its link and a button that copies it.
 */
function AttachmentRow({
  draftKey,
  image,
  disabled,
  onError,
}: {
  draftKey: string;
  image: StagedImage;
  disabled: boolean;
  onError: (message: string | null) => void;
}) {
  const [checked, setChecked] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const check = () => {
    setChecked(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setChecked(false), 1400);
  };

  const url = image.uploaded?.url;
  const uploading = Boolean(image.uploading);
  const act = async () => {
    if (url) {
      try {
        await navigator.clipboard.writeText(url);
        check();
      } catch {
        onError("Couldn't copy the link. Select it and copy it instead.");
      }
      return;
    }
    if (uploading || disabled) return;
    onError(null);
    try {
      await uploadStagedImage(draftKey, image.id);
      check();
    } catch (err) {
      onError(err instanceof Error ? err.message : "That image couldn't be uploaded.");
    }
  };

  const label = url ? "Copy link" : uploading ? "Uploading" : "Upload image now";
  return (
    <li className={`ci-row${uploading ? " uploading" : ""}`}>
      <span className={`ci-row-name${url ? " link" : ""}`} dir="auto" title={url ?? image.name}>
        {url ?? (uploading ? "Uploading…" : image.name)}
      </span>
      {/* One button throughout, so the keyboard stays on it when the upload lands. */}
      <button
        type="button"
        className={`ci-row-btn${checked ? " did" : ""}`}
        aria-disabled={!url && (uploading || disabled)}
        aria-busy={uploading}
        aria-label={`${label}: ${image.name}`}
        title={label}
        onClick={() => void act()}
      >
        {checked ? <TbCheck aria-hidden /> : url ? <TbCopy aria-hidden /> : <TbUpload aria-hidden />}
      </button>
    </li>
  );
}

export default function ComposerImages({
  draftKey,
  images,
  adding,
  disabled,
  onError,
}: {
  draftKey: string;
  images: StagedImage[];
  /** How many pictures are still being prepared. */
  adding: number;
  disabled: boolean;
  /** Says what went wrong with an upload or a copy; null clears it. */
  onError: (message: string | null) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const listId = useId();
  const open = disabled ? undefined : images.find((i) => i.id === editing);
  if (images.length === 0 && adding === 0) return null;
  return (
    <>
      <ul className="ci-strip" aria-label="Images in this post">
        {images.map((image, i) => (
          <li key={image.id} className={`ci-thumb${image.uploading ? " uploading" : ""}`}>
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
      {images.length > 0 && (
        <div className="ci-files">
          <button
            type="button"
            className="ci-files-toggle"
            aria-expanded={listOpen}
            aria-controls={listId}
            onClick={() => setListOpen((o) => !o)}
          >
            <TbChevronDown aria-hidden />
            {!listOpen && images.some((i) => i.uploading) ? (
              <span className="uploading">Uploading…</span>
            ) : (
              <span>
                {images.length} attachment{images.length === 1 ? "" : "s"}
              </span>
            )}
          </button>
          <ul id={listId} className="ci-list" aria-label="Attachments" hidden={!listOpen}>
            {images.map((image) => (
              <AttachmentRow
                key={image.id}
                draftKey={draftKey}
                image={image}
                disabled={disabled}
                onError={onError}
              />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
