import { nip04, nip44 } from "nostr-tools";
import { hexToBytes } from "@noble/hashes/utils";
import { NDKNip07Signer, NDKPrivateKeySigner } from "@nostr-dev-kit/ndk";
import { getCurrentUser, getNDK } from "./client";
import { waitForSignerCheck } from "./signerCheck";

/**
 * NIP-44 / NIP-04 encryption service
 * Always prefers the active NDK signer (private key, NIP-46 bunker, or NIP-07)
 * so encryption matches the logged-in account rather than an unrelated extension.
 */

export interface EncryptionProvider {
  encrypt(pubkey: string, plaintext: string): Promise<string>;
  decrypt(pubkey: string, ciphertext: string): Promise<string>;
}

function getWindowNip44():
  | {
      encrypt: (pubkey: string, plaintext: string) => Promise<string>;
      decrypt: (pubkey: string, ciphertext: string) => Promise<string>;
    }
  | undefined {
  if (typeof window === "undefined") return undefined;
  return window.nostr?.nip44;
}

function getWindowNip04():
  | {
      encrypt?: (pubkey: string, plaintext: string) => Promise<string>;
      decrypt?: (pubkey: string, ciphertext: string) => Promise<string>;
    }
  | undefined {
  if (typeof window === "undefined") return undefined;
  return (
    window.nostr as typeof window.nostr & {
      nip04?: {
        encrypt?: (pubkey: string, plaintext: string) => Promise<string>;
        decrypt?: (pubkey: string, ciphertext: string) => Promise<string>;
      };
    }
  )?.nip04;
}

/**
 * Check whether NIP-44 encryption is available for the active session
 */
export function hasNip44Support(): boolean {
  try {
    getEncryptionProvider();
    return true;
  } catch {
    return false;
  }
}

// External signers (extension, remote signer) can stall without answering.
const EXTERNAL_SIGNER_TIMEOUT_MS = 60_000;

