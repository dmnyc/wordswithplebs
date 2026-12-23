/**
 * Your opponent, from a game's own list of players. Undefined if you aren't
 * one of them. Never guess this from who posted or zapped: anyone can post in
 * a game's public thread.
 */
export function otherPlayer(
  players: readonly (string | undefined)[],
  myPubkey: string | null | undefined,
): string | undefined {
  if (!myPubkey || !players.includes(myPubkey)) return undefined;
  return players.find((pubkey) => pubkey && pubkey !== myPubkey);
}
