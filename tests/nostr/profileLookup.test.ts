import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { DummyNostrRelay } from "../helpers/dummyRelay";

const { mainRelays, directoryRelays } = vi.hoisted(() => ({
  mainRelays: [] as string[],
  directoryRelays: [] as string[],
}));

vi.mock("../../src/types/nostr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/types/nostr")>();
  return { ...actual, DEFAULT_RELAYS: mainRelays, METADATA_RELAYS: directoryRelays };
});

import {
  connectWithPrivateKey,
  disconnect,
  ensureNDK,
  initializeNDK,
} from "../../src/nostr/client";
import { fetchProfile, updateProfileLightningAddress } from "../../src/nostr/profiles";

const profileEvent = (secret: Uint8Array, content: object, createdAt: number) =>
  finalizeEvent({ kind: 0, created_at: createdAt, tags: [], content: JSON.stringify(content) }, secret);

/**
 * Regression: someone whose profile is only on the profile directories (not on
 * the main relays) showed as a bare npub, couldn't be zapped, and would have
 * had their own profile replaced when saving a Lightning address.
 */
describe("profiles that are only on a directory relay", () => {
  const mainA = new DummyNostrRelay();
  const mainB = new DummyNostrRelay();
  const directory = new DummyNostrRelay();
  const now = Math.floor(Date.now() / 1000);

  beforeAll(async () => {
    const [a, b, d] = await Promise.all([mainA.start(), mainB.start(), directory.start()]);
    directory.reqDelayMs = 400;
    mainRelays.splice(0, mainRelays.length, a, b);
    directoryRelays.splice(0, directoryRelays.length, d);
    await initializeNDK({ relays: [a, b], autoConnect: true });
    await ensureNDK();
  }, 15000);

  afterAll(async () => {
    disconnect();
    await Promise.all([mainA.close(), mainB.close(), directory.close()]);
  });

  it("finds the newest one there", async () => {
    const secret = generateSecretKey();
    directory.events.push(
      profileEvent(secret, { display_name: "Old", lud16: "old@example.com" }, now - 500),
      profileEvent(secret, { display_name: "New", lud16: "new@example.com" }, now - 100),
    );
    const profile = await fetchProfile(getPublicKey(secret));
    expect(profile?.displayName).toBe("New");
    expect(profile?.lud16).toBe("new@example.com");
  }, 20000);

  it("keeps the rest of your profile when saving a Lightning address", async () => {
    const secret = generateSecretKey();
    const pubkey = getPublicKey(secret);
    directory.events.push(
      profileEvent(secret, { name: "me", about: "Mine", custom: "kept" }, now - 100),
    );
    await connectWithPrivateKey(
      Array.from(secret, (b) => b.toString(16).padStart(2, "0")).join(""),
    );
    await updateProfileLightningAddress("me@example.com");
    const saved = [mainA, mainB]
      .flatMap((r) => r.events)
      .find((e) => e.kind === 0 && e.pubkey === pubkey);
    expect(JSON.parse(saved!.content)).toEqual({
      name: "me",
      about: "Mine",
      custom: "kept",
      lud16: "me@example.com",
    });
  }, 20000);
});
