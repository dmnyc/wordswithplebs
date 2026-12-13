import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { useNotifications } from "../hooks/useNotifications";
import type { OpenGameHandler } from "../types/game";
import { BellIcon, BellFilledIcon } from "./icons/NotificationIcons";
import NotificationPanel from "./NotificationPanel";
import { presenceClass, usePresence } from "../hooks/usePresence";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import "./NotificationBell.css";
import NotificationBadge from "./motion/NotificationBadge";

// On phones the panel opens as a full-screen sheet instead of a dropdown.
const SHEET_QUERY = "(max-width: 480px)";

function useIsSheet(): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && window.matchMedia(SHEET_QUERY).matches,
  );
  useEffect(() => {
    const query = window.matchMedia(SHEET_QUERY);
    const update = () => setMatches(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return matches;
}

// Desktop can open the panel as a large overlay; the choice is remembered.
const EXPANDED_KEY = "wwz_bell_expanded";

function readExpanded(): boolean {
  try {
    return localStorage.getItem(EXPANDED_KEY) === "1";
  } catch {
    return false;
  }
}

interface NotificationBellProps {
  onOpenGame?: OpenGameHandler;
}

export default function NotificationBell({ onOpenGame }: NotificationBellProps = {}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { totalUnread } = useNotifications();
  const panel = usePresence(open, 150);
  const isSheet = useIsSheet();
  const [expanded, setExpanded] = useState(readExpanded);
  // Phones always get the sheet; the overlay is the desktop's full size.
  const isOverlay = expanded && !isSheet;
  useBodyScrollLock(open && (isSheet || isOverlay));
  const toggleExpanded = () =>
    setExpanded((prev) => {
      try {
        localStorage.setItem(EXPANDED_KEY, prev ? "0" : "1");
      } catch {
        // Ignore storage errors
      }
      return !prev;
    });

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      // The sheet closes from its Close bar, the overlay from its backdrop.
      if (isSheet || isOverlay) return;
      // A lightbox or profile opened from the panel sits at the document
      // root; clicks in it aren't outside the bell.
      if ((event.target as Element | null)?.closest?.("[data-wwz-overlay]")) return;
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isSheet, isOverlay]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      // Escape closes an open profile first, not the bell under it.
      if (event.key === "Escape" && !document.querySelector("[data-wwz-overlay]")) {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  const motion = presenceClass(panel.state);
  const panelElement = panel.mounted ? (
    <NotificationPanel
      className={`${isOverlay ? "t-modal" : "t-dropdown"} ${motion}`}
      variant={isSheet ? "sheet" : isOverlay ? "expanded" : "dropdown"}
      onClose={() => setOpen(false)}
      onOpenGame={onOpenGame}
      onToggleExpanded={isSheet ? undefined : toggleExpanded}
    />
  ) : null;

  return (
    <div className="notification-bell-wrap" ref={ref}>
      <button
        className="notification-bell-btn"
        onClick={() => setOpen((prev) => !prev)}
        title="Notifications"
        aria-label={totalUnread > 0 ? `Notifications, ${totalUnread} unread` : "Notifications"}
      >
        {totalUnread > 0 ? (
          <BellFilledIcon className="notification-bell-icon active" />
        ) : (
          <BellIcon className="notification-bell-icon" />
        )}
        <NotificationBadge
          count={totalUnread}
          className="notification-badge-anchor"
        />
      </button>
      {/* The nav's backdrop-filter traps position: fixed children, so the
          sheet renders at the document root. */}
      {isSheet && panelElement
        ? createPortal(panelElement, document.body)
        : isOverlay && panelElement
          ? createPortal(
              <>
                <div
                  className={`notification-backdrop t-modal-backdrop ${motion}`}
                  onClick={() => setOpen(false)}
                />
                {panelElement}
              </>,
              document.body,
            )
          : panelElement}
    </div>
  );
}
