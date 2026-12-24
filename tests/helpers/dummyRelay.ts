/**
 * Minimal in-process NIP-01 Nostr Relay over real RFC 6455 WebSockets.
 * Uses Node's built-in `node:http` and `node:crypto` with standard Uint8Array/DataView
 * frame parsing so it requires zero external packages and compiles under strict browser-only TS.
 * Verifies real Schnorr event signatures via `nostr-tools`.
 */

import { verifyEvent, type VerifiedEvent } from "nostr-tools/pure";

export interface RelayFilter {
  ids?: string[];
  authors?: string[];
  kinds?: number[];
  since?: number;
  until?: number;
  limit?: number;
  [tagFilter: `#${string}`]: string[] | undefined;
}

export interface StoredRelayEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

interface NodeSocket {
  destroyed: boolean;
  writable: boolean;
  write(data: string | Uint8Array): boolean;
  end(): void;
  destroy(): void;
  on(event: "data", cb: (chunk: Uint8Array) => void): void;
  on(event: "close" | "error", cb: () => void): void;
}

interface NodeHttpRequest {
  headers: Record<string, string | string[] | undefined>;
}

interface NodeHttpResponse {
  writeHead(statusCode: number, headers?: Record<string, string>): void;
  end(body?: string): void;
}

interface NodeHttpServer {
  on(
    event: "upgrade",
    cb: (req: NodeHttpRequest, socket: NodeSocket, head: Uint8Array) => void,
  ): void;
  listen(port: number, host: string, cb: () => void): void;
  address(): { port: number } | string | null;
  close(cb: () => void): void;
}

interface NodeHttpModule {
  createServer(
    handler: (req: NodeHttpRequest, res: NodeHttpResponse) => void,
  ): NodeHttpServer;
}

