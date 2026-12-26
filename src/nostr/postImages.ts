/**
 * Uploading the pictures in a reply, at Post or one at a time before it: to your own Blossom servers
 * (the kind 10063 list, BUD-03) in order, then blossom.band.
 */
import { extensionFor } from "../composer/imagePrep";
import {
  cleanAlt,
  getStagedImages,
  updateStagedImage,
  type StagedImage,
} from "../composer/stagedImages";
import { canvasReadbackWorks } from "../utils/canvasReadback";
import { mediaKind } from "../utils/noteContent";
import { DEFAULT_BLOSSOM_SERVER, uploadToBlossom } from "./blossom";
import { fetchOwnEvents, getCurrentUser } from "./client";
import { imageBlurhash, type MediaAttachment } from "./moveCardPost";

const BLOSSOM_SERVER_LIST_KIND = 10063;
const MAX_SERVERS = 3;

/** The https servers in a kind 10063 list, in order, once each. */
export function serversFromList(tags: string[][]): string[] {
  const out: string[] = [];
  for (const [name, value] of tags) {
    if (name !== "server" || !value) continue;
    try {
      const url = new URL(value);
      const server = `${url.origin}${url.pathname}`.replace(/\/+$/, "");
      if (url.protocol === "https:" && !out.includes(server)) out.push(server);
    } catch {
      // not a URL
    }
  }
  return out.slice(0, MAX_SERVERS);
}

const lists = new Map<string, Promise<string[]>>();

/** Your Blossom servers. A list that wasn't found is looked for again next time. */
export function ownBlossomServers(): Promise<string[]> {
  const pubkey = getCurrentUser()?.pubkey;
  if (!pubkey) return Promise.resolve([]);
  let list = lists.get(pubkey);
  if (!list) {
    list = fetchOwnEvents(
      pubkey,
      { kinds: [BLOSSOM_SERVER_LIST_KIND as number], limit: 1 },
      { timeoutMs: 6000, graceAfterFirstAnswerMs: 1500 },
    )
      .then((events) => {
        const newest = [...events].sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))[0];
        return newest ? serversFromList(newest.tags) : [];
      })
      .catch(() => [] as string[])
      .then((servers) => {
        if (servers.length === 0) lists.delete(pubkey);
        return servers;
      });
    lists.set(pubkey, list);
  }
  return list;
}

/** Apps tell a picture from a page by the link's ending; add it if it's missing. */
export function withImageExtension(url: string, mime: string): string {
  if (mediaKind(url) === "image") return url;
  const u = new URL(url);
  u.pathname = `${u.pathname.replace(/\/+$/, "")}.${extensionFor(mime)}`;
  return u.toString();
}

async function uploadServers(): Promise<string[]> {
  const own = await ownBlossomServers();
  return [...own.filter((s) => s !== DEFAULT_BLOSSOM_SERVER), DEFAULT_BLOSSOM_SERVER];
}

type Uploaded = NonNullable<StagedImage["uploaded"]>;
const inFlight = new Map<string, Promise<Uploaded>>();

/** Upload one picture, once: Post waits for an upload already under way. */
function uploadOne(
  draftKey: string,
  image: StagedImage,
  getServers: () => Promise<string[]>,
): Promise<Uploaded> {
  const done = getStagedImages(draftKey).find((i) => i.id === image.id)?.uploaded;
  if (done) return Promise.resolve(done);
  const running = inFlight.get(image.id);
  if (running) return running;
  const run = async () => {
    updateStagedImage(draftKey, image.id, { uploading: true });
    try {
      const mime = image.blob.type;
      const servers = await getServers();
      const [blob, blurhash] = await Promise.all([
        uploadToBlossom(image.blob, { servers, description: "Words With Zaps image" }),
        canvasReadbackWorks() ? imageBlurhash(image.blob) : undefined,
      ]);
      const uploaded: Uploaded = {
        url: withImageExtension(blob.url, mime),
        sha256: blob.sha256,
        size: blob.size || image.blob.size,
        mime,
        dim: `${image.width}x${image.height}`,
        blurhash,
      };
      updateStagedImage(draftKey, image.id, { uploaded, uploading: false });
      return uploaded;
    } catch (err) {
      updateStagedImage(draftKey, image.id, { uploading: false });
      throw err;
    } finally {
      inFlight.delete(image.id);
    }
  };
  const upload = run();
  inFlight.set(image.id, upload);
  return upload;
}

/** Upload one picture before posting, so its link can be copied. Throws if it can't be. */
export async function uploadStagedImage(draftKey: string, id: string): Promise<void> {
  const image = getStagedImages(draftKey).find((i) => i.id === id);
  if (image) await uploadOne(draftKey, image, uploadServers);
}

/**
 * Upload a draft's pictures and describe them for the note, in order. Throws
 * if one can't be uploaded, so a post never goes out missing a picture; the
 * ones already up are remembered for the next try.
 */
export async function uploadStagedImages(draftKey: string): Promise<MediaAttachment[]> {
  const images = getStagedImages(draftKey);
  let servers: Promise<string[]> | undefined;
  const getServers = () => (servers ??= uploadServers());
  const out: MediaAttachment[] = [];
  for (const image of images) {
    const uploaded = await uploadOne(draftKey, image, getServers);
    out.push({ ...uploaded, alt: cleanAlt(image.alt) });
  }
  return out;
}
