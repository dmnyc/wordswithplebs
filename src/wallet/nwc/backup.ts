/**
 * Cross-App NWC Wallet Backup & Restore via Nostr Relays (NIP-78, kind 30078)
 *
 * Writes Words With Zaps' own replaceable event (`d = "wordswithzaps-nwc-backup"`)
 * encrypted with NIP-44 (bare `nostr+walletconnect://...` URI plaintext),
 * so it never overwrites backups created by other apps while remaining
 * readable by them.
 *
 * Restores compatible `kind: 30078` backups created by:
 * - Words With Zaps (`wordswithzaps-nwc-backup`, bare URI, NIP-44)
 * - Sidecar (`sidecar:nwc-backup`, bare URI, NIP-44)
 * - zap.cooking (`zapcooking-nwc-backup`, bare URI, NIP-44 / legacy NIP-04)
 * - Amethyst (`amethyst-nwc-backup`, JSON multi-wallet envelope or bare URI, NIP-44 / NIP-04)
 * - Wisp / Dark Wisp (`nwc-wallet-backup`, bare URI, NIP-44 / legacy NIP-04)
 */

import { NDKEvent } from "@nostr-dev-kit/ndk";
import { fetchOwnEvents, getNDK } from "../../nostr/client";
import {
  encryptMessage,
  decryptMessage,
  decryptDirectMessage,
  hasNip44Support,
} from "../../nostr/encryption";
import { SignerReadError } from "../../nostr/signerCheck";
import { loadNwcUri } from "./storage";
import {
  parseNwcUri,
  normalizeNwcUriKey,
  formatNwcWalletLabel,
  getRelayHost,
  getActiveNwcUri,
} from "./client";

const SIGNER_OPERATION_TIMEOUT_MS = 30000;
const RELAY_FETCH_TIMEOUT_MS = 15000;

export const NWC_BACKUP_EVENT_KIND = 30078;
export const WWZ_NWC_BACKUP_DTAG = "wordswithzaps-nwc-backup";

export interface NwcBackupSourceDef {
  dTag: string;
  appName: string;
  clientId: string;
}

/**
 * Known compatible NIP-78 d-tags ordered by priority (for tie-breaking).
 * Words With Zaps only ever writes/deletes its own d-tag (`wordswithzaps-nwc-backup`).
 */
export const NWC_BACKUP_SOURCES: readonly NwcBackupSourceDef[] = [
  {
    dTag: WWZ_NWC_BACKUP_DTAG,
    appName: "Words With Zaps",
    clientId: "wordswithzaps",
  },
  {
    dTag: "sidecar:nwc-backup",
    appName: "Sidecar",
    clientId: "sidecar",
  },
  {
    dTag: "zapcooking-nwc-backup",
    appName: "zap.cooking",
    clientId: "zapcooking",
  },
  {
    dTag: "amethyst-nwc-backup",
    appName: "Amethyst",
    clientId: "amethyst",
  },
  {
    dTag: "nwc-wallet-backup",
    appName: "Wisp",
    clientId: "wisp",
  },
] as const;

export const COMPATIBLE_NWC_BACKUP_DTAGS: string[] = NWC_BACKUP_SOURCES.map(
  (s) => s.dTag,
);

const SOURCE_BY_DTAG = new Map<string, NwcBackupSourceDef>(
  NWC_BACKUP_SOURCES.map((s) => [s.dTag, s]),
);
const PRIORITY_BY_DTAG = new Map<string, number>(
  NWC_BACKUP_SOURCES.map((s, idx) => [s.dTag, idx]),
);

export interface NwcBackupEventLike {
  id?: string;
  kind?: number;
  pubkey?: string;
  created_at?: number;
  content?: string;
  tags?: string[][];
}

export interface DecodedNwcBackupWallet {
  uri: string;
  name?: string;
  isDefault?: boolean;
}

