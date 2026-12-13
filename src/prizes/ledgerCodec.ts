/**
 * The ledger's wire format, before NIP-44 encryption: gzipped JSON in base64
 * behind a "gz:" prefix, or plain JSON where the browser can't compress.
 * NIP-44 encrypts at most 65,535 bytes, so the encoded ledger must stay
 * under that.
 */

import type { PrizeLedger } from "./ledger";

export const MAX_ENCODED_LEDGER = 65_535;
const GZIP_PREFIX = "gz:";

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipe(bytes: Uint8Array<ArrayBuffer>, stream: GenericTransformStream): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function encodeLedger(ledger: PrizeLedger): Promise<string> {
  const json = JSON.stringify(ledger);
  if (typeof CompressionStream === "undefined") return json;
  const gz = await pipe(new TextEncoder().encode(json), new CompressionStream("gzip"));
  return GZIP_PREFIX + toBase64(gz);
}

/**
 * Reads either format. Returns null for anything unreadable (or a newer
 * version), so callers never overwrite a copy they couldn't understand.
 */
export async function decodeLedger(text: string): Promise<PrizeLedger | null> {
  try {
    let json = text;
    if (text.startsWith(GZIP_PREFIX)) {
      const raw = await pipe(fromBase64(text.slice(GZIP_PREFIX.length)), new DecompressionStream("gzip"));
      json = new TextDecoder().decode(raw);
    }
    const parsed = JSON.parse(json) as PrizeLedger;
    if (parsed?.v !== 1 || typeof parsed.games !== "object" || !parsed.games) return null;
    return {
      v: 1,
      games: parsed.games ?? {},
      earned: parsed.earned ?? {},
      sent: parsed.sent ?? [],
      unseen: parsed.unseen ?? [],
    };
  } catch {
    return null;
  }
}
