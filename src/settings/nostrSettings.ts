/**
 * NIP-78 Settings Storage
 *
 * Syncs user preferences to Nostr relays using kind 30078 (addressable events).
 * Settings are encrypted for privacy and synced across devices.
 */

import { getNDK, getCurrentUser, createEvent } from "../nostr/client";

const APP_IDENTIFIER = "wordswithzaps/settings";
const KIND_APP_DATA = 30078;

// Settings schema
export interface UserSettings {
  disableGameplayZaps: boolean;
  shareToNostrDefault: boolean;
  shareMethodDefault:
    | "public-thread"
    | "public"
    | "public-reply";
  saveShareSetting: boolean;
  zapNudgeDefaultAmount: number;
  balanceHidden: boolean;
  publishToLeaderboard: boolean;
  zapAnimation: boolean;
  /** Attach an image of the move (word, score, board) to move posts. */
  moveCards: boolean;
  /** Whether the Share & Zap screen opens after each move. */
  turnScreen: boolean;
  /** Where posts open: an id from NOSTR_CLIENTS. */
  nostrClient: string;
  dismissedGames: string[];
}

const DEFAULT_SETTINGS: UserSettings = {
  disableGameplayZaps: false,
  shareToNostrDefault: true,
  shareMethodDefault: "public-thread",
  saveShareSetting: true,
  zapNudgeDefaultAmount: 0,
  balanceHidden: false,
  publishToLeaderboard: false,
  zapAnimation: true,
  moveCards: true,
  turnScreen: true,
  nostrClient: "jumble",
  dismissedGames: [],
};

// Local cache
let cachedSettings: UserSettings | null = null;
let lastFetchTime = 0;
const CACHE_TTL_MS = 60000; // 1 minute

// Coalesced, serialized relay sync state so rapid setting changes (e.g. typing
// a custom zap amount or toggling multiple controls) never race or collide on
// the same NIP-01 addressable-event created_at second.
const RELAY_SYNC_DEBOUNCE_MS = 500;
let pendingUpdates: Partial<UserSettings> = {};
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncInFlight: Promise<void> | null = null;
let lastPublishedCreatedAt = 0;

/**
 * Fetch user settings from relays
 */
export async function fetchSettingsFromRelays(): Promise<UserSettings | null> {
  const ndk = getNDK();
  const user = getCurrentUser();

  if (!ndk || !user?.pubkey) {
    return null;
  }

  try {
    const filter = {
      kinds: [KIND_APP_DATA],
      authors: [user.pubkey],
      "#d": [APP_IDENTIFIER],
      limit: 1,
    };

    const events = await ndk.fetchEvents(filter);
    const eventsArray = Array.from(events);

    if (eventsArray.length === 0) {
      return null;
    }

    // Get the most recent event
    const latestEvent = eventsArray.sort(
      (a, b) => (b.created_at || 0) - (a.created_at || 0),
    )[0];

    // Parse content as JSON
    const settings = JSON.parse(latestEvent.content) as Partial<UserSettings>;

    // Track the latest timestamp we've seen so future publishes always sort newer.
    if (latestEvent.created_at && latestEvent.created_at > lastPublishedCreatedAt) {
      lastPublishedCreatedAt = latestEvent.created_at;
    }

    // Merge with defaults to handle missing fields
    return {
      ...DEFAULT_SETTINGS,
      ...settings,
    };
  } catch (error) {
    console.error("[NostrSettings] Failed to fetch settings:", error);
    return null;
  }
}

/**
 * Save user settings to relays
 */
export async function saveSettingsToRelays(
  settings: UserSettings,
): Promise<boolean> {
  const ndk = getNDK();
  const user = getCurrentUser();

  if (!ndk || !user?.pubkey) {
    console.warn("[NostrSettings] Cannot save: not logged in");
    return false;
  }

  try {
    const event = createEvent(KIND_APP_DATA, JSON.stringify(settings), [
      ["d", APP_IDENTIFIER],
    ]);

    // Strictly monotonic created_at prevents NIP-01 same-second tiebreaking
    // from keeping an older value when two saves happen within the same second.
    const nowSec = Math.floor(Date.now() / 1000);
    const nextCreatedAt = Math.max(nowSec, lastPublishedCreatedAt + 1);
    event.created_at = nextCreatedAt;
    lastPublishedCreatedAt = nextCreatedAt;

    event.ndk = ndk;
    await event.sign();
    await event.publish();

    // Update cache
    cachedSettings = settings;
    lastFetchTime = Date.now();

    console.log("[NostrSettings] Settings saved to relays");
    return true;
  } catch (error) {
    console.error("[NostrSettings] Failed to save settings:", error);
    return false;
  }
}

