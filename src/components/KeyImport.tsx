/**
 * Reads a secret key back in: typed or pasted, scanned from a QR code with the
 * camera, or taken from a photo or PDF of a backup sheet. Encrypted keys ask
 * for their password. Used to sign in, and by people whose key is in a signer
 * to make a backup sheet. The key stays in this component until it's submitted.
 */
import { useCallback, useRef, useState } from "react";
import { classifyPrivateKeyInput, decodePrivateKeyInput } from "../nostr/keys";
import { secretFromFile } from "../utils/keyScan";
import KeyScanner from "./KeyScanner";
import { CameraIcon, ClipboardIcon } from "./icons/LoginIcons";
import "./LoginScreen.css";

interface KeyImportProps {
  submitLabel: string;
  /** Shown while `onKey` runs. */
  busyLabel: string;
  busy?: boolean;
  /** Throw to show the message above the field. */
  onKey: (secretKeyHex: string) => void | Promise<void>;
}

export function KeyImport({ submitLabel, busyLabel, busy = false, onKey }: KeyImportProps) {
  const [input, setInput] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [readingFile, setReadingFile] = useState(false);
  const [fromSheet, setFromSheet] = useState(false);
  const [working, setWorking] = useState<"unlocking" | "submitting" | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const kind = classifyPrivateKeyInput(input);
  const disabled = busy || working !== null;

  const handleFound = useCallback((key: string) => {
    setInput(key);
    setPassword("");
    setError(null);
    setScanning(false);
    setFromSheet(true);
  }, []);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // so the same file can be picked again after a failure
    if (!file) return;
    setError(null);
    setReadingFile(true);
    try {
      handleFound(await secretFromFile(file));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read a key from that file.");
    } finally {
      setReadingFile(false);
    }
  };

  const submit = async () => {
    const trimmed = input.trim();
    if (!trimmed || disabled) return;
    setError(null);
    if (kind === "ncryptsec" && !password) {
      setError("Please enter the password for your ncryptsec key.");
      return;
    }
    try {
      if (kind === "ncryptsec") {
        setWorking("unlocking");
        // Let "Unlocking..." render before the slow, synchronous scrypt runs.
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const { secretKeyHex } = decodePrivateKeyInput(trimmed, password);
      setWorking("submitting");
      await onKey(secretKeyHex);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Invalid private key. Please check and try again.",
      );
    } finally {
      setWorking(null);
    }
  };

  return (
    <div className="key-import">
      {error && <div className="login-error">{error}</div>}

      {scanning ? (
        <KeyScanner onFound={handleFound} onCancel={() => setScanning(false)} />
      ) : (
        <div className="login-scan-row">
          <button
            type="button"
            className="login-scan-btn"
            onClick={() => {
              setError(null);
              setScanning(true);
            }}
            disabled={disabled}
          >
            <CameraIcon />
            Scan QR code
          </button>
          <button
            type="button"
            className="login-scan-btn"
            onClick={() => fileRef.current?.click()}
            disabled={readingFile || disabled}
          >
            <ClipboardIcon />
            {readingFile ? "Reading..." : "Choose file"}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,application/pdf,.pdf"
            hidden
            onChange={handleFile}
          />
        </div>
      )}

      <input
        type={kind === "ncryptsec" ? "text" : "password"}
        className="login-input"
        placeholder="nsec1... or ncryptsec1..."
        aria-label="Your secret key"
        value={input}
        onChange={(e) => {
          setInput(e.target.value);
          setError(null);
          setFromSheet(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && kind === "nsec") void submit();
        }}
        autoComplete="off"
        spellCheck={false}
      />

      {fromSheet && kind === "nsec" && (
        <div className="login-encrypted-note">Key found. Tap {submitLabel}.</div>
      )}

      {kind === "ncryptsec" && (
        <>
          <div className="login-encrypted-note">
            Encrypted key (<span className="login-nowrap">NIP-49</span>)
            detected. Enter its password to unlock it.
          </div>
          <input
            type="password"
            className="login-input"
            placeholder="Password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && password) void submit();
            }}
            autoFocus
          />
        </>
      )}

      <button
        type="button"
        className="login-btn login-btn-full"
        onClick={() => void submit()}
        disabled={!input.trim() || (kind === "ncryptsec" && !password) || disabled}
      >
        {working === "unlocking" ? "Unlocking..." : disabled ? busyLabel : submitLabel}
      </button>
    </div>
  );
}

export default KeyImport;
