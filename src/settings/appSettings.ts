import { updateSetting } from "./nostrSettings";
import { DEFAULT_NOSTR_CLIENT_ID, NOSTR_CLIENTS } from "../utils/nostrClients";

const DISMISSED_GAMES_KEY = "wwz_dismissed_games";
const GAMEOVER_SEEN_KEY = "wwz_gameover_seen";
const DISABLE_GAMEPLAY_ZAPS_KEY = "wordswithzaps_disable_gameplay_zaps";
const DEFAULT_DISABLE_GAMEPLAY_ZAPS = false;
const SHARE_TO_NOSTR_DEFAULT_KEY = "wordswithzaps_share_to_nostr_default";
const DEFAULT_SHARE_TO_NOSTR = true;
const SHARE_METHOD_DEFAULT_KEY = "wordswithzaps_share_method_default";
const DEFAULT_SHARE_METHOD: ShareMethod = "public-thread";
const SAVE_SHARE_SETTING_KEY = "wordswithzaps_save_share_setting";
const DEFAULT_SAVE_SHARE_SETTING = true;
const ZAP_NUDGE_DEFAULT_AMOUNT_KEY = "wordswithzaps_zap_nudge_default_amount";
const DEFAULT_ZAP_NUDGE_AMOUNT = 0;
const PUBLISH_LEADERBOARD_KEY = "wordswithzaps_publish_leaderboard";
const DEFAULT_PUBLISH_LEADERBOARD = true;
const ZAP_ANIMATION_KEY = "wordswithzaps_zap_animation";
const DEFAULT_ZAP_ANIMATION = true;
const NOSTR_CLIENT_KEY = "wordswithzaps_nostr_client";

type SettingsListener = () => void;
export type ShareMethod =
  | "public-thread"
  | "public"
  | "public-reply";
const listeners: Set<SettingsListener> = new Set();

