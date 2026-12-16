import { describe, expect, it } from "vitest";
import { isDeletionMarker } from "../../src/nostr/deletedEvents";

describe("isDeletionMarker", () => {
  it("treats empty content as deleted", () => {
    expect(isDeletionMarker({ content: "", tags: [["d", "wordswithzaps_v1_x"]] })).toBe(true);
    expect(isDeletionMarker({ content: "   ", tags: [] })).toBe(true);
  });

  it("treats a deleted tag as deleted unless it says false", () => {
    expect(isDeletionMarker({ content: "abc", tags: [["deleted", "true"]] })).toBe(true);
    expect(isDeletionMarker({ content: "abc", tags: [["deleted"]] })).toBe(true);
    expect(isDeletionMarker({ content: "abc", tags: [["deleted", "false"]] })).toBe(false);
  });

  it("leaves a normal game event alone", () => {
    expect(isDeletionMarker({ content: "AgFhYmM=", tags: [["d", "wordswithzaps_v1_x"], ["p", "a"]] })).toBe(false);
  });
});
