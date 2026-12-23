/** In-memory relays for the Lazarus socket layer, ported from Mutable's tests. */
import type { Event, Filter } from "nostr-tools";
import type { LazarusSocket } from "../../src/nostr/lazarus/relays";

export type Mode =
  "answer" | "refuse" | "close-request" | "silent" | "drop-after-events";

export interface FakeRelay {
  events?: Event[];
  mode?: Mode;
  closedReason?: string;
  honorUntil?: boolean;
  publish?: "accept" | "reject" | "silent";
  publishMessage?: string;
}

function matches(event: Event, filter: Filter, honorUntil: boolean): boolean {
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  if (
    honorUntil &&
    filter.until !== undefined &&
    event.created_at > filter.until
  ) {
    return false;
  }
  return true;
}

export class FakeNetwork {
  relays = new Map<string, FakeRelay>();
  open = 0;
  maxOpen = 0;
  requests: { url: string; filters: Filter[] }[] = [];
  published: { url: string; event: Event }[] = [];
  closeMessages = 0;

  set(url: string, relay: FakeRelay) {
    this.relays.set(url, relay);
    return this;
  }

  factory = (url: string): LazarusSocket => new FakeSocket(this, url);
}

class FakeSocket implements LazarusSocket {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  private relay: FakeRelay;

  constructor(
    private net: FakeNetwork,
    private url: string,
  ) {
    this.relay = net.relays.get(url) ?? { mode: "refuse" };
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      if (this.relay.mode === "refuse") {
        this.readyState = 3;
        this.onerror?.({});
        this.onclose?.({});
        return;
      }
      this.readyState = 1;
      net.open += 1;
      net.maxOpen = Math.max(net.maxOpen, net.open);
      this.onopen?.({});
    });
  }

  send(data: string) {
    const message = JSON.parse(data);
    if (message[0] === "REQ") {
      const [, subId, ...filters] = message as [string, string, ...Filter[]];
      this.net.requests.push({ url: this.url, filters });
      queueMicrotask(() => this.answer(subId, filters));
    } else if (message[0] === "EVENT") {
      const event = message[1] as Event;
      this.net.published.push({ url: this.url, event });
      queueMicrotask(() => {
        if (this.relay.publish === "accept")
          this.emit(["OK", event.id, true, ""]);
        if (this.relay.publish === "reject") {
          this.emit(["OK", event.id, false, this.relay.publishMessage ?? ""]);
        }
      });
    } else if (message[0] === "CLOSE") {
      this.net.closeMessages += 1;
    }
  }

  private answer(subId: string, filters: Filter[]) {
    const { mode = "answer", honorUntil = true } = this.relay;
    if (mode === "silent") return;
    if (mode === "close-request") {
      this.emit(["CLOSED", subId, this.relay.closedReason ?? "blocked"]);
      return;
    }
    for (const filter of filters) {
      (this.relay.events ?? [])
        .filter((event) => matches(event, filter, honorUntil))
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, filter.limit ?? 500)
        .forEach((event) => this.emit(["EVENT", subId, event]));
    }
    if (mode === "drop-after-events") {
      this.drop();
      return;
    }
    this.emit(["EOSE", subId]);
  }

  private emit(data: unknown[]) {
    if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(data) });
  }

  private drop() {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.net.open -= 1;
    this.onerror?.({});
    this.onclose?.({});
  }

  close() {
    if (this.readyState === 1) this.net.open -= 1;
    this.readyState = 3;
  }
}