interface NodeCryptoModule {
  createHash(algorithm: string): {
    update(data: string): { digest(encoding: "base64"): string };
  };
}

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function encodeWsFrame(opcode: number, payload: Uint8Array): Uint8Array {
  const len = payload.length;
  let header: Uint8Array;
  if (len < 126) {
    header = new Uint8Array(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = new Uint8Array(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    new DataView(header.buffer).setUint16(2, len, false);
  } else {
    header = new Uint8Array(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    new DataView(header.buffer).setBigUint64(2, BigInt(len), false);
  }
  return concatBytes([header, payload]);
}

function sendWsText(socket: NodeSocket, text: string): void {
  if (socket.destroyed || !socket.writable) return;
  socket.write(encodeWsFrame(0x1, textEncoder.encode(text)));
}

function matchesFilter(event: StoredRelayEvent, filter: RelayFilter): boolean {
  if (filter.ids && filter.ids.length > 0 && !filter.ids.includes(event.id)) {
    return false;
  }
  if (
    filter.authors &&
    filter.authors.length > 0 &&
    !filter.authors.includes(event.pubkey)
  ) {
    return false;
  }
  if (
    filter.kinds &&
    filter.kinds.length > 0 &&
    !filter.kinds.includes(event.kind)
  ) {
    return false;
  }
  if (filter.since !== undefined && event.created_at < filter.since) {
    return false;
  }
  if (filter.until !== undefined && event.created_at > filter.until) {
    return false;
  }

  for (const [key, values] of Object.entries(filter)) {
    if (!key.startsWith("#") || !Array.isArray(values) || values.length === 0) {
      continue;
    }
    const tagName = key.slice(1);
    const hasMatch = event.tags.some(
      (tag) =>
        tag[0] === tagName && tag[1] !== undefined && values.includes(tag[1]),
    );
    if (!hasMatch) return false;
  }

  return true;
}

export class DummyNostrRelay {
  private server: NodeHttpServer | null = null;
  private sockets = new Set<NodeSocket>();
  private subscriptions = new Map<NodeSocket, Map<string, RelayFilter[]>>();
  public events: StoredRelayEvent[] = [];
  public receivedRequests: Array<{ subId: string; filters: RelayFilter[] }> =
    [];
  public url = "";
  /** Artificial delay before answering a REQ (simulates a slow relay). */
  public reqDelayMs = 0;
  /** Refuse every event with this reason (simulates a paid relay). */
  public refuseWith: string | null = null;
  private frozen = new Set<NodeSocket>();
  /** Clients must sign in (NIP-42) before sending events. */
  public requireAuth = false;
  private authed = new Set<NodeSocket>();
  /** How many events were sent here, accepted or not. */
  public receivedEvents = 0;

  private handleMessage(socket: NodeSocket, raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(parsed) || parsed.length < 2) return;

    if (this.frozen.has(socket)) return;

    const [type, ...rest] = parsed;

    if (type === "AUTH") {
      const event = rest[0] as StoredRelayEvent;
      const ok = event?.kind === 22242 && verifyEvent(event as VerifiedEvent);
      if (ok) this.authed.add(socket);
      sendWsText(socket, JSON.stringify(["OK", event?.id, ok, ""]));
      return;
    }

    if (type === "EVENT") {
      const event = rest[0] as StoredRelayEvent;
      if (!event || typeof event.id !== "string") return;

      this.receivedEvents += 1;
      if (this.requireAuth && !this.authed.has(socket)) {
        sendWsText(
          socket,
          JSON.stringify(["OK", event.id, false, "auth-required: sign in first"]),
        );
        return;
      }
      if (this.refuseWith) {
        sendWsText(
          socket,
          JSON.stringify(["OK", event.id, false, this.refuseWith]),
        );
        return;
      }

      const valid = verifyEvent(event as VerifiedEvent);
      if (!valid) {
        sendWsText(
          socket,
          JSON.stringify(["OK", event.id, false, "invalid: signature failed"]),
        );
        return;
      }

      if (!this.events.some((e) => e.id === event.id)) {
        this.events.push(event);
      }
      sendWsText(socket, JSON.stringify(["OK", event.id, true, ""]));

      // Fan out to any matching active subscriptions
      for (const [subSocket, subs] of this.subscriptions.entries()) {
        for (const [subId, filters] of subs.entries()) {
          if (filters.some((f) => matchesFilter(event, f))) {
            sendWsText(subSocket, JSON.stringify(["EVENT", subId, event]));
          }
        }
      }
      return;
    }

    if (type === "REQ") {
      const subId = String(rest[0]);
      const filters = rest.slice(1) as RelayFilter[];
      this.receivedRequests.push({ subId, filters });

      const subs = this.subscriptions.get(socket);
      subs?.set(subId, filters);

      const matched = new Map<string, StoredRelayEvent>();
      for (const filter of filters) {
        const hits = this.events
          .filter((ev) => matchesFilter(ev, filter))
          .sort((a, b) => b.created_at - a.created_at);
        const limited =
          typeof filter.limit === "number" ? hits.slice(0, filter.limit) : hits;
        for (const ev of limited) {
          matched.set(ev.id, ev);
        }
      }

      const ordered = Array.from(matched.values()).sort(
        (a, b) => b.created_at - a.created_at,
      );
      const respond = () => {
        if (socket.destroyed || !socket.writable) return;
        for (const ev of ordered) {
          sendWsText(socket, JSON.stringify(["EVENT", subId, ev]));
        }
        sendWsText(socket, JSON.stringify(["EOSE", subId]));
      };
      if (this.reqDelayMs > 0) {
        setTimeout(respond, this.reqDelayMs);
      } else {
        respond();
      }
      return;
    }

    if (type === "CLOSE") {
      const subId = String(rest[0]);
      this.subscriptions.get(socket)?.delete(subId);
    }
  }

  /**
   * Stop answering on every open connection without closing it, as when a
   * laptop sleeps or a network changes. New connections work normally.
   */
  freezeOpenConnections(): void {
    for (const socket of this.sockets) {
      this.frozen.add(socket);
      this.subscriptions.get(socket)?.clear();
    }
  }

  async start(): Promise<string> {
    const httpModName = "node:http";
    const cryptoModName = "node:crypto";
    const http = (await import(/* @vite-ignore */ httpModName)) as NodeHttpModule;
    const crypto = (await import(
      /* @vite-ignore */ cryptoModName
    )) as NodeCryptoModule;

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/nostr+json" });
      res.end(
        JSON.stringify({
          name: "WordsWithZaps Dummy Test Relay",
          supported_nips: [1, 10, 33, 65],
        }),
      );
    });

    server.on("upgrade", (req, socket, head) => {
      const wsKey = req.headers["sec-websocket-key"];
      if (!wsKey || Array.isArray(wsKey)) {
        socket.destroy();
        return;
      }

      const accept = crypto
        .createHash("sha1")
        .update(wsKey + WS_GUID)
        .digest("base64");

      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "",
          "",
        ].join("\r\n"),
      );

      this.sockets.add(socket);
      this.subscriptions.set(socket, new Map());
      if (this.requireAuth) sendWsText(socket, JSON.stringify(["AUTH", "challenge"]));

      let buffer: Uint8Array =
        head && head.length > 0 ? new Uint8Array(head) : new Uint8Array(0);
      let fragmentedOpcode: number | null = null;
      let fragmentedChunks: Uint8Array[] = [];

      const processBuffer = () => {
        while (buffer.length >= 2) {
          const byte0 = buffer[0];
          const byte1 = buffer[1];
          const fin = (byte0 & 0x80) !== 0;
          const opcode = byte0 & 0x0f;
          const masked = (byte1 & 0x80) !== 0;
          let payloadLen = byte1 & 0x7f;
          let offset = 2;

          if (payloadLen === 126) {
            if (buffer.length < offset + 2) return;
            const view = new DataView(
              buffer.buffer,
              buffer.byteOffset + offset,
              2,
            );
            payloadLen = view.getUint16(0, false);
            offset += 2;
          } else if (payloadLen === 127) {
            if (buffer.length < offset + 8) return;
            const view = new DataView(
              buffer.buffer,
              buffer.byteOffset + offset,
              8,
            );
            payloadLen = Number(view.getBigUint64(0, false));
            offset += 8;
          }

          let maskKey: Uint8Array | null = null;
          if (masked) {
            if (buffer.length < offset + 4) return;
            maskKey = buffer.subarray(offset, offset + 4);
            offset += 4;
          }

          if (buffer.length < offset + payloadLen) return;

          const payload = new Uint8Array(
            buffer.subarray(offset, offset + payloadLen),
          );
          buffer = buffer.subarray(offset + payloadLen);

          if (maskKey) {
            for (let i = 0; i < payload.length; i++) {
              payload[i] ^= maskKey[i % 4];
            }
          }

          if (opcode === 0x8) {
            if (!socket.destroyed && socket.writable) {
              socket.write(encodeWsFrame(0x8, new Uint8Array(0)));
            }
            socket.end();
            return;
          }
          if (opcode === 0x9) {
            if (!socket.destroyed && socket.writable) {
              socket.write(encodeWsFrame(0xa, payload));
            }
            continue;
          }
          if (opcode === 0xa) {
            continue;
          }

          if (!fin) {
            if (opcode !== 0x0) {
              fragmentedOpcode = opcode;
              fragmentedChunks = [payload];
            } else {
              fragmentedChunks.push(payload);
            }
            continue;
          }

          let fullPayload: Uint8Array = payload;
          let effectiveOpcode = opcode;
          if (opcode === 0x0 && fragmentedOpcode !== null) {
            fragmentedChunks.push(payload);
            fullPayload = concatBytes(fragmentedChunks);
            effectiveOpcode = fragmentedOpcode;
            fragmentedOpcode = null;
            fragmentedChunks = [];
          }

          if (effectiveOpcode === 0x1) {
            this.handleMessage(socket, textDecoder.decode(fullPayload));
          }
        }
      };

      socket.on("data", (chunk: Uint8Array) => {
        buffer = concatBytes([buffer, new Uint8Array(chunk)]);
        processBuffer();
      });

      const cleanup = () => {
        this.sockets.delete(socket);
        this.subscriptions.delete(socket);
      };
      socket.on("close", cleanup);
      socket.on("error", cleanup);

      if (buffer.length > 0) {
        processBuffer();
      }
    });

    this.server = server;
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind dummy relay");
    }
    this.url = `ws://127.0.0.1:${addr.port}`;
    return this.url;
  }

  clear(): void {
    this.events = [];
    this.receivedRequests = [];
    this.receivedEvents = 0;
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();
    this.subscriptions.clear();
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}
