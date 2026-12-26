/**
 * "Back up your key", for everyone. When this browser holds the key, it can be
 * saved right away. With an extension or signer app the key isn't here, so the
 * player can enter it to make a sheet; it's checked against the signed-in
 * account and forgotten when the dialog closes.
 */
import { useMemo, useState } from "react";
import { nip19 } from "nostr-tools";
import { getPublicKey } from "nostr-tools/pure";
import { hexToBytes } from "@noble/hashes/utils";
import { NDKPrivateKeySigner } from "@nostr-dev-kit/ndk";
import { getNDK } from "../nostr/client";
import { getCachedProfile } from "../nostr/profiles";
import { useIsAnonymous } from "../stores/anonymousStore";
import KeyBackup, { useKeyBackup } from "./KeyBackup";
import KeyImport from "./KeyImport";
import Modal from "./Modal";
import "./AnonymousModals.css";

/** The key this browser signs with, if it's this account's. */
function heldKey(pubkey: string): string | null {
  const signer = getNDK().signer;
  if (!(signer instanceof NDKPrivateKeySigner) || !signer.privateKey) return null;
  return getPublicKey(hexToBytes(signer.privateKey)) === pubkey ? signer.privateKey : null;
}

export function KeyBackupModal({
  pubkey,
  signerName,
  onClose,
}: {
  pubkey: string;
  /** What holds the key when this browser doesn't, e.g. "Extension". */
  signerName: string;
  onClose: () => void;
}) {
  const [held] = useState(() => heldKey(pubkey));
  const [entered, setEntered] = useState<string | null>(null);
  const secretKeyHex = held ?? entered;
  const isAnonymous = useIsAnonymous(pubkey);
  const keys = useMemo(
    () =>
      secretKeyHex
        ? {
            secretKeyHex,
            nsec: nip19.nsecEncode(hexToBytes(secretKeyHex)),
            npub: nip19.npubEncode(pubkey),
          }
        : null,
    [secretKeyHex, pubkey],
  );
  const profile = getCachedProfile(pubkey);
  const backup = useKeyBackup(keys, profile?.displayName || profile?.name || "");

  return (
    <Modal
      open
      title="Back up your key"
      className="keep-account-modal"
      onClose={onClose}
      footer={
        <div className="wwz-modal-actions">
          <button className="wwz-modal-btn primary" type="button" onClick={onClose}>
            {backup.anySaved ? "Done" : "Close"}
          </button>
        </div>
      }
    >
      {keys ? (
        <>
          <p className="anon-modal-text">
            {held
              ? "Your account is a secret key, saved only in this browser. With a backup you can sign in again here or on another device."
              : "That's the key for this account. It isn't kept here, so save your backup before you close this."}{" "}
            Anyone who has your key can sign in as you.
          </p>
          {isAnonymous && (
            <p className="anon-modal-text">
              This account stays anonymous wherever you sign in with it.
            </p>
          )}
          <KeyBackup backup={backup} existing />
        </>
      ) : (
        <>
          <p className="anon-modal-text">
            Your key is in your signer ({signerName}), and Words With Zaps
            can&apos;t read it. The safest backup is the one your signer makes.
          </p>
          <p className="anon-modal-text">
            To make a printable sheet here, enter your key. It stays on this
            device and is forgotten when you close this.
          </p>
          <KeyImport
            submitLabel="Continue"
            busyLabel="Checking..."
            onKey={(hex) => {
              if (getPublicKey(hexToBytes(hex)) !== pubkey) {
                throw new Error("That key is for a different account.");
              }
              setEntered(hex);
            }}
          />
        </>
      )}
    </Modal>
  );
}

export default KeyBackupModal;
