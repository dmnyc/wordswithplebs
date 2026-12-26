/** The two ways out of an anonymous account: keep it, or leave it for good. */
import { useMemo, useState, useSyncExternalStore } from "react";
import { nip19 } from "nostr-tools";
import { hexToBytes } from "@noble/hashes/utils";
import Modal from "./Modal";
import KeyBackup, { useKeyBackup } from "./KeyBackup";
import type { AnonymousAccount } from "../stores/anonymousStore";
import { keepAnonymousAccount } from "../nostr/anonymousAccount";
import { forfeitGame } from "../nostr/abandonGame";
import { getUserGamesSnapshot, subscribeUserGames } from "../stores/userGamesStore";
import { otherPlayer } from "../utils/otherPlayer";
import "./AnonymousModals.css";

export function KeepAccountModal({
  account,
  onKept,
  onClose,
}: {
  account: AnonymousAccount;
  onKept: (name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(account.name);
  const [step, setStep] = useState<"name" | "key">("name");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keys = useMemo(
    () => ({
      secretKeyHex: account.secretKeyHex,
      nsec: nip19.nsecEncode(hexToBytes(account.secretKeyHex)),
      npub: nip19.npubEncode(account.pubkey),
    }),
    [account.secretKeyHex, account.pubkey],
  );
  const backup = useKeyBackup(keys, name.trim());

  const finish = async () => {
    if (saving || !backup.confirmed) return;
    setSaving(true);
    setError(null);
    try {
      await keepAnonymousAccount(account, name);
      onKept(name.trim());
    } catch (err) {
      console.warn("[KeepAccount] publish failed:", err);
      setError("Couldn't reach any relays. Check your connection and try again.");
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title="Keep this account"
      className="keep-account-modal"
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <div className="wwz-modal-actions">
          <button
            className="wwz-modal-btn"
            type="button"
            onClick={step === "name" ? onClose : () => setStep("name")}
            disabled={saving}
          >
            {step === "name" ? "Cancel" : "Back"}
          </button>
          {step === "name" ? (
            <button
              className="wwz-modal-btn primary"
              type="button"
              onClick={() => setStep("key")}
              disabled={!name.trim()}
            >
              Continue
            </button>
          ) : (
            <button
              className="wwz-modal-btn primary"
              type="button"
              onClick={() => void finish()}
              disabled={!backup.confirmed || saving}
            >
              {saving ? "Saving…" : "Keep account"}
            </button>
          )}
        </div>
      }
    >
      {step === "name" ? (
        <>
          <p className="anon-modal-text">
            Turn this into a regular account. Your games carry on, and you can
            zap, chat, and edit your profile.
          </p>
          <label className="anon-modal-label" htmlFor="keep-account-name">
            Display name
          </label>
          <input
            id="keep-account-name"
            type="text"
            className="login-input"
            value={name}
            maxLength={50}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && name.trim()) setStep("key");
            }}
          />
          <p className="anon-modal-text">
            This publishes a new profile with just this name. The generated
            picture, banner, and bio are removed.
          </p>
        </>
      ) : (
        <>
          <p className="anon-modal-text">
            Your account is a secret key, and this browser has the only copy.
            Save a backup: no one can reset it for you.
          </p>
          <KeyBackup backup={backup} />
          {error && <div className="login-error">{error}</div>}
        </>
      )}
    </Modal>
  );
}

export function LeaveAnonymousModal({
  account,
  onKeep,
  onLeave,
  onClose,
}: {
  account: AnonymousAccount;
  onKeep: () => void;
  onLeave: () => void | Promise<void>;
  onClose: () => void;
}) {
  const { games, isLoading } = useSyncExternalStore(subscribeUserGames, getUserGamesSnapshot);
  const openGames = games.filter((g) => (g.status ?? "active") === "active");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failed, setFailed] = useState(0);
  const checking = isLoading && !progress && openGames.length === 0;
  const count = openGames.length;
  const gameCount = (n: number) => `${n} game${n === 1 ? "" : "s"}`;

  const leave = async (skipFailed = false) => {
    if (progress) return;
    if (!skipFailed && count > 0) {
      setFailed(0);
      let errors = 0;
      const total = count;
      for (const [i, game] of openGames.entries()) {
        setProgress({ done: i, total });
        const opponent = game.opponentPubkey || otherPlayer(game.players, account.pubkey);
        try {
          if (!opponent) throw new Error("No opponent");
          await forfeitGame(game.gameId, opponent, account.pubkey);
        } catch (err) {
          console.warn("[LeaveAnonymous] forfeit failed:", game.gameId, err);
          errors += 1;
        }
      }
      setProgress(null);
      if (errors > 0) {
        setFailed(errors);
        return;
      }
    }
    await onLeave();
  };

  return (
    <Modal
      open
      title="Leave this account?"
      onClose={() => {
        if (!progress) onClose();
      }}
      footer={
        <div className="wwz-modal-actions">
          <button className="wwz-modal-btn" type="button" onClick={onClose} disabled={!!progress}>
            Cancel
          </button>
          <button
            className="wwz-modal-btn danger"
            type="button"
            onClick={() => void leave()}
            disabled={!!progress || checking}
          >
            {progress
              ? `Forfeiting ${progress.done + 1} of ${progress.total}…`
              : checking
                ? "Checking your games…"
                : failed > 0
                  ? "Try again"
                  : count > 0
                    ? `Forfeit ${gameCount(count)} and leave`
                    : "Leave"}
          </button>
          {failed > 0 && (
            <button className="wwz-modal-btn danger" type="button" onClick={() => void leave(true)}>
              Leave anyway
            </button>
          )}
          <button
            className="wwz-modal-btn primary"
            type="button"
            onClick={onKeep}
            disabled={!!progress}
          >
            Keep this account
          </button>
        </div>
      }
    >
      <p className="anon-modal-text">
        If you leave, the key for <strong>{account.name}</strong> is deleted
        from this browser. Without a backup, you can&apos;t sign in to it again.
      </p>
      {failed > 0 ? (
        <p className="anon-modal-text error" role="alert">
          {gameCount(failed)} couldn&apos;t be forfeited. If you leave anyway, your
          opponent will be left waiting for your turn.
        </p>
      ) : (
        count > 0 && (
          <p className="anon-modal-text">
            You have {gameCount(count)} in progress. Leaving forfeits{" "}
            {count === 1
              ? "it, so your opponent isn't left waiting."
              : "them, so your opponents aren't left waiting."}
          </p>
        )
      )}
    </Modal>
  );
}
