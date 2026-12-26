import { useEffect, useRef, useState } from "react";
import type { NDKUser } from "@nostr-dev-kit/ndk";
import type { WalletProviderType } from "../types/wallet";
import type { OpenGameHandler } from "../types/game";

import {
  getBalanceHidden,
  getZapAnimationEnabled,
  setZapAnimationEnabled,
  getDefaultNostrClient,
  setDefaultNostrClient,
  getDevToolsVisible,
  setDevToolsVisible,
  getMoveCardsEnabled,
  getTurnScreenEnabled,
  setMoveCardsEnabled,
  setTurnScreenEnabled,
  subscribeAppSettings,
} from "../settings/appSettings";
import PrizeTilesButton from "./PrizeTilesButton";
import { PrizeTileOutlineIcon } from "./icons/PrizeTileIcons";
import NotificationBell from "./NotificationBell";
import { NOSTR_CLIENTS } from "../utils/nostrClients";
import UserAvatar from "./UserAvatar";
import {
  TbAccessPoint,
  TbArrowLeft,
  TbBolt,
  TbBook,
  TbCode,
  TbExternalLink,
  TbInfoCircle,
  TbKey,
  TbLink,
  TbLogout,
  TbPhoto,
  TbShare,
  TbShieldLock,
  TbSparkles,
  TbUserCheck,
  TbUserEdit,
} from "react-icons/tb";
import { presenceClass, usePresence } from "../hooks/usePresence";
import { getSignerDisplayLabel } from "../utils/signerEnvironment";
import "./NavBar.css";
import PopNumber from "./motion/PopNumber";

interface NavBarProps {
  user: NDKUser | null;
  onDisconnect: () => void;
  onBackToLobby?: () => void;
  onOpenSupportZap?: () => void;
  walletConnected?: boolean;
  walletBalance?: number;
  walletUsdbBalance?: string | null;
  walletStableBalanceActive?: boolean;
  walletLoading?: boolean;
  /** The wallet couldn't be reached, so its balance is unknown. */
  walletUnreachable?: boolean;
  walletType?: WalletProviderType;
  onOpenWalletSettings?: () => void;
  onOpenProfileSettings?: () => void;
  /** Set while playing anonymously: the generated name. */
  anonymousName?: string;
  /** Turn the anonymous account into a regular one. */
  onKeepAccount?: () => void;
  onBackUpKey?: () => void;
  onOpenAbout?: () => void;
  onOpenPrizeTiles?: () => void;
  onOpenRules?: () => void;
  onShareGame?: () => void;
  connectionMethod?: "nip07" | "private-key" | "nip46" | null;
  relayCount?: number;
  /** Temporary connections (opponents' inboxes, indexers). */
  temporaryRelayCount?: number;
  onOpenRelayList?: () => void;
  /**
   * On desktop, let the bar collapse into a corner widget so more of the
   * game board is visible (used on the game screen).
   */
  collapsible?: boolean;
  onOpenGame?: OpenGameHandler;
}

const NAV_COLLAPSED_KEY = "wwz_game_nav_collapsed";

function readNavCollapsed(): boolean {
  try {
    // Collapsed by default: the point is to give the board more room.
    return localStorage.getItem(NAV_COLLAPSED_KEY) !== "false";
  } catch {
    return true;
  }
}

