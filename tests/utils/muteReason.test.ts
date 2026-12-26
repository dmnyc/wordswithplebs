import { describe, expect, it } from "vitest";
import { nextMuteReason } from "../../src/utils/listEdits";
import {
  MUTE_REASON_MAX,
  cleanMuteReason,
  muteReasonLabel,
  muteTagParts,
  withMuteReason,
} from "../../src/utils/muteReason";

const A = "a".repeat(64);
const B = "b".repeat(64);
const NOTE = "c".repeat(64);
const RELAY = "wss://r.example";

describe("mute reasons", () => {
  it("reads the shapes Mutable and Sidecar write", () => {
    expect(muteTagParts(["p", A])).toEqual({ reason: "", note: "", relay: "" });
    expect(muteTagParts(["p", A, "spam"])).toEqual({ reason: "spam", note: "", relay: "" });
    expect(muteTagParts(["p", A, "", NOTE])).toEqual({ reason: "", note: NOTE, relay: "" });
    expect(muteTagParts(["p", A, "spam", NOTE, RELAY])).toEqual({ reason: "spam", note: NOTE, relay: RELAY });
    expect(muteTagParts(["p", A, RELAY]).reason).toBe("");
  });

  it("changes or clears the reason and keeps the note", () => {
    expect(withMuteReason(["p", A], "spam")).toEqual(["p", A, "spam"]);
    expect(withMuteReason(["p", A, "spam"], "")).toEqual(["p", A]);
    expect(withMuteReason(["p", A, "spam", NOTE, RELAY], "bot")).toEqual(["p", A, "bot", NOTE, RELAY]);
    expect(withMuteReason(["p", A, "spam", NOTE], "")).toEqual(["p", A, "", NOTE]);
  });

  it("holds typed text to one short line", () => {
    expect(cleanMuteReason("  too \n\t many  \u0007 lines ")).toBe("too many lines");
    expect(Array.from(cleanMuteReason("🔥".repeat(99)))).toHaveLength(MUTE_REASON_MAX);
  });

  it("labels presets whatever their capitals and shows other text as written", () => {
    expect(muteReasonLabel("nsfw")).toBe("NSFW");
    expect(muteReasonLabel("Spam")).toBe("Spam");
    expect(muteReasonLabel("sore loser")).toBe("sore loser");
  });

  it("edits only that person's private entry", () => {
    const tags = [["p", B, "scam"], ["word", "gm"], ["p", A]];
    expect(nextMuteReason(tags, A, "bot")).toEqual({
      privateTags: [["p", B, "scam"], ["word", "gm"], ["p", A, "bot"]],
      changed: true,
    });
    expect(nextMuteReason(tags, B, "scam")?.changed).toBe(false);
    expect(nextMuteReason([["word", "gm"]], A, "bot")).toBeNull();
  });
});