/**
 * Get settings (from cache, relays, or defaults)
 */
export async function getSettings(): Promise<UserSettings> {
  // Return cached if fresh
  if (cachedSettings && Date.now() - lastFetchTime < CACHE_TTL_MS) {
    return cachedSettings;
  }

  // Try to fetch from relays
  const relaySettings = await fetchSettingsFromRelays();

  if (relaySettings) {
    cachedSettings = relaySettings;
    lastFetchTime = Date.now();
    return relaySettings;
  }

  // Fall back to defaults
  return DEFAULT_SETTINGS;
}

/**
 * Flush any debounced setting updates to relays sequentially.
 */
export async function flushPendingSettingsSync(): Promise<void> {
  if (syncTimer !== null) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }

  if (syncInFlight) {
    await syncInFlight;
    if (Object.keys(pendingUpdates).length === 0) {
      return;
    }
  }

  if (Object.keys(pendingUpdates).length === 0) {
    return;
  }

  const run = async () => {
    while (Object.keys(pendingUpdates).length > 0) {
      const batch = pendingUpdates;
      pendingUpdates = {};

      const base =
        cachedSettings && Date.now() - lastFetchTime < CACHE_TTL_MS
          ? cachedSettings
          : (await fetchSettingsFromRelays()) ?? getLocalSettings();

      const updated: UserSettings = {
        ...base,
        ...batch,
        ...pendingUpdates,
      };
      // Consume any updates that arrived while awaiting fetchSettingsFromRelays.
      pendingUpdates = {};
      cachedSettings = updated;
      lastFetchTime = Date.now();

      await saveSettingsToRelays(updated).catch((error) => {
        console.error("[NostrSettings] Background sync failed:", error);
      });
    }
  };

  syncInFlight = run().finally(() => {
    syncInFlight = null;
  });
  await syncInFlight;
}

function scheduleRelaySync(): void {
  if (syncTimer !== null) {
    clearTimeout(syncTimer);
  }
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void flushPendingSettingsSync();
  }, RELAY_SYNC_DEBOUNCE_MS);
}

/**
 * Update a single setting and sync to relays (debounced & serialized)
 */
export async function updateSetting<K extends keyof UserSettings>(
  key: K,
  value: UserSettings[K],
): Promise<void> {
  pendingUpdates = { ...pendingUpdates, [key]: value };
  if (cachedSettings) {
    cachedSettings = { ...cachedSettings, [key]: value };
  }
  scheduleRelaySync();
}

/**
 * Sync local settings to relays (call on login)
 */
export async function syncSettingsOnLogin(): Promise<void> {
  const user = getCurrentUser();
  if (!user?.pubkey) return;

  // First, try to fetch from relays
  const relaySettings = await fetchSettingsFromRelays();

  if (relaySettings) {
    // Merge dismissed games: union of local + relay so locally-dismissed
    // games aren't lost if the relay version is stale. Also preserve any
    // pending local updates made while login sync was in flight.
    const localSettings = getLocalSettings();
    const mergedDismissed = [
      ...new Set([
        ...(localSettings.dismissedGames || []),
        ...(relaySettings.dismissedGames || []),
      ]),
    ];
    const merged: UserSettings = {
      ...relaySettings,
      ...pendingUpdates,
      dismissedGames: mergedDismissed,
    };

    cachedSettings = merged;
    lastFetchTime = Date.now();

    updateLocalStorage(merged);
    console.log("[NostrSettings] Synced settings from relays");

    // Push merged dismissed list back to relays if it grew
    if (mergedDismissed.length > (relaySettings.dismissedGames || []).length) {
      saveSettingsToRelays(merged).catch((error) => {
        console.error("[NostrSettings] Failed to push merged dismissed games:", error);
      });
    }
  } else {
    // No relay settings - push local settings to relays
    const localSettings = { ...getLocalSettings(), ...pendingUpdates };
    await saveSettingsToRelays(localSettings);
    console.log("[NostrSettings] Pushed local settings to relays");
  }
}