function withSignerTimeout<T>(promise: Promise<T>, action: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Signer didn't respond (${action})`)),
      EXTERNAL_SIGNER_TIMEOUT_MS,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Wrap an external provider so every call has a timeout. */
function timed(provider: EncryptionProvider): EncryptionProvider {
  return {
    encrypt: (pubkey, plaintext) =>
      withSignerTimeout(provider.encrypt(pubkey, plaintext), "encrypt"),
    decrypt: async (pubkey, ciphertext) => {
      await waitForSignerCheck();
      return withSignerTimeout(provider.decrypt(pubkey, ciphertext), "decrypt");
    },
  };
}

/**
 * Get the NIP-44 encryption provider matching the currently active signer.
 * Supports:
 * - NDKPrivateKeySigner (local nostr-tools nip44)
 * - NDKNip07Signer (window.nostr.nip44)
 * - NIP-46 BunkerSignerWrapper / any NDKSigner implementing encrypt/decrypt
 * - Fallback to window.nostr.nip44 during fast session restore before signer attaches
 */
export function getEncryptionProvider(): EncryptionProvider {
  let ndk: ReturnType<typeof getNDK> | null = null;
  try {
    ndk = getNDK();
  } catch {
    ndk = null;
  }

  const signer = ndk?.signer;

  // 1. Private key signer — always use local nostr-tools with this key
  if (signer instanceof NDKPrivateKeySigner && signer.privateKey) {
    const privKeyBytes = hexToBytes(signer.privateKey);
    return {
      encrypt: async (pubkey: string, plaintext: string) => {
        const key = nip44.v2.utils.getConversationKey(privKeyBytes, pubkey);
        return nip44.v2.encrypt(plaintext, key);
      },
      decrypt: async (pubkey: string, ciphertext: string) => {
        const key = nip44.v2.utils.getConversationKey(privKeyBytes, pubkey);
        return nip44.v2.decrypt(ciphertext, key);
      },
    };
  }

  // 2. NIP-07 signer — require window.nostr.nip44 (do not fall through to NDKNip07Signer.encrypt)
  if (signer instanceof NDKNip07Signer) {
    const extNip44 = getWindowNip44();
    if (extNip44) {
      return timed({
        encrypt: (pubkey: string, plaintext: string) =>
          extNip44.encrypt(pubkey, plaintext),
        decrypt: (pubkey: string, ciphertext: string) =>
          extNip44.decrypt(pubkey, ciphertext),
      });
    }
    throw new Error(
      "Your NIP-07 browser extension does not support NIP-44 encryption (try Sidecar or Alby)",
    );
  }

  // 3. Any other NDK signer with encrypt/decrypt (e.g. NIP-46 BunkerSignerWrapper)
  if (
    ndk &&
    signer &&
    typeof signer.encrypt === "function" &&
    typeof signer.decrypt === "function"
  ) {
    const activeNdk = ndk;
    const activeSigner = signer;
    return timed({
      encrypt: (pubkey: string, plaintext: string) =>
        activeSigner.encrypt(
          activeNdk.getUser({ pubkey }),
          plaintext,
          "nip44",
        ),
      decrypt: (pubkey: string, ciphertext: string) =>
        activeSigner.decrypt(
          activeNdk.getUser({ pubkey }),
          ciphertext,
          "nip44",
        ),
    });
  }

  // 4. Fallback when signer is not yet attached (e.g. fast NIP-07 restore)
  const extNip44 = getWindowNip44();
  if (extNip44) {
    return timed({
      encrypt: (pubkey: string, plaintext: string) =>
        extNip44.encrypt(pubkey, plaintext),
      decrypt: (pubkey: string, ciphertext: string) =>
        extNip44.decrypt(pubkey, ciphertext),
    });
  }

  throw new Error(
    "NIP-44 encryption requires a NIP-07 extension with NIP-44 support (e.g., Sidecar, Alby), a NIP-46 remote signer, or signing in with a private key",
  );
}

/**
 * Encrypt a message for a recipient
 * @param recipientPubkey - The recipient's public key (hex)
 * @param plaintext - The message to encrypt
 */
export async function encryptMessage(
  recipientPubkey: string,
  plaintext: string,
): Promise<string> {
  const provider = getEncryptionProvider();
  return provider.encrypt(recipientPubkey, plaintext);
}

/**
 * Encrypt a direct message (kind 4) for a recipient using NIP-04.
 * Matches the active NDK signer (private key, NIP-46 bunker, or NIP-07).
 */
export async function encryptDirectMessage(
  recipientPubkey: string,
  plaintext: string,
): Promise<string> {
  let ndk: ReturnType<typeof getNDK> | null = null;
  try {
    ndk = getNDK();
  } catch {
    ndk = null;
  }

  const signer = ndk?.signer;

  if (signer instanceof NDKPrivateKeySigner && signer.privateKey) {
    return nip04.encrypt(
      hexToBytes(signer.privateKey),
      recipientPubkey,
      plaintext,
    );
  }

  if (signer instanceof NDKNip07Signer) {
    const extNip04 = getWindowNip04();
    if (extNip04?.encrypt) {
      return extNip04.encrypt(recipientPubkey, plaintext);
    }
    throw new Error(
      "Your NIP-07 browser extension does not support NIP-04 encryption",
    );
  }

  if (ndk && signer && typeof signer.encrypt === "function") {
    return signer.encrypt(
      ndk.getUser({ pubkey: recipientPubkey }),
      plaintext,
      "nip04",
    );
  }

  const extNip04 = getWindowNip04();
  if (extNip04?.encrypt) {
    return extNip04.encrypt(recipientPubkey, plaintext);
  }

  throw new Error(
    "NIP-04 encryption requires a NIP-07 extension with NIP-04 support, a NIP-46 remote signer, or signing in with a private key",
  );
}

/**
 * Decrypt a direct message (kind 4) from a sender using NIP-04.
 * Matches the active NDK signer (private key, NIP-46 bunker, or NIP-07).
 */
export async function decryptDirectMessage(
  senderPubkey: string,
  ciphertext: string,
): Promise<string> {
  let ndk: ReturnType<typeof getNDK> | null = null;
  try {
    ndk = getNDK();
  } catch {
    ndk = null;
  }

  const signer = ndk?.signer;

  if (signer instanceof NDKPrivateKeySigner && signer.privateKey) {
    return nip04.decrypt(
      hexToBytes(signer.privateKey),
      senderPubkey,
      ciphertext,
    );
  }

  if (signer instanceof NDKNip07Signer) {
    const extNip04 = getWindowNip04();
    if (extNip04?.decrypt) {
      await waitForSignerCheck();
      return extNip04.decrypt(senderPubkey, ciphertext);
    }
    throw new Error(
      "Your NIP-07 browser extension does not support NIP-04 decryption",
    );
  }

  if (ndk && signer && typeof signer.decrypt === "function") {
    return signer.decrypt(
      ndk.getUser({ pubkey: senderPubkey }),
      ciphertext,
      "nip04",
    );
  }

  const extNip04 = getWindowNip04();
  if (extNip04?.decrypt) {
    await waitForSignerCheck();
    return extNip04.decrypt(senderPubkey, ciphertext);
  }

  throw new Error(
    "NIP-04 decryption requires a NIP-07 extension with NIP-04 support, a NIP-46 remote signer, or signing in with a private key",
  );
}

/**
 * Decrypt a message from a sender
 * @param senderPubkey - The sender's public key (hex)
 * @param ciphertext - The encrypted message
 */
export async function decryptMessage(
  senderPubkey: string,
  ciphertext: string,
): Promise<string> {
  const provider = getEncryptionProvider();
  return provider.decrypt(senderPubkey, ciphertext);
}

/**
 * Encrypt game state for two players
 * The same encrypted content works for both because NIP-44 uses shared secret
 */
export async function encryptGameState<T>(
  opponentPubkey: string,
  state: T,
): Promise<string> {
  const plaintext = JSON.stringify(state);
  return encryptMessage(opponentPubkey, plaintext);
}

/**
 * Decrypt game state from an event
 */
export async function decryptGameState<T>(
  senderPubkey: string,
  encryptedContent: string,
): Promise<T> {
  const plaintext = await decryptMessage(senderPubkey, encryptedContent);
  return JSON.parse(plaintext) as T;
}

/**
 * Encrypt data to self (for player rack storage)
 */
export async function encryptToSelf<T>(data: T): Promise<string> {
  const user = getCurrentUser();
  if (!user?.pubkey) {
    throw new Error("Must be logged in to encrypt to self");
  }
  return encryptGameState(user.pubkey, data);
}

/**
 * Decrypt data from self
 */
export async function decryptFromSelf<T>(encryptedContent: string): Promise<T> {
  const user = getCurrentUser();
  if (!user?.pubkey) {
    throw new Error("Must be logged in to decrypt from self");
  }
  return decryptGameState(user.pubkey, encryptedContent);
}

/**
 * Generate a conversation key for NIP-44 (for reference)
 * In practice, the browser extension handles this internally
 */
export function generateConversationKey(
  privateKey: Uint8Array,
  publicKey: string,
): Uint8Array {
  return nip44.v2.utils.getConversationKey(privateKey, publicKey);
}