export interface NwcBackupItem {
  id: string;
  dTag: string;
  sourceApp: string;
  isOwnBackup: boolean;
  createdAt: number;
  encryptionMethod: "nip44" | "nip04";
  uri: string;
  walletName: string;
  lud16?: string;
  relayHost?: string;
  walletPubkey: string;
  isDefault: boolean;
  /** Other apps that also hold a backup of this exact same NWC connection */
  alsoInApps: string[];
  /** Set when the backup's content can be stored without encrypting it again. */
  ciphertext?: string;
}

function withTimeout<T>(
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

/**
 * Check whether a `kind: 30078` event represents a deleted backup (tombstone).
 * Matches Sidecar and Amethyst tombstone semantics: empty content or a `deleted`
 * tag (unless explicitly `"false"`).
 */
export function isTombstoneNwcEvent(event: NwcBackupEventLike): boolean {
  if (!event.content || !event.content.trim()) {
    return true;
  }
  const hasDeletedTag = event.tags?.some(
    (t) => t[0] === "deleted" && (t.length < 2 || t[1] !== "false"),
  );
  return Boolean(hasDeletedTag);
}

/**
 * Detect encryption scheme for a backup event (checks `encryption` tag first,
 * then falls back to NIP-04 `?iv=` ciphertext heuristic).
 */
export function detectNwcBackupEncryption(
  event: NwcBackupEventLike,
): "nip44" | "nip04" {
  const encTag = event.tags
    ?.find((t) => t[0] === "encryption")?.[1]
    ?.trim()
    .toLowerCase();
  if (encTag === "nip04") return "nip04";
  if (encTag === "nip44" || encTag === "nip44_v2") return "nip44";
  if (event.content?.includes("?iv=")) return "nip04";
  return "nip44";
}

/**
 * Resolve replaceable `kind: 30078` NWC backup events across all compatible d-tags:
 * - Keeps the newest event per d-tag
 * - On same-second timestamp ties, a tombstone wins (matching Amethyst & Sidecar)
 * - Drops tombstones
 * - Returns live backup events sorted newest-first (priority tie-breaker)
 */
export function selectLiveNwcBackupEvents<T extends NwcBackupEventLike>(
  events: Iterable<T>,
): Array<{ event: T; dTag: string; createdAt: number }> {
  const latestByTag = new Map<
    string,
    { event: T; dTag: string; createdAt: number; tombstone: boolean }
  >();

  for (const event of events) {
    const dTag = event.tags?.find((t) => t[0] === "d")?.[1];
    if (!dTag || !SOURCE_BY_DTAG.has(dTag)) continue;

    const createdAt = event.created_at || 0;
    const tombstone = isTombstoneNwcEvent(event);
    const existing = latestByTag.get(dTag);

    if (!existing) {
      latestByTag.set(dTag, { event, dTag, createdAt, tombstone });
      continue;
    }

    if (createdAt > existing.createdAt) {
      latestByTag.set(dTag, { event, dTag, createdAt, tombstone });
    } else if (createdAt === existing.createdAt && tombstone && !existing.tombstone) {
      // Same-second tie: tombstone wins so deletions beat concurrent writes
      latestByTag.set(dTag, { event, dTag, createdAt, tombstone });
    }
  }

  return Array.from(latestByTag.values())
    .filter((entry) => !entry.tombstone)
    .sort((a, b) => {
      if (b.createdAt !== a.createdAt) {
        return b.createdAt - a.createdAt;
      }
      return (
        (PRIORITY_BY_DTAG.get(a.dTag) ?? 999) -
        (PRIORITY_BY_DTAG.get(b.dTag) ?? 999)
      );
    })
    .map(({ event, dTag, createdAt }) => ({ event, dTag, createdAt }));
}

/**
 * Decode decrypted NWC backup plaintext from any supported app format:
 * 1. Amethyst JSON multi-wallet envelope:
 *    `{ v: 1, wallets: [{ id, name, uri }], defaultId }`
 * 2. Single-wallet JSON object (`{ uri }` or `{ nwcUri }`)
 * 3. Bare `nostr+walletconnect://...` URI (Words With Zaps, Sidecar, zap.cooking, Wisp)
 */
export function decodeNwcBackupPlaintext(
  plaintext: string,
): DecodedNwcBackupWallet[] {
  const trimmed = plaintext.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        v?: number;
        wallets?: Array<{ id?: string; name?: string; uri?: string }>;
        defaultId?: string;
        uri?: string;
        nwcUri?: string;
      };

      if (Array.isArray(parsed.wallets)) {
        const defaultId =
          typeof parsed.defaultId === "string" ? parsed.defaultId : undefined;
        const validEntries: Array<{
          uri: string;
          name?: string;
          isDefault: boolean;
        }> = [];

        for (const w of parsed.wallets) {
          if (!w || typeof w.uri !== "string") continue;
          const nwc = parseNwcUri(w.uri);
          if (!nwc) continue;
          const isDefault = Boolean(defaultId && w.id === defaultId);
          validEntries.push({
            uri: nwc.rawUri,
            name:
              typeof w.name === "string" && w.name.trim()
                ? w.name.trim()
                : undefined,
            isDefault,
          });
        }

        if (validEntries.length > 0) {
          // Put the default wallet first (matching Amethyst)
          validEntries.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
          if (!validEntries.some((w) => w.isDefault)) {
            validEntries[0].isDefault = true;
          }
          return validEntries;
        }
      }

      const singleUri =
        typeof parsed.uri === "string"
          ? parsed.uri
          : typeof parsed.nwcUri === "string"
            ? parsed.nwcUri
            : null;
      if (singleUri) {
        const nwc = parseNwcUri(singleUri);
        if (nwc) {
          return [{ uri: nwc.rawUri, isDefault: true }];
        }
      }
    } catch {
      // Fall through to bare URI parsing
    }
  }

  const nwc = parseNwcUri(trimmed);
  if (nwc) {
    return [{ uri: nwc.rawUri, isDefault: true }];
  }

  return [];
}

