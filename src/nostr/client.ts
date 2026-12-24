import { hashtagTags } from "./threadReply";
import { beginSignerCheck, endSignerCheck } from "./signerCheck";
import NDK, {
  NDKEvent,
  NDKFilter,
  NDKRelay,
  NDKRelaySet,
  NDKRelayStatus,
  NDKRelayAuthPolicies,
  NDKUser,
  NDKNip07Signer,
  NDKPrivateKeySigner,
  type NDKSigner,
  type NostrEvent,
} from "@nostr-dev-kit/ndk";
import { isAllowedRelayUrl } from "../utils/secureUrl";
import { isAnonymousPubkey } from "../stores/anonymousStore";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { nip19, SimplePool } from "nostr-tools";
import {
  BunkerSigner,
  createNostrConnectURI,
  parseBunkerInput,
  type BunkerPointer,
} from "nostr-tools/nip46";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import {
  DEFAULT_RELAYS,
  METADATA_RELAYS,
  RELAY_LIST_KIND,
  type Nip65LookupResult,
  type Nip65RelayEntry,
  type UserRelayList,
} from "../types/nostr";
import {
  buildNip65Tags,
  normalizeStarterRelayUrl,
  validateNip65Entries,
} from "./relayPolicy";

// Timeout configuration
const NIP07_SIGNER_TIMEOUT = 30000; // 30 seconds for NIP-07 signer operations
const USER_RELAY_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
// A user with no relay list is re-checked sooner, but not on every call.
const EMPTY_RELAY_LIST_CACHE_TTL_MS = 60 * 1000;

/**
 * Wrap a promise with a timeout
 */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  operation: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${operation} timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);

    promise
      .then((result) => {
        clearTimeout(timer);
        resolve(result);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });
}

let ndkInstance: NDK | null = null;
let currentUser: NDKUser | null = null;

// Cache for user NIP-65 relay lists (read + write). Kept in localStorage so a
// reload doesn't look every list up again: a stale entry is still answered at
// once and refreshed in the background (see fetchUserRelays). Relay lists are
// public, so they're kept across logins.
const RELAY_LIST_STORAGE_KEY = "wwz_relay_lists_v1";
const MAX_STORED_RELAY_LISTS = 300;
type RelayListEntry = { list: UserRelayList; fetchedAt: number };

class RelayListCache {
  private map = new Map<string, RelayListEntry>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    try {
      const raw = globalThis.localStorage?.getItem(RELAY_LIST_STORAGE_KEY);
      if (!raw) return;
      const stored = JSON.parse(raw) as Record<string, RelayListEntry>;
      for (const [pubkey, entry] of Object.entries(stored)) {
        if (entry?.list && Array.isArray(entry.list.all) && typeof entry.fetchedAt === "number") {
          this.map.set(pubkey, entry);
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  get(pubkey: string): RelayListEntry | undefined {
    return this.map.get(pubkey);
  }

  set(pubkey: string, entry: RelayListEntry): void {
    this.map.set(pubkey, entry);
    this.scheduleSave();
  }

  clear(): void {
    this.map.clear();
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        const newest = Array.from(this.map.entries())
          .sort((a, b) => b[1].fetchedAt - a[1].fetchedAt)
          .slice(0, MAX_STORED_RELAY_LISTS);
        globalThis.localStorage?.setItem(
          RELAY_LIST_STORAGE_KEY,
          JSON.stringify(Object.fromEntries(newest)),
        );
      } catch {
        // Ignore storage errors
      }
    }, 500);
  }
}

const userRelayCache = new RelayListCache();

// Listeners notified whenever the logged-in user's NIP-65 relays are added to the pool
type UserRelaysListener = (pubkey: string, relays: string[]) => void;
const userRelaysListeners = new Set<UserRelaysListener>();

export function onUserRelaysLoaded(listener: UserRelaysListener): () => void {
  userRelaysListeners.add(listener);
  return () => {
    userRelaysListeners.delete(listener);
  };
}

function notifyUserRelaysLoaded(pubkey: string, relays: string[]): void {
  userRelaysListeners.forEach((listener) => {
    try {
      listener(pubkey, relays);
    } catch (err) {
      console.warn("[NDK] userRelaysLoaded listener failed:", err);
    }
  });
}

export function normalizeRelayUrl(relay: string): string {
  // Lowercase scheme + host only; relay paths/query strings are case-sensitive.
  return normalizeStarterRelayUrl(relay);
}

function isRelayConnected(relay: NDKRelay): boolean {
  return relay.status >= NDKRelayStatus.CONNECTED;
}

function isRelayBackingOff(relay: NDKRelay): boolean {
  return (
    relay.status === NDKRelayStatus.RECONNECTING ||
    relay.status === NDKRelayStatus.FLAPPING
  );
}

/**
 * Wait briefly for connecting/disconnected relays in an NDKRelaySet to finish
 * their handshake (or fail) so NDK doesn't immediately compute EOSE over only
 * the 1-2 already-connected default relays before opponent/NIP-65 relays open.
 *
 * If at least one relay is already connected, relays that have already failed
 * and entered RECONNECTING/FLAPPING backoff are skipped so one dead relay
 * doesn't stall every query for the full wait window.
 */
async function waitForRelaySetReady(
  relaySet: NDKRelaySet,
  maxWaitMs: number,
): Promise<void> {
  if (maxWaitMs <= 0) return;
  const relays = Array.from(relaySet.relays);
  if (relays.length === 0) return;

  const hasConnected = relays.some(isRelayConnected);
  const pending = relays.filter(
    (r) => !isRelayConnected(r) && !(hasConnected && isRelayBackingOff(r)),
  );
  if (pending.length === 0) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    let remaining = pending.length;
    const cleanups: Array<() => void> = [];

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanups.forEach((fn) => fn());
      resolve();
    };

    const timer = setTimeout(finish, maxWaitMs);

    const onRelaySettled = () => {
      remaining -= 1;
      if (remaining <= 0) {
        finish();
      }
    };

    for (const relay of pending) {
      if (isRelayConnected(relay)) {
        remaining -= 1;
        continue;
      }
      let relayDone = false;
      const settleRelay = () => {
        if (relayDone) return;
        relayDone = true;
        cleanup();
        onRelaySettled();
      };
      const cleanup = () => {
        relay.off("connect", settleRelay);
        relay.off("ready", settleRelay);
        relay.off("disconnect", settleRelay);
      };
      relay.on("connect", settleRelay);
      relay.on("ready", settleRelay);
      relay.on("disconnect", settleRelay);
      cleanups.push(cleanup);

      if (relay.status < NDKRelayStatus.CONNECTING) {
        relay.connect().catch(settleRelay);
      }
    }

    if (remaining <= 0) {
      finish();
    }
  });
}

export function mergeRelayUrls(
  ...relayGroups: Array<string[] | undefined>
): string[] {
  const relaySet = new Set<string>();

  for (const relays of relayGroups) {
    if (!relays) continue;

    for (const relay of relays) {
      const normalized = normalizeRelayUrl(relay);
      if (isAllowedRelayUrl(normalized)) {
        relaySet.add(normalized);
      }
    }
  }

  return Array.from(relaySet);
}

export interface NostrClientOptions {
  relays?: string[];
  autoConnect?: boolean;
}

/**
 * Initialize NDK with optional custom relays
 */
export async function initializeNDK(
  options: NostrClientOptions = {},
): Promise<NDK> {
  // Return existing instance if already initialized
  if (ndkInstance) {
    return ndkInstance;
  }

  const relays = options.relays || DEFAULT_RELAYS;

  ndkInstance = new NDK({
    explicitRelayUrls: relays,
    // The app loads the user's NIP-65 relays itself (capped, see
    // loadUserRelays). NDK's default would also add every relay in the user's
    // list AND the browser extension's own relay list, uncapped.
    autoConnectUserRelays: false,
    // Last line of defense for relays NDK picks on its own (outbox model,
    // relay hints): never open insecure or private-network sockets.
    relayConnectionFilter: (url) => isAllowedRelayUrl(url),
  });
  markCoreRelays(relays);
  watchTabVisibility();

  if (options.autoConnect !== false) {
    // Connect in background - don't block on relay connections
    // Signers work independently of relay connections
    ndkInstance.connect().catch((err) => {
      console.warn("[NDK] Background relay connection failed:", err);
    });
  }

  return ndkInstance;
}

/**
 * Get the current NDK instance (must be initialized first)
 */
