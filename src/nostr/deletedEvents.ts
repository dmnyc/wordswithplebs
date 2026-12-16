/**
 * A replaceable or addressable event that marks its slot as deleted: empty
 * content, or a `deleted` tag that isn't "false". Some clients clear a game this
 * way, by publishing over its `d` tag instead of (or as well as) a kind 5 deletion.
 * There is nothing to decrypt in one, so it must never reach the signer: a remote
 * signer is asked to decrypt an empty string, fails, and the game list asks again on
 * every refresh. Same rule as the NWC backup tombstones (`isTombstoneNwcEvent`).
 */
export function isDeletionMarker(event: {
  content?: string;
  tags?: string[][];
}): boolean {
  if (!event.content || event.content.trim() === "") return true;
  return (event.tags ?? []).some(
    (t) => t[0] === "deleted" && (t.length < 2 || t[1] !== "false"),
  );
}
