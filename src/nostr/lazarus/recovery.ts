import { NDKNip46Signer } from "@nostr-dev-kit/ndk";
import { getEventHash, verifyEvent, type Event } from "nostr-tools";
import { DEFAULT_RELAYS, METADATA_RELAYS } from "../../types/nostr";
import { applyFollowList } from "../../stores/moderationStore";
import { getCurrentUser, getNDK, SIGNER_TIMEOUT_MS, withTimeout } from "../client";
import { serialized } from "../listEdits";
import { cacheProfile, parseProfile } from "../profiles";
import {
  fetchLazarusVersionsFrom,
  getLazarusScanPlan,
  LAZARUS_ARCHIVAL_RELAYS,
  publishLazarusRecovery,
  readLazarusCurrent,
  type LazarusRelayConfig,
} from "./relays";
import { listSavedVersions, saveVersion } from "./savedVersions";
import {
  buildLazarusRecoveryDraft,
  checkLazarusCurrent,
  fitsRemoteSigner,
  rankLazarusVersions,
  type LazarusKind,
  type LazarusRanking,
  type LazarusTaggedEvent,
} from "./versions";

// Finding older versions of your profile or follow list on relays, and
// putting one back. Follows the Lazarus recovery spec: your current version is
// confirmed on your write relays first, and nothing is signed without a click.

/** Where a version kept by `saveVersion` was found. */
export const THIS_DEVICE = "this device";

export interface RecoveryScan extends LazarusRanking {
  kind: LazarusKind;
  pubkey: string;
  tagged: LazarusTaggedEvent[];
  writeRelays: string[];
  respondingRelays: string[];
  /** Relays asked, and how many of them answered. */
  asked: number;
  answered: number;
  /** Whether one of your write relays answered. */
  currentConfirmed: boolean;
  /** Relays that may hold still older versions, and where to continue. */
  olderCursors: Record<string, number>;
}

function relayConfig(): LazarusRelayConfig {
  return {
    defaultRelays: DEFAULT_RELAYS,
    archivalRelays: [...LAZARUS_ARCHIVAL_RELAYS, ...METADATA_RELAYS],
  };
}

export async function scanVersions(
  kind: LazarusKind,
  pubkey: string,
): Promise<RecoveryScan> {
  const config = relayConfig();
  const plan = await getLazarusScanPlan(pubkey, config);
  const found = await fetchLazarusVersionsFrom(kind, pubkey, plan.relays, config);
  const outcomes = Object.values(found.outcomes);
  const answered = outcomes.filter((outcome) => outcome === "answered").length;
  // No answer at all is a failed scan, not an empty history.
  if (answered === 0 && found.tagged.length === 0) {
    throw new Error("No relay answered. Check your connection and try again.");
  }
  const currentConfirmed = plan.write.some(
    (url) => found.outcomes[url] === "answered",
  );
  const tagged = [
    ...found.tagged,
    ...listSavedVersions(pubkey, kind).map((event) => ({
      event,
      relayUrl: THIS_DEVICE,
    })),
  ];
  return {
    kind,
    pubkey,
    tagged,
    ...rankLazarusVersions(kind, tagged, currentConfirmed),
    writeRelays: plan.write,
    respondingRelays: found.respondingRelays,
    asked: outcomes.length,
    answered,
    currentConfirmed,
    olderCursors: found.olderCursors,
  };
}

/** The next older page, from the relays that had more than they sent. */
export async function scanOlderVersions(scan: RecoveryScan): Promise<RecoveryScan> {
  const urls = Object.keys(scan.olderCursors);
  if (urls.length === 0) return scan;
  const older = await fetchLazarusVersionsFrom(
    scan.kind,
    scan.pubkey,
    urls,
    relayConfig(),
    scan.olderCursors,
  );
  const tagged = [...scan.tagged, ...older.tagged];
  // A relay that didn't answer this time can still be asked again.
  const unanswered = Object.fromEntries(
    urls
      .filter((url) => older.outcomes[url] !== "answered")
      .map((url) => [url, scan.olderCursors[url]]),
  );
  return {
    ...scan,
    tagged,
    ...rankLazarusVersions(scan.kind, tagged, scan.currentConfirmed),
    olderCursors: { ...unanswered, ...older.olderCursors },
  };
}

