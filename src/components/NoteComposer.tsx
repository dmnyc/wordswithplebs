/**
 * Write a standalone kind 1 note, such as an announcement from the app, laid
 * out like Sidecar's basic composer. Only keys in the site's nostr.json get
 * the button for it (hooks/useIsAnnouncer.ts). The editor, mentions, emoji and images are the reply
 * composer's; this adds who is posting, a preview, the post options and a
 * receipt. Nothing is saved: closing it discards the note.
 */
import { useEffect, useState } from "react";
import { nip19 } from "nostr-tools";
import { TbCheck, TbDots } from "react-icons/tb";
import type { NostrProfile } from "../types/nostr";
import {
  getStagedImages,
  removeStagedImages,
  type StagedImage,
} from "../composer/stagedImages";
import { fetchProfile, getCachedProfile } from "../nostr/profiles";
import { linkBareRefs, publishNote, type PostedNote } from "../nostr/notePost";
import { getDefaultNostrClient } from "../settings/appSettings";
import { isBlockLink, splitNoteContent, trimAroundBlocks } from "../utils/noteContent";
import { nostrClientById, noteLinkIn } from "../utils/nostrClients";
import Modal from "./Modal";
import NoteLink from "./NoteLink";
import ThreadComposer from "./ThreadComposer";
import UserAvatar from "./UserAvatar";
import "./NoteComposer.css";

const DRAFT_KEY = "note";
const COUNTDOWN_KEY = "wwz_note_countdown";
const COUNTDOWNS = [0, 5, 10, 15, 25, 30];
const DEFAULT_COUNTDOWN = 15;

function readCountdown(): number {
  try {
    const raw = localStorage.getItem(COUNTDOWN_KEY);
    if (raw !== null && COUNTDOWNS.includes(Number(raw))) return Number(raw);
  } catch {
    // storage blocked
  }
  return DEFAULT_COUNTDOWN;
}

function shortNpub(pubkey: string): string {
  const npub = nip19.npubEncode(pubkey);
  return `${npub.slice(0, 14)}…${npub.slice(-6)}`;
}

const nameOf = (p: NostrProfile | null | undefined) => p?.displayName || p?.name;