/**
 * Check if NIP-44 encryption is available for NWC backup writes.
 */
export function hasNwcBackupEncryptionSupport(): boolean {
  return hasNip44Support();
}

/**
 * Backup the user's NWC connection URI to Nostr relays using NIP-78 (kind 30078)
 * with NIP-44 encryption under Words With Zaps' own `d`-tag (`wordswithzaps-nwc-backup`).
 */
export async function backupNwcToNostr(
  pubkey: string,
  uri?: string,
): Promise<NDKEvent> {
  const uriToBackup =
    uri || getActiveNwcUri() || (await loadNwcUri(pubkey));

  if (!uriToBackup) {
    throw new Error("No NWC connection string to backup");
  }

  const parsed = parseNwcUri(uriToBackup);
  if (!parsed) {
    throw new Error("Invalid NWC connection string");
  }

  if (!hasNip44Support()) {
    throw new Error(
      "NIP-44 encryption not available. Please use a signer that supports NIP-44.",
    );
  }

  const ndk = getNDK();
  const encryptedContent = await withTimeout(
    encryptMessage(pubkey, parsed.rawUri),
    SIGNER_OPERATION_TIMEOUT_MS,
    "NIP-44 encryption",
  );

  const ndkEvent = new NDKEvent(ndk);
  ndkEvent.kind = NWC_BACKUP_EVENT_KIND;
  // Must strictly supersede any tombstone we published (which may be dated
  // slightly in the future), otherwise the tombstone wins the replaceable tie.
  ndkEvent.created_at = Math.max(
    Math.floor(Date.now() / 1000),
    (lastTombstoneCreatedAt.get(pubkey) ?? 0) + 1,
  );
  ndkEvent.content = encryptedContent;
  ndkEvent.tags = [
    ["d", WWZ_NWC_BACKUP_DTAG],
    ["client", "wordswithzaps"],
    ["encryption", "nip44"],
  ];

  await withTimeout(
    ndkEvent.sign(),
    SIGNER_OPERATION_TIMEOUT_MS,
    "Event signing",
  );
  await withTimeout(
    ndkEvent.publish(),
    RELAY_FETCH_TIMEOUT_MS,
    "Event publishing",
  );

  return ndkEvent;
}

