import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { nip19 } from "nostr-tools";
import { hexToBytes } from "@noble/hashes/utils";
import { NDKPrivateKeySigner } from "@nostr-dev-kit/ndk";
import { getCurrentUser, getNDK } from "../nostr/client";
import { encryptToNcryptsec } from "../nostr/keys";
import { fetchProfileMetadata, updateProfile } from "../nostr/profiles";
import { uploadImage } from "../nostr/imageUpload";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import { CameraIcon } from "./icons/LoginIcons";
import { ZTileLoader } from "./ZTileLoader";
import ProfileRecovery from "./ProfileRecovery";
import UserAvatar from "./UserAvatar";
import "./ProfileSettings.css";
import Shimmer from "./motion/Shimmer";

interface ProfileSettingsProps {
  onClose: () => void;
  onToast?: (message: string, tone?: "success" | "error" | "info") => void;
}

interface FormState {
  displayName: string;
  name: string;
  about: string;
  picture: string;
  banner: string;
  nip05: string;
  website: string;
  lud16: string;
}

const DISPLAY_NAME_LIMIT = 50;
const NAME_LIMIT = 30;

const initialFormState: FormState = {
  displayName: "",
  name: "",
  about: "",
  picture: "",
  banner: "",
  nip05: "",
  website: "",
  lud16: "",
};

