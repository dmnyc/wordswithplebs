import { describe, expect, it } from "vitest";
import { nip19 } from "nostr-tools";
import { buildNote, linkBareRefs } from "../../src/nostr/notePost";

const ME = "a".repeat(64);
const PERSON = "b".repeat(64);
const AUTHOR = "c".repeat(64);
const ID = "d".repeat(64);
const npub = nip19.npubEncode(PERSON);
const nevent = nip19.neventEncode({ id: ID, relays: ["wss://relay.example"], author: AUTHOR });

describe("standalone notes", () => {
  it("tags people, quotes and hashtags, and nothing about a game", () => {
    const { content, tags } = buildNote(
      { text: `Hi nostr:${npub}, read ${nevent} #GM #gm` },
      ME,
    );
    expect(content).toBe(`Hi nostr:${npub}, read nostr:${nevent} #GM #gm`);
    expect(tags).toEqual([
      ["client", "Words With Zaps"],
      ["p", PERSON],
      ["p", AUTHOR],
      ["q", ID, "wss://relay.example", AUTHOR],
      ["t", "gm"],
    ]);
  });

  it("doesn't tag the person posting", () => {
    const { tags } = buildNote({ text: `me: nostr:${nip19.npubEncode(ME)}` }, ME);
    expect(tags.some((t) => t[0] === "p")).toBe(false);
  });

  it("leaves references inside links, code and broken ones alone", () => {
    for (const text of [
      `https://njump.me/${nevent}`,
      `\`${npub}\``,
      `nostr:${npub}`,
      "npub1notarealkey",
    ]) {
      expect(linkBareRefs(text)).toBe(text);
    }
  });

  it("describes images", () => {
    const { tags } = buildNote({
      text: "https://img.example/a.png",
      media: [
        { url: "https://img.example/a.png", sha256: ID, size: 5, mime: "image/png", dim: "1x1", alt: "A cat" },
      ],
    });
    expect(tags.find((t) => t[0] === "imeta")).toContain("alt A cat");
  });
});