function decryptBackup(
  pubkey: string,
  content: string,
  method: "nip44" | "nip04",
): Promise<string> {
  return method === "nip04"
    ? withTimeout(
        decryptDirectMessage(pubkey, content),
        SIGNER_OPERATION_TIMEOUT_MS,
        "NIP-04 decryption",
      )
    : withTimeout(
        decryptMessage(pubkey, content),
        SIGNER_OPERATION_TIMEOUT_MS,
        "NIP-44 decryption",
      );
}

/**
 * What storage.ts keeps is the bare connection string encrypted to the user
 * with NIP-44, and that is exactly what our own backup holds, so its content
 * can be saved as is. Other apps' formats differ.
 */
function reusableCiphertext(
  dTag: string,
  method: "nip44" | "nip04",
  content: string,
  plaintext: string,
  uri: string,
): string | undefined {
  return dTag === WWZ_NWC_BACKUP_DTAG && method === "nip44" && plaintext === uri
    ? content
    : undefined;
}

/** An online backup that hasn't been read yet: finding one needs no signer. */
export type NwcBackupLocation = { event: NwcBackupEventLike; dTag: string; createdAt: number };

/** Our own backup first, then (unless `ownOnly`) other apps', newest first. */
export async function locateNwcBackups(
  pubkey: string,
  options: { ownOnly?: boolean } = {},
): Promise<NwcBackupLocation[]> {
  const isOwn = (b: NwcBackupLocation) => b.dTag === WWZ_NWC_BACKUP_DTAG;
  const live: NwcBackupLocation[] = selectLiveNwcBackupEvents(
    await fetchOwnEvents(pubkey, {
      kinds: [NWC_BACKUP_EVENT_KIND],
      "#d": options.ownOnly ? [WWZ_NWC_BACKUP_DTAG] : COMPATIBLE_NWC_BACKUP_DTAGS,
    }),
  );
  return live
    .filter((b) => !options.ownOnly || isOwn(b))
    .sort((a, b) => Number(isOwn(b)) - Number(isOwn(a))); // stable
}

export interface FoundNwcBackup {
  uri: string;
  walletName: string;
  /** Set when the backup's content can be stored without encrypting it again. */
  ciphertext?: string;
}

/**
 * The backup to restore by itself at sign-in: the first usable one of
 * `backups`. Each read is a signer request, so they go one at a time and stop
 * at the first wallet.
 *
 * Throws SignerReadError as soon as the signer declines or doesn't answer:
 * someone who said no isn't asked about the next one. A backup that decrypts
 * but holds no wallet is skipped.
 */
export async function findNwcBackup(
  pubkey: string,
  backups: NwcBackupLocation[],
  options: { stillWanted?: () => boolean } = {},
): Promise<FoundNwcBackup | null> {
  for (const { event, dTag } of backups) {
    if (!event.content) continue;
    if (options.stillWanted && !options.stillWanted()) return null;

    const method = detectNwcBackupEncryption(event);
    let plaintext: string;
    try {
      plaintext = await decryptBackup(pubkey, event.content, method);
    } catch (cause) {
      throw new SignerReadError("The signer didn't decrypt the wallet backup.", { cause });
    }
    const [wallet] = decodeNwcBackupPlaintext(plaintext);
    const parsed = wallet && parseNwcUri(wallet.uri);
    if (!parsed) continue;
    return {
      uri: parsed.rawUri,
      walletName: formatNwcWalletLabel(parsed, wallet.name),
      ciphertext: reusableCiphertext(dTag, method, event.content, plaintext, parsed.rawUri),
    };
  }
  return null;
}

