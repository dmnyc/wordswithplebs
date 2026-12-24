import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { NDKPrivateKeySigner, type NDKUser } from "@nostr-dev-kit/ndk";
import { QRCodeSVG } from "qrcode.react";
import {
  classifyPrivateKeyInput,
  decodePrivateKeyInput,
} from "../nostr/keys";
import {
  publishNewAccountProfile,
  publishNip65RelayList,
} from "../nostr/client";
import {
  ANONYMOUS_ABOUT,
  createAnonymousAccount,
  publishAnonymousAccount,
  randomAnonymousName,
} from "../nostr/anonymousAccount";
import { useAnonymousAccount, type AnonymousAccount } from "../stores/anonymousStore";
import {
  STARTER_MAX,
  STARTER_MIN,
  starterPoolOrderedFor,
  starterRelaysFor,
} from "../nostr/relayPolicy";
import type { Nip46Progress, NostrConnectSession } from "../hooks/useNostr";
import {
  BoltIcon,
  LockIcon,
  KeyIcon,
  CameraIcon,
  ClipboardIcon,
  UserIcon,
  RelayIcon,
} from "./icons/LoginIcons";
import { ZTileLoader } from "./ZTileLoader";
import { APP_VERSION } from "../version";
import { secretFromFile } from "../utils/keyScan";
import { detectSignerEnvironment } from "../utils/signerEnvironment";
import KeyScanner from "./KeyScanner";
import KeyBackup, { useKeyBackup, type BackupKeys } from "./KeyBackup";
import "./LoginScreen.css";

/** "← Back" label used by every step that returns to the previous screen. */
function BackLabel() {
  return (
    <span className="login-back-label">
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path
          d="M10 3.5L5.5 8l4.5 4.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      Back
    </span>
  );
}
import Shimmer from "./motion/Shimmer";

const ENABLE_NOSTRCONNECT_QR = true;

type LoginView =
  | "main"
  | "nip46-options"
  | "nip46-qr"
  | "nip46-bunker"
  | "create-intro"
  | "create-keys"
  | "create-profile"
  | "create-relays"
  | "anonymous";

type GeneratedKeys = BackupKeys & { pubkey: string };

interface LoginScreenProps {
  onConnected: () => void;
  user: NDKUser | null;
  isConnecting: boolean;
  error: string | null;
  connect: () => Promise<void>;
  connectWithPrivateKey: (privateKeyHex: string) => Promise<void>;
  connectWithBunker: (bunkerUri: string) => Promise<void>;
  generateKeypair: () => GeneratedKeys;
  startNostrConnect: () => Promise<NostrConnectSession>;
  waitForNostrConnect: (session: NostrConnectSession) => Promise<void>;
  cancelNostrConnect: () => void;
  nip46Progress: Nip46Progress | null;
  /** Opens the About dialog from the version link under the card. */
  onOpenAbout?: () => void;
}

