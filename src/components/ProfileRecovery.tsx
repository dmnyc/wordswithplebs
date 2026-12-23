import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nip19, type Event } from "nostr-tools";
import {
  restoreVersion,
  scanOlderVersions,
  scanVersions,
  THIS_DEVICE,
  type RecoveryScan,
} from "../nostr/lazarus/recovery";
import {
  computeFollowChanges,
  computeLazarusProfileChanges,
  followsOf,
  listableVersions,
  profileFieldsOf,
  type LazarusCandidate,
  type LazarusKind,
} from "../nostr/lazarus/versions";
import { fetchFollowProfiles } from "../nostr/followProfiles";
import Shimmer from "./motion/Shimmer";
import UserAvatar from "./UserAvatar";
import "./ProfileRecovery.css";

interface ProfileRecoveryProps {
  pubkey: string;
  onProfileRestored: (metadata: Record<string, unknown>) => void;
  onRestoring?: (restoring: boolean) => void;
  onToast?: (message: string, tone?: "success" | "error" | "info") => void;
}

const LISTS: { kind: LazarusKind; label: string; noun: string }[] = [
  { kind: 0, label: "Profile", noun: "profile" },
  { kind: 3, label: "Follows", noun: "follow list" },
];

const FIELD_LABELS: Record<string, string> = {
  name: "Username",
  display_name: "Display name",
  displayName: "Display name (old field)",
  about: "Bio",
  picture: "Picture",
  banner: "Banner",
  nip05: "NIP-05",
  lud16: "Lightning address",
  lud06: "LNURL",
  website: "Website",
};

const ROWS_SHOWN = 8;
const PEOPLE_SHOWN = 12;

const fieldLabel = (field: string) => FIELD_LABELS[field] ?? field;
const people = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "person" : "people"}`;

const formatDate = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : "Something went wrong";

function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 12)}...${npub.slice(-6)}`;
  } catch {
    return pubkey.slice(0, 12);
  }
}

function profileName(event: Event): string {
  const fields = profileFieldsOf(event);
  const name = [fields.display_name, fields.displayName, fields.name].find(
    (value): value is string => typeof value === "string" && !!value.trim(),
  );
  return name ?? "No name";
}

/** What sets a version apart from the current one, in one line. */
function versionNote(
  candidate: LazarusCandidate,
  current: LazarusCandidate | undefined,
): string {
  if (candidate.isCurrent || !current) return "";
  if (candidate.event.kind === 3) {
    const diff = candidate.size - current.size;
    if (diff === 0) return "Same number as now";
    return `${Math.abs(diff).toLocaleString("en-US")} ${diff > 0 ? "more" : "fewer"} than now`;
  }
  const fields = computeLazarusProfileChanges(candidate.event, current.event).map(
    ({ field }) => fieldLabel(field),
  );
  if (fields.length === 0) return "Same as now";
  const shown = fields.slice(0, 3).join(", ");
  return `Different: ${shown}${fields.length > 3 ? ` and ${fields.length - 3} more` : ""}`;
}

function PeopleChange({
  title,
  pubkeys,
  names,
}: {
  title: string;
  pubkeys: string[];
  names: Map<string, string>;
}) {
  const [all, setAll] = useState(false);
  if (pubkeys.length === 0) return null;
  const shown = all ? pubkeys : pubkeys.slice(0, PEOPLE_SHOWN);
  return (
    <div className="recovery-people">
      <span className="recovery-people-title">{title}</span>
      <ul>
        {shown.map((pubkey) => (
          <li key={pubkey}>{names.get(pubkey) ?? shortNpub(pubkey)}</li>
        ))}
      </ul>
      {!all && pubkeys.length > shown.length && (
        <button type="button" className="recovery-link" onClick={() => setAll(true)}>
          Show all {pubkeys.length.toLocaleString("en-US")}
        </button>
      )}
    </div>
  );
}

