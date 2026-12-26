import { useEffect, useState } from "react";

/** The site's NIP-05 file (public/.well-known/nostr.json). */
const NIP05_PATH = "/.well-known/nostr.json";

/** Whether a NIP-05 file lists this key, under any name. */
export function listsPubkey(file: unknown, pubkey: string): boolean {
  const names = (file as { names?: unknown } | null)?.names;
  if (!names || typeof names !== "object") return false;
  return Object.values(names).some(
    (key) => typeof key === "string" && key.toLowerCase() === pubkey.toLowerCase(),
  );
}

/**
 * Whether the signed-in player posts announcements for the app: their key is
 * in the site's nostr.json. This only decides whether the button shows. A note
 * is still signed by the player's own key, so there is nothing here to protect.
 */
export function useIsAnnouncer(pubkey: string | null | undefined): boolean {
  const [listed, setListed] = useState<string | null>(null);
  useEffect(() => {
    if (!pubkey) return;
    let live = true;
    // Asks the server each time, so a key added or removed counts on the next load.
    fetch(NIP05_PATH, { cache: "no-cache" })
      .then((res) => (res.ok ? res.json() : null))
      .then((file: unknown) => {
        if (live) setListed(listsPubkey(file, pubkey) ? pubkey : null);
      })
      .catch(() => {
        // Offline or no file: the button stays hidden.
      });
    return () => {
      live = false;
    };
  }, [pubkey]);
  return Boolean(pubkey) && listed === pubkey;
}
