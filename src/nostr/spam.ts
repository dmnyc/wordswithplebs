/**
 * nspam, the reply-spam model, as a second opinion on strangers' game posts,
 * in the bell and in the game thread.
 *
 * Follows Sidecar: the model reads one author's replies (up to ten, newest
 * first) and scores how likely they are a reply-spam bot. It never hides
 * anything: a post it is sure of (NSPAM_LABEL or over) moves into a
 * collapsed "likely spam" group. People you follow, your opponents and you
 * are never judged. With no model loaded, nothing is marked: fail open.
 *
 * The scoring code is Sidecar's nspam.js, vendored unchanged; the model is
 * public/models/nspam.bin (see src/vendor/README.md). Both load on demand.
 */
import type { Notification } from "../stores/notificationStore";

export const NSPAM_LABEL = 0.9;
const MODEL_URL = "/models/nspam.bin";

export interface NspamNote {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
}

export interface NspamApi {
  MAX_BUNDLE: number;
  load(buffer: ArrayBuffer): unknown;
  score(model: unknown, notes: NspamNote[]): { raw: number; score: number } | null;
  scorable(ev: NspamNote): boolean;
}

declare global {
  // Set by src/vendor/nspam.js when it loads. A global must be declared with var.
  // eslint-disable-next-line no-var
  var SidecarNspam: NspamApi | undefined;
}

let _api: NspamApi | null = null;
let _model: unknown = null;
let _loading: Promise<boolean> | null = null;

/** Load the scorer and model once. Resolves false if either is unavailable. */
export function loadSpamModel(): Promise<boolean> {
  if (_model) return Promise.resolve(true);
  if (_loading) return _loading;
  _loading = (async () => {
    try {
      await import("../vendor/nspam.js");
      const api = globalThis.SidecarNspam;
      if (!api) return false;
      const res = await fetch(MODEL_URL);
      if (!res.ok) return false;
      _model = api.load(await res.arrayBuffer());
      _api = api;
      return true;
    } catch {
      return false; // no model: nothing is marked
    } finally {
      _loading = null;
    }
  })();
  return _loading;
}

export function spamModelReady(): boolean {
  return Boolean(_api && _model);
}

/** A thread notification as the kind 1 note the model was trained on. */
export function noteOf(n: Notification): NspamNote | null {
  if (n.type !== "thread" || !n.content) return null;
  return {
    id: n.id,
    pubkey: n.fromPubkey,
    created_at: n.createdAt,
    kind: 1,
    tags: n.tags ?? [],
    content: n.content,
  };
}

/**
 * The ids of the notes the model takes for spam. Each author's notes are
 * scored together, newest first, as the model reads them.
 */
export function judgeNotes(
  notes: NspamNote[],
  api: NspamApi | null = _api,
  model: unknown = _model,
): Set<string> {
  const spam = new Set<string>();
  if (!api || !model) return spam;
  const byAuthor = new Map<string, NspamNote[]>();
  for (const note of notes) {
    if (!api.scorable(note)) continue;
    const mine = byAuthor.get(note.pubkey) ?? [];
    mine.push(note);
    byAuthor.set(note.pubkey, mine);
  }
  for (const mine of byAuthor.values()) {
    mine.sort((a, b) => b.created_at - a.created_at);
    let r: { score: number } | null = null;
    try {
      r = api.score(model, mine.slice(0, api.MAX_BUNDLE));
    } catch {
      r = null; // unscored, so unmoved
    }
    if (r && r.score >= NSPAM_LABEL) for (const note of mine) spam.add(note.id);
  }
  return spam;
}

/**
 * The ids of thread notifications the model takes for spam.
 * `vouched` people (you, your follows, your opponents) are skipped.
 */
export function judgeSpam(
  notifications: Notification[],
  vouched: (pubkey: string, n: Notification) => boolean,
  api: NspamApi | null = _api,
  model: unknown = _model,
): Set<string> {
  const notes = notifications
    .filter((n) => !vouched(n.fromPubkey, n))
    .map(noteOf)
    .filter((note): note is NspamNote => note !== null);
  return judgeNotes(notes, api, model);
}