function Review({
  chosen,
  current,
  noun,
  notice,
  error,
  step,
  onRestore,
  onCancel,
}: {
  chosen: Event;
  current: Event | undefined;
  noun: string;
  notice: string | null;
  error: string | null;
  /** What the restore is doing right now, or null when it isn't running. */
  step: string | null;
  onRestore: () => void;
  onCancel: () => void;
}) {
  const isFollows = chosen.kind === 3;
  const follows = useMemo(
    () =>
      isFollows
        ? computeFollowChanges(chosen, current)
        : { added: [], removed: [] },
    [isFollows, chosen, current],
  );
  const fields = useMemo(
    () => (isFollows ? [] : computeLazarusProfileChanges(chosen, current)),
    [isFollows, chosen, current],
  );
  const [names, setNames] = useState<Map<string, string>>(new Map());

  useEffect(() => {
    const wanted = [
      ...follows.added.slice(0, PEOPLE_SHOWN),
      ...follows.removed.slice(0, PEOPLE_SHOWN),
    ].filter((pubkey) => /^[0-9a-f]{64}$/.test(pubkey));
    if (wanted.length === 0) return;
    let canceled = false;
    fetchFollowProfiles(wanted).then(
      (profiles) => {
        if (canceled) return;
        const found = new Map<string, string>();
        for (const p of profiles) {
          const name = p.displayName || p.name;
          if (name) found.set(p.pubkey, name);
        }
        setNames(found);
      },
      () => undefined,
    );
    return () => {
      canceled = true;
    };
  }, [follows]);

  const nothingChanges = isFollows
    ? follows.added.length === 0 && follows.removed.length === 0
    : fields.length === 0;

  return (
    <div className="recovery-review">
      <span className="recovery-review-title">
        Restore your {noun} from {formatDate(chosen.created_at)}?
      </span>
      {notice && <p className="recovery-notice">{notice}</p>}
      {nothingChanges && <p className="recovery-text">Nothing would change.</p>}

      {fields.length > 0 && (
        <dl className="recovery-fields">
          {fields.map(({ field, from, to }) => (
            <div key={field}>
              <dt>{fieldLabel(field)}</dt>
              <dd className="recovery-from">Now: {from ?? "empty"}</dd>
              <dd>After: {to ?? "empty"}</dd>
            </div>
          ))}
        </dl>
      )}

      {isFollows && !nothingChanges && (
        <>
          <p className="recovery-text">
            You&apos;ll follow {people(followsOf(chosen).length)} instead of{" "}
            {followsOf(current).length.toLocaleString("en-US")}.
          </p>
          {follows.removed.length > 0 && (
            <p className="recovery-notice">
              This also unfollows {people(follows.removed.length)} you follow now.
            </p>
          )}
          <PeopleChange
            title={`Unfollow (${follows.removed.length.toLocaleString("en-US")})`}
            pubkeys={follows.removed}
            names={names}
          />
          <PeopleChange
            title={`Follow again (${follows.added.length.toLocaleString("en-US")})`}
            pubkeys={follows.added}
            names={names}
          />
        </>
      )}

      {!nothingChanges && (
        <p className="recovery-text">
          This publishes to your relays right away. The version you have now is
          kept on this device, so you can switch back.
        </p>
      )}
      {error && <p className="recovery-error">{error}</p>}
      <div className="recovery-buttons">
        <button
          type="button"
          className="profile-btn secondary"
          onClick={onCancel}
          disabled={step !== null}
        >
          Back
        </button>
        <button
          type="button"
          className="profile-btn primary"
          onClick={onRestore}
          disabled={step !== null || nothingChanges}
        >
          {step ?? "Restore"}
        </button>
      </div>
    </div>
  );
}

/**
 * Finds older versions of your profile or follow list on relays and restores
 * one after showing what would change (Lazarus, as in Mutable and Sidecar).
 */