export function getNDK(): NDK {
  if (!ndkInstance) {
    throw new Error("NDK not initialized. Call initializeNDK() first.");
  }
  return ndkInstance;
}

/**
 * Ensure NDK is initialized and has at least one connected relay.
 * Safe to call from anywhere — initializes NDK if needed, waits for
 * first relay connection with a timeout so callers don't hang.
 */
export async function ensureNDK(): Promise<NDK> {
  const ndk = ndkInstance ?? (await initializeNDK());

  // Check if any pool relay is already connected (NDKRelayStatus.CONNECTED === 5)
  for (const relay of ndk.pool.relays.values()) {
    if (isRelayConnected(relay)) return ndk;
  }

  // Wait for the first relay to connect (5s timeout)
  await new Promise<void>((resolve) => {
    let resolved = false;
    const relays = Array.from(ndk.pool.relays.values());
    const done = () => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      for (const relay of relays) {
        relay.off("connect", done);
        relay.off("ready", done);
      }
      resolve();
    };

    const timer = setTimeout(done, 5000);
    for (const relay of relays) {
      if (isRelayConnected(relay)) {
        done();
        return;
      }
      relay.on("connect", done);
      relay.on("ready", done);
    }
  });

  return ndk;
}

/**
 * Connect to NIP-07 browser extension (Sidecar, Alby, etc.)
 */
export async function connectWithNip07(
  options: {
    /** The remembered account already on screen; reads wait for the signer to confirm it. */
    restoring?: string;
  } = {},
): Promise<NDKUser> {
  const ndk = getNDK();

  if (typeof window === "undefined" || !window.nostr) {
    throw new Error("No NIP-07 extension found.\nPlease install Sidecar or Alby.");
  }

  const signer = new NDKNip07Signer();
  ndk.signer = signer;

  // Enable NIP-42 relay authentication so paid/private relays
  // (e.g. inbox.nostr.wine) automatically sign AUTH challenges
  ndk.relayAuthDefaultPolicy = NDKRelayAuthPolicies.signIn({ ndk });

  // Add timeout to signer.user() which calls out to NIP-07 extension
  const asked = signer.user();
  if (options.restoring) {
    const check = beginSignerCheck(options.restoring);
    asked.then(
      (answered) => check.answer(answered.pubkey),
      () => check.fail(),
    );
    // An answer after this still counts, for someone slow to approve the card.
    setTimeout(() => check.fail(), NIP07_SIGNER_TIMEOUT);
  } else {
    endSignerCheck();
  }
  const user = await withTimeout(
    asked,
    NIP07_SIGNER_TIMEOUT,
    "NIP-07 signer connection",
  );

  currentUser = user;

  // Load user's NIP-65 relays immediately (don't wait for slow profile fetches)
  loadUserRelays(user.pubkey).catch((err) =>
    console.warn("Failed to load user relays:", err),
  );

  // Fetch profile with timeout (non-critical, can fail gracefully)
  try {
    await withTimeout(user.fetchProfile(), 10000, "Profile fetch");
  } catch (err) {
    console.warn("Failed to fetch profile:", err);
    // Continue without profile - not critical for login
  }

  return user;
}

/**
 * Generate a new Nostr keypair
 */
export function generateKeypair(): {
  secretKeyHex: string;
  pubkey: string;
  nsec: string;
  npub: string;
} {
  const secretKey = generateSecretKey();
  const pubkey = getPublicKey(secretKey);
  const secretKeyHex = Array.from(secretKey)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return {
    secretKeyHex,
    pubkey,
    nsec: nip19.nsecEncode(secretKey),
    npub: nip19.npubEncode(pubkey),
  };
}

/**
 * Connect with a private key (hex format)
 */
export async function connectWithPrivateKey(
  privateKeyHex: string,
): Promise<NDKUser> {
  const ndk = getNDK();

  const signer = new NDKPrivateKeySigner(privateKeyHex);
  ndk.signer = signer;
  ndk.relayAuthDefaultPolicy = NDKRelayAuthPolicies.signIn({ ndk });

  const user = await signer.user();
  currentUser = user;

  // Load user's NIP-65 relays immediately in parallel with profile fetch
  loadUserRelays(user.pubkey).catch((err) =>
    console.warn("Failed to load user relays:", err),
  );

  // An anonymous player's profile was made on this device. Waiting for relays
  // to return it left the lobby up with no user, asking for a wallet.
  if (isAnonymousPubkey(user.pubkey)) return user;

  // Fetch profile with timeout (non-critical, can fail gracefully)
  try {
    await withTimeout(user.fetchProfile(), 10000, "Profile fetch");
  } catch (err) {
    console.warn("Failed to fetch profile:", err);
  }

  return user;
}

/**
 * Stage signal for NIP-46 connect progress, surfaced to the UI.
 * - parsing: validating the bunker URL
 * - connecting: opening the NIP-46 subscription on bunker relays
 * - awaiting-approval: connect RPC sent, waiting for the signer to respond
 * - auth-url: signer returned an auth_url challenge that the user must open
 * - finalizing: pubkey received, fetching profile / wiring NDK
 */
export type Nip46Stage =
  | "parsing"
  | "connecting"
  | "awaiting-approval"
  | "auth-url"
  | "finalizing";

export interface ConnectWithBunkerOptions {
  onStage?: (stage: Nip46Stage, payload?: { authUrl?: string }) => void;
}

/** How the app names itself to NIP-46 remote signers. */
function signerAppInfo(): { name: string; url: string; image: string } {
  const url =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://wordswithzaps.top";
  return {
    name: "Words With Zaps",
    url,
    image: `${url}/web-app-manifest-192x192.png`,
  };
}

/**
 * Connect with NIP-46 bunker URI using nostr-tools' BunkerSigner.
 *
 * Replaces the previous NDKNip46Signer path, which had no internal timeout
 * and no granularity around where in the handshake it was hanging. We now:
 *  - parse + validate the URI up front (fail fast on missing relays)
 *  - send connect() with a 30s budget (signer push notifications wake apps)
 *  - send get_public_key() with a separate 10s budget
 *  - bridge nostr-tools' signer into NDK via the existing BunkerSignerWrapper
 *  - report stage transitions so the UI can show actionable progress
 */
export async function connectWithBunker(
  bunkerUri: string,
  localSignerKey?: string,
  options: ConnectWithBunkerOptions = {},
): Promise<{ user: NDKUser; localKey: string }> {
  const { onStage } = options;
  const ndk = getNDK();

  onStage?.("parsing");
  const bp = await parseBunkerInput(bunkerUri);
  if (!bp) {
    throw new Error("Invalid bunker URL. Generate a new one in your signer.");
  }
  if (bp.relays.length === 0) {
    throw new Error(
      "Bunker URL is missing relay info. Generate a new one in your signer.",
    );
  }

  const secretKey = localSignerKey
    ? hexToBytes(localSignerKey)
    : generateSecretKey();

  onStage?.("connecting");
  const pool = newBunkerPool();
  const signer = BunkerSigner.fromBunker(secretKey, bp, {
    pool,
    onauth: (authUrl: string) => {
      onStage?.("auth-url", { authUrl });
    },
  });

  try {
    onStage?.("awaiting-approval");
    // Bunker links come from the signer, so this is the only place to tell it
    // which app is asking. Signers that don't read it ignore it.
    await withTimeout(
      signer.connect(signerAppInfo()),
      30000,
      "Signer approval",
    );
    const userPubkey = await withTimeout(
      signer.getPublicKey(),
      10000,
      "Signer pubkey",
    );

    onStage?.("finalizing");
    if (activeBunker?.pool === pool) activeBunker.signer = signer;
    ndk.signer = new BunkerSignerWrapper(signer, userPubkey, ndk);
    ndk.relayAuthDefaultPolicy = NDKRelayAuthPolicies.signIn({ ndk });

    const user = ndk.getUser({ pubkey: userPubkey });
    currentUser = user;

    // Load user's NIP-65 relays immediately in parallel with profile fetch
    loadUserRelays(user.pubkey).catch((err) =>
      console.warn("Failed to load user relays:", err),
    );

    try {
      await withTimeout(user.fetchProfile(), 10000, "Profile fetch");
    } catch (err) {
      console.warn("Failed to fetch profile:", err);
    }

    return { user, localKey: bytesToHex(secretKey) };
  } catch (err) {
    // Close the signer and its relay sockets on a failed handshake.
    try {
      await signer.close();
    } catch {
      // ignore
    }
    if (activeBunker?.pool === pool) closeActiveBunker();
    else pool.destroy();
    throw err;
  }
}

