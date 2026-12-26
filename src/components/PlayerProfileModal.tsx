import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { TbCheck, TbCopy, TbUserCheck, TbUserPlus, TbVolume, TbVolumeOff } from "react-icons/tb";
import { nip19 } from "nostr-tools";
import type { NostrProfile } from "../types/nostr";
import Modal from "./Modal";
import MuteReason from "./MuteReason";
import ProfileZapModal from "./ProfileZapModal";
import UserAvatar from "./UserAvatar";
import { nostrClientById, profileLinkIn } from "../utils/nostrClients";
import { getDefaultNostrClient } from "../settings/appSettings";
import { getCurrentUser } from "../nostr/client";
import { getModeration, subscribeToModeration } from "../stores/moderationStore";
import { useIsAnonymous } from "../stores/anonymousStore";
import "./PlayerProfileModal.css";

interface PlayerProfileModalProps {
  open: boolean;
  profile: NostrProfile | null;
  pubkey: string;
  walletConnected: boolean;
  /**
   * Leave out to hide the Zap button. Return a promise to have the card show
   * how the zap went.
   */
  onZap?: (pubkey: string, amount: number, message: string) => void | Promise<unknown>;
  onClose: () => void;
  onOpenWalletSettings?: () => void;
}

export function PlayerProfileModal({
  open,
  profile,
  pubkey,
  walletConnected,
  onZap,
  onClose,
  onOpenWalletSettings,
}: PlayerProfileModalProps) {
  const [showZapModal, setShowZapModal] = useState(false);
  const myPubkey = getCurrentUser()?.pubkey;
  const isAnonymous = useIsAnonymous(myPubkey);
  const isSelf = !myPubkey || myPubkey.toLowerCase() === pubkey.toLowerCase();
  const { follows, mute, privateMutes } = useSyncExternalStore(subscribeToModeration, getModeration);
  // null: your follow list hasn't loaded, so Follow can't say which it is yet.
  const following = follows ? follows.has(pubkey) : null;
  const muted = mute.pubkeys.has(pubkey);
  const [busy, setBusy] = useState<"follow" | "mute" | "reason" | "zap" | null>(null);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);

  // Undefined unless they're muted privately, the only mute that has a reason.
  const muteReason = privateMutes.get(pubkey);
  const [askingWhy, setAskingWhy] = useState(false);
  // The mute being written: a reason picked meanwhile waits for it.
  const muteWrite = useRef<Promise<boolean>>(Promise.resolve(true));

  // Follow and mute are loaded lazily: they pull in the signer and relays.
  const toggleFollow = async () => {
    if (following === null || busy) return;
    setBusy("follow");
    setStatus(null);
    try {
      const { setFollowing } = await import("../nostr/listEdits");
      await setFollowing(pubkey, !following);
      setStatus({ text: following ? "Unfollowed." : "Following." });
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : "Couldn't update your follow list.", error: true });
    } finally {
      setBusy(null);
    }
  };

  // Resolves to whether they're now muted privately.
  const writeMute = async (): Promise<boolean> => {
    setBusy("mute");
    setStatus(null);
    try {
      const { setMuted } = await import("../nostr/listEdits");
      const changed = await setMuted(pubkey, !muted);
      if (!muted && !changed) setAskingWhy(false);
      setStatus({
        text: !muted
          ? changed
            ? "Muted privately. Only you can see who's on your mute list."
            : "They were already on your mute list."
          : changed
            ? "Unmuted."
            : "They weren't on your mute list.",
      });
      return !muted && changed;
    } catch (err) {
      setAskingWhy(false);
      setStatus({ text: err instanceof Error ? err.message : "Couldn't update your mute list.", error: true });
      return false;
    } finally {
      setBusy(null);
    }
  };

  // The question opens on the tap, while the mute itself is still being written.
  const toggleMute = () => {
    if (busy) return;
    setAskingWhy(!muted);
    muteWrite.current = writeMute();
  };

  const saveReason = async (reason: string) => {
    setAskingWhy(false);
    // Not muted after all: the mute has already said why.
    if (!(await muteWrite.current)) return;
    setBusy("reason");
    setStatus({ text: "Saving…" });
    try {
      const { setMuteReason } = await import("../nostr/listEdits");
      await setMuteReason(pubkey, reason);
      setStatus({ text: reason ? "Reason saved." : "Reason removed." });
    } catch (err) {
      setStatus({ text: err instanceof Error ? err.message : "Couldn't save the reason.", error: true });
    } finally {
      setBusy(null);
    }
  };

  const editReason = () => {
    // They're muted already, so there's no mute to wait for.
    muteWrite.current = Promise.resolve(true);
    setStatus(null);
    setAskingWhy(true);
  };

  const sendZap = (amount: number, message: string) => {
    if (isSelf) return;
    const result = onZap?.(pubkey, amount, message);
    if (!result || typeof (result as Promise<unknown>).then !== "function") return;
    setBusy("zap");
    setStatus({ text: `Zapping ${amount.toLocaleString()} sats…` });
    (result as Promise<unknown>)
      .then(() => setStatus({ text: `Zapped ${amount.toLocaleString()} sats ⚡` }))
      .catch((err) =>
        setStatus({ text: err instanceof Error ? `Zap failed: ${err.message}` : "Zap failed", error: true }),
      )
      .finally(() => setBusy(null));
  };
  const npub = useMemo(() => {
    try {
      return nip19.npubEncode(pubkey);
    } catch {
      return pubkey;
    }
  }, [pubkey]);

  const displayName =
    profile?.displayName || profile?.name || npub.slice(0, 16) + "...";
  const truncatedNpub = npub.slice(0, 20) + "..." + npub.slice(-6);
  const client = nostrClientById(getDefaultNostrClient());
  const profileUrl = profileLinkIn(client, pubkey);
  const [copied, setCopied] = useState(false);

  const handleCopyNpub = useCallback(() => {
    navigator.clipboard
      .writeText(npub)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => setStatus({ text: "Couldn't copy the npub.", error: true }));
  }, [npub]);

  const websiteDisplay = useMemo(() => {
    if (!profile?.website) return null;
    try {
      const url = new URL(
        profile.website.startsWith("http")
          ? profile.website
          : `https://${profile.website}`,
      );
      return { label: url.hostname.replace(/^www\./, ""), href: url.href };
    } catch {
      return { label: profile.website, href: profile.website };
    }
  }, [profile?.website]);

  return (
    <Modal open={open} onClose={onClose} className="player-profile-modal">
      <div className="player-profile">
        {/* Banner */}
        <div
          className={`player-profile-banner ${profile?.banner ? "" : "no-image"}`}
        >
          {profile?.banner && (
            <img
              src={profile.banner}
              alt=""
              className="player-profile-banner-img"
              onError={(e) => {
                (e.target as HTMLImageElement).style.display = "none";
                (e.target as HTMLImageElement).parentElement?.classList.add(
                  "no-image",
                );
              }}
            />
          )}
        </div>

        {/* Avatar overlapping banner */}
        <div className="player-profile-avatar-wrap">
          <UserAvatar
            src={profile?.picture}
            alt={displayName}
            className="player-profile-avatar"
          />
        </div>

        {/* Identity */}
        <div className="player-profile-identity">
          <div className="player-profile-name">{displayName}</div>
          {profile?.nip05 && (
            <div className="player-profile-nip05">{profile.nip05}</div>
          )}
          <button
            className="player-profile-npub"
            type="button"
            title="Copy npub"
            aria-label={copied ? "Copied" : "Copy npub"}
            onClick={handleCopyNpub}
          >
            <span>{truncatedNpub}</span>
            {copied ? <TbCheck aria-hidden="true" /> : <TbCopy aria-hidden="true" />}
            <span className="player-profile-npub-action">{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>

        {/* Bio */}
        {profile?.about && (
          <p className="player-profile-about">{profile.about}</p>
        )}

        {/* Meta row: website + lightning address */}
        {(websiteDisplay || profile?.lud16) && (
          <div className="player-profile-meta">
            {websiteDisplay && (
              <a
                href={websiteDisplay.href}
                target="_blank"
                rel="noopener noreferrer"
                className="player-profile-meta-item"
              >
                <svg
                  className="player-profile-meta-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="10" />
                  <line x1="2" y1="12" x2="22" y2="12" />
                  <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                </svg>
                {websiteDisplay.label}
              </a>
            )}
            {profile?.lud16 && (
              <div className="player-profile-meta-item">
                <img
                  src="/assets/bolt-yellow.svg"
                  alt=""
                  className="player-profile-meta-icon bolt"
                />
                <span className="player-profile-lud16">{profile.lud16}</span>
              </div>
            )}
          </div>
        )}

        <div className="player-profile-actions">
          {onZap && !isSelf && !isAnonymous && (
            <button
              type="button"
              className="player-profile-zap-btn"
              onClick={() => setShowZapModal(true)}
              disabled={!profile?.lud16 || busy === "zap"}
              title={profile?.lud16 ? "Zap this user" : "No lightning address"}
            >
              <img src="/assets/bolt-yellow.svg" alt="" className="zap-icon" />
              Zap
            </button>
          )}
          {!isSelf && (
            <>
              <button
                type="button"
                className={`player-profile-follow-btn${following ? " following" : ""}`}
                onClick={toggleFollow}
                disabled={following === null || busy !== null}
                title={
                  following === null
                    ? "Loading your follow list"
                    : following
                      ? `Unfollow ${displayName}`
                      : `Follow ${displayName}`
                }
              >
                {following ? <TbUserCheck aria-hidden="true" /> : <TbUserPlus aria-hidden="true" />}
                {busy === "follow"
                  ? following
                    ? "Unfollowing…"
                    : "Following…"
                  : following
                    ? "Following"
                    : "Follow"}
              </button>
              <button
                type="button"
                className={`player-profile-mute-btn${muted ? " muted" : ""}`}
                onClick={toggleMute}
                disabled={busy !== null}
                aria-pressed={muted}
                aria-label={muted ? `Unmute ${displayName}` : `Mute ${displayName} privately`}
                title={muted ? "Muted. Tap to unmute" : "Mute privately"}
              >
                {muted ? <TbVolumeOff aria-hidden="true" /> : <TbVolume aria-hidden="true" />}
              </button>
            </>
          )}
          {status && (
            <p className={`player-profile-status${status.error ? " error" : ""}`} role="status">
              {status.text}
            </p>
          )}
          {!isSelf && (askingWhy || muteReason !== undefined) && (
            <MuteReason
              reason={muteReason ?? ""}
              asking={askingWhy}
              disabled={busy !== null}
              onAsk={editReason}
              onPick={saveReason}
              onClose={() => setAskingWhy(false)}
            />
          )}
          {profileUrl && (
            <a
              href={profileUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="player-profile-link"
            >
              View on {client.name}
              <svg
                className="player-profile-link-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
            </a>
          )}
        </div>
      </div>

      <ProfileZapModal
        open={showZapModal && !isSelf}
        recipientName={displayName}
        walletConnected={walletConnected}
        onZap={(amount, message) => {
          sendZap(amount, message);
          setShowZapModal(false);
        }}
        onClose={() => setShowZapModal(false)}
        onOpenWalletSettings={onOpenWalletSettings}
      />
    </Modal>
  );
}

export default PlayerProfileModal;
