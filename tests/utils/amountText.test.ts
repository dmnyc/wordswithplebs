import { describe, expect, it } from "vitest";
import { decimalAmountText, wholeAmountText } from "../../src/utils/amountText";

describe("amount fields", () => {
  it("keeps whole sats only", () => {
    expect(wholeAmountText("210", 6)).toBe("210");
    expect(wholeAmountText(" 1,000 sats", 6)).toBe("1000");
    expect(wholeAmountText("100.50", 6)).toBe("100");
    expect(wholeAmountText("100,50", 6)).toBe("100");
    expect(wholeAmountText("abc", 6)).toBe("");
    expect(wholeAmountText("12345678", 6)).toBe("123456");
  });

  it("keeps one decimal point for USDB, including while typing", () => {
    for (const text of ["2", "2.", "2.5", "2.50", ".5", ""]) {
      expect(decimalAmountText(text, 12)).toBe(text);
    }
    expect(decimalAmountText("2,50", 12)).toBe("2.50");
    expect(decimalAmountText("$1,234.50", 12)).toBe("1234.50");
    expect(decimalAmountText("1,234", 12)).toBe("1.234");
    expect(decimalAmountText("2.5.1", 12)).toBe("2.5");
  });

  it("has no number fields, which change on scroll", () => {
    const sources = import.meta.glob<string>("../../src/**/*.tsx", {
      query: "?raw",
      import: "default",
      eager: true,
    });
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    const found = Object.keys(sources).filter((file) =>
      /^\s*(<input )?type=\{?["']number["']/m.test(sources[file]),
    );
    expect(found).toEqual([]);
  });
});