export function LoginScreen({
  onConnected,
  user,
  isConnecting,
  error,
  connect,
  connectWithPrivateKey,
  connectWithBunker,
  generateKeypair,
  startNostrConnect,
  waitForNostrConnect,
  cancelNostrConnect,
  nip46Progress,
  onOpenAbout,
}: LoginScreenProps) {
  const [view, setView] = useState<LoginView>("main");

  // Errors from the signer hook belong to the screen they happened on. Hide
  // them once the user moves to another screen (e.g. a missing extension
  // error shouldn't follow them into the remote signer options).
  const [errorView, setErrorView] = useState<LoginView | null>(null);
  const [prevError, setPrevError] = useState(error);
  const [prevView, setPrevView] = useState(view);
  if (error !== prevError || view !== prevView) {
    setPrevError(error);
    setPrevView(view);
    // A new error is pinned to the current screen; a screen change alone
    // dismisses the old one.
    setErrorView(error !== prevError && error ? view : null);
  }
  const visibleError = error && errorView === view ? error : null;
  const [generatedKeys, setGeneratedKeys] = useState<GeneratedKeys | null>(
    null,
  );
  const [displayName, setDisplayName] = useState("");
  // How the new key has been saved so far. Confirming that unlocks finishing setup.
  const backup = useKeyBackup(generatedKeys, displayName);
  const resetBackup = backup.reset;
  const [selectedRelays, setSelectedRelays] = useState<string[]>([]);
  const [isPublishingRelays, setIsPublishingRelays] = useState(false);
  const [relayPublishError, setRelayPublishError] = useState<string | null>(
    null,
  );
  const [bunkerUri, setBunkerUri] = useState("");
  const savedAnonymous = useAnonymousAccount();
  const [anonymousName, setAnonymousName] = useState("");
  const [anonymousError, setAnonymousError] = useState<string | null>(null);
  const [startingAnonymous, setStartingAnonymous] = useState(false);
  const [nsecInput, setNsecInput] = useState("");
  const [ncryptPassword, setNcryptPassword] = useState("");
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [nsecError, setNsecError] = useState<string | null>(null);
  // Reading a key off a backup sheet: camera, photo, or the PDF itself.
  const [scanningKey, setScanningKey] = useState(false);
  const [readingKeyFile, setReadingKeyFile] = useState(false);
  const [keyFromSheet, setKeyFromSheet] = useState(false);
  const keyFileRef = useRef<HTMLInputElement>(null);
  const [nip46Waiting, setNip46Waiting] = useState(false);
  const [nip46Timeout, setNip46Timeout] = useState(40);
  const [copied, setCopied] = useState<string | null>(null);
  const [nostrConnectUri, setNostrConnectUri] = useState<string | null>(null);
  const [qrTimedOut, setQrTimedOut] = useState(false);
  const nostrConnectSessionRef = useRef<NostrConnectSession | null>(null);
  const timeoutRef = useRef<number | null>(null);
  const qrTimeoutRef = useRef<number | null>(null);

  const [signerEnv, setSignerEnv] = useState(() => detectSignerEnvironment());
  const [showOtherSignInOptions, setShowOtherSignInOptions] = useState(false);
  const [keySignInOpen, setKeySignInOpen] = useState(false);

  const privateKeyKind = classifyPrivateKeyInput(nsecInput);
  const starterPoolOrder = useMemo(
    () => (generatedKeys ? starterPoolOrderedFor(generatedKeys.pubkey) : []),
    [generatedKeys],
  );

  // Re-detect the signer environment after late-injecting WebViews (Amethyst,
  // Nostur, Keychat) or iOS Safari extensions (Nostr Build Shack, Nostash)
  // attach window.nostr.
  useEffect(() => {
    const refresh = () => setSignerEnv(detectSignerEnvironment());
    refresh();
    const timers = [150, 600, 1500].map((ms) => window.setTimeout(refresh, ms));
    window.addEventListener("focus", refresh);
    window.addEventListener("nostr:ready", refresh);
    return () => {
      timers.forEach((id) => clearTimeout(id));
      window.removeEventListener("focus", refresh);
      window.removeEventListener("nostr:ready", refresh);
    };
  }, []);

  // Clean up timeouts on unmount
  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearInterval(timeoutRef.current);
      }
      if (qrTimeoutRef.current) {
        clearTimeout(qrTimeoutRef.current);
      }
    };
  }, []);

  const handleExtensionConnect = async () => {
    setSignerEnv(detectSignerEnvironment());
    try {
      await connect();
      onConnected();
    } catch {
      // Error is displayed via the error prop
    }
  };

  const startCreateAccount = useCallback(() => {
    setView("create-intro");
  }, []);

  const startAnonymous = useCallback(() => {
    setAnonymousName(randomAnonymousName());
    setAnonymousError(null);
    setView("anonymous");
  }, []);

  // A new account, or the one already on this device.
  const handlePlayAnonymously = useCallback(
    async (existing?: AnonymousAccount) => {
      setAnonymousError(null);
      setStartingAnonymous(true);
      try {
        const account = existing ?? savedAnonymous ?? createAnonymousAccount(anonymousName);
        // Offline or slow relays don't stop the game: App retries until it's out.
        await Promise.race([
          publishAnonymousAccount(account).catch((err) =>
            console.warn("[LoginScreen] Anonymous profile not published yet:", err),
          ),
          new Promise((resolve) => setTimeout(resolve, 6000)),
        ]);
        await connectWithPrivateKey(account.secretKeyHex);
        onConnected();
      } catch (err) {
        setAnonymousError(
          err instanceof Error ? err.message : "Couldn't start. Please try again.",
        );
      } finally {
        setStartingAnonymous(false);
      }
    },
    [anonymousName, savedAnonymous, connectWithPrivateKey, onConnected],
  );

  const handleCreateAccount = useCallback(() => {
    const keys = generateKeypair();
    setGeneratedKeys(keys);
    setSelectedRelays(starterRelaysFor(keys.pubkey));
    setRelayPublishError(null);
    setIsPublishingRelays(false);
    resetBackup();
    setView("create-profile");
  }, [generateKeypair, resetBackup]);

  const handleKeyFound = useCallback((key: string) => {
    setNsecInput(key);
    setNcryptPassword("");
    setNsecError(null);
    setScanningKey(false);
    setKeyFromSheet(true);
  }, []);

  const handleKeyFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = ""; // so the same file can be picked again after a failure
      if (!file) return;
      setNsecError(null);
      setReadingKeyFile(true);
      try {
        handleKeyFound(await secretFromFile(file));
      } catch (err) {
        setNsecError(
          err instanceof Error ? err.message : "Couldn't read a key from that file.",
        );
      } finally {
        setReadingKeyFile(false);
      }
    },
    [handleKeyFound],
  );

  const handleNsecLogin = useCallback(async () => {
    const trimmed = nsecInput.trim();
    if (!trimmed) return;
    setNsecError(null);

    const kind = classifyPrivateKeyInput(trimmed);
    if (kind === "ncryptsec" && !ncryptPassword) {
      setNsecError("Please enter the password for your ncryptsec key.");
      return;
    }

    try {
      if (kind === "ncryptsec") {
        setIsDecrypting(true);
        // Yield a frame so "Unlocking..." renders before synchronous scrypt runs
        await new Promise((resolve) => setTimeout(resolve, 20));
      }

      const { secretKeyHex } = decodePrivateKeyInput(trimmed, ncryptPassword);
      setIsDecrypting(false);
      await connectWithPrivateKey(secretKeyHex);
      onConnected();
    } catch (err) {
      setIsDecrypting(false);
      setNsecError(
        err instanceof Error
          ? err.message
          : "Invalid private key. Please check and try again.",
      );
    }
  }, [nsecInput, ncryptPassword, connectWithPrivateKey, onConnected]);

  const handleToggleStarterRelay = useCallback((url: string) => {
    setRelayPublishError(null);
    setSelectedRelays((prev) => {
      if (prev.includes(url)) {
        return prev.filter((u) => u !== url);
      }
      if (prev.length >= STARTER_MAX) {
        return prev;
      }
      return [...prev, url];
    });
  }, []);

  const handlePublishAndFinishCreate = useCallback(async () => {
    if (!generatedKeys || isPublishingRelays) return;
    if (selectedRelays.length < STARTER_MIN) {
      setRelayPublishError("Keep at least two relays.");
      return;
    }

    setIsPublishingRelays(true);
    setRelayPublishError(null);

    try {
      const signer = new NDKPrivateKeySigner(generatedKeys.secretKeyHex);
      await publishNip65RelayList(
        selectedRelays.map((url) => ({ url, read: true, write: true })),
        {
          skipExistenceCheck: true,
          signer,
          pubkey: generatedKeys.pubkey,
          minRelays: STARTER_MIN,
          maxRelays: STARTER_MAX,
        },
      );

      const trimmedName = displayName.trim();
      if (trimmedName) {
        try {
          await publishNewAccountProfile(trimmedName, {
            signer,
            additionalRelays: selectedRelays,
          });
        } catch (profileErr) {
          console.warn(
            "[LoginScreen] Failed to publish initial profile metadata:",
            profileErr,
          );
        }
      }

      await connectWithPrivateKey(generatedKeys.secretKeyHex);
      onConnected();
    } catch (err) {
      setRelayPublishError(
        err instanceof Error
          ? err.message
          : "Failed to publish relay list. Try again or continue later.",
      );
    } finally {
      setIsPublishingRelays(false);
    }
  }, [
    generatedKeys,
    isPublishingRelays,
    selectedRelays,
    displayName,
    connectWithPrivateKey,
    onConnected,
  ]);

  const handleSkipRelayPublish = useCallback(async () => {
    if (!generatedKeys || isPublishingRelays) return;
    try {
      await connectWithPrivateKey(generatedKeys.secretKeyHex);
      onConnected();
    } catch {
      // Error handled by hook
    }
  }, [generatedKeys, isPublishingRelays, connectWithPrivateKey, onConnected]);

  const handleBunkerConnect = useCallback(async () => {
    if (!bunkerUri.trim()) return;

    setNip46Waiting(true);
    setNip46Timeout(40);

    // Start countdown timer
    timeoutRef.current = window.setInterval(() => {
      setNip46Timeout((prev) => {
        if (prev <= 1) {
          if (timeoutRef.current) {
            clearInterval(timeoutRef.current);
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    try {
      await connectWithBunker(bunkerUri.trim());
      if (timeoutRef.current) {
        clearInterval(timeoutRef.current);
      }
      onConnected();
    } catch {
      if (timeoutRef.current) {
        clearInterval(timeoutRef.current);
      }
      setNip46Waiting(false);
      // Error handled by hook
    }
  }, [bunkerUri, connectWithBunker, onConnected]);

  const handleShowQRCode = useCallback(async () => {
    setView("nip46-qr");
    setQrTimedOut(false);
    try {
      const session = await startNostrConnect();
      setNostrConnectUri(session.uri);
      nostrConnectSessionRef.current = session;
      qrTimeoutRef.current = window.setTimeout(
        () => setQrTimedOut(true),
        30000,
      );

      // Start waiting for connection in background
      waitForNostrConnect(session)
        .then(() => {
          onConnected();
        })
        .catch(() => {
          // Error handled by hook or canceled
        });
    } catch {
      // Error handled by hook
    }
  }, [startNostrConnect, waitForNostrConnect, onConnected]);

  const handleCancelQR = useCallback(() => {
    cancelNostrConnect();
    setNostrConnectUri(null);
    nostrConnectSessionRef.current = null;
    setQrTimedOut(false);
    if (qrTimeoutRef.current) {
      clearTimeout(qrTimeoutRef.current);
      qrTimeoutRef.current = null;
    }
    setView("nip46-options");
  }, [cancelNostrConnect]);

  const handleCancelNip46 = useCallback(() => {
    if (timeoutRef.current) {
      clearInterval(timeoutRef.current);
    }
    setNip46Waiting(false);
    setNip46Timeout(40);
  }, []);

  const copyToClipboard = useCallback((text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 2000);
  }, []);

  const resetToMain = useCallback(() => {
    setView("main");
    setGeneratedKeys(null);
    resetBackup();
    setDisplayName("");
    setSelectedRelays([]);
    setIsPublishingRelays(false);
    setRelayPublishError(null);
    setBunkerUri("");
    setNsecInput("");
    setNcryptPassword("");
    setIsDecrypting(false);
    setNsecError(null);
    setKeySignInOpen(false);
    setNip46Waiting(false);
    setNostrConnectUri(null);
    nostrConnectSessionRef.current = null;
    cancelNostrConnect();
    if (timeoutRef.current) {
      clearInterval(timeoutRef.current);
    }
  }, [cancelNostrConnect, resetBackup]);

  const versionLink = onOpenAbout ? (
    <button
      type="button"
      className="login-version"
      onClick={onOpenAbout}
      title="About Words With Zaps"
    >
      v{APP_VERSION}
    </button>
  ) : null;

  // If user is connected, show continue button
  if (user) {
    const profileName =
      user.profile?.displayName ||
      user.profile?.display_name ||
      user.profile?.name;
    return (
      <div className="login-screen">
        <div className="login-card">
          <img
            src="/assets/wwz_logo_stack.svg"
            alt="Words With Zaps"
            className="login-logo"
          />
          <div className="login-connected">
            {profileName ? (
              <>
                <p>Connected as:</p>
                <p className="login-pubkey">{profileName}</p>
              </>
            ) : (
              <div className="login-connecting-state">
                <ZTileLoader />
                <p>
                  <Shimmer text="Connecting..." />
                </p>
              </div>
            )}
            <button className="login-btn" onClick={onConnected}>
              Continue
            </button>
          </div>
        </div>
        {versionLink}
      </div>
    );
  }

  const createAccountBlock = (
    <div className="login-new-user">
      <button
        className="login-btn login-create-cta"
        onClick={startCreateAccount}
        disabled={isConnecting}
      >
        Create an account
      </button>
      <p className="login-create-caption">
        New to Nostr? Start here.
        <br />
        No email or phone number needed.
      </p>
      {anonymousError && view === "main" && (
        <div className="login-error">{anonymousError}</div>
      )}
      <button
        type="button"
        className="login-btn-secondary login-anonymous-cta"
        onClick={() =>
          savedAnonymous ? void handlePlayAnonymously(savedAnonymous) : startAnonymous()
        }
        disabled={isConnecting || startingAnonymous}
      >
        {startingAnonymous
          ? "Starting..."
          : savedAnonymous
            ? `Continue as ${savedAnonymous.name}`
            : "Play anonymously"}
      </button>
    </div>
  );

  const nip07Card = (
    <button
      className="login-option-card extension"
      onClick={handleExtensionConnect}
      disabled={isConnecting}
    >
      <div className="login-option-icon icon-yellow">
        <BoltIcon />
      </div>
      <div className="login-option-content">
        <div className="login-option-title-row">
          <div className="login-option-title">
            {isConnecting ? "Connecting..." : signerEnv.nip07Title}
          </div>
          {signerEnv.hasNip07 && (
            <span className="login-detected-pill">Detected</span>
          )}
        </div>
        <div className="login-option-desc">
          {isConnecting ? (
            signerEnv.nip07ConnectingText
          ) : (
            <>
              {signerEnv.nip07Subtitle}{" "}
              <span className="login-nowrap login-nip">(NIP-07)</span>
            </>
          )}
        </div>
      </div>
    </button>
  );

  const remoteCard = (
    <button
      className="login-option-card remote"
      onClick={() => setView("nip46-options")}
      disabled={isConnecting}
    >
      <div className="login-option-icon icon-purple">
        <LockIcon />
      </div>
      <div className="login-option-content">
        <div className="login-option-title">Signer app</div>
        <div className="login-option-desc">
          Amber, Primal, or another remote signer{" "}
          <span className="login-nowrap login-nip">(NIP-46)</span>
        </div>
      </div>
    </button>
  );

  const keySignInDetails = (
    <details className="login-key-signin" open={keySignInOpen}>
      <summary
        onClick={(e) => {
          e.preventDefault();
          setKeySignInOpen((prev) => {
            const next = !prev;
            if (!next) {
              setNsecError(null);
              setScanningKey(false);
            }
            return next;
          });
        }}
      >
        <span className="login-key-signin-icon" aria-hidden="true">
          <KeyIcon />
        </span>
        Sign in with key
      </summary>

      {keySignInOpen && (
        <>
          {nsecError && <div className="login-error">{nsecError}</div>}

          <input
            type={privateKeyKind === "ncryptsec" ? "text" : "password"}
            className="login-input"
            placeholder="nsec1... or ncryptsec1..."
            aria-label="Your secret key"
            value={nsecInput}
            onChange={(e) => {
              setNsecInput(e.target.value);
              setNsecError(null);
              setKeyFromSheet(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && privateKeyKind === "nsec") {
                handleNsecLogin();
              }
            }}
            autoComplete="off"
            spellCheck={false}
          />

          {scanningKey ? (
            <KeyScanner
              onFound={handleKeyFound}
              onCancel={() => setScanningKey(false)}
            />
          ) : (
            <div className="login-scan-row">
              <button
                type="button"
                className="login-scan-btn"
                onClick={() => {
                  setNsecError(null);
                  setScanningKey(true);
                }}
                disabled={isDecrypting || isConnecting}
              >
                <CameraIcon />
                Scan QR code
              </button>
              <button
                type="button"
                className="login-scan-btn"
                onClick={() => keyFileRef.current?.click()}
                disabled={readingKeyFile || isDecrypting || isConnecting}
              >
                <ClipboardIcon />
                {readingKeyFile ? "Reading..." : "Choose file"}
              </button>
              <input
                ref={keyFileRef}
                type="file"
                accept="image/*,application/pdf,.pdf"
                hidden
                onChange={handleKeyFile}
              />
            </div>
          )}

          {keyFromSheet && privateKeyKind === "nsec" && (
            <div className="login-encrypted-note">
              Key found on your backup sheet. Tap Sign in.
            </div>
          )}

          {privateKeyKind === "ncryptsec" && (
            <>
              <div className="login-encrypted-note">
                Encrypted key (<span className="login-nowrap">NIP-49</span>)
                detected. Enter its password to unlock it.
              </div>
              <input
                type="password"
                className="login-input"
                placeholder="Password"
                value={ncryptPassword}
                onChange={(e) => {
                  setNcryptPassword(e.target.value);
                  setNsecError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && ncryptPassword) {
                    handleNsecLogin();
                  }
                }}
                autoFocus
              />
            </>
          )}

          <button
            className="login-btn login-btn-full"
            onClick={handleNsecLogin}
            disabled={
              !nsecInput.trim() ||
              (privateKeyKind === "ncryptsec" && !ncryptPassword) ||
              isDecrypting ||
              isConnecting
            }
          >
            {isDecrypting
              ? "Unlocking..."
              : isConnecting
                ? "Connecting..."
                : "Sign in"}
          </button>

          <p className="login-hint">
            Paste the key from your backup sheet: an <code>nsec</code>, or an{" "}
            <code>ncryptsec</code> and its password. It stays on this device and
            is never sent to a server. A signer app or extension keeps it safer.
          </p>
        </>
      )}
    </details>
  );

  return (
    <div className="login-screen">
      <div className={`login-card${view.startsWith("create-") || view === "anonymous" ? " login-card--wide" : ""}`}>
        <img
          src="/assets/wwz_logo_stack.svg"
          alt="Words With Zaps"
          className="login-logo"
        />
        <p className="login-subtitle">A P2P Crossword Game on Nostr</p>

        {visibleError && <div className="login-error">{visibleError}</div>}

        {/* Main View - Option Cards */}
        {view === "main" && (
          <div className="login-options">
            {signerEnv.collapseAlternativeSigners ? (
              <div className="login-onetap-stack">
                <div className="login-onetap-status">
                  <span className="login-onetap-dot" aria-hidden="true" />
                  <span>{signerEnv.nip07ReadyBadgeText}</span>
                </div>

                <button
                  type="button"
                  className="login-btn login-onetap-btn"
                  onClick={handleExtensionConnect}
                  disabled={isConnecting}
                >
                  <BoltIcon />
                  <span>
                    {isConnecting
                      ? "Waiting for approval…"
                      : signerEnv.nip07Title}
                  </span>
                </button>

                <p className="login-onetap-note">
                  {isConnecting
                    ? signerEnv.nip07ConnectingText
                    : signerEnv.clientName
                      ? `Your keys stay safely inside ${signerEnv.clientName}.`
                      : "Your keys stay safely in your Nostr signer."}
                </p>

                <button
                  type="button"
                  className="login-other-toggle"
                  aria-expanded={showOtherSignInOptions}
                  onClick={() => setShowOtherSignInOptions((prev) => !prev)}
                >
                  <span>Other sign-in options</span>
                  <span
                    className={`login-other-caret${showOtherSignInOptions ? " open" : ""}`}
                    aria-hidden="true"
                  >
                    ▾
                  </span>
                </button>

                {showOtherSignInOptions && (
                  <div className="login-other-panel">
                    {remoteCard}
                    {keySignInDetails}
                    <div className="login-divider">
                      <span>New to Nostr?</span>
                    </div>
                    {createAccountBlock}
                  </div>
                )}
              </div>
            ) : (
              <>
                {createAccountBlock}

                <div className="login-divider">
                  <span>Already on Nostr? Sign in</span>
                </div>

                {signerEnv.preferRemoteSigner ? (
                  <>
                    {remoteCard}
                    {nip07Card}
                  </>
                ) : (
                  <>
                    {nip07Card}
                    {remoteCard}
                  </>
                )}

                {keySignInDetails}
              </>
            )}
          </div>
        )}

        {/* NIP-46 Options */}
        {view === "nip46-options" && (
          <div className="login-expanded">
            <div className="login-expanded-header">
              <div className="login-option-icon icon-purple">
                <LockIcon />
              </div>
              <div className="login-option-title">Remote Signer</div>
            </div>

            <div className="login-suboptions">
              {ENABLE_NOSTRCONNECT_QR && (
                <button className="login-suboption" onClick={handleShowQRCode}>
                  <span className="login-suboption-icon icon-blue">
                    <CameraIcon />
                  </span>
                  <div>
                    <div className="login-suboption-title">Scan QR Code</div>
                    <div className="login-suboption-desc">
                      For Primal mobile and other apps
                    </div>
                  </div>
                </button>
              )}

              <button
                className="login-suboption"
                onClick={() => setView("nip46-bunker")}
              >
                <span className="login-suboption-icon icon-orange">
                  <ClipboardIcon />
                </span>
                <div>
                  <div className="login-suboption-title">Paste Bunker URL</div>
                  <div className="login-suboption-desc">
                    For Amber and other signers
                  </div>
                </div>
              </button>
            </div>

            <button className="login-cancel" onClick={resetToMain}>
              <BackLabel />
            </button>
          </div>
        )}

        {/* NIP-46 QR Code */}
        {ENABLE_NOSTRCONNECT_QR && view === "nip46-qr" && (
          <div className="login-expanded">
            <div className="login-expanded-header">
              <span className="login-suboption-icon icon-blue">
                <CameraIcon />
              </span>
              <div className="login-option-title">Scan with Remote Signer</div>
            </div>

            {nostrConnectUri ? (
              <div className="login-qr-container">
                <div className="login-qr-code">
                  <QRCodeSVG
                    value={nostrConnectUri}
                    size={200}
                    bgColor="#ffffff"
                    fgColor="#000000"
                    level="H"
                    imageSettings={{
                      src: "/favicon.svg",
                      height: 28,
                      width: 28,
                      excavate: true,
                    }}
                  />
                </div>

                <div className="login-qr-uri">
                  <span className="login-qr-uri-text">
                    {nostrConnectUri.substring(0, 32)}...
                  </span>
                  <button
                    className="login-qr-copy"
                    onClick={() =>
                      copyToClipboard(nostrConnectUri, "nostrconnect")
                    }
                  >
                    {copied === "nostrconnect" ? "✓" : "Copy"}
                  </button>
                </div>

                <div className="login-qr-waiting">
                  <ZTileLoader size="sm" />
                  <span>Waiting for connection...</span>
                </div>
                <p className="login-hint">
                  Best with Primal. Amber users should use the Bunker URL flow
                  instead.
                </p>
                {qrTimedOut && (
                  <div className="login-qr-timeout-hint">
                    If your connection is taking too long, try resetting your
                    signer.
                  </div>
                )}
              </div>
            ) : (
              <div className="login-qr-loading">
                <ZTileLoader />
                <p>Generating QR code...</p>
              </div>
            )}

            <button className="login-cancel" onClick={handleCancelQR}>
              <BackLabel />
            </button>
          </div>
        )}

        {/* NIP-46 Bunker URL */}
        {view === "nip46-bunker" && (
          <div className="login-expanded">
            <div className="login-expanded-header">
              <span className="login-suboption-icon icon-orange">
                <ClipboardIcon />
              </span>
              <div className="login-option-title">Paste Bunker URL</div>
            </div>

            {!nip46Waiting ? (
              <>
                <input
                  type="text"
                  className="login-input"
                  placeholder="bunker://..."
                  value={bunkerUri}
                  onChange={(e) => setBunkerUri(e.target.value)}
                />

                <div className="login-btn-row">
                  <button
                    className="login-btn-secondary"
                    onClick={() => setView("nip46-options")}
                  >
                    <BackLabel />
                  </button>
                  <button
                    className="login-btn"
                    onClick={handleBunkerConnect}
                    disabled={!bunkerUri.trim() || isConnecting}
                  >
                    Connect
                  </button>
                </div>

                <p className="login-hint">
                  Paste a bunker:// URL from Amber or another signer
                </p>
              </>
            ) : (
              <div className="login-waiting">
                <ZTileLoader />
                <p className="login-waiting-text">
                  {nip46Progress?.stage === "parsing"
                    ? "Validating bunker URL..."
                    : nip46Progress?.stage === "connecting"
                      ? "Connecting to signer relays..."
                      : nip46Progress?.stage === "auth-url"
                        ? "Open this URL to approve the connection:"
                        : nip46Progress?.stage === "finalizing"
                          ? "Almost there..."
                          : "Waiting for your signer to approve..."}
                </p>
                {nip46Progress?.stage === "auth-url" &&
                  nip46Progress.authUrl && (
                    <a
                      href={nip46Progress.authUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="login-link"
                    >
                      {nip46Progress.authUrl}
                    </a>
                  )}
                <p className="login-waiting-timeout">
                  Timeout in {nip46Timeout}s
                </p>
                <button
                  className="login-btn-secondary"
                  onClick={handleCancelNip46}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}

        {/* Play anonymously: shows the exact profile before it's published */}
        {view === "anonymous" && (
          <div className="login-expanded">
            <div className="login-expanded-header">
              <span className="login-suboption-icon icon-blue">
                <UserIcon />
              </span>
              <div className="login-option-title">Play anonymously</div>
            </div>
            <p className="login-intro-text">
              Start a game now with a generated account. This is what other
              players will see:
            </p>
            <div className="login-anon-card">
              <img src="/assets/default-banner.png" alt="" className="login-anon-banner" />
              <img src="/assets/default-avatar.png" alt="" className="login-anon-avatar" />
              <div className="login-anon-name-row">
                <span className="login-anon-name">{anonymousName}</span>
                <button
                  type="button"
                  className="login-other-options-link"
                  onClick={() => setAnonymousName(randomAnonymousName())}
                  disabled={startingAnonymous}
                >
                  New name
                </button>
              </div>
              <p className="login-anon-about">{ANONYMOUS_ABOUT}</p>
            </div>
            <ul className="login-intro-list">
              <li>You can play anyone and share your moves.</li>
              <li>Zaps, chat, and editing your profile need a regular account.</li>
              <li>
                The account lives only in this browser. You can keep it later
                without losing your games.
              </li>
            </ul>
            {anonymousError && <div className="login-error">{anonymousError}</div>}
            <div className="login-btn-row">
              <button
                className="login-btn-secondary"
                onClick={resetToMain}
                disabled={startingAnonymous}
              >
                <BackLabel />
              </button>
              <button
                className="login-btn"
                onClick={() => void handlePlayAnonymously()}
                disabled={startingAnonymous}
              >
                {startingAnonymous ? "Starting..." : "Start playing"}
              </button>
            </div>
          </div>
        )}

        {/* Sign in with ncryptsec (recommended) or nsec (discouraged), or create new keys */}
        {/* Create Account - Step 1: what a key is */}
        {view === "create-intro" && (
          <div className="login-expanded">
            <p className="login-step">Step 1 of 3</p>
            <div className="login-expanded-header">
              <span className="login-suboption-icon icon-green">
                <KeyIcon />
              </span>
              <div className="login-option-title">Your key is your account</div>
            </div>
            <p className="login-intro-text">
              Nostr doesn&apos;t use emails or passwords. Your account is a
              secret key: a long code that only you should have.
            </p>
            <ul className="login-intro-list">
              <li>Anyone who has your key can sign in as you.</li>
              <li>
                No one can reset it or send you a new one, not even Words With
                Zaps.
              </li>
              <li>
                The same key works in other Nostr apps, so your name and
                friends come with you.
              </li>
            </ul>
            <p className="login-intro-text">
              Next, you&apos;ll pick a name and save a backup of your key.
            </p>
            <div className="login-btn-row">
              <button className="login-btn-secondary" onClick={resetToMain}>
                <BackLabel />
              </button>
              <button className="login-btn" onClick={handleCreateAccount}>
                Create my key
              </button>
            </div>
          </div>
        )}

        {/* Create Account - Step 2: display name (before the backup, so the
            backup sheet can show it) */}
        {view === "create-profile" && generatedKeys && (
          <div className="login-expanded">
            <p className="login-step">Step 2 of 3</p>
            <div className="login-expanded-header">
              <span className="login-suboption-icon icon-blue">
                <UserIcon />
              </span>
              <div className="login-option-title">Choose a display name</div>
            </div>
            <p className="login-intro-text">
              This is what other players see. You can change it later.
            </p>
            <input
              type="text"
              className="login-input"
              placeholder="Display name"
              value={displayName}
              maxLength={50}
              onChange={(e) => setDisplayName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && displayName.trim()) setView("create-keys");
              }}
              autoFocus
            />
            <div className="login-btn-row">
              <button
                className="login-btn-secondary"
                onClick={() => setView("create-intro")}
              >
                <BackLabel />
              </button>
              <button
                className="login-btn"
                onClick={() => setView("create-keys")}
                disabled={!displayName.trim()}
              >
                Continue
              </button>
            </div>
          </div>
        )}

        {/* Create Account - Step 3: save the key */}
        {view === "create-keys" && generatedKeys && (
          <div className="login-expanded">
            <p className="login-step">Step 3 of 3</p>
            <div className="login-expanded-header">
              <span className="login-suboption-icon icon-green">
                <KeyIcon />
              </span>
              <div className="login-option-title">
                Save your key <span className="login-nip">(nsec)</span>
              </div>
            </div>
            <p className="login-intro-text">
              Your key is saved in this browser, but browsers forget. This
              backup is the only way back into your account.
            </p>

            {relayPublishError && (
              <div className="login-error">{relayPublishError}</div>
            )}

            <KeyBackup backup={backup} />

            <p className="login-signer-tip">
              Later, you can move your key into a signer like{" "}
              <a href="https://sidecar.top" target="_blank" rel="noopener noreferrer">
                Sidecar
              </a>{" "}
              (browser extension) or{" "}
              <a
                href="https://zapstore.dev/apps/com.greenart7c3.nostrsigner"
                target="_blank"
                rel="noopener noreferrer"
              >
                Amber
              </a>{" "}
              (Android) to use it across Nostr apps.
            </p>

            <div className="login-btn-row">
              <button
                className="login-btn-secondary"
                onClick={() => setView("create-profile")}
                disabled={isPublishingRelays || isConnecting}
              >
                <BackLabel />
              </button>
              <button
                className="login-btn"
                onClick={handlePublishAndFinishCreate}
                disabled={
                  !backup.confirmed ||
                  selectedRelays.length < STARTER_MIN ||
                  isPublishingRelays ||
                  isConnecting
                }
              >
                {isPublishingRelays
                  ? "Setting up..."
                  : isConnecting
                    ? "Connecting..."
                    : "Start playing"}
              </button>
            </div>

            <div className="login-relay-skip-row">
              <button
                type="button"
                className="login-other-options-link"
                onClick={() => setView("create-relays")}
                disabled={isPublishingRelays || isConnecting}
              >
                Choose relays ({selectedRelays.length})
              </button>
              {relayPublishError && backup.confirmed && (
                <button
                  type="button"
                  className="login-other-options-link"
                  onClick={handleSkipRelayPublish}
                  disabled={isPublishingRelays || isConnecting}
                >
                  Skip relay setup for now
                </button>
              )}
            </div>
          </div>
        )}

        {/* Create Account - optional relay choice, reached from step 3 */}
        {view === "create-relays" && generatedKeys && (
          <div className="login-expanded">
            <div className="login-expanded-header">
              <span className="login-suboption-icon icon-green">
                <RelayIcon />
              </span>
              <div className="login-option-title">Choose relays</div>
            </div>

            <p className="login-relay-desc">
              Relays are the servers that carry your games and profile. These
              are picked for you; most players never change them. They&apos;re
              published as your <span className="login-nowrap">NIP-65</span>{" "}
              relay list so opponents and other Nostr apps can find you.
            </p>

            <div className="login-relay-list" role="group" aria-label="Recommended relays">
              {starterPoolOrder.map((relayUrl) => {
                const checked = selectedRelays.includes(relayUrl);
                const disabled =
                  !checked && selectedRelays.length >= STARTER_MAX;
                return (
                  <label
                    key={relayUrl}
                    className={`login-relay-item${checked ? " selected" : ""}${disabled ? " disabled" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => handleToggleStarterRelay(relayUrl)}
                    />
                    <span className="login-relay-url" dir="ltr" title={relayUrl}>
                      {relayUrl.replace(/^wss:\/\//, "")}
                    </span>
                  </label>
                );
              })}
            </div>

            <p
              className={`login-relay-need${selectedRelays.length < STARTER_MIN ? " warn" : ""}`}
            >
              {selectedRelays.length < STARTER_MIN
                ? "Keep at least two relays."
                : `Choose ${STARTER_MIN}–${STARTER_MAX} relays (${selectedRelays.length} selected).`}
            </p>

            <button
              className="login-btn login-btn-full"
              onClick={() => setView("create-keys")}
              disabled={selectedRelays.length < STARTER_MIN}
            >
              Done
            </button>
          </div>
        )}
      </div>
      {versionLink}
    </div>
  );
}

export default LoginScreen;
