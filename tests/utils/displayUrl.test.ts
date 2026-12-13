import { describe, expect, it } from "vitest";
import { displayUrl } from "../../src/utils/displayUrl";

describe("displayUrl", () => {
  it("shortens a game link to the host and the start of the game id", () => {
    const url =
      "https://www.wordswithzaps.top/?gameId=6859c383-4126-4f67-a07e-58c1cb5e1984&p=ee6ea13ab9fe5c4a68eaf9b1a34fe014a66b40117c50ee2a614f4cda959b6e74";
    expect(displayUrl(url)).toBe("wordswithzaps.top/?gameId=6859c383…");
  });

  it("leaves short links whole", () => {
    expect(displayUrl("https://example.com/")).toBe("example.com");
    expect(displayUrl("https://example.com/a/b")).toBe("example.com/a/b");
  });
});
