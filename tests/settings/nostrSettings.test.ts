import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface PublishedEvent {
  kind: number;
  content: string;
  tags: string[][];
  created_at?: number;
  ndk?: unknown;
  sign: () => Promise<void>;
  publish: () => Promise<void>;
}

const publishedEvents: PublishedEvent[] = [];
let relayEvents: Array<{ content: string; created_at: number }> = [];

vi.mock("../../src/nostr/client", () => ({
  getNDK: () => ({
    fetchEvents: vi.fn(async () => new Set(relayEvents)),
  }),
  getCurrentUser: () => ({ pubkey: "a".repeat(64) }),
  createEvent: (kind: number, content: string, tags: string[][]) => {
    const ev: PublishedEvent = {
      kind,
      content,
      tags,
      created_at: Math.floor(Date.now() / 1000),
      sign: vi.fn(async () => {}),
      publish: vi.fn(async () => {
        publishedEvents.push(ev);
      }),
    };
    return ev;
  },
}));

import {
  clearSettingsCache,
  flushPendingSettingsSync,
  syncSettingsOnLogin,
  updateSetting,
} from "../../src/settings/nostrSettings";
import {
  getZapNudgeDefaultAmount,
  setZapNudgeDefaultAmount,
  getTurnScreenEnabled,
  setTurnScreenEnabled,
} from "../../src/settings/appSettings";

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

describe("nostrSettings & zapNudgeDefaultAmount sync", () => {
  beforeEach(() => {
    publishedEvents.length = 0;
    relayEvents = [];
    clearSettingsCache();
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: globalThis,
      configurable: true,
    });
  });

  afterEach(() => {
    clearSettingsCache();
  });

  it("coalesces rapid updates (e.g. 8 then 84) into a single relay publish with 84", async () => {
    void updateSetting("zapNudgeDefaultAmount", 8);
    void updateSetting("zapNudgeDefaultAmount", 84);

    await flushPendingSettingsSync();

    expect(publishedEvents).toHaveLength(1);
    const saved = JSON.parse(publishedEvents[0].content);
    expect(saved.zapNudgeDefaultAmount).toBe(84);
  });

  it("assigns strictly monotonic created_at across consecutive saves in the same second", async () => {
    void updateSetting("zapNudgeDefaultAmount", 21);
    await flushPendingSettingsSync();

    void updateSetting("zapNudgeDefaultAmount", 84);
    await flushPendingSettingsSync();

    expect(publishedEvents).toHaveLength(2);
    expect(publishedEvents[1].created_at!).toBeGreaterThan(
      publishedEvents[0].created_at!,
    );
    expect(JSON.parse(publishedEvents[1].content).zapNudgeDefaultAmount).toBe(84);
  });

  it("skips redundant relay writes when setZapNudgeDefaultAmount is called with the unchanged value", async () => {
    setZapNudgeDefaultAmount(84);
    await flushPendingSettingsSync();
    expect(publishedEvents).toHaveLength(1);
    expect(getZapNudgeDefaultAmount()).toBe(84);

    setZapNudgeDefaultAmount(84);
    await flushPendingSettingsSync();
    expect(publishedEvents).toHaveLength(1);

    setZapNudgeDefaultAmount(-5);
    setZapNudgeDefaultAmount(Number.NaN);
    expect(getZapNudgeDefaultAmount()).toBe(84);
  });

  it("keeps the after-move screen on until it's switched off, and syncs the choice", async () => {
    expect(getTurnScreenEnabled()).toBe(true);
    setTurnScreenEnabled(false);
    await flushPendingSettingsSync();
    expect(getTurnScreenEnabled()).toBe(false);
    expect(JSON.parse(publishedEvents[0].content).turnScreen).toBe(false);
  });

  it("preserves pending local updates during syncSettingsOnLogin", async () => {
    relayEvents = [
      {
        created_at: Math.floor(Date.now() / 1000) - 60,
        content: JSON.stringify({ zapNudgeDefaultAmount: 8 }),
      },
    ];

    setZapNudgeDefaultAmount(84);
    await syncSettingsOnLogin();

    expect(getZapNudgeDefaultAmount()).toBe(84);
  });
});
