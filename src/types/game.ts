export type GameStatus = "active" | "completed" | "abandoned" | "deleted";

export interface GameMeta {
  gameId: string;
  playerOne: string; // hex pubkey
  playerTwo: string; // hex pubkey
  status: GameStatus;
  winner?: string; // hex pubkey of winner
  deletedBy?: string; // hex pubkey of deleter (if deleted)
}

export interface TurnInfo {
  index: number;
  activePlayer: string; // hex pubkey of who moves NEXT
  timestamp: number;
  lastMoveHash: string; // hash of the previous event ID
}

export interface MoveWordScore {
  word: string;
  score: number;
  isBonus?: boolean;
}

export interface MoveHistory {
  player: string; // hex pubkey
  word: string;
  score: number;
  coords: string[]; // Array of "x,y"
  bonusWords?: string[]; // Bonus words played (bitcoin/nostr easter egg)
  bonusWordCoords?: string[]; // All tile coords forming bonus words ("x,y")
  /** True when all 7 rack tiles were played (Zapathon +42 bonus). */
  bingo?: boolean;
  /** Total Zap-square bonus points awarded on this turn (+21 per word touching a newly placed ZAP square). */
  zapBonus?: number;
  /** Individual words formed on this turn and their points. */
  wordScores?: MoveWordScore[];
  /** Unix timestamp (ms) when this turn was played. */
  timestamp?: number;
}

export interface Scoring {
  p1Score: number;
  p2Score: number;
  history: MoveHistory[];
}

export interface BoardTile {
  letter: string;
  isBlank?: boolean;
}

export interface GameState {
  meta: GameMeta;
  turn: TurnInfo;
  board: Record<string, string | BoardTile>; // "x,y" => Letter or BoardTile (for blanks)
  scoring: Scoring;
  tileBag: string[];
}

export interface PlayerRack {
  rack: string[];
}

export interface TilePlacement {
  letter: string;
  x: number;
  y: number;
  isBlank?: boolean; // blank tiles can be any letter
}

export interface Move {
  placements: TilePlacement[];
  word: string;
  score: number;
}

export interface ValidationResult {
  valid: boolean;
  error?: string;
  words?: string[]; // all words formed by this move
  score?: number;
  bonusWords?: string[]; // bonus words in this move (bitcoin/nostr easter egg)
  zapBonus?: number; // points from zap squares this move covered
}

/** How to open a game from elsewhere in the app. */
export interface OpenGameOptions {
  /** Open the game thread too, scrolled to this post. */
  threadPostId?: string;
}

/**
 * Opens a game from a notification. It takes no opponent: whoever posted or
 * zapped may not be a player, so the app looks the opponent up itself.
 */
export type OpenGameHandler = (
  gameId: string,
  options?: OpenGameOptions,
) => void;
