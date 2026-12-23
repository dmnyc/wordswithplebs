// The few Node built-ins tests use to read fixtures. The app has no Node
// types (it runs in the browser), and vitest runs tests under Node.
declare module "node:fs" {
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string): Uint8Array & { buffer: ArrayBuffer; byteOffset: number; length: number };
  export function readFileSync(path: string, encoding: "utf8"): string;
}
declare module "node:path" {
  export function join(...parts: string[]): string;
}
declare module "node:crypto" {
  export function createHash(algorithm: "sha256"): {
    update(data: Uint8Array): { digest(encoding: "hex"): string };
  };
}
declare const __dirname: string;