/**
 * Discover and decrypt compatible NWC backups across Words With Zaps, Sidecar,
 * zap.cooking, Amethyst, and Wisp. One signer request per app, so only for the
 * list in Wallet Settings that the person opened; see findNwcBackup.
 *
 * Returns deduplicated wallet entries sorted newest-first.
 */
export async function listNwcBackups(
  pubkey: string,
): Promise<NwcBackupItem[]> {
  // Never rejects: a hung relay can't discard backups other relays returned.
  const events = new Set(
    await fetchOwnEvents(pubkey, {
      kinds: [NWC_BACKUP_EVENT_KIND],
      "#d": COMPATIBLE_NWC_BACKUP_DTAGS,
    }),
  );

  if (events.size === 0) {
    return [];
  }

  const liveEvents = selectLiveNwcBackupEvents(events);
  if (liveEvents.length === 0) {
    return [];
  }

  const dedupedByKey = new Map<string, NwcBackupItem>();
  // Keys whose current label came from a user-supplied wallet name (not a fallback).
  const customNamedKeys = new Set<string>();

  for (const { event, dTag, createdAt } of liveEvents) {
    const source = SOURCE_BY_DTAG.get(dTag);
    if (!source || !event.content) continue;

    const encryptionMethod = detectNwcBackupEncryption(event);

    let plaintext: string;
    try {
      plaintext = await decryptBackup(pubkey, event.content, encryptionMethod);
    } catch (err) {
      console.warn(
        `[NWC Backup] Could not decrypt ${source.appName} backup (${dTag}):`,
        err,
      );
      continue;
    }

    const decodedWallets = decodeNwcBackupPlaintext(plaintext);
    for (let idx = 0; idx < decodedWallets.length; idx++) {
      const entry = decodedWallets[idx];
      const parsed = parseNwcUri(entry.uri);
      if (!parsed) continue;

      const key = normalizeNwcUriKey(parsed.rawUri);
      const existing = dedupedByKey.get(key);
      const relayHost = getRelayHost(parsed.relays[0]) ?? undefined;
      const walletName = formatNwcWalletLabel(parsed, entry.name);

      if (existing) {
        // Keep the newest item as primary, but merge app badges and any custom label
        if (
          source.appName !== existing.sourceApp &&
          !existing.alsoInApps.includes(source.appName)
        ) {
          existing.alsoInApps.push(source.appName);
        }
        if (dTag === WWZ_NWC_BACKUP_DTAG) {
          existing.isOwnBackup = true;
          if (parsed.rawUri === existing.uri) {
            existing.ciphertext = reusableCiphertext(
              dTag,
              encryptionMethod,
              event.content,
              plaintext,
              parsed.rawUri,
            );
          }
        }
        // Fill in a custom name (e.g. Amethyst's) only when the newer entry
        // fell back to a generated label (lud16 / relay host / "NWC Wallet").
        const customName = entry.name?.trim();
        if (customName && !customNamedKeys.has(key)) {
          existing.walletName = customName;
          customNamedKeys.add(key);
        }
        continue;
      }

      if (entry.name?.trim()) {
        customNamedKeys.add(key);
      }
      dedupedByKey.set(key, {
        id: `${event.id || `${dTag}:${createdAt}`}:${idx}`,
        dTag,
        sourceApp: source.appName,
        isOwnBackup: dTag === WWZ_NWC_BACKUP_DTAG,
        createdAt,
        encryptionMethod,
        uri: parsed.rawUri,
        walletName,
        lud16: parsed.lud16,
        relayHost,
        walletPubkey: parsed.walletPubkey,
        isDefault: Boolean(entry.isDefault),
        alsoInApps: [],
        ciphertext: reusableCiphertext(
          dTag,
          encryptionMethod,
          event.content,
          plaintext,
          parsed.rawUri,
        ),
      });
    }
  }

  return Array.from(dedupedByKey.values());
}

/**
 * Check whether Words With Zaps' own NWC backup (`wordswithzaps-nwc-backup`)
 * currently exists on relays.
 */
