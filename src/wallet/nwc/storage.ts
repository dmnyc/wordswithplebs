/**
 * NWC Wallet Connection String Storage
 *
 * Stores the user's NWC connection URI in localStorage per Nostr pubkey,
 * encrypted with NIP-44 encrypt-to-self whenever the active signer supports
 * NIP-44 (V2), with a V1 fallback only for a signer that lacks NIP-44. If the
 * signer has it but declines, nothing is stored.
 */

import {
  getEncryptionProvider,
  hasNip44Support,
} from "../../nostr/encryption";
import { getCurrentUser } from "../../nostr/client";
import { SignerReadError } from "../../nostr/signerCheck";

const LOCAL_STORAGE_KEY_PREFIX = "wwz_nwc_wallet_";

interface StoredNwcV2 {
  version: 2;
  ciphertext: string;
}

interface StoredNwcV1 {
  version: 1;
  uri: string;
}

function getStorageKey(pubkey: string): string {
  return `${LOCAL_STORAGE_KEY_PREFIX}${pubkey}`;
}

/**
 * Save a user's NWC connection URI to localStorage (encrypted with NIP-44 when available).
 *
 * Returns false, leaving storage as it was, if the signer declined to encrypt
 * it: the string can spend from the wallet, so it is never kept unencrypted
 * against the person's wishes.
 */
export async function saveNwcUri(pubkey: string, uri: string): Promise<boolean> {
  const cleaned = uri.trim();
  if (!cleaned) {
    throw new Error("Cannot save empty NWC connection string");
  }

  const user = getCurrentUser();
  const targetPubkey = user?.pubkey || pubkey;

  if (targetPubkey && hasNip44Support()) {
    try {
      const provider = getEncryptionProvider();
      const ciphertext = await provider.encrypt(targetPubkey, cleaned);
      saveNwcCiphertext(pubkey, ciphertext);
      return true;
    } catch (error) {
      console.warn("[NWC Storage] Not saved, the signer didn't encrypt it:", error);
      return false;
    }
  }

  const fallback: StoredNwcV1 = { version: 1, uri: cleaned };
  localStorage.setItem(getStorageKey(pubkey), JSON.stringify(fallback));
  return true;
}

/**
 * Save a connection string that is already encrypted to the user with NIP-44,
 * such as Words With Zaps' own backup, without asking the signer to do it again.
 */
export function saveNwcCiphertext(pubkey: string, ciphertext: string): void {
  const payload: StoredNwcV2 = { version: 2, ciphertext };
  localStorage.setItem(getStorageKey(pubkey), JSON.stringify(payload));
}

/**
 * Load and decrypt a user's NWC connection URI from localStorage. Null when
 * there is none; throws SignerReadError when the signer didn't decrypt it.
 */
export async function loadNwcUri(pubkey: string): Promise<string | null> {
  const raw = localStorage.getItem(getStorageKey(pubkey));
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as {
      version?: number;
      ciphertext?: string;
      uri?: string;
    };

    if (parsed.version === 2 && typeof parsed.ciphertext === "string") {
      const user = getCurrentUser();
      const targetPubkey = user?.pubkey || pubkey;
      if (!targetPubkey) {
        console.error("[NWC Storage] Not logged in, cannot decrypt NWC URI");
        return null;
      }
      try {
        return await getEncryptionProvider().decrypt(targetPubkey, parsed.ciphertext);
      } catch (cause) {
        throw new SignerReadError(
          "Your signer didn't unlock the saved NWC wallet. Try again and approve the request.",
          { cause },
        );
      }
    }

    if (parsed.version === 1 && typeof parsed.uri === "string") {
      // Silently upgrade to V2 (NIP-44) when available
      if (hasNip44Support()) {
        try {
          await saveNwcUri(pubkey, parsed.uri);
        } catch {
          // Non-fatal; retry next load
        }
      }
      return parsed.uri;
    }
  } catch (error) {
    if (error instanceof SignerReadError) throw error;
    console.error("[NWC Storage] Failed to load NWC URI:", error);
  }

  return null;
}

/**
 * Check synchronously whether an NWC connection string is stored for this pubkey.
 */
export function hasNwcUri(pubkey: string): boolean {
  try {
    return localStorage.getItem(getStorageKey(pubkey)) !== null;
  } catch {
    return false;
  }
}

/**
 * Remove a stored NWC connection string for this pubkey.
 */
export function deleteNwcUri(pubkey: string): void {
  try {
    localStorage.removeItem(getStorageKey(pubkey));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Clear all stored NWC connection strings from localStorage.
 */
export function clearAllNwcWallets(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(LOCAL_STORAGE_KEY_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((key) => localStorage.removeItem(key));
  } catch {
    // Ignore storage errors
  }
}

export default {
  saveNwcUri,
  saveNwcCiphertext,
  loadNwcUri,
  hasNwcUri,
  deleteNwcUri,
  clearAllNwcWallets,
};