/**
 * Get current settings from local storage
 */
function getLocalSettings(): UserSettings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;

  try {
    return {
      disableGameplayZaps:
        localStorage.getItem("wordswithzaps_disable_gameplay_zaps") === "true",
      shareToNostrDefault:
        localStorage.getItem("wordswithzaps_share_to_nostr_default") !==
        "false",
      shareMethodDefault:
        (localStorage.getItem("wordswithzaps_share_method_default") as
          | "public-thread"
          | "public"
          | "public-reply") || "public-thread",
      saveShareSetting:
        localStorage.getItem("wordswithzaps_save_share_setting") !== "false",
      zapNudgeDefaultAmount:
        parseInt(
          localStorage.getItem("wordswithzaps_zap_nudge_default_amount") || "0",
          10,
        ) || 0,
      balanceHidden:
        localStorage.getItem("wordswithzaps_balance_hidden") === "true",
      publishToLeaderboard:
        localStorage.getItem("wordswithzaps_publish_leaderboard") === "true",
      zapAnimation:
        localStorage.getItem("wordswithzaps_zap_animation") !== "false",
      moveCards: localStorage.getItem("wordswithzaps_move_cards") !== "false",
      turnScreen: localStorage.getItem("wordswithzaps_turn_screen") !== "false",
      nostrClient: localStorage.getItem("wordswithzaps_nostr_client") || "jumble",
      dismissedGames: (() => {
        try {
          const stored = localStorage.getItem("wwz_dismissed_games");
          return stored ? JSON.parse(stored) : [];
        } catch {
          return [];
        }
      })(),
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/**
 * Update local storage from settings object
 */
function updateLocalStorage(settings: UserSettings): void {
  if (typeof window === "undefined") return;

  try {
    localStorage.setItem(
      "wordswithzaps_disable_gameplay_zaps",
      String(settings.disableGameplayZaps),
    );
    localStorage.setItem(
      "wordswithzaps_share_to_nostr_default",
      String(settings.shareToNostrDefault),
    );
    localStorage.setItem(
      "wordswithzaps_share_method_default",
      settings.shareMethodDefault,
    );
    localStorage.setItem(
      "wordswithzaps_save_share_setting",
      String(settings.saveShareSetting),
    );
    localStorage.setItem(
      "wordswithzaps_zap_nudge_default_amount",
      String(settings.zapNudgeDefaultAmount),
    );
    localStorage.setItem(
      "wordswithzaps_balance_hidden",
      String(settings.balanceHidden),
    );
    localStorage.setItem(
      "wordswithzaps_publish_leaderboard",
      String(settings.publishToLeaderboard),
    );
    localStorage.setItem(
      "wordswithzaps_zap_animation",
      String(settings.zapAnimation ?? true),
    );
    localStorage.setItem("wordswithzaps_move_cards", String(settings.moveCards ?? true));
    localStorage.setItem("wordswithzaps_turn_screen", String(settings.turnScreen ?? true));
    localStorage.setItem("wordswithzaps_nostr_client", settings.nostrClient || "jumble");
    localStorage.setItem(
      "wwz_dismissed_games",
      JSON.stringify(settings.dismissedGames || []),
    );
  } catch {
    // Ignore storage errors
  }
}

/**
 * Clear cached settings (call on logout)
 */
export function clearSettingsCache(): void {
  if (syncTimer !== null) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  pendingUpdates = {};
  cachedSettings = null;
  lastFetchTime = 0;
  lastPublishedCreatedAt = 0;
}

export default {
  fetchSettingsFromRelays,
  saveSettingsToRelays,
  getSettings,
  updateSetting,
  flushPendingSettingsSync,
  syncSettingsOnLogin,
  clearSettingsCache,
};