// The remote signer in use (or being connected). nostr-tools gives each
// BunkerSigner its own relay pool, and closing the signer doesn't close those
// sockets, so we own the pool and destroy it ourselves.
let activeBunker: { signer: BunkerSigner | null; pool: SimplePool } | null =
  null;

function closeActiveBunker(): void {
  const bunker = activeBunker;
  activeBunker = null;
  if (!bunker) return;
  bunker.signer?.close().catch(() => {});
  try {
    bunker.pool.destroy();
  } catch {
    // ignore
  }
}

function newBunkerPool(): SimplePool {
  closeActiveBunker();
  const pool = new SimplePool();
  activeBunker = { signer: null, pool };
  return pool;
}

let nostrConnectAbort: AbortController | null = null;

/** Stop waiting for a nostrconnect (QR) sign-in and close its sockets. */
export function cancelNostrConnectSession(): void {
  nostrConnectAbort?.abort("canceled");
  nostrConnectAbort = null;
  activeNostrConnectSession = null;
  if (!currentUser) closeActiveBunker();
}

// Store for active nostrconnect session
let activeNostrConnectSession: {
  uri: string;
  secretKey: Uint8Array;
  secret: string;
} | null = null;

/**
 * Generate a nostrconnect:// URI for remote signer to scan
 * Returns the URI and local signer key for later use
 */
export function generateNostrConnectURI(): {
  uri: string;
  localKeyHex: string;
  secret: string;
} {
  // Generate a local keypair for this connection
  const secretKey = generateSecretKey();
  const clientPubkey = getPublicKey(secretKey);
  const secret = bytesToHex(generateSecretKey()).substring(0, 16);

  // Use specific relays for nostrconnect - primal first for Primal app compatibility
  const nostrConnectRelays = [
    "wss://relay.primal.net",
    "wss://relay.damus.io",
    "wss://nos.lol",
  ];

  const uri = createNostrConnectURI({
    clientPubkey,
    relays: nostrConnectRelays,
    secret,
    ...signerAppInfo(),
  });

  // Store session for later use
  activeNostrConnectSession = { uri, secretKey, secret };

  return {
    uri,
    localKeyHex: bytesToHex(secretKey),
    secret,
  };
}

/**
 * Wait for a nostrconnect response from remote signer using nostr-tools BunkerSigner
 */
export async function waitForNostrConnect(
  _localKeyHex: string,
  _expectedSecret: string,
  timeoutMs: number = 120000,
): Promise<{
  user: NDKUser;
  remotePubkey: string;
  bunkerPointer: BunkerPointer;
}> {
  const ndk = getNDK();

  if (!activeNostrConnectSession) {
    throw new Error("No active nostrconnect session");
  }

  const { uri, secretKey } = activeNostrConnectSession;

  // Use nostr-tools BunkerSigner.fromURI which properly handles the nostrconnect flow.
  // An abort signal (rather than a plain timeout) lets cancelNostrConnect stop it.
  const pool = newBunkerPool();
  const abort = new AbortController();
  nostrConnectAbort = abort;
  const timer = setTimeout(() => abort.abort("timeout"), timeoutMs);
  let bunkerSigner: BunkerSigner;
  try {
    bunkerSigner = await BunkerSigner.fromURI(
      secretKey,
      uri,
      { pool },
      abort.signal,
    );
  } catch (err) {
    if (activeBunker?.pool === pool) closeActiveBunker();
    throw abort.signal.aborted && abort.signal.reason === "timeout"
      ? new Error("Timed out waiting for the signer")
      : err;
  } finally {
    clearTimeout(timer);
    if (nostrConnectAbort === abort) nostrConnectAbort = null;
  }
  if (activeBunker?.pool === pool) activeBunker.signer = bunkerSigner;

  // Get the user's public key from the remote signer
  const userPubkey = await bunkerSigner.getPublicKey();
  const remotePubkey = bunkerSigner.bp.pubkey;

  // Create a custom NDK signer that wraps the BunkerSigner
  ndk.signer = new BunkerSignerWrapper(bunkerSigner, userPubkey, ndk);
  ndk.relayAuthDefaultPolicy = NDKRelayAuthPolicies.signIn({ ndk });

  // Get the user
  const user = ndk.getUser({ pubkey: userPubkey });
  currentUser = user;

  // Load user's NIP-65 relays immediately in parallel with profile fetch
  loadUserRelays(user.pubkey).catch((err) =>
    console.warn("Failed to load user relays:", err),
  );

  try {
    await withTimeout(user.fetchProfile(), 10000, "Profile fetch");
  } catch (err) {
    console.warn("Failed to fetch profile:", err);
  }

  // Clear the session
  activeNostrConnectSession = null;

  return { user, remotePubkey, bunkerPointer: bunkerSigner.bp };
}

/**
 * Custom NDK signer that wraps a nostr-tools BunkerSigner
 */
class BunkerSignerWrapper {
  private bunkerSigner: BunkerSigner;
  private ndkInstance: NDK;
  private _pubkey: string;
  private _user: NDKUser | null = null;

  constructor(bunkerSigner: BunkerSigner, userPubkey: string, ndk: NDK) {
    this.bunkerSigner = bunkerSigner;
    this._pubkey = userPubkey;
    this.ndkInstance = ndk;
    // Initialize _user immediately
    this._user = ndk.getUser({ pubkey: userPubkey });
  }

  // Required by NDKSigner interface - getter
  get pubkey(): string {
    return this._pubkey;
  }

  // Required by NDKSigner interface - getter
  get userSync(): NDKUser {
    if (!this._user) {
      this._user = this.ndkInstance.getUser({ pubkey: this._pubkey });
    }
    return this._user;
  }

  // Required by NDKSigner interface
  toPayload(): string {
    return JSON.stringify({
      type: "nip46-bunker",
      pubkey: this._pubkey,
      bunkerPubkey: this.bunkerSigner.bp.pubkey,
      relays: this.bunkerSigner.bp.relays,
    });
  }

  async blockUntilReady(): Promise<NDKUser> {
    if (!this._user) {
      this._user = this.ndkInstance.getUser({ pubkey: this._pubkey });
    }
    return this._user;
  }

  async user(): Promise<NDKUser> {
    if (!this._user) {
      this._user = this.ndkInstance.getUser({ pubkey: this._pubkey });
    }
    return this._user;
  }

  async sign(event: NostrEvent): Promise<string> {
    const eventTemplate = {
      kind: event.kind!,
      content: event.content!,
      tags: event.tags! as string[][],
      created_at: event.created_at!,
    };
    const signed = await this.bunkerSigner.signEvent(eventTemplate);
    return signed.sig;
  }

  async encrypt(
    recipient: NDKUser,
    value: string,
    scheme: "nip44" | "nip04" = "nip44",
  ): Promise<string> {
    if (scheme === "nip04") {
      return this.bunkerSigner.nip04Encrypt(recipient.pubkey, value);
    }
    return this.bunkerSigner.nip44Encrypt(recipient.pubkey, value);
  }

  async decrypt(
    sender: NDKUser,
    value: string,
    scheme: "nip44" | "nip04" = "nip44",
  ): Promise<string> {
    if (scheme === "nip04") {
      return this.bunkerSigner.nip04Decrypt(sender.pubkey, value);
    }
    return this.bunkerSigner.nip44Decrypt(sender.pubkey, value);
  }
}

/**
 * Get the currently logged in user
 */
export function getCurrentUser(): NDKUser | null {
  return currentUser;
}

/**
 * Set the current user (for fast session restore)
 */
export function setCurrentUser(user: NDKUser | null): void {
  currentUser = user;
}

/**
 * Check if user is connected
 */
export function isConnected(): boolean {
  return currentUser !== null && ndkInstance !== null;
}

/**
 * Parse NIP-65 (kind 10002) tags into read (inbox), write (outbox), and combined lists.
 * Per NIP-65:
 * - No marker => both read and write
 * - "read" => read (inbox) only — where others should publish events tagging this user
 * - "write" => write (outbox) only — where this user publishes their own events
 */
