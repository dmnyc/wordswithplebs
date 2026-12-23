import type { Event } from "nostr-tools";
import { isLazarusVersion } from "./versions";

// The version a restore replaced, kept on this device as signed. Relays drop
// replaced versions, so this is what makes a restore reversible.

const KEY = "wwz_replaced_versions";
// localStorage is small and big follow lists are large.
const MAX_PER_KIND = 5;

function read(): Event[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as Event[]) : [];
  } catch {
    return [];
  }
}

export function listSavedVersions(pubkey: string, kind: number): Event[] {
  return read().filter((event) => event && isLazarusVersion(event, kind, pubkey));
}

/** Whether the version is now stored. */
export function saveVersion(event: Event): boolean {
  const others = read().filter((saved) => saved?.id !== event.id);
  const sameList = (saved: Event) =>
    saved.kind === event.kind && saved.pubkey === event.pubkey;
  let room = MAX_PER_KIND - 1;
  let kept = others.filter((saved) => !sameList(saved) || room-- > 0);
  // On a full quota, drop the oldest until it fits.
  for (;;) {
    try {
      localStorage.setItem(KEY, JSON.stringify([event, ...kept]));
      return true;
    } catch {
      if (kept.length === 0) return false;
      kept = kept.slice(0, -1);
    }
  }
}
