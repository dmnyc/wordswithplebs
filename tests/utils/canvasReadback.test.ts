import { describe, expect, it } from "vitest";
import { PROBE_COLORS, probeMatches } from "../../src/utils/canvasReadback";

const rgba = (pixels: number[][]) => pixels.flatMap((p) => (p.length === 4 ? p : [...p, 255]));

describe("probeMatches", () => {
  it("trusts an exact readback", () => {
    expect(probeMatches(rgba(PROBE_COLORS))).toBe(true);
  });

  it("trusts a readback nudged by a point or two", () => {
    expect(probeMatches(rgba(PROBE_COLORS.map(([r, g, b]) => [r + 1, g - 2, b + 1])))).toBe(true);
  });

  it("rejects the random noise a fingerprinting blocker returns", () => {
    // The first pixels of a real faked note image (every row was identical).
    const noise = [
      [152, 215, 96, 18],
      [16, 140, 115, 190],
      [56, 49, 9, 173],
      [46, 53, 119, 184],
    ];
    expect(probeMatches(rgba(noise))).toBe(false);
  });

  it("rejects blank white, transparent and short readbacks", () => {
    expect(probeMatches(rgba(PROBE_COLORS.map(() => [255, 255, 255])))).toBe(false);
    expect(probeMatches(rgba(PROBE_COLORS.map(([r, g, b]) => [r, g, b, 0])))).toBe(false);
    expect(probeMatches([200, 30, 60, 255])).toBe(false);
  });
});