export function parseNip65RelayList(tags: string[][]): UserRelayList {
  const readSet = new Set<string>();
  const writeSet = new Set<string>();

  for (const tag of tags) {
    if (tag[0] !== "r" || !tag[1]) continue;
    const normalized = normalizeRelayUrl(tag[1]);
    if (!isAllowedRelayUrl(normalized)) {
      continue;
    }

    const permission = tag[2]?.trim().toLowerCase();
    if (!permission) {
      readSet.add(normalized);
      writeSet.add(normalized);
    } else if (permission === "read") {
      readSet.add(normalized);
    } else if (permission === "write") {
      writeSet.add(normalized);
    }
  }

  const read = Array.from(readSet);
  const write = Array.from(writeSet);
  const all = mergeRelayUrls(read, write);
  return { read, write, all };
}

/**
 * Fetch a user's full NIP-65 relay list (read + write) from Nostr (kind:10002).
 * Queries metadata indexers (like purplepag.es) in addition to general relays.
 */
export async function fetchUserRelays(pubkey: string): Promise<UserRelayList> {
  const cached = userRelayCache.get(pubkey);
  if (cached) {
    const age = Date.now() - cached.fetchedAt;
    const ttl =
      cached.list.all.length > 0
        ? USER_RELAY_CACHE_TTL_MS
        : EMPTY_RELAY_LIST_CACHE_TTL_MS;
    if (age < ttl) return cached.list;
    // Stale but usable: answer now and refresh in the background, so a move
    // doesn't wait on a relay-list lookup that rarely changes anything.
    if (cached.list.all.length > 0) {
      void refreshUserRelays(pubkey);
      return cached.list;
    }
  }
  return refreshUserRelays(pubkey);
}

const relayListRefreshes = new Map<string, Promise<UserRelayList>>();

/**
 * Look up the relay lists of everyone in `pubkeys` we know nothing about yet,
 * in one query instead of one per person. People already cached (even stale)
 * are skipped; fetchUserRelays refreshes those in the background.
 */
export async function prefetchUserRelays(pubkeys: string[]): Promise<void> {
  const missing = Array.from(new Set(pubkeys.filter(Boolean))).filter(
    (pk) => !userRelayCache.get(pk) && !relayListRefreshes.has(pk),
  );
  if (missing.length === 0) return;

  const batch = (async () => {
    try {
      const events = await fetchEvents(
        { kinds: [RELAY_LIST_KIND], authors: missing, limit: missing.length * 3 },
        {
          relayUrls: mergeRelayUrls(getRelayUrls(), DEFAULT_RELAYS, METADATA_RELAYS),
          timeoutMs: 4000,
          relayReadyWaitMs: 500,
        },
      );
      const latest = new Map<string, (typeof events)[number]>();
      for (const ev of events) {
        const prev = latest.get(ev.pubkey);
        if (!prev || (ev.created_at || 0) > (prev.created_at || 0)) latest.set(ev.pubkey, ev);
      }
      const now = Date.now();
      for (const pk of missing) {
        const ev = latest.get(pk);
        userRelayCache.set(pk, {
          list: ev ? parseNip65RelayList(ev.tags) : { read: [], write: [], all: [] },
          fetchedAt: now,
        });
      }
    } catch (error) {
      console.warn("Batched relay list lookup failed:", error);
    }
  })();

  // Anyone asking for one of these lists meanwhile waits for this batch.
  for (const pk of missing) {
    const one = batch.then(
      () => userRelayCache.get(pk)?.list ?? { read: [], write: [], all: [] },
    );
    relayListRefreshes.set(pk, one);
    void one.finally(() => {
      if (relayListRefreshes.get(pk) === one) relayListRefreshes.delete(pk);
    });
  }
  await batch;
}

function refreshUserRelays(pubkey: string): Promise<UserRelayList> {
  const inFlight = relayListRefreshes.get(pubkey);
  if (inFlight) return inFlight;
  const request = loadUserRelaysFromNostr(pubkey).finally(() => {
    relayListRefreshes.delete(pubkey);
  });
  relayListRefreshes.set(pubkey, request);
  return request;
}

async function loadUserRelaysFromNostr(
  pubkey: string,
): Promise<UserRelayList> {
  try {
    const events = await fetchEvents(
      {
        kinds: [RELAY_LIST_KIND],
        authors: [pubkey],
        limit: 5,
      },
      {
        relayUrls: mergeRelayUrls(getRelayUrls(), DEFAULT_RELAYS, METADATA_RELAYS),
        timeoutMs: 6000,
      },
    );

    if (events.length === 0) {
      const empty = { read: [], write: [], all: [] };
      userRelayCache.set(pubkey, { list: empty, fetchedAt: Date.now() });
      return empty;
    }

    const latest = events.sort(
      (a, b) => (b.created_at || 0) - (a.created_at || 0),
    )[0];
    const parsed = parseNip65RelayList(latest.tags);

    userRelayCache.set(pubkey, { list: parsed, fetchedAt: Date.now() });
    return parsed;
  } catch (error) {
    console.error("Failed to fetch relay list from Nostr:", error);
    return userRelayCache.get(pubkey)?.list ?? { read: [], write: [], all: [] };
  }
}

/**
 * Fetch user's NIP-65 READ (inbox) relays — where events tagging this user should be published.
 */
export async function fetchUserReadRelays(pubkey: string): Promise<string[]> {
  const relays = await fetchUserRelays(pubkey);
  return relays.read;
}

/**
 * Fetch user's NIP-65 WRITE (outbox) relays — where this user publishes their events.
 */
export async function fetchUserWriteRelays(pubkey: string): Promise<string[]> {
  const relays = await fetchUserRelays(pubkey);
  return relays.write;
}

/**
 * Fetch user's NIP-65 relay list (both read and write relays).
 * Preserves backwards compatibility while ensuring read (inbox) relays are never dropped.
 */
export async function fetchUserRelayList(pubkey: string): Promise<string[]> {
  const relays = await fetchUserRelays(pubkey);
  return relays.all;
}

/**
 * Get expanded relay list combining user relays with defaults
 * Prioritizes core game relays and user relays, fills remaining slots with defaults.
 */
export function getExpandedRelayList(
  userRelays: string[],
  maxRelays: number = 14,
): string[] {
  const relaySet = new Set<string>();
  const pinnedRelays = DEFAULT_RELAYS.slice(0, 3);

  // Always include core game relays so existing games stay visible
  for (const relay of pinnedRelays) {
    relaySet.add(normalizeRelayUrl(relay));
  }

  // Add user relays next (more likely to have user's data & invites)
  for (const relay of userRelays) {
    if (relaySet.size >= maxRelays) break;
    const normalized = normalizeRelayUrl(relay);
    if (isAllowedRelayUrl(normalized)) {
      relaySet.add(normalized);
    }
  }

  // Fill remaining slots with default relays
  for (const relay of DEFAULT_RELAYS) {
    if (relaySet.size >= maxRelays) break;
    relaySet.add(normalizeRelayUrl(relay));
  }

  return Array.from(relaySet);
}

/**
 * Build a comprehensive discovery relay list for one or more pubkeys,
 * combining the current pool, DEFAULT_RELAYS, and each pubkey's NIP-65 read + write relays.
 */
export async function getDiscoveryRelayUrls(
  pubkeys: string[] = [],
): Promise<string[]> {
  const uniquePubkeys = Array.from(new Set(pubkeys.filter(Boolean)));
  if (uniquePubkeys.length > 1) await prefetchUserRelays(uniquePubkeys);
  const relayGroups = await Promise.all(
    uniquePubkeys.map(async (pubkey) => {
      try {
        const userRelays = await fetchUserRelays(pubkey);
        return getExpandedRelayList(
          mergeRelayUrls(userRelays.read, userRelays.write),
        );
      } catch {
        return [];
      }
    }),
  );

  return mergeRelayUrls(getRelayUrls(), DEFAULT_RELAYS, ...relayGroups);
}

/**
 * Add relays to NDK pool dynamically (in parallel so one slow relay doesn't block others)
 */
// ── Core vs. temporary relays ─────────────────────────────────────────────
//
// "Core" relays are the ones the app deliberately keeps for the session: the
// defaults, and the user's capped NIP-65 list. Everything
// else in NDK's pool is temporary (opponents' inboxes, metadata indexers,
// outbox-model author relays) and comes and goes.

const coreRelayUrls = new Set<string>();

/** Remember relays as the user's own for this session. */
export function markCoreRelays(urls: string[]): void {
  for (const url of urls) {
    const normalized = normalizeRelayUrl(url);
    if (normalized) coreRelayUrls.add(normalized);
  }
}