export function NavBar({
  user,
  onDisconnect,
  onBackToLobby,
  onOpenSupportZap,
  walletConnected,
  walletBalance,
  walletUsdbBalance,
  walletStableBalanceActive,
  walletLoading,
  walletUnreachable,
  walletType,
  onOpenWalletSettings,
  onOpenProfileSettings,
  anonymousName,
  onKeepAccount,
  onBackUpKey,
  onOpenAbout,
  onOpenPrizeTiles,
  onOpenRules,
  onShareGame,
  connectionMethod,
  relayCount,
  temporaryRelayCount,
  onOpenRelayList,
  collapsible = false,
  onOpenGame,
}: NavBarProps) {
  const [collapsedPref, setCollapsedPref] = useState(readNavCollapsed);
  const collapsed = collapsible && collapsedPref;
  const toggleCollapsed = () => {
    setCollapsedPref((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(NAV_COLLAPSED_KEY, String(next));
      } catch {
        // ignore storage failures (private mode etc.)
      }
      return next;
    });
  };
  const temporaryRelays = temporaryRelayCount ?? 0;
  const relayCountTitle =
    temporaryRelays > 0
      ? `${relayCount ?? 0} of your relays, plus ${temporaryRelays} temporary connection${temporaryRelays === 1 ? "" : "s"} (opponents' relays, lookups)`
      : `${relayCount ?? 0} of your relays`;
  const relayCountLabel = (
    <>
      {relayCount ?? 0}
      {temporaryRelays > 0 && (
        <span className="relay-count-temporary"> +{temporaryRelays}</span>
      )}
    </>
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [zapAnimationOn, setZapAnimationOn] = useState(getZapAnimationEnabled);
  const [devToolsOn, setDevToolsOn] = useState(getDevToolsVisible);
  const [moveCardsOn, setMoveCardsOn] = useState(getMoveCardsEnabled);
  const [turnScreenOn, setTurnScreenOn] = useState(getTurnScreenEnabled);
  const [nostrClient, setNostrClient] = useState(getDefaultNostrClient);

  // Settings can change from another device (synced via relays); re-read
  // whenever the menu opens.
  useEffect(() => {
    if (!menuOpen) return;
    setZapAnimationOn(getZapAnimationEnabled());
    setNostrClient(getDefaultNostrClient());
  }, [menuOpen]);
  const [hideBalance, setHideBalance] = useState(getBalanceHidden);

  // Keep the menu mounted briefly after closing so it can animate out.
  const userMenu = usePresence(menuOpen, 150);

  const [profileSnapshot, setProfileSnapshot] = useState<Record<
    string,
    unknown
  > | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    return subscribeAppSettings(() => {
      setHideBalance(getBalanceHidden());
      setTurnScreenOn(getTurnScreenEnabled());
    });
  }, []);

  useEffect(() => {
    if (!user) {
      setProfileSnapshot(null);
      return;
    }

    let canceled = false;

    const loadProfile = async () => {
      try {
        await user.fetchProfile();
      } catch {
        // Ignore fetch errors; we'll still try to read cached profile.
      }

      if (canceled) return;
      if (user.profile) {
        setProfileSnapshot({ ...user.profile });
      }
    };

    loadProfile();

    return () => {
      canceled = true;
    };
  }, [user?.pubkey]);

  const profile =
    (profileSnapshot as {
      displayName?: string;
      display_name?: string;
      name?: string;
      picture?: string;
      image?: string;
    } | null) || user?.profile;
  const displayName =
    profile?.displayName || profile?.display_name || profile?.name || anonymousName || "You";
  const picture = profile?.picture || profile?.image;
  const balanceKnown = walletBalance !== undefined && walletBalance !== null;
  const hasWallet = walletConnected || walletType !== "none";
  const showUsdbPrimary = Boolean(
    walletType === "spark" && walletStableBalanceActive && walletUsdbBalance,
  );
  const balanceText = showUsdbPrimary
    ? `$${walletUsdbBalance}`
    : balanceKnown
      ? walletBalance.toLocaleString()
      : hasWallet && walletUnreachable
        ? "Offline"
        : hasWallet || walletLoading
          ? "..."
          : "Set up";

  return (
    <nav className={`main-nav${collapsed ? " collapsed" : ""}`}>
      <div className="nav-left">
        <img
          src="/assets/wwz_logo_full_horiz.svg"
          alt="Words With Zaps"
          className={`nav-logo full ${onBackToLobby ? "clickable" : ""}`}
          onClick={onBackToLobby}
        />
        <img
          src="/assets/wwz_logo_abbr_horiz.svg"
          alt="Words With Zaps"
          className={`nav-logo abbr ${onBackToLobby ? "clickable" : ""}`}
          onClick={onBackToLobby}
        />
        {collapsible && (
          <button
            type="button"
            className="nav-dock-toggle"
            onClick={toggleCollapsed}
            title={collapsed ? "Show full menu bar" : "Compact menu bar"}
            aria-label={collapsed ? "Show full menu bar" : "Compact menu bar"}
            aria-pressed={collapsed}
          >
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <path
                d={collapsed ? "M3 4.5l3 3 3-3" : "M3 7.5l3-3 3 3"}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </div>

      <div className="nav-right" ref={menuRef}>
        {onOpenWalletSettings && (
          <div className="wallet-menu-wrap">
            <button
              className={`wallet-status-btn ${hideBalance ? "balance-hidden" : ""}`}
              onClick={() => {
                setMenuOpen(false);
                onOpenWalletSettings();
              }}
              title="Open Wallet"
              aria-label="Open Wallet"
            >
              <img
                src="/assets/bolt-yellow.svg"
                alt=""
                className={`bolt-icon ${walletConnected ? "connected" : ""}`}
              />
              {!hideBalance && balanceText && (
                <span
                  className={`wallet-balance-text ${showUsdbPrimary ? "usdb" : ""}`}
                >
                  {!showUsdbPrimary && balanceKnown ? (
                    <PopNumber value={walletBalance} />
                  ) : (
                    balanceText
                  )}
                </span>
              )}
            </button>
          </div>
        )}

        {onOpenPrizeTiles && <PrizeTilesButton onOpen={onOpenPrizeTiles} />}

        <NotificationBell onOpenGame={onOpenGame} />

        <button
          className="user-button"
          onClick={() => {
            setMenuOpen((prev) => !prev);
          }}
        >
          <UserAvatar
            src={picture}
            alt={String(displayName)}
            className="user-avatar"
          />
          <span className="user-name">{displayName}</span>
          <svg
            className={`menu-hamburger ${menuOpen ? "open" : ""}`}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M3 4.5h10M3 8h10M3 11.5h10" />
          </svg>
        </button>

        {userMenu.mounted && (
          <div
            className={`user-menu t-dropdown ${presenceClass(userMenu.state)}`}
            data-origin="top-right"
          >
            {(onShareGame || onBackToLobby) && (
              <div className="menu-group">
                {onShareGame && (
                  <button
                    className="menu-item icon-row"
                    onClick={() => {
                      setMenuOpen(false);
                      onShareGame();
                    }}
                  >
                    <TbLink className="menu-icon" aria-hidden="true" />
                    Copy Game Link
                  </button>
                )}
                {onBackToLobby && (
                  <button
                    className="menu-item icon-row"
                    onClick={() => {
                      setMenuOpen(false);
                      onBackToLobby();
                    }}
                  >
                    <TbArrowLeft className="menu-icon" aria-hidden="true" />
                    All games
                  </button>
                )}
              </div>
            )}

            <div className="menu-group">
              {anonymousName && onKeepAccount && (
                <button
                  className="menu-item icon-row support"
                  onClick={() => {
                    setMenuOpen(false);
                    onKeepAccount();
                  }}
                >
                  <TbUserCheck className="menu-icon" aria-hidden="true" />
                  Keep this account
                </button>
              )}
              {onOpenProfileSettings && (
                <button
                  className="menu-item icon-row"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenProfileSettings();
                  }}
                >
                  <TbUserEdit className="menu-icon" aria-hidden="true" />
                  Edit Profile
                </button>
              )}
              {onBackUpKey && (
                <button
                  className="menu-item icon-row"
                  onClick={() => {
                    setMenuOpen(false);
                    onBackUpKey();
                  }}
                >
                  <TbShieldLock className="menu-icon" aria-hidden="true" />
                  Back up your key
                </button>
              )}
              {onOpenRelayList ? (
                <button
                  className="menu-item icon-row"
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenRelayList();
                  }}
                  title={relayCountTitle}
                >
                  <TbAccessPoint className="menu-icon" aria-hidden="true" />
                  Relays
                  <span className="menu-item-value">{relayCountLabel}</span>
                </button>
              ) : (
                <div className="menu-item icon-row static" title={relayCountTitle}>
                  <TbAccessPoint className="menu-icon" aria-hidden="true" />
                  Relays
                  <span className="menu-item-value">{relayCountLabel}</span>
                </div>
              )}
              <div className="menu-item icon-row static">
                <TbKey className="menu-icon" aria-hidden="true" />
                Signer
                <span className="menu-item-value muted">
                  {anonymousName ? "This browser" : getSignerDisplayLabel(connectionMethod)}
                </span>
              </div>
            </div>

            <div className="menu-group">
              <div className="menu-section-title">Preferences</div>
              <label className="menu-item icon-row menu-switch">
                <TbSparkles className="menu-icon" aria-hidden="true" />
                Zap animation
                <input
                  type="checkbox"
                  role="switch"
                  checked={zapAnimationOn}
                  onChange={(e) => {
                    setZapAnimationOn(e.target.checked);
                    setZapAnimationEnabled(e.target.checked);
                  }}
                />
              </label>
              <label
                className="menu-item icon-row menu-switch"
                title="Offer to share your move and zap your opponent after each turn"
              >
                <TbShare className="menu-icon" aria-hidden="true" />
                Share &amp; zap prompt
                <input
                  type="checkbox"
                  role="switch"
                  checked={turnScreenOn}
                  onChange={(e) => {
                    setTurnScreenOn(e.target.checked);
                    setTurnScreenEnabled(e.target.checked);
                  }}
                />
              </label>
              <label
                className="menu-item icon-row menu-switch"
                title="Attach a snapshot of your word, score and the board to your move posts"
              >
                <TbPhoto className="menu-icon" aria-hidden="true" />
                Post snapshots
                <input
                  type="checkbox"
                  role="switch"
                  checked={moveCardsOn}
                  onChange={(e) => {
                    setMoveCardsOn(e.target.checked);
                    setMoveCardsEnabled(e.target.checked);
                  }}
                />
              </label>
              {import.meta.env.DEV && (
                <label className="menu-item icon-row menu-switch">
                  <TbCode className="menu-icon" aria-hidden="true" />
                  Dev tools
                  <input
                    type="checkbox"
                    role="switch"
                    checked={devToolsOn}
                    onChange={(e) => {
                      setDevToolsOn(e.target.checked);
                      setDevToolsVisible(e.target.checked);
                    }}
                  />
                </label>
              )}
              <label className="menu-select">
                <span className="menu-select-label">
                  <TbExternalLink className="menu-icon" aria-hidden="true" />
                  Open posts in
                </span>
                <select
                  value={nostrClient}
                  onChange={(e) => {
                    setNostrClient(e.target.value);
                    setDefaultNostrClient(e.target.value);
                  }}
                >
                  {NOSTR_CLIENTS.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="menu-group">
              {onOpenPrizeTiles && (
                <button
                  className="menu-item icon-row"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenPrizeTiles();
                  }}
                >
                  <PrizeTileOutlineIcon className="menu-icon" />
                  Prize tiles
                </button>
              )}
              {onOpenRules && (
                <button
                  className="menu-item icon-row"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenRules();
                  }}
                >
                  <TbBook className="menu-icon" aria-hidden="true" />
                  How to play
                </button>
              )}
              {onOpenAbout && (
                <button
                  className="menu-item icon-row"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenAbout();
                  }}
                >
                  <TbInfoCircle className="menu-icon" aria-hidden="true" />
                  About
                </button>
              )}
              {onOpenSupportZap && (
                <button
                  className="menu-item icon-row support"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenSupportZap();
                  }}
                >
                  <TbBolt className="menu-icon" aria-hidden="true" />
                  Zap to support!
                </button>
              )}
              <button
                className="menu-item icon-row danger"
                onClick={() => {
                  setMenuOpen(false);
                  onDisconnect();
                }}
              >
                <TbLogout className="menu-icon" aria-hidden="true" />
                {anonymousName ? "Leave account" : "Disconnect"}
              </button>
            </div>
          </div>
        )}
      </div>
    </nav>
  );
}

export default NavBar;
