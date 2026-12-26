/**
 * Saving a secret key: a printable sheet, the key itself, or an encrypted
 * sheet, then a checkbox to confirm. Used when creating an account, when
 * keeping an anonymous one, and to back up an existing one, which can also be
 * shown as a QR code to scan on another device. The state lives in `useKeyBackup` so it survives
 * moving between steps.
 */
import { useCallback, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { encryptToNcryptsec } from "../nostr/keys";
import { copySecret } from "../utils/secretClipboard";
import "./LoginScreen.css";

export interface BackupKeys {
  nsec: string;
  npub: string;
  secretKeyHex: string;
}

export function useKeyBackup(keys: BackupKeys | null, name: string) {
  const [showKey, setShowKey] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [saved, setSaved] = useState<{
    sheet?: boolean;
    copy?: boolean;
    encrypted?: boolean;
  }>({});
  const [checked, setChecked] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [saving, setSaving] = useState<"sheet" | "encrypted" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [justCopied, setJustCopied] = useState(false);
  const [encryptedOpen, setEncryptedOpen] = useState(false);
  const anySaved = Boolean(saved.sheet || saved.copy || saved.encrypted);

  const reset = useCallback(() => {
    setShowKey(false);
    setShowQr(false);
    setSaved({});
    setChecked(false);
    setPassword("");
    setPasswordConfirm("");
    setError(null);
    setEncryptedOpen(false);
  }, []);

  // The backup sheet code (PDF writer and QR encoder) loads on first use.
  const downloadSheet = async () => {
    if (!keys) return;
    setError(null);
    setSaving("sheet");
    try {
      const { buildBackupSheet, backupSheetFilename, saveBlob } = await import(
        "../utils/backupSheet"
      );
      const blob = buildBackupSheet({ nsec: keys.nsec, npub: keys.npub, name });
      if (await saveBlob(blob, backupSheetFilename(keys.npub, false))) {
        setSaved((prev) => ({ ...prev, sheet: true }));
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Couldn't create the backup sheet.",
      );
    } finally {
      setSaving(null);
    }
  };

  const downloadEncryptedSheet = async () => {
    if (!keys) return;
    setError(null);
    if (password.length < 8) {
      setError("Use a password with at least 8 characters.");
      return;
    }
    if (password !== passwordConfirm) {
      setError("The passwords don't match.");
      return;
    }
    setSaving("encrypted");
    try {
      // Let "Encrypting..." render before the slow, synchronous scrypt runs.
      await new Promise((resolve) => setTimeout(resolve, 20));
      const ncryptsec = encryptToNcryptsec(keys.secretKeyHex, password);
      const { buildBackupSheet, backupSheetFilename, saveBlob } = await import(
        "../utils/backupSheet"
      );
      const blob = buildBackupSheet({ ncryptsec, npub: keys.npub, name });
      if (await saveBlob(blob, backupSheetFilename(keys.npub, true))) {
        setSaved((prev) => ({ ...prev, encrypted: true }));
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Couldn't encrypt the backup.",
      );
    } finally {
      setSaving(null);
    }
  };

  const copyKey = async () => {
    if (!keys) return;
    try {
      await copySecret(keys.nsec);
      setSaved((prev) => ({ ...prev, copy: true }));
      setJustCopied(true);
      setTimeout(() => setJustCopied(false), 2000);
    } catch {
      setError("Couldn't copy. Show the key and copy it by hand.");
    }
  };

  return {
    keys,
    /** Saved at least one way, and the player ticked the box. */
    confirmed: anySaved && checked,
    reset,
    showKey,
    setShowKey,
    showQr,
    setShowQr,
    saved,
    anySaved,
    checked,
    setChecked,
    password,
    setPassword,
    passwordConfirm,
    setPasswordConfirm,
    saving,
    error,
    setError,
    justCopied,
    encryptedOpen,
    setEncryptedOpen,
    downloadSheet,
    downloadEncryptedSheet,
    copyKey,
  };
}

export function KeyBackup({
  backup: b,
  existing = false,
}: {
  backup: ReturnType<typeof useKeyBackup>;
  /** An account already in use: offers the QR code and skips the checkbox. */
  existing?: boolean;
}) {
  if (!b.keys) return null;
  return (
    <>
      {b.error && <div className="login-error">{b.error}</div>}

      <button
        className={`login-backup-btn${b.saved.sheet ? " downloaded" : ""}`}
        onClick={b.downloadSheet}
        disabled={b.saving !== null}
      >
        {b.saving === "sheet"
          ? "Preparing..."
          : b.saved.sheet
            ? "✓ Backup sheet saved"
            : "Download backup sheet (PDF)"}
      </button>
      <p className="login-backup-caption">
        One page with your key and a QR code. Print it, or keep the file
        somewhere private.
      </p>

      <div className="login-key-section">
        <div className="login-key-label">
          <span>Or copy your secret key</span>
          <button
            className="login-key-toggle"
            onClick={() => b.setShowKey(!b.showKey)}
          >
            {b.showKey ? "Hide" : "Show"}
          </button>
        </div>
        <div
          className={`login-key-box ${b.showKey ? "" : "masked"}`}
        >
          {b.showKey
            ? b.keys.nsec
            : "••••••••••••••••••••••••••••••••••••••••••••••••"}
          <button className="login-key-copy" onClick={b.copyKey}>
            {b.justCopied ? "✓" : "Copy"}
          </button>
        </div>
        <p className="login-backup-caption">
          {b.saved.copy
            ? "Copied. Paste it into a password manager. Your clipboard clears in 60 seconds."
            : "Paste it into a password manager. Never send it by email or chat."}
        </p>
      </div>

      {existing && (
        <div className="login-key-section">
          <div className="login-key-label">
            <span>Or scan it with another device</span>
            <button
              type="button"
              className="login-key-toggle"
              onClick={() => b.setShowQr(!b.showQr)}
            >
              {b.showQr ? "Hide" : "Show QR code"}
            </button>
          </div>
          {b.showQr && (
            <div className="login-key-qr">
              <QRCodeSVG
                value={b.keys.nsec}
                size={208}
                bgColor="#ffffff"
                fgColor="#000000"
                level="M"
                marginSize={2}
                title="Your secret key as a QR code"
              />
            </div>
          )}
          <p className="login-backup-caption">
            {b.showQr
              ? "On the other device, choose Sign in with key or backup, then Scan QR code. Hide this when you're done."
              : "This is your secret key. Make sure no one else can see your screen."}
          </p>
        </div>
      )}

      <details className="login-advanced" open={b.encryptedOpen}>
        <summary
          onClick={(e) => {
            e.preventDefault();
            b.setEncryptedOpen((prev) => !prev);
          }}
        >
          <span>
            Or save a <span className="login-nowrap">password-protected</span>{" "}
            encrypted sheet{" "}
            <span className="login-nowrap login-nip">(ncryptsec)</span>
          </span>
        </summary>
        {b.encryptedOpen && (
          <>
            <p className="login-backup-caption">
              Locks your key with a password, so the sheet is safe to
              store anywhere. You&apos;ll need both the sheet and the
              password to sign in, and not every Nostr app accepts it.
            </p>
            <input
              type="password"
              className="login-input login-input-compact"
              placeholder="Choose a password (8+ characters)"
              autoComplete="new-password"
              value={b.password}
              onChange={(e) => {
                b.setPassword(e.target.value);
                b.setError(null);
              }}
              disabled={b.saving !== null}
            />
            <input
              type="password"
              className="login-input login-input-compact"
              placeholder="Type it again"
              autoComplete="new-password"
              value={b.passwordConfirm}
              onChange={(e) => {
                b.setPasswordConfirm(e.target.value);
                b.setError(null);
              }}
              disabled={b.saving !== null}
            />
            <button
              className={`login-btn-secondary login-encrypted-btn${b.saved.encrypted ? " saved" : ""}`}
              onClick={b.downloadEncryptedSheet}
              disabled={
                !b.password ||
                !b.passwordConfirm ||
                b.saving !== null
              }
            >
              {b.saving === "encrypted"
                ? "Encrypting..."
                : b.saved.encrypted
                  ? "✓ Encrypted sheet saved"
                  : "Download encrypted sheet"}
            </button>
          </>
        )}
      </details>

      {!existing && (
        <label
          className={`login-check${b.anySaved ? "" : " disabled"}`}
        >
          <input
            type="checkbox"
            checked={b.checked}
            disabled={!b.anySaved}
            onChange={(e) => b.setChecked(e.target.checked)}
          />
          <span>I saved my key somewhere safe</span>
        </label>
      )}
    </>
  );
}

export default KeyBackup;