export function ProfileSettings({ onClose, onToast }: ProfileSettingsProps) {
  useBodyScrollLock(true);
  const [formState, setFormState] = useState<FormState>(initialFormState);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [backupPassword, setBackupPassword] = useState("");
  const [backupPasswordConfirm, setBackupPasswordConfirm] = useState("");
  const [savingSheet, setSavingSheet] = useState<"sheet" | "encrypted" | null>(
    null,
  );
  // A restore publishes a profile too; saving at the same time would race it.
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadingPicture, setUploadingPicture] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);

  const pictureInputRef = useRef<HTMLInputElement>(null);
  const bannerInputRef = useRef<HTMLInputElement>(null);

  const user = getCurrentUser();
  const isNsecUser = getNDK().signer instanceof NDKPrivateKeySigner;
  const npub = useMemo(
    () => user?.npub || (user?.pubkey ? nip19.npubEncode(user.pubkey) : null),
    [user?.npub, user?.pubkey],
  );
  const [copiedNpub, setCopiedNpub] = useState(false);

  const showProfile = useCallback((metadata: Record<string, unknown>) => {
    setFormState({
      displayName: String(metadata.display_name || metadata.displayName || ""),
      name: String(metadata.name || ""),
      about: String(metadata.about || ""),
      picture: String(metadata.picture || ""),
      banner: String(metadata.banner || ""),
      nip05: String(metadata.nip05 || ""),
      website: String(metadata.website || ""),
      lud16: String(metadata.lud16 || ""),
    });
  }, []);

  const loadProfile = useCallback(async () => {
    if (!user?.pubkey) {
      setError("Not logged in");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      // First try NDK's fetchProfile (same as NavBar, reliably fresh)
      await user.fetchProfile();
      const ndkProfile = user.profile as Record<string, unknown> | undefined;

      // Fall back to relay query if NDK profile is empty
      const metadata =
        ndkProfile && Object.keys(ndkProfile).length > 0
          ? ndkProfile
          : await fetchProfileMetadata(user.pubkey);

      if (metadata) showProfile(metadata);
    } catch (err) {
      console.error("[ProfileSettings] Failed to load profile:", err);
      setError("Failed to load profile");
    } finally {
      setLoading(false);
    }
  }, [user, showProfile]);

  // Load profile on mount
  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const handleInputChange = useCallback(
    (field: keyof FormState) =>
      (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const value = e.target.value;

        // Enforce character limits
        if (field === "displayName" && value.length > DISPLAY_NAME_LIMIT)
          return;
        if (field === "name" && value.length > NAME_LIMIT) return;

        setFormState((prev) => ({ ...prev, [field]: value }));
        setError(null);
      },
    [],
  );

  const handlePictureUpload = useCallback(async (file: File) => {
    setUploadingPicture(true);
    setError(null);

    try {
      const url = await uploadImage(file, "avatar");
      setFormState((prev) => ({ ...prev, picture: url }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upload failed";
      setError(`Picture upload failed: ${message}`);
    } finally {
      setUploadingPicture(false);
    }
  }, []);

  const handleBannerUpload = useCallback(async (file: File) => {
    setUploadingBanner(true);
    setError(null);

    try {
      const url = await uploadImage(file, "banner");
      setFormState((prev) => ({ ...prev, banner: url }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upload failed";
      setError(`Banner upload failed: ${message}`);
    } finally {
      setUploadingBanner(false);
    }
  }, []);

  const handleFileChange = useCallback(
    (type: "picture" | "banner") =>
      (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        if (type === "picture") {
          handlePictureUpload(file);
        } else {
          handleBannerUpload(file);
        }

        // Reset input so same file can be selected again
        e.target.value = "";
      },
    [handlePictureUpload, handleBannerUpload],
  );

  const handleSave = useCallback(async () => {
    if (!user?.pubkey) {
      setError("Not logged in");
      return;
    }

    setSaving(true);
    setError(null);

    try {
      await updateProfile({
        display_name: formState.displayName,
        name: formState.name,
        about: formState.about,
        picture: formState.picture,
        banner: formState.banner,
        nip05: formState.nip05,
        website: formState.website,
        lud16: formState.lud16,
      });

      onToast?.("Profile updated!", "success");
      onClose();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to save profile";
      setError(message);
    } finally {
      setSaving(false);
    }
  }, [user?.pubkey, formState, onClose, onToast]);

  const handleOverlayClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === e.currentTarget) {
        onClose();
      }
    },
    [onClose],
  );

  /**
   * Builds and saves a key backup sheet (PDF). The PDF writer loads on first
   * use. Plain by default; with `password`, the encrypted (ncryptsec) sheet.
   */
  const saveKeySheet = useCallback(
    async (password?: string) => {
      const signer = getNDK().signer;
      if (!(signer instanceof NDKPrivateKeySigner)) return;
      const privKeyHex = signer.privateKey;
      if (!privKeyHex || !user?.npub) return;

      if (password !== undefined) {
        if (password.length < 8) {
          onToast?.("Use a password with at least 8 characters", "error");
          return;
        }
        if (password !== backupPasswordConfirm) {
          onToast?.("The passwords don't match", "error");
          return;
        }
      }

      setSavingSheet(password !== undefined ? "encrypted" : "sheet");
      try {
        // Let "Encrypting..." render before the slow, synchronous scrypt runs.
        await new Promise((resolve) => setTimeout(resolve, 20));
        const { buildBackupSheet, backupSheetFilename, saveBlob } = await import(
          "../utils/backupSheet"
        );
        const encrypted = password !== undefined;
        const blob = buildBackupSheet({
          npub: user.npub,
          name: formState.displayName || formState.name,
          ...(encrypted
            ? { ncryptsec: encryptToNcryptsec(privKeyHex, password) }
            : { nsec: nip19.nsecEncode(hexToBytes(privKeyHex)) }),
        });
        if (await saveBlob(blob, backupSheetFilename(user.npub, encrypted))) {
          if (encrypted) {
            setBackupPassword("");
            setBackupPasswordConfirm("");
          }
          onToast?.(
            encrypted ? "Encrypted backup sheet saved" : "Backup sheet saved",
            "success",
          );
        }
      } catch (err) {
        onToast?.(
          err instanceof Error ? err.message : "Couldn't create the backup sheet",
          "error",
        );
      } finally {
        setSavingSheet(null);
      }
    },
    [user?.npub, formState.displayName, formState.name, backupPasswordConfirm, onToast],
  );

  const displayNameForPreview =
    formState.displayName || formState.name || "You";

  return (
    <div className="profile-settings-overlay t-overlay-in" onClick={handleOverlayClick}>
      <div className="profile-settings-modal t-overlay-panel-in">
        <button className="profile-settings-close" onClick={onClose}>
          &times;
        </button>

        <h2>Edit Profile</h2>

        {error && <div className="profile-error">{error}</div>}

        {loading ? (
          <div
            style={{ textAlign: "center", padding: "40px", color: "#7a7a7a" }}
          >
            <Shimmer text="Loading profile..." />
          </div>
        ) : (
          <>
            {/* Banner */}
            <div className="profile-banner-section">
              <div
                className={`profile-banner-preview ${formState.banner ? "has-image" : ""}`}
                style={
                  formState.banner
                    ? { backgroundImage: `url(${formState.banner})` }
                    : undefined
                }
              >
                {!formState.banner && (
                  <div className="profile-banner-placeholder">
                    <span className="profile-banner-placeholder-icon">🖼</span>
                    <span>Add a banner image</span>
                  </div>
                )}
                <button
                  className="profile-banner-upload-btn"
                  onClick={() => bannerInputRef.current?.click()}
                  disabled={uploadingBanner}
                >
                  {uploadingBanner ? (
                    <>
                      <ZTileLoader size="xs" />
                      Uploading...
                    </>
                  ) : (
                    "Upload Banner"
                  )}
                </button>
              </div>
            </div>

            {/* Avatar */}
            <div className="profile-avatar-section">
              <div className="profile-avatar-container">
                <UserAvatar
                  src={formState.picture}
                  alt={displayNameForPreview}
                  className={`profile-avatar-preview ${formState.picture ? "has-image" : ""}`}
                />
                <button
                  className="profile-avatar-upload-btn"
                  onClick={() => pictureInputRef.current?.click()}
                  disabled={uploadingPicture}
                  title="Upload picture"
                >
                  {uploadingPicture ? (
                    <ZTileLoader size="xs" />
                  ) : (
                    <CameraIcon />
                  )}
                </button>
              </div>
              <div className="profile-avatar-info">
                <span className="profile-avatar-info-name">
                  {displayNameForPreview}
                </span>
                <span className="profile-avatar-info-hint">
                  Click camera to change picture
                </span>
              </div>
            </div>

            {/* Npub */}
            {npub && (
              <div className="profile-npub">
                <span className="profile-form-label">Public Key</span>
                <div className="profile-npub-row">
                  <span className="profile-npub-text">
                    {npub.slice(0, 12)}...{npub.slice(-8)}
                  </span>
                  <button
                    className="profile-npub-copy"
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(npub);
                      setCopiedNpub(true);
                      setTimeout(() => setCopiedNpub(false), 2000);
                    }}
                  >
                    {copiedNpub ? "Copied!" : "Copy"}
                  </button>
                </div>
              </div>
            )}

            {/* Hidden file inputs */}
            <input
              ref={pictureInputRef}
              type="file"
              accept="image/*"
              className="profile-file-input"
              onChange={handleFileChange("picture")}
            />
            <input
              ref={bannerInputRef}
              type="file"
              accept="image/*"
              className="profile-file-input"
              onChange={handleFileChange("banner")}
            />

            {/* Form */}
            <div className="profile-form">
              <div className="profile-form-group">
                <label className="profile-form-label">
                  <span>Display Name</span>
                  <span
                    className={`profile-char-count ${formState.displayName.length >= DISPLAY_NAME_LIMIT - 5 ? "warning" : ""}`}
                  >
                    {formState.displayName.length}/{DISPLAY_NAME_LIMIT}
                  </span>
                </label>
                <input
                  type="text"
                  className="profile-input"
                  value={formState.displayName}
                  onChange={handleInputChange("displayName")}
                  placeholder="How you want to be known"
                  maxLength={DISPLAY_NAME_LIMIT}
                />
              </div>

              <div className="profile-form-group">
                <label className="profile-form-label">
                  <span>Username</span>
                  <span
                    className={`profile-char-count ${formState.name.length >= NAME_LIMIT - 5 ? "warning" : ""}`}
                  >
                    {formState.name.length}/{NAME_LIMIT}
                  </span>
                </label>
                <input
                  type="text"
                  className="profile-input"
                  value={formState.name}
                  onChange={handleInputChange("name")}
                  placeholder="Short identifier"
                  maxLength={NAME_LIMIT}
                />
              </div>

              <div className="profile-form-group">
                <label className="profile-form-label">
                  <span>Bio</span>
                </label>
                <textarea
                  className="profile-textarea"
                  value={formState.about}
                  onChange={handleInputChange("about")}
                  placeholder="Tell us about yourself"
                  rows={3}
                />
              </div>

              <div className="profile-form-group">
                <label className="profile-form-label">
                  <span>NIP-05 Identifier</span>
                </label>
                <input
                  type="text"
                  className="profile-input"
                  value={formState.nip05}
                  onChange={handleInputChange("nip05")}
                  placeholder="you@example.com"
                />
                <span className="profile-form-hint">
                  Nostr verification identifier
                </span>
              </div>

              <div className="profile-form-group">
                <label className="profile-form-label">
                  <span>Website</span>
                </label>
                <input
                  type="url"
                  className="profile-input"
                  value={formState.website}
                  onChange={handleInputChange("website")}
                  placeholder="https://yoursite.com"
                />
              </div>

              <div className="profile-form-group">
                <label className="profile-form-label">
                  <span>Lightning Address</span>
                </label>
                <input
                  type="text"
                  className="profile-input"
                  value={formState.lud16}
                  onChange={handleInputChange("lud16")}
                  placeholder="you@getalby.com"
                />
                <span className="profile-form-hint">For receiving zaps</span>
              </div>

              <details className="profile-drawer">
                <summary>Advanced</summary>
                <div className="profile-drawer-body">
                  <div className="profile-form-group">
                    <label className="profile-form-label">
                      <span>Profile Picture URL</span>
                    </label>
                    <div className="profile-image-row">
                      <input
                        type="url"
                        className="profile-input"
                        value={formState.picture}
                        onChange={handleInputChange("picture")}
                        placeholder="https://..."
                      />
                      <button
                        className="profile-upload-btn"
                        onClick={() => pictureInputRef.current?.click()}
                        disabled={uploadingPicture}
                      >
                        {uploadingPicture ? <ZTileLoader size="xs" /> : "Upload"}
                      </button>
                    </div>
                  </div>

                  <div className="profile-form-group">
                    <label className="profile-form-label">
                      <span>Banner URL</span>
                    </label>
                    <div className="profile-image-row">
                      <input
                        type="url"
                        className="profile-input"
                        value={formState.banner}
                        onChange={handleInputChange("banner")}
                        placeholder="https://..."
                      />
                      <button
                        className="profile-upload-btn"
                        onClick={() => bannerInputRef.current?.click()}
                        disabled={uploadingBanner}
                      >
                        {uploadingBanner ? <ZTileLoader size="xs" /> : "Upload"}
                      </button>
                    </div>
                  </div>
                </div>
              </details>

              {user?.pubkey && (
                <details className="profile-drawer">
                  <summary>Recover your profile or follows</summary>
                  <div className="profile-drawer-body">
                    <ProfileRecovery
                      pubkey={user.pubkey}
                      onProfileRestored={showProfile}
                      onRestoring={setRestoring}
                      onToast={onToast}
                    />
                  </div>
                </details>
              )}
            </div>

            {/* Key backup for private-key users */}
            {isNsecUser && (
              <div className="profile-key-backup">
                <span className="profile-key-backup-label">Back up your key</span>
                <span className="profile-form-hint">
                  Your key is saved only in this browser. A backup sheet is
                  one page with your key and a QR code; anyone who has it can
                  sign in as you.
                </span>
                <button
                  className="profile-btn primary profile-key-backup-sheet"
                  onClick={() => saveKeySheet()}
                  disabled={savingSheet !== null}
                  type="button"
                >
                  {savingSheet === "sheet"
                    ? "Preparing..."
                    : "Download backup sheet (PDF)"}
                </button>

                <span className="profile-key-backup-label">
                  Encrypted sheet (ncryptsec)
                </span>
                <span className="profile-form-hint">
                  Locked with a password, which isn&apos;t printed on the
                  sheet. You&apos;ll need both to sign in.
                </span>
                <input
                  type="password"
                  className="profile-input"
                  placeholder="Choose a password (8+ characters)"
                  autoComplete="new-password"
                  value={backupPassword}
                  onChange={(e) => setBackupPassword(e.target.value)}
                  disabled={savingSheet !== null}
                />
                <div className="profile-key-backup-row">
                  <input
                    type="password"
                    className="profile-input"
                    placeholder="Type it again"
                    autoComplete="new-password"
                    value={backupPasswordConfirm}
                    onChange={(e) => setBackupPasswordConfirm(e.target.value)}
                    disabled={savingSheet !== null}
                  />
                  <button
                    className="profile-btn secondary"
                    onClick={() => saveKeySheet(backupPassword)}
                    disabled={
                      !backupPassword ||
                      !backupPasswordConfirm ||
                      savingSheet !== null
                    }
                    type="button"
                  >
                    {savingSheet === "encrypted"
                      ? "Encrypting..."
                      : "Download encrypted sheet"}
                  </button>
                </div>
              </div>
            )}

            {/* Actions */}
            <div className="profile-actions">
              <button
                className="profile-btn secondary"
                onClick={onClose}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                className="profile-btn primary"
                onClick={handleSave}
                disabled={
                  saving || restoring || uploadingPicture || uploadingBanner
                }
              >
                {saving ? (
                  <>
                    <ZTileLoader size="xs" /> Saving...
                  </>
                ) : (
                  "Save Profile"
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default ProfileSettings;
