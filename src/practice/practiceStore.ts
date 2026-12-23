import type { GameState } from "../types/game";
import type { PracticeDifficulty, PrizeLedger } from "../prizes/ledger";
import { GameEngine } from "../engine/GameEngine";
import { computeProgress } from "../prizes/rules";

export const PRACTICE_DIFFICULTIES: PracticeDifficulty[] = ["easy", "medium", "hard"];

const COMPUTER_ID_PREFIX = "practice:computer:";
const STORAGE_KEY_PREFIX = "wwz_practice_game_";

export interface PracticeSessionData {
  v: 1;
  difficulty: PracticeDifficulty;
  state: GameState;
  humanRack: string[];
  computerRack: string[];
  /** True while the player is inside the Practice game view, so a refresh resumes it. */
  inGame: boolean;
}

export interface PracticeDifficultyStatus {
  difficulty: PracticeDifficulty;
  label: string;
  unlocked: boolean;
  beaten: boolean;
  unlockHint?: string;
}

const sessionListeners = new Set<() => void>();

function emitSessionChange(): void {
  sessionListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      /* ignore */
    }
  });
}

export function subscribePracticeSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function getComputerPlayerId(difficulty: PracticeDifficulty): string {
  return `${COMPUTER_ID_PREFIX}${difficulty}`;
}

export function isComputerPlayerId(id: string): boolean {
  return id.startsWith(COMPUTER_ID_PREFIX);
}

export function formatDifficulty(difficulty: PracticeDifficulty): string {
  switch (difficulty) {
    case "easy":
      return "Easy";
    case "medium":
      return "Medium";
    case "hard":
      return "Hard";
  }
}

/** The computer players, one per difficulty. */
const COMPUTER_NAMES: Record<PracticeDifficulty, string> = {
  easy: "Rita Boock",
  medium: "Paige Turner",
  hard: "Theo Sarris",
};

export function getComputerName(difficulty: PracticeDifficulty): string {
  return COMPUTER_NAMES[difficulty];
}

const COMPUTER_PICTURES: Record<PracticeDifficulty, string> = {
  easy: "/assets/computer/rita-boock.svg",
  medium: "/assets/computer/paige-turner.svg",
  hard: "/assets/computer/theo-sarris.svg",
};

export function getComputerPicture(difficulty: PracticeDifficulty): string {
  return COMPUTER_PICTURES[difficulty];
}

/** Name plus difficulty, e.g. "Rita Boock (Easy)", for places outside the game. */
export function getComputerLabel(difficulty: PracticeDifficulty): string {
  return `${getComputerName(difficulty)} (${formatDifficulty(difficulty)})`;
}

export function getNextDifficulty(difficulty: PracticeDifficulty): PracticeDifficulty | null {
  if (difficulty === "easy") return "medium";
  if (difficulty === "medium") return "hard";
  return null;
}

/**
 * Determine which Practice difficulties are unlocked and beaten from the prize ledger.
 * Easy is always unlocked; Medium unlocks after beating Easy; Hard unlocks after beating Medium.
 */
export function getDifficultyStatuses(ledger: PrizeLedger): PracticeDifficultyStatus[] {
  const getGoodLevel = computeProgress(ledger)["get-good"].level;
  const easyBeaten = Boolean(ledger.earned["shuffler"]) || getGoodLevel >= 1;
  const mediumBeaten = Boolean(ledger.earned["word-nerd"]) || getGoodLevel >= 2;
  const hardBeaten = Boolean(ledger.earned["genius"]) || getGoodLevel >= 3;

  return [
    {
      difficulty: "easy",
      label: "Easy",
      unlocked: true,
      beaten: easyBeaten,
    },
    {
      difficulty: "medium",
      label: "Medium",
      unlocked: easyBeaten,
      beaten: mediumBeaten,
      unlockHint: easyBeaten ? undefined : `Beat ${getComputerName("easy")} to unlock`,
    },
    {
      difficulty: "hard",
      label: "Hard",
      unlocked: mediumBeaten,
      beaten: hardBeaten,
      unlockHint: mediumBeaten ? undefined : `Beat ${getComputerName("medium")} to unlock`,
    },
  ];
}

export function isDifficultyUnlocked(
  difficulty: PracticeDifficulty,
  ledger: PrizeLedger,
): boolean {
  const status = getDifficultyStatuses(ledger).find((s) => s.difficulty === difficulty);
  return Boolean(status?.unlocked);
}

/** Pick the highest unlocked difficulty the player hasn't beaten yet (Easy for new players). */
export function getDefaultPracticeDifficulty(ledger: PrizeLedger): PracticeDifficulty {
  const statuses = getDifficultyStatuses(ledger);
  const nextUnbeaten = statuses.find((s) => s.unlocked && !s.beaten);
  if (nextUnbeaten) return nextUnbeaten.difficulty;
  return "hard";
}

function storageKey(pubkey: string): string {
  return `${STORAGE_KEY_PREFIX}${pubkey.toLowerCase()}`;
}

function isValidDifficulty(value: unknown): value is PracticeDifficulty {
  return value === "easy" || value === "medium" || value === "hard";
}

export function loadPracticeSession(pubkey: string): PracticeSessionData | null {
  if (!pubkey) return null;
  try {
    const raw = localStorage.getItem(storageKey(pubkey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PracticeSessionData>;
    if (
      parsed?.v !== 1 ||
      !isValidDifficulty(parsed.difficulty) ||
      !parsed.state?.meta?.gameId ||
      !Array.isArray(parsed.humanRack) ||
      !Array.isArray(parsed.computerRack)
    ) {
      return null;
    }
    return {
      v: 1,
      difficulty: parsed.difficulty,
      state: parsed.state,
      humanRack: parsed.humanRack,
      computerRack: parsed.computerRack,
      inGame: Boolean(parsed.inGame),
    };
  } catch {
    return null;
  }
}

export function savePracticeSession(pubkey: string, session: PracticeSessionData): void {
  if (!pubkey) return;
  try {
    localStorage.setItem(storageKey(pubkey), JSON.stringify(session));
  } catch (err) {
    console.warn("[Practice] Could not save practice session locally:", err);
  }
  emitSessionChange();
}

export function markPracticeInGame(pubkey: string, inGame: boolean): void {
  if (!pubkey) return;
  const existing = loadPracticeSession(pubkey);
  if (!existing || existing.inGame === inGame) return;
  savePracticeSession(pubkey, { ...existing, inGame });
}

export function clearPracticeSession(pubkey: string): void {
  if (!pubkey) return;
  try {
    localStorage.removeItem(storageKey(pubkey));
  } catch {
    /* ignore */
  }
  emitSessionChange();
}

/**
 * Start a brand-new Practice game against the computer at `difficulty`,
 * drawing both players' initial racks locally and saving to localStorage.
 */
export function createPracticeSession(
  pubkey: string,
  difficulty: PracticeDifficulty,
): PracticeSessionData {
  const computerId = getComputerPlayerId(difficulty);
  const initial = GameEngine.initializeGame(pubkey, computerId);
  const [humanRack, bagAfterHuman] = GameEngine.drawInitialRack(initial.tileBag);
  const [computerRack, remainingBag] = GameEngine.drawInitialRack(bagAfterHuman);

  const session: PracticeSessionData = {
    v: 1,
    difficulty,
    state: {
      ...initial,
      tileBag: remainingBag,
    },
    humanRack,
    computerRack,
    inGame: true,
  };

  savePracticeSession(pubkey, session);
  return session;
}