/** A profile from the cache, then from relays. */
function useProfile(pubkey: string): NostrProfile | null {
  const [profile, setProfile] = useState(() => getCachedProfile(pubkey) ?? null);
  useEffect(() => {
    let live = true;
    fetchProfile(pubkey)
      .then((p) => {
        if (live && p) setProfile(p);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [pubkey]);
  return profile;
}

function MentionName({ pubkey }: { pubkey: string }) {
  const profile = useProfile(pubkey);
  return <span className="nc-mention">@{nameOf(profile) || shortNpub(pubkey)}</span>;
}

function NotePreview({ text, images }: { text: string; images: StagedImage[] }) {
  if (!text && images.length === 0) {
    return <p className="nc-empty">Nothing to preview yet.</p>;
  }
  return (
    <>
      {trimAroundBlocks(splitNoteContent(linkBareRefs(text)), isBlockLink).map((seg, i) =>
        seg.type === "link" ? (
          <NoteLink key={i} url={seg.url} />
        ) : seg.type === "mention" ? (
          <MentionName key={i} pubkey={seg.pubkey} />
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
      {images.map((image) => (
        <img key={image.id} className="nc-preview-image" src={image.preview} alt={image.alt} />
      ))}
    </>
  );
}

function Receipt({
  note,
  relays,
  onAnother,
}: {
  note: PostedNote;
  relays: string[];
  onAnother: () => void;
}) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const client = nostrClientById(getDefaultNostrClient());
  const href = noteLinkIn(client, { id: note.id, relays: relays.slice(0, 3), author: note.author });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        nip19.neventEncode({ id: note.id, relays: relays.slice(0, 3), author: note.author }),
      );
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  };
  return (
    <div className="nc-receipt">
      <span className="nc-receipt-mark" aria-hidden="true">
        <TbCheck />
      </span>
      <h3>Your note is live.</h3>
      <details>
        <summary>
          Published to {relays.length} relay{relays.length === 1 ? "" : "s"}
        </summary>
        <ul>
          {relays.map((url) => (
            <li key={url}>{url.replace(/^wss:\/\//i, "").replace(/\/$/, "")}</li>
          ))}
        </ul>
      </details>
      {href && (
        <a className="tc-btn primary nc-open" href={href} target="_blank" rel="noreferrer noopener">
          Open in {client.name}
        </a>
      )}
      <div className="nc-receipt-more">
        <button type="button" className="tc-btn secondary" onClick={() => void copy()}>
          {copied === "yes" ? "Copied" : copied === "failed" ? "Couldn't copy" : "Copy event ID"}
        </button>
        <button type="button" className="tc-btn secondary" onClick={onAnother}>
          Write another
        </button>
      </div>
    </div>
  );
}

export default function NoteComposer({
  pubkey,
  onClose,
  publish = publishNote,
}: {
  pubkey: string;
  onClose: () => void;
  /** Swapped out by the demo page, which posts nothing. */
  publish?: typeof publishNote;
}) {
  const me = useProfile(pubkey);
  const [countdown, setCountdown] = useState(readCountdown);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [status, setStatus] = useState({ dirty: false, busy: false });
  const [posted, setPosted] = useState<PostedNote | null>(null);
  const [relays, setRelays] = useState<string[]>([]);

  // No drafts here, so pictures don't outlive the window either.
  useEffect(
    () => () => removeStagedImages(DRAFT_KEY, getStagedImages(DRAFT_KEY).map((i) => i.id)),
    [],
  );

  const requestClose = () => {
    if (!posted) {
      if (status.busy) return;
      if (status.dirty && !window.confirm("Discard this note?")) return;
    }
    onClose();
  };

  const startOver = () => {
    setPosted(null);
    setRelays([]);
    setOptionsOpen(false);
    setStatus({ dirty: false, busy: false });
  };

  const addRelay = (url: string) =>
    setRelays((prev) => (prev.includes(url) ? prev : [...prev, url]));

  return (
    <Modal
      open
      onClose={requestClose}
      title="New note"
      expandKey="note"
      className={posted ? undefined : "nc-writing"}
    >
      {posted ? (
        <Receipt note={posted} relays={relays} onAnother={startOver} />
      ) : (
        <>
          <div className="nc-author">
            <UserAvatar src={me?.picture} className="nc-author-avatar" />
            <div className="nc-author-text">
              <span className="nc-author-label">Posting as</span>
              <span className="nc-author-name">{nameOf(me) || shortNpub(pubkey)}</span>
              {nameOf(me) && <span className="nc-author-npub">{shortNpub(pubkey)}</span>}
            </div>
          </div>
          <ThreadComposer
            draftKey={DRAFT_KEY}
            saveDraft={false}
            noun="note"
            placeholder="What’s on your mind?"
            maxLength={Infinity}
            sendDelaySeconds={countdown}
            autoFocus
            showCount
            onCancel={requestClose}
            onStatus={setStatus}
            renderPreview={(text, images) => <NotePreview text={text} images={images} />}
            tools={
              <button
                type="button"
                className={`emoji-button${optionsOpen ? " on" : ""}`}
                aria-label="More options"
                aria-expanded={optionsOpen}
                title="More options"
                disabled={status.busy}
                onClick={() => setOptionsOpen((o) => !o)}
              >
                <TbDots aria-hidden />
              </button>
            }
            toolPanel={
              optionsOpen && !status.busy ? (
                <div className="nc-options">
                  <label className="nc-option">
                    <span>
                      <strong>Send countdown</strong>
                      <small>Time to review before it posts</small>
                    </span>
                    <select
                      value={countdown}
                      onChange={(e) => {
                        const secs = Number(e.target.value);
                        setCountdown(secs);
                        try {
                          localStorage.setItem(COUNTDOWN_KEY, String(secs));
                        } catch {
                          // storage blocked: it holds until this closes
                        }
                      }}
                    >
                      {COUNTDOWNS.map((secs) => (
                        <option key={secs} value={secs}>
                          {secs ? `${secs} seconds` : "Off"}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : null
            }
            onPost={async (text, media) => {
              setRelays([]);
              const note = await publish({ text, media }, addRelay);
              note.relays.forEach(addRelay);
              if (note.relays.length > 0) setPosted(note);
              return { relays: note.relays };
            }}
          />
        </>
      )}
    </Modal>
  );
}
