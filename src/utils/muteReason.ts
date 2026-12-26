/**
 * Why someone is muted, kept in the private (encrypted) part of the mute list
 * in the shape Mutable and Sidecar share, so all three read each other's:
 *
 *   ["p", <pubkey>, <reason>, <note id>, <relay the note was seen on>]
 *
 * The reason is the first extra field that is neither a relay address nor an
 * event id. The six presets are stored as lowercase words; anything else is
 * shown as written.
 */
export const MUTE_REASONS = [
  { value: "spam", label: "Spam" },
  { value: "scam", label: "Scam" },
  { value: "bot", label: "Bot" },
  { value: "nsfw", label: "NSFW" },
  { value: "impersonation", label: "Impersonation" },
  { value: "harassment", label: "Harassment" },
] as const;

export const MUTE_REASON_MAX = 60;

const isEventId = (v: string) => /^[0-9a-f]{64}$/.test(v);
const isRelay = (v: string) => /^wss?:\/\//i.test(v);

/** The preset this reason is, whatever its capitals, or undefined. */
export function presetReason(reason: string) {
  return MUTE_REASONS.find((r) => r.value === reason.toLowerCase());
}

export function muteReasonLabel(reason: string): string {
  return presetReason(reason)?.label ?? reason;
}

/** One line of plain text, held to a length that fits. */
export function cleanMuteReason(reason: string): string {
  const oneLine = reason.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return Array.from(oneLine).slice(0, MUTE_REASON_MAX).join("").trim();
}

export function muteTagParts(tag: string[]): { reason: string; note: string; relay: string } {
  const rest = tag.slice(2);
  const noteAt = rest.findIndex(isEventId);
  const after = noteAt >= 0 ? (rest[noteAt + 1] ?? "") : "";
  return {
    reason: rest.find((v) => v && !isRelay(v) && !isEventId(v)) ?? "",
    note: noteAt >= 0 ? rest[noteAt] : "",
    relay: isRelay(after) ? after : "",
  };
}

/** The same entry with another reason ("" takes it out). Its note is kept. */
export function withMuteReason(tag: string[], reason: string): string[] {
  const { note, relay } = muteTagParts(tag);
  const why = cleanMuteReason(reason);
  const next = [tag[0], tag[1]];
  // A note with no reason keeps an empty reason in its place.
  if (why || note) next.push(why);
  if (note) next.push(note);
  if (note && relay) next.push(relay);
  return next;
}