/** The user's own relays for this session (defaults, NIP-65). */
export function getCoreRelayUrls(): string[] {
  return Array.from(coreRelayUrls).sort();
}

function findPoolRelay(ndk: NDK, url: string): NDKRelay | undefined {
  const target = normalizeRelayUrl(url);
  for (const relay of ndk.pool.relays.values()) {
    if (normalizeRelayUrl(relay.url) === target) return relay;
  }
  return undefined;
}

// Ceiling for the whole relay pool. The user's own relays always get in; other
// relays (opponents' inboxes, indexers, lookups) only fill what's left, and any
// one request may add at most a few new ones. Each relay is a WebSocket, and
// Chrome shares its socket limits across every tab and extension (signers
// included), so an oversized pool can starve other apps.
const MAX_POOL_RELAYS = 30;
const MAX_NEW_TEMPORARY_PER_REQUEST = 8;

/**
 * Trim a relay list so it can't push the pool past its limits. Relays already
 * in the pool and the user's own relays are always kept.
 */
export function limitRelayUrls(urls: string[]): string[] {
  const merged = mergeRelayUrls(urls);
  if (!ndkInstance) return merged;
  const inPool = new Set(
    Array.from(ndkInstance.pool.relays.values()).map((r) =>
      normalizeRelayUrl(r.url),
    ),
  );
  let budget = Math.min(
    MAX_NEW_TEMPORARY_PER_REQUEST,
    Math.max(0, MAX_POOL_RELAYS - inPool.size),
  );
  return merged.filter((url) => {
    if (inPool.has(url) || coreRelayUrls.has(url)) return true;
    if (budget > 0) {
      budget--;
      return true;
    }
    return false;
  });
}

const BACKGROUND_TRIM_DELAY_MS = 60_000;
let backgroundTrimTimer: ReturnType<typeof setTimeout> | null = null;

/** Drop every relay that isn't one of the user's own. */
function dropTemporaryRelays(): void {
  if (!ndkInstance) return;
  for (const relay of Array.from(ndkInstance.pool.relays.values())) {
    if (!coreRelayUrls.has(normalizeRelayUrl(relay.url))) {
      ndkInstance.pool.removeRelay(relay.url);
    }
  }
}

/**
 * While the tab is in the background, keep only the user's own relays: after a
 * minute hidden, temporary relays are closed. They're added back on demand.
 */
function watchTabVisibility(): void {
  if (typeof document === "undefined") return;
  document.addEventListener("visibilitychange", () => {
    if (backgroundTrimTimer) {
      clearTimeout(backgroundTrimTimer);
      backgroundTrimTimer = null;
    }
    if (document.visibilityState === "hidden") {
      backgroundTrimTimer = setTimeout(
        dropTemporaryRelays,
        BACKGROUND_TRIM_DELAY_MS,
      );
    }
  });
}

/**
 * NDK drops a temporary relay 30s after it was added, even while a long-lived
 * subscription still depends on it. Cancel that timer so the relay stays.
 */
function cancelTemporaryRemoval(ndk: NDK, relay: NDKRelay): void {
  const timers = (
    ndk.pool as unknown as {
      temporaryRelayTimers?: Map<string, ReturnType<typeof setTimeout>>;
    }
  ).temporaryRelayTimers;
  const timer = timers?.get(relay.url);
  if (timer) {
    clearTimeout(timer);
    timers?.delete(relay.url);
  }
}

// Relays held by live subscriptions. NDK would drop a temporary relay 30s
// after adding it even while a subscription uses it, then the subscription's
// next restart re-adds it: a reconnect every cycle. A held relay stays until
// its last holder releases it, plus a short grace period so a subscription
// restarting (e.g. the game's 45s heartbeat) doesn't drop and re-open it.
const relayHolds = new Map<string, number>();
const relayReleaseTimers = new Map<string, ReturnType<typeof setTimeout>>();
const RELAY_RELEASE_GRACE_MS = 30_000;

function holdRelays(ndk: NDK, relays: Iterable<NDKRelay>): () => void {
  const urls: string[] = [];
  for (const relay of relays) {
    const url = normalizeRelayUrl(relay.url);
    if (coreRelayUrls.has(url)) continue;
    cancelTemporaryRemoval(ndk, relay);
    const pending = relayReleaseTimers.get(url);
    if (pending) {
      clearTimeout(pending);
      relayReleaseTimers.delete(url);
    }
    relayHolds.set(url, (relayHolds.get(url) ?? 0) + 1);
    urls.push(url);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const url of urls) {
      const remaining = (relayHolds.get(url) ?? 1) - 1;
      if (remaining > 0) {
        relayHolds.set(url, remaining);
        continue;
      }
      relayHolds.delete(url);
      relayReleaseTimers.set(
        url,
        setTimeout(() => {
          relayReleaseTimers.delete(url);
          if (relayHolds.has(url) || coreRelayUrls.has(url)) return;
          const relay = ndkInstance ? findPoolRelay(ndkInstance, url) : undefined;
          if (relay) ndkInstance?.pool.removeRelay(relay.url);
        }, RELAY_RELEASE_GRACE_MS),
      );
    }
  };
}

export async function addRelaysToPool(relays: string[]): Promise<void> {
  const ndk = getNDK();
  markCoreRelays(relays);
  // Relays already in the pool as temporaries must not expire now that the
  // user's list includes them.
  for (const url of mergeRelayUrls(relays)) {
    const relay = findPoolRelay(ndk, url);
    if (relay) cancelTemporaryRemoval(ndk, relay);
  }
  const existingNormalized = new Set(
    Array.from(ndk.pool.relays.values()).map((r) => normalizeRelayUrl(r.url)),
  );

  const toAdd = mergeRelayUrls(relays).filter(
    (normalized) => !existingNormalized.has(normalized),
  );

  if (toAdd.length === 0) return;

  await Promise.allSettled(
    toAdd.map(async (normalized) => {
      try {
        const ndkRelay = ndk.pool.getRelay(normalized, true);
        if (ndkRelay && !isRelayConnected(ndkRelay)) {
          await withTimeout(
            ndkRelay.connect(),
            5000,
            `Connect relay ${normalized}`,
          );
        }
      } catch (error) {
        console.warn(`Failed to connect to relay ${normalized}:`, error);
      }
    }),
  );
}

/**
 * Load and connect to user's NIP-65 relays (both read/inbox and write/outbox) after login.
 * Notifies listeners when new relays are added so lobby queries/subscriptions can refresh.
 */
export async function loadUserRelays(pubkey: string): Promise<string[]> {
  const userRelays = await fetchUserRelays(pubkey);
  const combinedUserRelays = mergeRelayUrls(userRelays.read, userRelays.write);

  if (combinedUserRelays.length > 0) {
    console.log("Found user relays (NIP-65):", userRelays);
    const expandedRelays = getExpandedRelayList(combinedUserRelays);
    console.log("Expanded relays (NIP-65 + defaults):", expandedRelays);
    await addRelaysToPool(expandedRelays);
    notifyUserRelaysLoaded(pubkey, expandedRelays);
    return expandedRelays;
  }

  console.log("No NIP-65 relays found, using defaults");
  return DEFAULT_RELAYS;
}

/**
 * Clear relay cache (call on logout)
 */
export function clearRelayCache(): void {
  userRelayCache.clear();
}

/**
 * Forget the previous account's relays on logout, keeping only the defaults
 * NDK was started with.
 */
export function resetCoreRelays(): void {
  coreRelayUrls.clear();
  markCoreRelays(ndkInstance?.explicitRelayUrls ?? DEFAULT_RELAYS);
}

/**
 * Get count of connected relays
 */
export function getConnectedRelayCount(): number {
  if (!ndkInstance) return 0;
  try {
    return ndkInstance.pool.connectedRelays().length;
  } catch {
    return 0;
  }
}

/**
 * Connected relays split into the user's own (core) and temporary ones
 * (opponents' inboxes, indexers, outbox lookups).
 */
export function getConnectedRelayBreakdown(): {
  core: number;
  temporary: number;
} {
  if (!ndkInstance) return { core: 0, temporary: 0 };
  try {
    let core = 0;
    let temporary = 0;
    for (const relay of ndkInstance.pool.connectedRelays()) {
      if (coreRelayUrls.has(normalizeRelayUrl(relay.url))) core++;
      else temporary++;
    }
    return { core, temporary };
  } catch {
    return { core: 0, temporary: 0 };
  }
}

/**
 * Get relay URLs currently in the NDK pool
 */