function migrateGameplayZapsSetting(): void {
  if (typeof window === "undefined") return;
  try {
    const stored = localStorage.getItem(DISABLE_GAMEPLAY_ZAPS_KEY);
    if (stored === "true") {
      localStorage.removeItem(DISABLE_GAMEPLAY_ZAPS_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

migrateGameplayZapsSetting();

function notifyListeners() {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ignore listener errors
    }
  });
}

export function getDisableGameplayZaps(): boolean {
  if (typeof window === "undefined") return DEFAULT_DISABLE_GAMEPLAY_ZAPS;
  try {
    const stored = localStorage.getItem(DISABLE_GAMEPLAY_ZAPS_KEY);
    if (stored === null) return DEFAULT_DISABLE_GAMEPLAY_ZAPS;
    return stored === "true";
  } catch {
    return DEFAULT_DISABLE_GAMEPLAY_ZAPS;
  }
}

export function setDisableGameplayZaps(disabled: boolean): void {
  try {
    const current = getDisableGameplayZaps();
    localStorage.setItem(DISABLE_GAMEPLAY_ZAPS_KEY, String(disabled));
    if (current !== disabled) {
      notifyListeners();
      // Sync to relays
      updateSetting("disableGameplayZaps", disabled);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getShareToNostrDefault(): boolean {
  if (typeof window === "undefined") return DEFAULT_SHARE_TO_NOSTR;
  try {
    const stored = localStorage.getItem(SHARE_TO_NOSTR_DEFAULT_KEY);
    if (stored === null) return DEFAULT_SHARE_TO_NOSTR;
    return stored === "true";
  } catch {
    return DEFAULT_SHARE_TO_NOSTR;
  }
}

export function setShareToNostrDefault(enabled: boolean): void {
  try {
    const current = getShareToNostrDefault();
    localStorage.setItem(SHARE_TO_NOSTR_DEFAULT_KEY, String(enabled));
    if (current !== enabled) {
      notifyListeners();
      // Sync to relays
      updateSetting("shareToNostrDefault", enabled);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getShareMethodDefault(): ShareMethod {
  if (typeof window === "undefined") return DEFAULT_SHARE_METHOD;
  try {
    const stored = localStorage.getItem(SHARE_METHOD_DEFAULT_KEY);
    if (
      stored === "public-thread" ||
      stored === "public" ||
      stored === "public-reply"
    )
      return stored;
    return DEFAULT_SHARE_METHOD;
  } catch {
    return DEFAULT_SHARE_METHOD;
  }
}

export function setShareMethodDefault(method: ShareMethod): void {
  try {
    const current = getShareMethodDefault();
    localStorage.setItem(SHARE_METHOD_DEFAULT_KEY, method);
    if (current !== method) {
      // Sync to relays
      updateSetting("shareMethodDefault", method);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getSaveShareSettingDefault(): boolean {
  if (typeof window === "undefined") return DEFAULT_SAVE_SHARE_SETTING;
  try {
    const stored = localStorage.getItem(SAVE_SHARE_SETTING_KEY);
    if (stored === null) return DEFAULT_SAVE_SHARE_SETTING;
    return stored === "true";
  } catch {
    return DEFAULT_SAVE_SHARE_SETTING;
  }
}

export function setSaveShareSettingDefault(enabled: boolean): void {
  try {
    const current = getSaveShareSettingDefault();
    localStorage.setItem(SAVE_SHARE_SETTING_KEY, String(enabled));
    if (current !== enabled) {
      // Sync to relays
      updateSetting("saveShareSetting", enabled);
    }
  } catch {
    // Ignore storage errors
  }
}

/** Whether to play the lightning animation after sending a zap. */
export function getZapAnimationEnabled(): boolean {
  if (typeof window === "undefined") return DEFAULT_ZAP_ANIMATION;
  try {
    const stored = localStorage.getItem(ZAP_ANIMATION_KEY);
    if (stored === null) return DEFAULT_ZAP_ANIMATION;
    return stored !== "false";
  } catch {
    return DEFAULT_ZAP_ANIMATION;
  }
}

export function setZapAnimationEnabled(enabled: boolean): void {
  try {
    const current = getZapAnimationEnabled();
    localStorage.setItem(ZAP_ANIMATION_KEY, String(enabled));
    if (current !== enabled) {
      notifyListeners();
      updateSetting("zapAnimation", enabled);
    }
  } catch {
    // Ignore storage errors
  }
}

const MOVE_CARDS_KEY = "wordswithzaps_move_cards";

/** Whether move posts carry an image of the move (uploaded to Blossom). */
export function getMoveCardsEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return localStorage.getItem(MOVE_CARDS_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setMoveCardsEnabled(enabled: boolean): void {
  try {
    const current = getMoveCardsEnabled();
    localStorage.setItem(MOVE_CARDS_KEY, String(enabled));
    if (current !== enabled) {
      notifyListeners();
      updateSetting("moveCards", enabled);
    }
  } catch {
    // Ignore storage errors
  }
}

const TURN_SCREEN_KEY = "wordswithzaps_turn_screen";

/** Whether the Share & Zap screen opens after each of your moves. */
export function getTurnScreenEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return localStorage.getItem(TURN_SCREEN_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setTurnScreenEnabled(enabled: boolean): void {
  try {
    const current = getTurnScreenEnabled();
    localStorage.setItem(TURN_SCREEN_KEY, String(enabled));
    if (current !== enabled) {
      notifyListeners();
      updateSetting("turnScreen", enabled);
    }
  } catch {
    // Ignore storage errors
  }
}

/** The Nostr client posts open in (an id from NOSTR_CLIENTS). */
export function getDefaultNostrClient(): string {
  if (typeof window === "undefined") return DEFAULT_NOSTR_CLIENT_ID;
  try {
    const stored = localStorage.getItem(NOSTR_CLIENT_KEY);
    return NOSTR_CLIENTS.some((c) => c.id === stored) ? stored! : DEFAULT_NOSTR_CLIENT_ID;
  } catch {
    return DEFAULT_NOSTR_CLIENT_ID;
  }
}

export function setDefaultNostrClient(id: string): void {
  if (!NOSTR_CLIENTS.some((c) => c.id === id)) return;
  try {
    const current = getDefaultNostrClient();
    localStorage.setItem(NOSTR_CLIENT_KEY, id);
    if (current !== id) {
      notifyListeners();
      updateSetting("nostrClient", id);
    }
  } catch {
    // Ignore storage errors
  }
}

// Dev builds only: whether the DEV button and tile bag inspector show. Kept on this
// device and never synced to relays.
const DEV_TOOLS_VISIBLE_KEY = "wwz_dev_tools_visible";

export function getDevToolsVisible(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return localStorage.getItem(DEV_TOOLS_VISIBLE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setDevToolsVisible(visible: boolean): void {
  try {
    if (getDevToolsVisible() === visible) return;
    localStorage.setItem(DEV_TOOLS_VISIBLE_KEY, String(visible));
    notifyListeners();
  } catch {
    // Ignore storage errors
  }
}

const BALANCE_HIDDEN_KEY = "wordswithzaps_balance_hidden";

export function getBalanceHidden(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(BALANCE_HIDDEN_KEY) === "true";
  } catch {
    return false;
  }
}

export function setBalanceHidden(hidden: boolean): void {
  try {
    const current = getBalanceHidden();
    localStorage.setItem(BALANCE_HIDDEN_KEY, String(hidden));
    if (current !== hidden) {
      notifyListeners();
      updateSetting("balanceHidden", hidden);
    }
  } catch {
    // Ignore storage errors
  }
}

export function subscribeAppSettings(listener: SettingsListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getZapNudgeDefaultAmount(): number {
  if (typeof window === "undefined") return DEFAULT_ZAP_NUDGE_AMOUNT;
  try {
    const stored = localStorage.getItem(ZAP_NUDGE_DEFAULT_AMOUNT_KEY);
    if (!stored) return DEFAULT_ZAP_NUDGE_AMOUNT;
    const parsed = parseInt(stored, 10);
    return Number.isFinite(parsed) ? parsed : DEFAULT_ZAP_NUDGE_AMOUNT;
  } catch {
    return DEFAULT_ZAP_NUDGE_AMOUNT;
  }
}

export function setZapNudgeDefaultAmount(amount: number): void {
  if (!Number.isFinite(amount) || amount < 0) return;
  const normalized = Math.floor(amount);
  try {
    const current = getZapNudgeDefaultAmount();
    localStorage.setItem(ZAP_NUDGE_DEFAULT_AMOUNT_KEY, String(normalized));
    if (current !== normalized) {
      // Sync to relays
      updateSetting("zapNudgeDefaultAmount", normalized);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getPublishToLeaderboard(): boolean {
  if (typeof window === "undefined") return DEFAULT_PUBLISH_LEADERBOARD;
  try {
    const stored = localStorage.getItem(PUBLISH_LEADERBOARD_KEY);
    if (stored === null) return DEFAULT_PUBLISH_LEADERBOARD;
    return stored === "true";
  } catch {
    return DEFAULT_PUBLISH_LEADERBOARD;
  }
}

export function setPublishToLeaderboard(enabled: boolean): void {
  try {
    const current = getPublishToLeaderboard();
    localStorage.setItem(PUBLISH_LEADERBOARD_KEY, String(enabled));
    if (current !== enabled) {
      notifyListeners();
      // Sync to relays
      updateSetting("publishToLeaderboard", enabled);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getDismissedGames(): string[] {
  try {
    const stored = localStorage.getItem(DISMISSED_GAMES_KEY);
    if (!stored) return [];
    return JSON.parse(stored);
  } catch {
    return [];
  }
}

export function isGameDismissed(gameId: string): boolean {
  return getDismissedGames().includes(gameId);
}

export function addDismissedGame(gameId: string): void {
  try {
    const dismissed = getDismissedGames();
    if (!dismissed.includes(gameId)) {
      dismissed.push(gameId);
      localStorage.setItem(DISMISSED_GAMES_KEY, JSON.stringify(dismissed));
      // Sync to relays
      updateSetting("dismissedGames", dismissed);
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Tracks whether the user has actually seen the game-over modal for a game.
 * Separate from "dismissed" which the Lobby sets automatically for timeline hiding.
 */
export function isGameOverSeen(gameId: string): boolean {
  try {
    const stored = localStorage.getItem(GAMEOVER_SEEN_KEY);
    if (!stored) return false;
    return (JSON.parse(stored) as string[]).includes(gameId);
  } catch {
    return false;
  }
}

export function addGameOverSeen(gameId: string): void {
  try {
    const stored = localStorage.getItem(GAMEOVER_SEEN_KEY);
    const seen: string[] = stored ? JSON.parse(stored) : [];
    if (!seen.includes(gameId)) {
      seen.push(gameId);
      localStorage.setItem(GAMEOVER_SEEN_KEY, JSON.stringify(seen));
    }
  } catch {
    // Ignore storage errors
  }
}
