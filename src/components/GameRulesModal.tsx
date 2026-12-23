import { useCallback, useEffect, useRef, useState } from "react";
import Modal from "./Modal";
import SlidingTabs from "./motion/SlidingTabs";
import { RULES_SECTIONS } from "./rules/rulesSections";
import "./GameRulesModal.css";

interface GameRulesModalProps {
  open: boolean;
  onClose: () => void;
  /** Section to open on (a RULES_SECTIONS id); defaults to the first. */
  initialSection?: string;
}

const SWIPE_MIN_PX = 50;

/**
 * How to Play: one section per page, reachable by tab, Back/Next, the arrow
 * keys, or a sideways swipe on touch screens.
 */
export function GameRulesModal({ open, onClose, initialSection }: GameRulesModalProps) {
  const startIndex = Math.max(
    0,
    RULES_SECTIONS.findIndex((s) => s.id === initialSection),
  );
  const [index, setIndex] = useState(startIndex);
  const [direction, setDirection] = useState<"next" | "prev">("next");
  const panelRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  // Every time it opens, start from the requested section.
  useEffect(() => {
    if (open) {
      setIndex(startIndex);
      setDirection("next");
    }
  }, [open, startIndex]);

  const last = RULES_SECTIONS.length - 1;
  const section = RULES_SECTIONS[index];

  const goTo = useCallback(
    (next: number) => {
      const clamped = Math.min(last, Math.max(0, next));
      setIndex((current) => {
        if (clamped !== current) setDirection(clamped > current ? "next" : "prev");
        return clamped;
      });
    },
    [last],
  );

  // New page starts at its top, and its tab scrolls into view on narrow screens.
  useEffect(() => {
    panelRef.current?.scrollTo?.({ top: 0 });
    const tab = tabsRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    tab?.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [index]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.key === "ArrowRight") goTo(index + 1);
      else if (event.key === "ArrowLeft") goTo(index - 1);
      else return;
      event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, index, goTo]);

  const footer = (
    <div className="rules-pager">
      <button
        type="button"
        className="rules-pager-btn"
        onClick={() => goTo(index - 1)}
        disabled={index === 0}
      >
        ‹ Back
      </button>
      <div className="rules-pager-dots" aria-label={`Page ${index + 1} of ${RULES_SECTIONS.length}`}>
        {RULES_SECTIONS.map((s, i) => (
          <button
            key={s.id}
            type="button"
            className={`rules-pager-dot${i === index ? " active" : ""}`}
            aria-label={`Go to ${s.label}`}
            aria-current={i === index ? "step" : undefined}
            onClick={() => goTo(i)}
          />
        ))}
      </div>
      {index < last ? (
        <button
          type="button"
          className="rules-pager-btn rules-pager-btn--primary"
          onClick={() => goTo(index + 1)}
        >
          Next ›
        </button>
      ) : (
        <button type="button" className="rules-pager-btn rules-pager-btn--primary" onClick={onClose}>
          Done
        </button>
      )}
    </div>
  );

  return (
    <Modal open={open} title="How to Play" className="rules-modal" onClose={onClose} expandKey="rules" footer={footer}>
      <div ref={tabsRef} className="rules-tabs-scroll">
        <SlidingTabs
          className="rules-tabs"
          tabClassName="rules-tab"
          active={section.id}
          onChange={(id) => goTo(RULES_SECTIONS.findIndex((s) => s.id === id))}
          tabs={RULES_SECTIONS.map((s) => ({ id: s.id, label: s.label }))}
        />
      </div>
      <div
        ref={panelRef}
        className="rules-panel"
        role="tabpanel"
        aria-label={section.title}
        onTouchStart={(e) => {
          const t = e.touches[0];
          touchStart.current = t ? { x: t.clientX, y: t.clientY } : null;
        }}
        onTouchEnd={(e) => {
          const start = touchStart.current;
          const t = e.changedTouches[0];
          touchStart.current = null;
          if (!start || !t) return;
          const dx = t.clientX - start.x;
          const dy = t.clientY - start.y;
          if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return;
          goTo(index + (dx < 0 ? 1 : -1));
        }}
      >
        <div key={section.id} className={`rules-page rules-page--${direction}`}>
          <header className="rules-page-header">
            {index === 0 ? (
              // The Basics tab already names the page, so the game's name heads it.
              <h3 className="rules-page-title rules-brand">
                <img src="/assets/wwz_logo_abbr_horiz.svg" alt="" className="rules-brand-logo" />
                Words With Zaps
              </h3>
            ) : (
              <h3 className="rules-page-title">{section.title}</h3>
            )}
            <p className="rules-page-summary">{section.summary}</p>
          </header>
          <div className="rules-page-body">{section.body()}</div>
        </div>
      </div>
    </Modal>
  );
}

export default GameRulesModal;