export function getRelayUrls(): string[] {
  if (!ndkInstance) return [];
  try {
    return Array.from(ndkInstance.pool.relays.keys()).sort();
  } catch {
    return [];
  }
}

/**
 * Get connected relay URLs
 */
export function getConnectedRelayUrls(): string[] {
  if (!ndkInstance) return [];
  try {
    return ndkInstance.pool
      .connectedRelays()
      .map((relay) => relay.url)
      .filter(Boolean)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Disconnect from relays
 */
export function disconnect(): void {
  endSignerCheck();
  if (ndkInstance) {
    // NDK doesn't have a direct disconnect, but we can clear our references
    currentUser = null;
    ndkInstance.signer = undefined;
  }
  closeActiveBunker();
  // Clear relay cache on disconnect
  clearRelayCache();
  resetCoreRelays();
}

/**
 * Subscribe to events matching a filter.
 * Optionally accepts explicit relayUrls so subscriptions also reach opponent/NIP-65 relays.
 */
export function subscribeToEvents(
  filter: NDKFilter,
  onEvent: (event: NDKEvent) => void,
  onEose?: () => void,
  options: { relayUrls?: string[] } = {},
): { unsubscribe: () => void } {
  const ndk = getNDK();
  const relaySet =
    options.relayUrls && options.relayUrls.length > 0
      ? NDKRelaySet.fromRelayUrls(limitRelayUrls(options.relayUrls), ndk, true)
      : undefined;

  // Keep this live subscription's extra relays from expiring under it.
  const releaseRelays = relaySet
    ? holdRelays(ndk, relaySet.relays)
    : () => {};

  const subscription = ndk.subscribe(filter, {
    closeOnEose: false,
    ...(relaySet ? { relaySet } : {}),
  });

  subscription.on("event", onEvent);
  if (onEose) {
    subscription.on("eose", onEose);
  }

  return {
    unsubscribe: () => {
      subscription.stop();
      releaseRelays();
    },
  };
}

/**
 * Fetch events matching a filter (one-time query)
 */
const FETCH_EVENTS_TIMEOUT_MS = 6000;
const RELAY_READY_WAIT_MS = 2000;

/**
 * Fetch events matching a filter (one-time query)
 * Uses a timeout to avoid hanging if relays never send EOSE.
 *
 * When `relayUrls` is provided, we briefly wait for newly-added/connecting relays
 * in that relay set to complete their handshake before subscribing. Otherwise
 * NDK's EOSE heuristic counts only already-connected relays and can terminate the
 * subscription within ~50ms before opponent or NIP-65 relays even open.
 */
export async function fetchEvents(
  filter: NDKFilter,
  options: {
    relayUrls?: string[];
    timeoutMs?: number;
    /**
     * Max ms to wait for not-yet-connected relays when at least one relay in
     * the set is already connected (defaults to RELAY_READY_WAIT_MS).
     */
    relayReadyWaitMs?: number;
    /**
     * Ignore NDK's grouped EOSE (fires once >=2 relays / >=50% answered) and
     * keep collecting until EVERY connected relay answered (EOSE or CLOSED) or
     * the timeout hits. Use for lookups where a slower relay may hold the only
     * copy (e.g. wallet backups). Never rejects: on timeout it returns whatever
     * was collected so one hung relay can't discard other relays' results.
     */
    waitForAllRelays?: boolean;
    /**
     * With `waitForAllRelays`: once the first relay has answered, wait at most
     * this long for the rest, so one hung relay can't hold the result until
     * the full timeout. Omit to wait for every relay (up to `timeoutMs`).
     */
    graceAfterFirstAnswerMs?: number;
  } = {},
): Promise<NDKEvent[]> {
  const ndk = await ensureNDK();
  const timeoutMs = options.timeoutMs ?? FETCH_EVENTS_TIMEOUT_MS;
  const normalizedUrls =
    options.relayUrls && options.relayUrls.length > 0
      ? mergeRelayUrls(options.relayUrls)
      : [];

  const relaySet =
    normalizedUrls.length > 0
      ? NDKRelaySet.fromRelayUrls(limitRelayUrls(normalizedUrls), ndk, true)
      : undefined;

  if (relaySet) {
    const alreadyConnected = Array.from(relaySet.relays).some(isRelayConnected);
    const readyWait = alreadyConnected
      ? (options.relayReadyWaitMs ?? RELAY_READY_WAIT_MS)
      : 3000;
    await waitForRelaySetReady(relaySet, readyWait);
  }

  // Relays expected to answer (only those connected when the query starts).
  const expectedRelays = new Set(
    (relaySet
      ? Array.from(relaySet.relays)
      : Array.from(ndk.pool.relays.values())
    )
      .filter(isRelayConnected)
      .map((r) => normalizeRelayUrl(r.url)),
  );

  return new Promise((resolve) => {
    const events = new Map<string, NDKEvent>();
    const closedRelays = new Set<string>();
    const subscription = ndk.subscribe(filter, {
      closeOnEose: !options.waitForAllRelays,
      ...(relaySet ? { relaySet } : {}),
    });
    let settled = false;
    let pollId: ReturnType<typeof setInterval> | undefined;
    let graceId: ReturnType<typeof setTimeout> | undefined;

    const finalize = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      if (pollId) clearInterval(pollId);
      if (graceId) clearTimeout(graceId);
      subscription.stop();
      resolve(Array.from(events.values()));
    };

    const timeoutId = setTimeout(() => {
      // Timed out waiting for EOSE — return whatever we have
      finalize();
    }, timeoutMs);

    subscription.on("event", (event: NDKEvent) => {
      const dedupKey =
        typeof event.deduplicationKey === "function"
          ? event.deduplicationKey()
          : event.id;
      const existing = events.get(dedupKey);
      if (!existing || (event.created_at || 0) >= (existing.created_at || 0)) {
        events.set(dedupKey, event);
      }
    });

    if (options.waitForAllRelays) {
      const allAnswered = () => {
        // Nothing connected yet: keep collecting until the timeout.
        if (expectedRelays.size === 0) return false;
        const eosed = new Set(
          Array.from(subscription.eosesSeen ?? []).map((r) =>
            normalizeRelayUrl(r.url),
          ),
        );
        if (
          options.graceAfterFirstAnswerMs !== undefined &&
          !graceId &&
          (eosed.size > 0 || closedRelays.size > 0)
        ) {
          graceId = setTimeout(finalize, options.graceAfterFirstAnswerMs);
        }
        for (const url of expectedRelays) {
          if (!eosed.has(url) && !closedRelays.has(url)) return false;
        }
        return true;
      };
      subscription.on("closed", (relay: NDKRelay) => {
        closedRelays.add(normalizeRelayUrl(relay.url));
        if (allAnswered()) finalize();
      });
      // NDK has no per-relay EOSE event; poll its per-relay set.
      pollId = setInterval(() => {
        if (allAnswered()) finalize();
      }, 100);
    } else {
      subscription.on("eose", () => {
        finalize();
      });
    }
  });
}

/**
 * Fetch the user's own events (e.g. NIP-78 wallet backups) from every place
 * they are likely stored: the current pool, the user's NIP-65 write (outbox)
 * relays, and DEFAULT_RELAYS. Waits for every connected relay to answer, but
 * never rejects: a hung or auth-gated relay only delays the result up to
 * `timeoutMs` and can't discard what other relays returned.
 */
export async function fetchOwnEvents(
  pubkey: string,
  filter: NDKFilter,
  options: { timeoutMs?: number; graceAfterFirstAnswerMs?: number } = {},
): Promise<NDKEvent[]> {
  const ownFilter: NDKFilter = { ...filter, authors: [pubkey] };
  const fetchOptions = {
    timeoutMs: options.timeoutMs ?? 10000,
    graceAfterFirstAnswerMs: options.graceAfterFirstAnswerMs ?? 4000,
    waitForAllRelays: true,
  };

  const baseUrls = mergeRelayUrls(getCoreRelayUrls(), DEFAULT_RELAYS);
  const baseSet = new Set(baseUrls.map(normalizeRelayUrl));

  // Query the pool + defaults right away; look up the user's outbox relays in
  // parallel (usually cached after login) and query any extra ones.
  const [baseEvents, outboxEvents] = await Promise.all([
    fetchEvents(ownFilter, { ...fetchOptions, relayUrls: baseUrls }),
    fetchUserRelays(pubkey)
      .then((userRelays) => {
        const extra = userRelays.write.filter(
          (url) => !baseSet.has(normalizeRelayUrl(url)),
        );
        return extra.length > 0
          ? fetchEvents(ownFilter, { ...fetchOptions, relayUrls: extra })
          : [];
      })
      .catch(() => [] as NDKEvent[]),
  ]);

  // Merge, keeping the newest version of each replaceable event.
  const merged = new Map<string, NDKEvent>();
  for (const event of [...baseEvents, ...outboxEvents]) {
    const key =
      typeof event.deduplicationKey === "function"
        ? event.deduplicationKey()
        : event.id;
    const existing = merged.get(key);
    if (!existing || (event.created_at || 0) > (existing.created_at || 0)) {
      merged.set(key, event);
    }
  }
  return Array.from(merged.values());
}

/**
 * Publish to every relay in the set, but resolve as soon as the first relay
 * acknowledges. NDK's own publish waits for every relay to answer or time out,
 * so a single dead relay would hold the caller for the full timeout. The rest
 * of the relays keep receiving the event in the background.
 */
function publishUntilFirstAck(
  event: NDKEvent,
  relaySet: NDKRelaySet,
  timeoutMs: number,
  /** Called once every relay has answered or timed out, if any accepted. */
  onAllAnswered?: (accepted: Set<NDKRelay>) => void,
): Promise<Set<NDKRelay>> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAck = (relay: NDKRelay) => {
      if (settled) return;
      settled = true;
      event.off("relay:published", onAck);
      resolve(new Set([relay]));
    };
    event.on("relay:published", onAck);
    event
      .publish(relaySet, timeoutMs)
      .then((relays) => {
        event.off("relay:published", onAck);
        if (relays.size > 0) onAllAnswered?.(relays);
        if (settled) return;
        settled = true;
        resolve(relays);
      })
      .catch((err) => {
        event.off("relay:published", onAck);
        if (settled) return;
        settled = true;
        reject(err);
      });
  });
}