export function ProfileRecovery({
  pubkey,
  onProfileRestored,
  onRestoring,
  onToast,
}: ProfileRecoveryProps) {
  const [kind, setKind] = useState<LazarusKind>(0);
  const [scans, setScans] = useState<Partial<Record<LazarusKind, RecoveryScan>>>({});
  const [scanning, setScanning] = useState<LazarusKind | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<{
    chosen: Event;
    current: Event | undefined;
    notice: string | null;
  } | null>(null);
  const [step, setStep] = useState<string | null>(null);

  // Results that arrive after the panel closed have nowhere to go.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const scan = scans[kind];
  const noun = LISTS.find((list) => list.kind === kind)!.noun;
  const versions = useMemo(
    () => (scan ? listableVersions(scan.candidates) : []),
    [scan],
  );
  // The suggested version is always on screen, however far back it is.
  const shown = useMemo(() => {
    if (showAll) return versions;
    return versions.filter((v, i) => i < ROWS_SHOWN || v.isRecommended);
  }, [versions, showAll]);
  const busy = scanning !== null || loadingOlder || step !== null;

  const runScan = useCallback(
    async (target: LazarusKind) => {
      setScanning(target);
      setError(null);
      setShowAll(false);
      try {
        const result = await scanVersions(target, pubkey);
        if (mounted.current) setScans((prev) => ({ ...prev, [target]: result }));
      } catch (err) {
        if (mounted.current) setError(messageOf(err));
      } finally {
        if (mounted.current) setScanning(null);
      }
    },
    [pubkey],
  );

  const loadOlder = useCallback(async () => {
    if (!scan) return;
    setLoadingOlder(true);
    setError(null);
    try {
      const result = await scanOlderVersions(scan);
      if (!mounted.current) return;
      setScans((prev) => ({ ...prev, [scan.kind]: result }));
      setShowAll(true);
    } catch (err) {
      if (mounted.current) setError(messageOf(err));
    } finally {
      if (mounted.current) setLoadingOlder(false);
    }
  }, [scan]);

  const restore = useCallback(async () => {
    if (!scan || !review) return;
    setError(null);
    setStep("Starting…");
    onRestoring?.(true);
    try {
      const result = await restoreVersion(
        scan,
        review.chosen,
        review.current,
        (next) => mounted.current && setStep(next),
      );
      if (result.status === "restored") {
        const done = scan.kind === 0 ? "Profile restored" : "Follows restored";
        onToast?.(
          result.kept
            ? done
            : `${done}, but this device had no room to keep the old version`,
          "success",
        );
        if (!mounted.current) return;
        if (scan.kind === 0) onProfileRestored(profileFieldsOf(result.event));
        setScans((prev) => ({ ...prev, [scan.kind]: result.scan }));
        setReview(null);
      } else if (!mounted.current) {
        onToast?.("Nothing was restored", "error");
      } else if (result.status === "changed") {
        setReview({
          chosen: review.chosen,
          current: result.current,
          notice: `Your ${noun} changed since you looked. This compares against the newest one.`,
        });
      } else {
        setError(
          "None of your relays answered, so your current version couldn't be checked. Nothing was changed. Try again in a moment.",
        );
      }
    } catch (err) {
      if (mounted.current) setError(messageOf(err));
      else onToast?.(messageOf(err), "error");
    } finally {
      onRestoring?.(false);
      if (mounted.current) setStep(null);
    }
  }, [scan, review, noun, onProfileRestored, onRestoring, onToast]);

  if (review) {
    return (
      <Review
        chosen={review.chosen}
        current={review.current}
        noun={noun}
        notice={review.notice}
        error={error}
        step={step}
        onRestore={restore}
        onCancel={() => {
          setReview(null);
          setError(null);
        }}
      />
    );
  }

  const hasOlder = !!scan && Object.keys(scan.olderCursors).length > 0;

  return (
    <div className="recovery">
      <p className="recovery-text">
        If another app overwrote your profile or follows, an older version may
        still be on a relay. Nothing changes until you pick one and confirm.
      </p>
      <div className="recovery-tabs" role="group" aria-label="What to recover">
        {LISTS.map((list) => (
          <button
            key={list.kind}
            type="button"
            aria-pressed={kind === list.kind}
            disabled={busy}
            onClick={() => {
              setKind(list.kind);
              setError(null);
              setShowAll(false);
            }}
          >
            {list.label}
          </button>
        ))}
      </div>

      {error && <p className="recovery-error">{error}</p>}

      {scanning !== null ? (
        <p className="recovery-text" role="status">
          <Shimmer text="Checking relays..." />
        </p>
      ) : (
        <>
          {scan && (
            <>
              <p className="recovery-text">
                {scan.answered} of {scan.asked} relays answered.
                {versions.length === 0 && ` No ${noun} found.`}
                {versions.length === 1 &&
                  versions[0].isCurrent &&
                  " No older versions found."}
                {!scan.currentConfirmed &&
                  versions.length > 0 &&
                  " Your own relays didn't, so a newer version may exist."}
              </p>
              <ul className="recovery-list">
                {shown.map((version) => {
                  const { event, isCurrent, isRecommended, foundOn } = version;
                  const note = versionNote(version, scan.current);
                  return (
                    <li key={event.id}>
                      {kind === 0 && (
                        <UserAvatar
                          src={String(profileFieldsOf(event).picture ?? "")}
                          className="recovery-avatar"
                        />
                      )}
                      <div className="recovery-info">
                        <span className="recovery-name">
                          <span>
                            {kind === 0 ? profileName(event) : people(version.size)}
                          </span>
                          {isCurrent && <em>Current</em>}
                          {isRecommended && (
                            <em className="suggested">Before a big drop</em>
                          )}
                        </span>
                        <span className="recovery-meta">
                          {formatDate(event.created_at)}
                          {foundOn.length === 1 &&
                            foundOn[0] === THIS_DEVICE &&
                            " · saved on this device"}
                        </span>
                        {note && <span className="recovery-meta">{note}</span>}
                      </div>
                      {!isCurrent && (
                        <button
                          type="button"
                          className="profile-upload-btn"
                          disabled={busy}
                          onClick={() => {
                            setError(null);
                            setReview({
                              chosen: event,
                              current: scan.current?.event,
                              notice: null,
                            });
                          }}
                        >
                          Review
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {shown.length < versions.length && (
                <button
                  type="button"
                  className="recovery-link"
                  onClick={() => setShowAll(true)}
                >
                  Show all {versions.length} versions
                </button>
              )}
              {hasOlder && shown.length === versions.length && (
                <button
                  type="button"
                  className="recovery-link"
                  disabled={busy}
                  onClick={loadOlder}
                >
                  {loadingOlder ? "Checking..." : "Look further back"}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className={`profile-btn ${scan ? "secondary" : "primary"}`}
            disabled={busy}
            onClick={() => runScan(kind)}
          >
            {scan ? "Check again" : "Look for older versions"}
          </button>
        </>
      )}
    </div>
  );
}

export default ProfileRecovery;