export type RestoreResult =
  /**
   * `scan` is the same scan with the restored version now current; `kept` is
   * whether the replaced version could be saved on this device.
   */
  | { status: "restored"; event: Event; scan: RecoveryScan; kept: boolean }
  /** Something newer was published since the review; review again against it. */
  | { status: "changed"; current: Event }
  /** No write relay answered, so what would be replaced isn't known. */
  | { status: "unconfirmed" };

/**
 * Publish `chosen` again as the newest version, replacing `reviewed` (what the
 * player saw as current). Nothing is signed if the current version can't be
 * confirmed or has changed.
 */
export function restoreVersion(
  scan: RecoveryScan,
  chosen: Event,
  reviewed: Event | undefined,
  onStep?: (step: string) => void,
): Promise<RestoreResult> {
  // In the same queue as follow and mute, so neither overwrites the other.
  return serialized(async () => {
    const { kind, pubkey } = scan;
    const checkAccount = () => {
      if (getCurrentUser()?.pubkey !== pubkey || chosen.pubkey !== pubkey) {
        throw new Error("This version belongs to another account.");
      }
    };
    checkAccount();
    const signer = getNDK().signer;
    if (!signer) throw new Error("Your signer isn't connected.");
    if (signer instanceof NDKNip46Signer && !fitsRemoteSigner(chosen)) {
      throw new Error(
        "This version is too large for a remote signer. Sign in with a browser extension to restore it.",
      );
    }

    onStep?.("Checking your current version…");
    let writeRelays = scan.writeRelays;
    if (writeRelays.length === 0) {
      writeRelays = (await getLazarusScanPlan(pubkey, relayConfig())).write;
    }
    const answers = await readLazarusCurrent(kind, pubkey, writeRelays);
    const check = checkLazarusCurrent(reviewed, undefined, answers);
    if (check.status !== "proceed") return check;

    onStep?.("Waiting for your signer…");
    // Signed directly: NDK's own signing adds tags for hashtags and mentions
    // it finds in the text, and a restore has to be an exact copy.
    const draft = {
      ...buildLazarusRecoveryDraft(chosen, { current: check.current }),
      pubkey,
    };
    const id = getEventHash(draft);
    const sig = await withTimeout(
      signer.sign({ ...draft, id }),
      SIGNER_TIMEOUT_MS,
      "Signer didn't respond",
    );
    const signed: Event = { ...draft, id, sig };
    if (!verifyEvent(signed)) {
      throw new Error("The signature doesn't match, so nothing was published.");
    }
    checkAccount();

    const kept = !check.current || saveVersion(check.current);

    onStep?.("Publishing…");
    const outcome = await publishLazarusRecovery(signed, writeRelays, [
      ...scan.respondingRelays,
      ...DEFAULT_RELAYS,
      ...METADATA_RELAYS,
    ]);
    if (!outcome.accepted) {
      throw new Error("None of your relays accepted it, so nothing changed.");
    }
    if (kind === 3) {
      applyFollowList(pubkey, signed.tags);
    } else {
      const profile = parseProfile(pubkey, signed.content);
      if (profile) cacheProfile(profile);
    }
    // Added here instead of scanning again: a relay can take a moment to serve
    // what it just accepted, and would still show the replaced version.
    const tagged = [
      ...scan.tagged,
      ...writeRelays.map((relayUrl) => ({ event: signed, relayUrl })),
      ...(check.current && kept
        ? [{ event: check.current, relayUrl: THIS_DEVICE }]
        : []),
    ];
    return {
      status: "restored",
      event: signed,
      kept,
      scan: { ...scan, tagged, ...rankLazarusVersions(kind, tagged) },
    };
  });
}