// A signer that never answers (a closed extension popup, a phone that never
// shows the request) would otherwise hang the action forever. Long enough to
// approve on a phone.
export const SIGNER_TIMEOUT_MS = 60_000;

/**
 * A note's tags with one lowercase `t` tag per hashtag: existing `t` tags
 * lowercased, the text's hashtags added, duplicates dropped.
 */
export function withNoteHashtags(tags: string[][], content: string): string[][] {
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const t of [...tags, ...hashtagTags(content)]) {
    if (t[0] !== "t" || !t[1]) {
      out.push(t);
      continue;
    }
    const value = t[1].toLowerCase();
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(["t", value, ...t.slice(2)]);
  }
  return out;
}

/** Sign an event, failing with a clear error if the signer doesn't respond. */
export async function signWithTimeout(
  event: NDKEvent,
  signer?: NDKSigner,
): Promise<void> {
  // NDK adds a `t` tag for each #hashtag as typed (#WordsWithZaps), next to
  // our lowercase one. Hashtags are lowercase per NIP-24, so on notes we add
  // them ourselves, once each, and tell NDK not to.
  const opts =
    event.kind === 1
      ? { filters: { excludeTypes: ["hashtag" as const] } }
      : undefined;
  if (event.kind === 1) event.tags = withNoteHashtags(event.tags, event.content);
  await withTimeout(
    event.sign(signer, opts),
    SIGNER_TIMEOUT_MS,
    "Signer didn't respond",
  );
}

/** Fewer copies than this on a short relay list, and the wide set gets one too. */
const MIN_COPIES = 2;

/**
 * Publish an event to relays with confirmation and retry.
 * Always targets pool relays + DEFAULT_RELAYS + any additionalRelays (e.g. opponent's
 * NIP-65 inbox relays). Returns once any relay acknowledges; gives relays 5s
 * before retrying.
 *
 * With `onlyRelays`, the event goes to just those relays. If none of them take
 * it, the retries go to the usual wide set; if only one does, the wide set gets
 * a copy in the background, so nothing important rests on a single relay.
 */
export async function publishEvent(
  event: NDKEvent,
  options: {
    maxRetries?: number;
    retryDelayMs?: number;
    timeoutMs?: number;
    additionalRelays?: string[];
    onlyRelays?: string[];
    /** Called with each relay's reason when it doesn't take the event. */
    onRelayFailure?: (url: string, reason: string) => void;
    signer?: NDKSigner;
  } = {},
): Promise<Set<NDKRelay>> {
  const {
    maxRetries = 2,
    retryDelayMs = 1500,
    timeoutMs = 5000,
    additionalRelays,
    onlyRelays,
    onRelayFailure,
    signer,
  } = options;
  const ndk = await ensureNDK();
  event.ndk = ndk;
  // Callers may sign ahead (to learn the id early); don't ask the signer twice.
  if (!event.sig) await signWithTimeout(event, signer);

  // The wide set: pool relays, DEFAULT_RELAYS, and any additionalRelays
  const wideRelaySet = () => {
    const poolRelayUrls = Array.from(ndk.pool.relays.values()).map((r) => r.url);
    const allRelayUrls = mergeRelayUrls(
      poolRelayUrls,
      DEFAULT_RELAYS,
      onlyRelays,
      additionalRelays,
    );
    return NDKRelaySet.fromRelayUrls(limitRelayUrls(allRelayUrls), ndk, true);
  };
  const short = Boolean(onlyRelays && onlyRelays.length > 0);
  let relaySet = short
    ? NDKRelaySet.fromRelayUrls(limitRelayUrls(onlyRelays ?? []), ndk, true)
    : wideRelaySet();

  if (onRelayFailure) {
    event.on("relay:publish:failed", (relay: NDKRelay, err: unknown) => {
      onRelayFailure(relay.url, err instanceof Error ? err.message : String(err));
    });
  }
  const topUp = (accepted: Set<NDKRelay>) => {
    if (accepted.size >= MIN_COPIES) return;
    event.publish(wideRelaySet(), timeoutMs).catch(() => {
      // The first relay still has it.
    });
  };

  // No readiness wait: NDK's per-relay publish already waits (within the
  // timeout) for relays that are still connecting.
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      console.warn(
        `[publish] retry ${attempt}/${maxRetries} for event ${event.id}`,
      );
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      if (short && attempt === 1) relaySet = wideRelaySet();
    }

    try {
      const relays = await publishUntilFirstAck(
        event,
        relaySet,
        timeoutMs,
        short && attempt === 0 ? topUp : undefined,
      );
      if (relays.size > 0) {
        if (attempt > 0) {
          console.log(
            `[publish] succeeded on retry ${attempt} with ${relays.size} relay(s)`,
          );
        }
        return relays;
      }
      lastError = new Error("Event published but no relay acknowledged it");
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw new Error(
    `Failed to publish event after ${maxRetries + 1} attempts: ${lastError?.message ?? "unknown error"}`,
  );
}

/**
 * Check whether an account already has a published NIP-65 (kind:10002) relay list.
 *
 * Fail-closed (modeled on Sidecar):
 * - `"published"`   => Relays returned a valid kind:10002 with at least one `r` tag.
 * - `"none"`        => Every connected relay answered (EOSE/CLOSED, at least one EOSE)
 *                      and none returned a kind:10002.
 * - `"unreachable"` => No relays connected, or any connected relay failed to answer
 *                      before the timeout.
 *                      Callers MUST NOT overwrite an account's relay list when unreachable.
 */
