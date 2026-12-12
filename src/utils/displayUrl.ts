/** Longest link label shown before it's cut with an ellipsis. */
const MAX_LINK_LABEL = 34;

/**
 * How a Nostr client tends to show a long link: no scheme, no "www.", and cut
 * short with an ellipsis. Display only; the note still carries the full URL.
 */
export function displayUrl(url: string, max = MAX_LINK_LABEL): string {
  let label: string;
  try {
    const u = new URL(url);
    const rest = u.pathname === "/" && !u.search && !u.hash ? "" : u.pathname + u.search + u.hash;
    label = u.host.replace(/^www\./, "") + rest;
  } catch {
    label = url;
  }
  return label.length > max ? `${label.slice(0, max)}…` : label;
}
