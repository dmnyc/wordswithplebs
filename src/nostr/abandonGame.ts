import { GameEngine } from "../engine/GameEngine";
import { canDeclareAbandoned } from "../utils/gameDecay";
import { NostrSync } from "./NostrSync";
import { optimisticGameStatusUpdated } from "./games";

/** Resign a game without opening it. The opponent wins. */
export async function forfeitGame(
  gameId: string,
  opponentPubkey: string,
  myPubkey: string,
): Promise<void> {
  const sync = new NostrSync(gameId, opponentPubkey);
  const latest = await sync.fetchLatestGameState({ wide: true });
  if (!latest) throw new Error("Couldn't load this game from relays");
  const { state, event } = latest;
  if (state.meta.status === "active") {
    await sync.publishGameState(GameEngine.abandonGame(state, myPubkey), event.id);
  }
  optimisticGameStatusUpdated(
    myPubkey,
    gameId,
    state.meta.status === "active" ? "abandoned" : state.meta.status,
  );
}

/**
 * Declare a game abandoned without opening it: load its latest state from
 * relays, check it still qualifies, and publish the abandoned state.
 */
export async function declareGameAbandoned(
  gameId: string,
  opponentPubkey: string,
  myPubkey: string,
): Promise<void> {
  const sync = new NostrSync(gameId, opponentPubkey);
  const latest = await sync.fetchLatestGameState();
  if (!latest) {
    throw new Error("Couldn't load this game from relays");
  }

  const { state, event } = latest;
  if (state.meta.status !== "active") {
    // Already ended elsewhere; just bring the cached list up to date.
    optimisticGameStatusUpdated(myPubkey, gameId, state.meta.status);
    return;
  }
  if (state.turn.activePlayer === myPubkey) {
    throw new Error("It's your turn in this game");
  }
  if (!canDeclareAbandoned(Math.floor(state.turn.timestamp / 1000))) {
    throw new Error("Your opponent moved recently");
  }

  const newState = GameEngine.declareAbandoned(state, myPubkey);
  await sync.publishGameState(newState, event.id);
  optimisticGameStatusUpdated(myPubkey, gameId, "abandoned");
}
