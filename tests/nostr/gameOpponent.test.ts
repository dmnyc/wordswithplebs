import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GameState } from "../../src/types/game";

const ME = "a".repeat(64);
const OPPONENT = "b".repeat(64);
const BYSTANDER = "c".repeat(64);

const { fetchEvents, encryptGameState, decryptGameState } = vi.hoisted(() => ({
  fetchEvents: vi.fn(),
  encryptGameState: vi.fn(async (_to: string, state: unknown) => JSON.stringify(state)),
  decryptGameState: vi.fn(),
}));

vi.mock("../../src/nostr/client", () => ({
  getCurrentUser: () => ({ pubkey: ME }),
  fetchEvents,
  publishEvent: vi.fn(async () => new Set(["wss://relay.example"])),
  createEvent: (kind: number, content: string, tags: string[][]) => ({ id: "new", kind, content, tags }),
  ensureNDK: vi.fn(async () => ({})),
  signWithTimeout: vi.fn(async () => {}),
  subscribeToEvents: vi.fn(),
  getDiscoveryRelayUrls: vi.fn(async () => ["wss://relay.example"]),
  normalizeRelayUrl: (url: string) => url,
  prefetchUserRelays: vi.fn(async () => {}),
  mergeRelayUrls: (...lists: string[][]) => lists.flat(),
  fetchUserRelays: vi.fn(async () => ({ read: [], write: [], all: [] })),
}));
vi.mock("../../src/nostr/encryption", () => ({
  encryptGameState,
  decryptGameState,
  encryptToSelf: vi.fn(),
  decryptFromSelf: vi.fn(),
}));

import { NostrSync } from "../../src/nostr/NostrSync";
import { otherPlayer } from "../../src/utils/otherPlayer";

const stateFor = (playerOne: string, playerTwo: string) =>
  ({ meta: { playerOne, playerTwo } }) as unknown as GameState;

describe("a game opened from a bystander's post", () => {
  beforeEach(() => vi.clearAllMocks());

  it("still encrypts moves for the real opponent", async () => {
    for (const state of [stateFor(ME, OPPONENT), stateFor(OPPONENT, ME)]) {
      await new NostrSync("game", BYSTANDER).publishGameState(state);
    }
    expect(encryptGameState.mock.calls.map(([to]) => to)).toEqual([OPPONENT, OPPONENT]);
  });

  it("refuses to publish a game you're not in", async () => {
    await expect(
      new NostrSync("game", OPPONENT).publishGameState(stateFor(OPPONENT, BYSTANDER)),
    ).rejects.toThrow("not a player");
    expect(encryptGameState).not.toHaveBeenCalled();
  });

  it("reads your newest move instead of falling back to an older one", async () => {
    const tags = [["d", "game"], ["p", ME], ["p", OPPONENT]];
    fetchEvents.mockResolvedValue([
      { id: "older", pubkey: OPPONENT, created_at: 1, content: "342", tags },
      { id: "newest", pubkey: ME, created_at: 2, content: "373", tags },
    ]);
    decryptGameState.mockImplementation(async (key: string, content: string) => {
      if (key !== OPPONENT) throw new Error("wrong key");
      return { score: content };
    });
    const latest = await new NostrSync("game", BYSTANDER).fetchLatestGameState();
    expect(latest?.event.id).toBe("newest");
  });
});

describe("otherPlayer", () => {
  it("finds your opponent only in games you're in", () => {
    expect(otherPlayer([ME, OPPONENT], ME)).toBe(OPPONENT);
    expect(otherPlayer([OPPONENT, ME], ME)).toBe(OPPONENT);
    expect(otherPlayer([OPPONENT, BYSTANDER], ME)).toBeUndefined();
    expect(otherPlayer([undefined, ME], ME)).toBeUndefined();
    expect(otherPlayer([ME, OPPONENT], "")).toBeUndefined();
  });
});
