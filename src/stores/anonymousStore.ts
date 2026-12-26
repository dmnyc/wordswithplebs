/**
 * The anonymous account made on this device, if there is one.
 *
 * Its key is kept here as well as in the signed-in session, so a session that
 * fails to restore (e.g. no network at startup) can't lose the only copy. The
 * record goes away when the player keeps the account or leaves it for good.
 */
import { useSyncExternalStore } from "react";

export interface AnonymousAccount {
  pubkey: string;
  secretKeyHex: string;
  /** The generated name in its profile. */
  name: string;
  /** False until relays have its profile and relay list. */
  published: boolean;
}

const KEY = "wwz_anonymous_account";
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: AnonymousAccount | null = null;

/** Same object until the stored record changes. */
export function getAnonymousAccount(): AnonymousAccount | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    // storage blocked
  }
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  cached = null;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<AnonymousAccount>;
      if (parsed?.pubkey && parsed.secretKeyHex) {
        cached = {
          pubkey: parsed.pubkey,
          secretKeyHex: parsed.secretKeyHex,
          name: parsed.name || "Anonymous player",
          published: parsed.published === true,
        };
      }
    } catch {
      // unreadable record
    }
  }
  return cached;
}

/** Throws when the browser won't store it: the key would be lost on reload. */
export function saveAnonymousAccount(account: AnonymousAccount): void {
  localStorage.setItem(KEY, JSON.stringify(account));
  listeners.forEach((l) => l());
}

export function clearAnonymousAccount(): void {
  localStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

export function isAnonymousPubkey(pubkey: string | null | undefined): boolean {
  return Boolean(pubkey) && getAnonymousAccount()?.pubkey === pubkey;
}

/** Anonymous players post their moves, never text of their own. */
export function assertCanWritePosts(pubkey: string | null | undefined): void {
  if (isAnonymousPubkey(pubkey)) {
    throw new Error("Anonymous players can't write posts. Keep this account to join the chat.");
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener); // another tab
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** The anonymous account on this device, signed in or not. */
export function useAnonymousAccount(): AnonymousAccount | null {
  return useSyncExternalStore(subscribe, getAnonymousAccount);
}

/** Whether `pubkey` (the signed-in player) is playing anonymously. */
export function useIsAnonymous(pubkey: string | null | undefined): boolean {
  const account = useAnonymousAccount();
  return Boolean(pubkey) && account?.pubkey === pubkey;
}
