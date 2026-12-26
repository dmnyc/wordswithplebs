import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SimplePool,
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  nip44,
} from "nostr-tools";
import { bytesToHex } from "@noble/hashes/utils";
import { DummyNostrRelay } from "../helpers/dummyRelay";
import { NwcSessionClient, NwcTimeoutError, parseNwcUri } from "../../src/wallet/nwc/client";

const walletSk = generateSecretKey();
const walletPk = getPublicKey(walletSk);
const clientSk = generateSecretKey();
const convKey = nip44.v2.utils.getConversationKey(walletSk, getPublicKey(clientSk));

describe("NWC over a relay connection that went bad", () => {
  let relay: DummyNostrRelay;
  let walletPool: SimplePool;
  let client: NwcSessionClient;
  let paid: string[];
  /** Request event ids the wallet has seen. */
  let requests: string[];
  let answer = true;

  const startWallet = (url: string) => {
    walletPool?.destroy();
    walletPool = new SimplePool();
    walletPool.subscribeMany([url], { kinds: [23194], "#p": [walletPk] }, {
      onevent: (event) => {
        requests.push(event.id);
        if (!answer) return;
        const { method, params } = JSON.parse(nip44.v2.decrypt(event.content, convKey));
        if (method === "pay_invoice") paid.push(params.invoice);
        const reply = finalizeEvent(
          {
            kind: 23195,
            created_at: Math.floor(Date.now() / 1000),
            tags: [["p", event.pubkey], ["e", event.id]],
            content: nip44.v2.encrypt(
              JSON.stringify({ result_type: method, result: { preimage: "ab", balance: 21000 } }),
              convKey,
            ),
          },
          walletSk,
        );
        void Promise.allSettled(walletPool.publish([url], reply));
      },
    });
  };

  beforeEach(async () => {
    paid = [];
    requests = [];
    answer = true;
    relay = new DummyNostrRelay();
    const url = await relay.start();
    startWallet(url);
    const uri = `nostr+walletconnect://${walletPk}?relay=${encodeURIComponent(url)}&secret=${bytesToHex(clientSk)}`;
    client = new NwcSessionClient(parseNwcUri(uri)!);
    client.setEncryption("nip44_v2");
    expect(await client.getBalance()).toBe(21);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    client.close();
    walletPool.destroy();
    await relay.close();
  });

  it("pays after the connection goes dead without closing", async () => {
    relay.freezeOpenConnections();
    startWallet(relay.url);
    await expect(client.payInvoice("lnbc1")).resolves.toEqual({ preimage: "ab" });
    expect(paid).toEqual(["lnbc1"]);
    // The new connection is kept: the next one doesn't wait again.
    const started = Date.now();
    await client.payInvoice("lnbc2");
    expect(Date.now() - started).toBeLessThan(1000);
  }, 15000);

  it("doesn't wait on a connection that has been quiet for a while", async () => {
    relay.freezeOpenConnections();
    startWallet(relay.url);
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 60_000);
    const started = performance.now();
    await client.payInvoice("lnbc1");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("says why the relay refused, and doesn't ask twice", async () => {
    const before = relay.receivedEvents;
    relay.refuseWith = "rate-limited: slow down";
    await expect(client.payInvoice("lnbc1")).rejects.toThrow(/refused.*rate-limited: slow down/);
    expect(relay.receivedEvents).toBe(before + 1);
  });

  it("signs in to a relay that asks for it", async () => {
    client.close();
    relay.requireAuth = true;
    const other = new NwcSessionClient(client.parsed);
    other.setEncryption("nip44_v2");
    const pay = other.payInvoice("lnbc1").catch((err: Error) => err);
    await vi.waitFor(() => expect(paid).toEqual(["lnbc1"]));
    relay.requireAuth = false; // lets the wallet's own answer through
    other.close();
    void pay;
  });

  it("keeps trying a relay that doesn't open at first, and pays once", async () => {
    client.close();
    const other = new NwcSessionClient(client.parsed);
    other.setEncryption("nip44_v2");
    const open = vi.spyOn(SimplePool.prototype, "ensureRelay");
    // The first try: one for listening, one for sending.
    open.mockRejectedValueOnce("connection timed out").mockRejectedValueOnce("connection timed out");
    await expect(other.payInvoice("lnbc1")).resolves.toEqual({ preimage: "ab" });
    expect(paid).toEqual(["lnbc1"]);
    other.close();
  });

  it("names the relay when it can't be reached", async () => {
    vi.spyOn(SimplePool.prototype, "ensureRelay").mockRejectedValue("connection failed");
    const request = client.sendRequest("pay_invoice", { invoice: "lnbc1" }, 2000);
    await expect(request).rejects.toThrow(/Couldn't reach your wallet's relay \(127\.0\.0\.1/);
    expect(paid).toEqual([]);
  });

  it("warns that an unanswered payment may still go through", async () => {
    answer = false;
    const request = client.sendRequest("pay_invoice", { invoice: "lnbc1" }, 600);
    await expect(request).rejects.toThrow(NwcTimeoutError);
    await expect(request).rejects.toThrow(/may still go through/);
    expect(requests).toHaveLength(2); // the balance check, then one payment
  });
});
