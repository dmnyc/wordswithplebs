/**
 * Dev-only: the note composer on its own. Open
 * http://localhost:<port>/?demo=note. Nothing is signed or posted; what would
 * go out is in window.__wwzNotes.
 */
import { useState } from "react";
import NoteComposer from "../components/NoteComposer";
import { buildNote } from "../nostr/notePost";
import { cacheProfile } from "../nostr/profiles";

const ME = "5469636f201f1e81f1f700000000000000000000000000000000000000000000";
cacheProfile({ pubkey: ME, displayName: "Demo player" });
cacheProfile({
  pubkey: "6e616d6900000000000000000000000000000000000000000000000000000000",
  displayName: "Nami",
});

declare global {
  interface Window {
    __wwzNotes?: ReturnType<typeof buildNote>[];
  }
}

export default function NoteDemo() {
  const [open, setOpen] = useState(true);
  return (
    <div style={{ padding: 24 }}>
      <button type="button" onClick={() => setOpen(true)}>
        New note
      </button>
      {open && (
        <NoteComposer
          pubkey={ME}
          onClose={() => setOpen(false)}
          publish={async (draft, onRelay) => {
            (window.__wwzNotes ??= []).push(buildNote(draft, ME));
            // Relays keep answering after the first one has it.
            window.setTimeout(() => onRelay?.("wss://two.demo.relay"), 400);
            window.setTimeout(() => onRelay?.("wss://three.demo.relay"), 800);
            return { id: "1".repeat(64), author: ME, relays: ["wss://one.demo.relay"] };
          }}
        />
      )}
    </div>
  );
}