export async function checkOwnNwcBackupStatus(
  pubkey: string,
): Promise<{ exists: boolean; createdAt?: number }> {
  try {
    const events = await fetchOwnEvents(pubkey, {
      kinds: [NWC_BACKUP_EVENT_KIND],
      "#d": [WWZ_NWC_BACKUP_DTAG],
    });

    const live = selectLiveNwcBackupEvents(events || []);
    if (live.length === 0) {
      return { exists: false };
    }
    return { exists: true, createdAt: live[0].createdAt };
  } catch {
    return { exists: false };
  }
}

/** Last tombstone `created_at` we published per pubkey (this session). */
const lastTombstoneCreatedAt = new Map<string, number>();

/**
 * Delete Words With Zaps' own NWC backup (`wordswithzaps-nwc-backup`) from relays.
 * Never modifies or deletes backups saved by Sidecar, zap.cooking, Amethyst, or Wisp.
 *
 * Publishes an empty tombstone replacement `kind: 30078` event with `deleted=true`
 * and a courtesy NIP-09 `kind: 5` deletion request.
 */
export async function deleteNwcBackupFromNostr(pubkey: string): Promise<void> {
  const ndk = getNDK();

  // Best-effort check of existing created_at so the tombstone strictly supersedes it
  let prevCreatedAt = 0;
  try {
    const status = await checkOwnNwcBackupStatus(pubkey);
    if (status.createdAt) {
      prevCreatedAt = status.createdAt;
    }
  } catch {
    // Ignore
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const createdAt = Math.max(nowSec, prevCreatedAt + 1);

  const tombstone = new NDKEvent(ndk);
  tombstone.kind = NWC_BACKUP_EVENT_KIND;
  tombstone.created_at = createdAt;
  tombstone.content = "";
  tombstone.tags = [
    ["d", WWZ_NWC_BACKUP_DTAG],
    ["deleted", "true"],
  ];

  await withTimeout(
    tombstone.sign(),
    SIGNER_OPERATION_TIMEOUT_MS,
    "Event signing",
  );
  await withTimeout(
    tombstone.publish(),
    RELAY_FETCH_TIMEOUT_MS,
    "Event publishing",
  );
  lastTombstoneCreatedAt.set(pubkey, createdAt);

  // Courtesy NIP-09 deletion request for relays that honor kind 5
  try {
    const deletion = new NDKEvent(ndk);
    deletion.kind = 5;
    // NIP-09 `a` deletions remove versions up to the request's created_at.
    // Date it just before the tombstone so it removes the old backup but never
    // the tombstone itself or any backup re-saved afterward.
    deletion.created_at = createdAt - 1;
    deletion.content = "Delete Words With Zaps NWC backup";
    deletion.tags = [
      ["a", `${NWC_BACKUP_EVENT_KIND}:${pubkey}:${WWZ_NWC_BACKUP_DTAG}`],
      ["k", String(NWC_BACKUP_EVENT_KIND)],
    ];
    await withTimeout(
      deletion.sign(),
      SIGNER_OPERATION_TIMEOUT_MS,
      "Deletion event signing",
    );
    await withTimeout(
      deletion.publish(),
      RELAY_FETCH_TIMEOUT_MS,
      "Deletion event publishing",
    );
  } catch {
    // Tombstone replacement already succeeded; kind:5 is best-effort
  }
}

export default {
  NWC_BACKUP_EVENT_KIND,
  WWZ_NWC_BACKUP_DTAG,
  NWC_BACKUP_SOURCES,
  COMPATIBLE_NWC_BACKUP_DTAGS,
  isTombstoneNwcEvent,
  detectNwcBackupEncryption,
  selectLiveNwcBackupEvents,
  decodeNwcBackupPlaintext,
  hasNwcBackupEncryptionSupport,
  backupNwcToNostr,
  listNwcBackups,
  locateNwcBackups,
  findNwcBackup,
  checkOwnNwcBackupStatus,
  deleteNwcBackupFromNostr,
};
