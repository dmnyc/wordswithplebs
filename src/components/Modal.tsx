import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { TbArrowsMaximize, TbArrowsMinimize } from "react-icons/tb";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import { presenceClass, usePresence } from "../hooks/usePresence";
import "./Modal.css";

interface ModalProps {
  open: boolean;
  title?: string;
  titleClassName?: string;
  className?: string;
  ariaLabel?: string;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  /**
   * Lets the dialog widen on desktop, like the notifications panel, with a
   * button beside the close button. The choice is remembered under this key.
   */
  expandKey?: string;
}

const wideStorageKey = (key: string) => `wwz_modal_wide_${key}`;

function readWide(key?: string): boolean {
  if (!key) return false;
  try {
    return localStorage.getItem(wideStorageKey(key)) === "1";
  } catch {
    return false;
  }
}

export function Modal({
  open,
  title,
  titleClassName,
  className,
  ariaLabel,
  onClose,
  children,
  footer,
  expandKey,
}: ModalProps) {
  const titleId = useId();
  const [wide, setWide] = useState(() => readWide(expandKey));
  const toggleWide = () =>
    setWide((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(wideStorageKey(expandKey!), next ? "1" : "0");
      } catch {
        /* storage blocked */
      }
      return next;
    });
  const overlayRef = useRef<HTMLDivElement>(null);
  useBodyScrollLock(open);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // With a dialog open over this one (a profile over a thread), Escape
      // closes only the top one: the last overlay in the page.
      const overlays = document.querySelectorAll(".wwz-modal-overlay");
      if (overlayRef.current && overlays[overlays.length - 1] !== overlayRef.current) return;
      onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  // Stays mounted briefly after closing so it can animate out.
  const { mounted, state } = usePresence(open, 150);
  if (!mounted) return null;
  const motion = presenceClass(state);

  return (
    <div
      ref={overlayRef}
      className={`wwz-modal-overlay t-modal-backdrop ${motion}`}
      onClick={(event) => {
        if (open && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={`wwz-modal t-modal ${motion}${expandKey && wide ? " wwz-modal--wide" : ""}${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : ariaLabel || "Dialog"}
      >
        <div
          className={`wwz-modal-header ${title ? "" : "wwz-modal-header--solo"}`}
        >
          {title && (
            <h2
              className={`wwz-modal-title ${titleClassName || ""}`}
              id={titleId}
            >
              {title}
            </h2>
          )}
          {expandKey && (
            <button
              className="wwz-modal-close wwz-modal-expand"
              type="button"
              onClick={toggleWide}
              title={wide ? "Shrink" : "Expand"}
              aria-label={wide ? "Shrink" : "Expand"}
              aria-pressed={wide}
            >
              {wide ? <TbArrowsMinimize /> : <TbArrowsMaximize />}
            </button>
          )}
          <button
            className="wwz-modal-close"
            type="button"
            onClick={onClose}
            disabled={!open}
            aria-label="Close"
          >
            &times;
          </button>
        </div>
        {children && <div className="wwz-modal-body">{children}</div>}
        {footer && <div className="wwz-modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

export default Modal;
