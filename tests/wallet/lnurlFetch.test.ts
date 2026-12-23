import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchLnurl } from "../../src/wallet/lnurlFetch";

const URL_WITH_REQUEST = "https://wallet.example/pay/bob?amount=84000&nostr=%7B%22secret%22%7D";

function respond(body: string, status = 200) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));
}

async function messageFrom(timeoutMs?: number): Promise<string> {
  const error = await fetchLnurl(URL_WITH_REQUEST, timeoutMs).then(
    () => null,
    (err: Error) => err,
  );
  expect(error).toBeInstanceOf(Error);
  const { message } = error!;
  expect(message).toContain("wallet.example");
  expect(message).toContain("No sats were sent.");
  expect(message).not.toMatch(/https?:|nostr=|amount=/);
  return message;
}

describe("asking a recipient's wallet service", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns the answer", async () => {
    respond('{"pr":"lnbc1"}');
    expect(await fetchLnurl(URL_WITH_REQUEST)).toEqual({ pr: "lnbc1" });
  });

  it("explains a service that never answers", async () => {
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      }),
    );
    expect(await messageFrom(10)).toContain("took too long");
  });

  it("explains a service it can't reach", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }));
    expect(await messageFrom()).toContain("Couldn't reach");
  });

  it("passes on the service's own reason", async () => {
    respond('{"status":"ERROR","reason":"Minimum is 10 sats"}');
    expect(await messageFrom()).toContain('"Minimum is 10 sats"');
  });

  it("handles an error page", async () => {
    respond("<html>Bad gateway</html>", 502);
    expect(await messageFrom()).toContain("has a problem");
  });
});