export async function checkNip65RelayListStatus(
  pubkey: string,
  options: { force?: boolean; timeoutMs?: number } = {},
): Promise<Nip65LookupResult> {
  const { force = false, timeoutMs = 6000 } = options;

  if (!force) {
    const cached = userRelayCache.get(pubkey);
    if (
      cached &&
      Date.now() - cached.fetchedAt < USER_RELAY_CACHE_TTL_MS &&
      cached.list.all.length > 0
    ) {
      return {
        status: "published",
        relays: cached.list,
        respondedRelays: 1,
      };
    }
  }

  try {
    const ndk = ndkInstance ?? (await initializeNDK());
    // The user's own relays plus defaults and indexers, not the whole pool:
    // temporary relays (opponents' inboxes etc.) would only add ways to stall.
    const relayUrls = mergeRelayUrls(
      getCoreRelayUrls(),
      DEFAULT_RELAYS,
      METADATA_RELAYS,
    );
    const relaySet = NDKRelaySet.fromRelayUrls(limitRelayUrls(relayUrls), ndk, true);

    await waitForRelaySetReady(relaySet, Math.min(3000, timeoutMs));

    const connectedCount = Array.from(relaySet.relays).filter(
      isRelayConnected,
    ).length;

    if (connectedCount === 0) {
      return {
        status: "unreachable",
        relays: { read: [], write: [], all: [] },
        respondedRelays: 0,
      };
    }

    // Only relays that were connected when the query started count toward the
    // "none" verdict. NDK's grouped `eose` fires once >=2 relays / >=50% answer,
    // which is NOT enough to conclude an account has no relay list (a slower
    // indexer such as purplepag.es may still hold it). We therefore track each
    // relay's answer individually and only resolve early once every connected
    // relay has answered.
    const expectedRelays = new Set(
      Array.from(relaySet.relays)
        .filter(isRelayConnected)
        .map((r) => normalizeRelayUrl(r.url)),
    );

    const { events, eoseRelays, answeredRelays } = await new Promise<{
      events: NDKEvent[];
      eoseRelays: Set<string>;
      answeredRelays: Set<string>;
    }>((resolve) => {
      const collected = new Map<string, NDKEvent>();
      const closedRelays = new Set<string>();
      let settled = false;

      const subscription = ndk.subscribe(
        {
          kinds: [RELAY_LIST_KIND],
          authors: [pubkey],
          limit: 5,
        },
        {
          // We stop the subscription ourselves once every relay answered.
          closeOnEose: false,
          relaySet,
        },
      );

      const eoseUrls = () =>
        new Set(
          Array.from(subscription.eosesSeen ?? []).map((r) =>
            normalizeRelayUrl(r.url),
          ),
        );

      const allAnswered = () => {
        const eosed = eoseUrls();
        for (const url of expectedRelays) {
          if (!eosed.has(url) && !closedRelays.has(url)) return false;
        }
        return true;
      };

      const finalize = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        clearInterval(pollId);
        subscription.stop();
        const eosed = eoseUrls();
        resolve({
          events: Array.from(collected.values()),
          eoseRelays: eosed,
          answeredRelays: new Set([...eosed, ...closedRelays]),
        });
      };

      const timeoutId = setTimeout(finalize, timeoutMs);
      // NDK doesn't emit a per-relay EOSE event, so poll its per-relay set.
      const pollId = setInterval(() => {
        if (allAnswered()) finalize();
      }, 100);

      subscription.on("event", (event: NDKEvent) => {
        const dedupKey =
          typeof event.deduplicationKey === "function"
            ? event.deduplicationKey()
            : event.id;
        const existing = collected.get(dedupKey);
        if (
          !existing ||
          (event.created_at || 0) >= (existing.created_at || 0)
        ) {
          collected.set(dedupKey, event);
        }
      });

      subscription.on("closed", (relay: NDKRelay) => {
        closedRelays.add(normalizeRelayUrl(relay.url));
        if (allAnswered()) finalize();
      });
    });

    const everyRelayAnswered = Array.from(expectedRelays).every((url) =>
      answeredRelays.has(url),
    );

    if (events.length > 0) {
      const latest = events.sort(
        (a, b) => (b.created_at || 0) - (a.created_at || 0),
      )[0];
      const parsed = parseNip65RelayList(latest.tags);
      if (parsed.all.length > 0) {
        userRelayCache.set(pubkey, { list: parsed, fetchedAt: Date.now() });
        return {
          status: "published",
          relays: parsed,
          respondedRelays: Math.max(1, connectedCount),
        };
      }
    }

    // Fail closed: "none" requires that every relay connected at query time
    // answered (EOSE or CLOSED) and at least one confirmed via EOSE.
    if (everyRelayAnswered && eoseRelays.size > 0) {
      return {
        status: "none",
        relays: { read: [], write: [], all: [] },
        respondedRelays: connectedCount,
      };
    }

    return {
      status: "unreachable",
      relays: { read: [], write: [], all: [] },
      respondedRelays: 0,
    };
  } catch (error) {
    console.warn("[NIP-65] Failed to check relay list status:", error);
    return {
      status: "unreachable",
      relays: { read: [], write: [], all: [] },
      respondedRelays: 0,
    };
  }
}

export interface PublishNip65Options {
  /** Skip the remote kind:10002 check (ONLY for brand-new locally generated keys). */
  skipExistenceCheck?: boolean;
  /** Explicitly allow replacing an existing kind:10002 relay list. */
  allowOverwrite?: boolean;
  /** Optional explicit signer (used before login completes for new accounts). */
  signer?: NDKSigner;
  /** Optional explicit pubkey matching `signer`. */
  pubkey?: string;
  /** Minimum relays required (defaults to 1). */
  minRelays?: number;
  /** Maximum relays allowed. */
  maxRelays?: number;
}

/**
 * Publish a NIP-65 (kind:10002) relay list event to the chosen relays,
 * DEFAULT_RELAYS, and METADATA_RELAYS (NIP-65 indexers).
 *
 * Safety: Unless `skipExistenceCheck` (brand-new key) or `allowOverwrite` is set,
 * verifies relays answered and confirmed no existing kind:10002 before publishing
 * (fail-closed so a flaky network can never overwrite an existing user's relays).
 */
export async function publishNip65RelayList(
  entries: Nip65RelayEntry[],
  options: PublishNip65Options = {},
): Promise<{ relays: UserRelayList; publishedTo: string[] }> {
  const validationError = validateNip65Entries(entries, {
    min: options.minRelays ?? 1,
    max: options.maxRelays,
  });
  if (validationError) {
    throw new Error(validationError);
  }

  const tags = buildNip65Tags(entries);
  const parsed = parseNip65RelayList(tags);

  const pubkey =
    options.pubkey ??
    (options.signer ? (await options.signer.user()).pubkey : undefined) ??
    getCurrentUser()?.pubkey;

  if (!pubkey) {
    throw new Error("Must be signed in to publish a relay list.");
  }

  if (!options.skipExistenceCheck && !options.allowOverwrite) {
    const existing = await checkNip65RelayListStatus(pubkey, { force: true });
    if (existing.status === "unreachable") {
      throw new Error(
        "Could not verify your existing relay list because relays did not respond. Retry before publishing.",
      );
    }
    if (existing.status === "published") {
      throw new Error(
        "A NIP-65 relay list is already published for this account.",
      );
    }
  }

  const ndk = await ensureNDK();
  const event = new NDKEvent(ndk);
  event.kind = RELAY_LIST_KIND;
  event.content = "";
  event.tags = tags;

  const targetRelays = mergeRelayUrls(
    parsed.all,
    DEFAULT_RELAYS,
    METADATA_RELAYS,
  );
  const publishedRelays = await publishEvent(event, {
    additionalRelays: targetRelays,
    signer: options.signer,
  });

  // Update cache & connect the newly declared relays into the pool immediately
  userRelayCache.set(pubkey, { list: parsed, fetchedAt: Date.now() });
  const expanded = getExpandedRelayList(parsed.all);
  await addRelaysToPool(expanded);
  notifyUserRelaysLoaded(pubkey, expanded);

  return {
    relays: parsed,
    publishedTo: Array.from(publishedRelays).map((r) =>
      normalizeRelayUrl(r.url),
    ),
  };
}

/**
 * Publish initial kind:0 profile metadata for a brand-new account during onboarding.
 */
export async function publishNewAccountProfile(
  displayName: string,
  options: {
    signer: NDKSigner;
    additionalRelays?: string[];
    /** Profile fields besides the name. */
    fields?: Record<string, unknown>;
  },
): Promise<void> {
  const trimmed = displayName.trim();
  if (!trimmed) return;

  const ndk = await ensureNDK();
  const event = new NDKEvent(ndk);
  event.kind = 0;
  event.content = JSON.stringify({
    display_name: trimmed,
    name: trimmed,
    ...options.fields,
  });
  event.tags = [];

  await publishEvent(event, {
    signer: options.signer,
    additionalRelays: mergeRelayUrls(
      options.additionalRelays,
      DEFAULT_RELAYS,
      METADATA_RELAYS,
    ),
  });
}

/**
 * Create a new NDK event
 */
export function createEvent(
  kind: number,
  content: string,
  tags: string[][] = [],
): NDKEvent {
  const ndk = getNDK();
  const event = new NDKEvent(ndk);
  event.kind = kind;
  event.content = content;
  event.tags = tags;
  return event;
}

// Note: Window.nostr type is declared by @nostr-dev-kit/ndk
