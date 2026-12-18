import type { BoardTile } from "../types/game";
import type { PracticeDifficulty } from "../prizes/ledger";
import { getDictionary } from "./Dictionary";
import { chooseComputerDecision, type ComputerDecision } from "./MoveFinder";
import { WordTrie } from "./WordTrie";
import type {
  PracticeWorkerRequest,
  PracticeWorkerResponse,
} from "./practiceWorker";

interface PendingRequest {
  resolve: (decision: ComputerDecision) => void;
  reject: (err: Error) => void;
}

let worker: Worker | null = null;
let workerReadyPromise: Promise<void> | null = null;
let workerWordCount = 0;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();

// Fallback trie for environments without Web Workers (e.g. Vitest).
let fallbackTrie: WordTrie | null = null;
let fallbackWordCount = 0;

function getFallbackTrie(): WordTrie {
  const dict = getDictionary();
  const count = dict.getWordCount();
  if (!fallbackTrie || fallbackWordCount !== count) {
    fallbackTrie = WordTrie.fromWords(dict.getWords());
    fallbackWordCount = count;
  }
  return fallbackTrie;
}

function resetWorker(): void {
  if (worker) {
    worker.terminate();
    worker = null;
  }
  workerReadyPromise = null;
  workerWordCount = 0;
  for (const [, req] of pending) {
    req.reject(new Error("Practice worker reset"));
  }
  pending.clear();
}

function ensureWorkerReady(): Promise<void> {
  const dict = getDictionary();
  if (!dict.isLoaded()) {
    return Promise.reject(new Error("Dictionary not loaded"));
  }

  const wordCount = dict.getWordCount();
  if (worker && workerReadyPromise && workerWordCount === wordCount) {
    return workerReadyPromise;
  }

  resetWorker();

  worker = new Worker(new URL("./practiceWorker.ts", import.meta.url), {
    type: "module",
  });
  workerWordCount = wordCount;

  const currentWorker = worker;
  workerReadyPromise = new Promise<void>((resolve, reject) => {
    let initialized = false;

    currentWorker.onmessage = (event: MessageEvent<PracticeWorkerResponse>) => {
      const msg = event.data;
      if (msg.type === "ready") {
        initialized = true;
        resolve();
        return;
      }
      if (msg.type === "decision") {
        const req = pending.get(msg.requestId);
        if (req) {
          pending.delete(msg.requestId);
          req.resolve(msg.decision);
        }
        return;
      }
      if (msg.type === "error") {
        const err = new Error(msg.message);
        if (msg.requestId !== undefined) {
          const req = pending.get(msg.requestId);
          if (req) {
            pending.delete(msg.requestId);
            req.reject(err);
          }
        } else if (!initialized) {
          reject(err);
        }
      }
    };

    currentWorker.onerror = (err) => {
      const error = new Error(err.message || "Practice worker crashed");
      if (!initialized) {
        reject(error);
      }
      resetWorker();
    };

    const wordsText = Array.from(dict.getWords()).join("\n");
    const initMsg: PracticeWorkerRequest = { type: "init", wordsText };
    currentWorker.postMessage(initMsg);
  });

  return workerReadyPromise;
}

/**
 * Lazily initialize the Practice worker in the background so the computer's
 * first move is ready immediately when the player finishes their turn.
 */
export function warmUpPracticeEngine(): void {
  if (typeof Worker === "undefined") return;
  const dict = getDictionary();
  if (!dict.isLoaded()) return;
  ensureWorkerReady().catch(() => {
    // Fallback will be used if the worker cannot start.
  });
}

/**
 * Compute the computer's next turn off the main thread (via Web Worker when
 * available, with a direct fallback for non-Worker environments).
 */
export async function computeComputerDecision(
  board: Record<string, string | BoardTile>,
  rack: string[],
  tileBagLength: number,
  difficulty: PracticeDifficulty,
): Promise<ComputerDecision> {
  if (typeof Worker === "undefined") {
    const trie = getFallbackTrie();
    return chooseComputerDecision(board, rack, tileBagLength, difficulty, trie);
  }

  try {
    await ensureWorkerReady();
    if (!worker) {
      throw new Error("Worker unavailable");
    }
    const requestId = nextRequestId++;
    const activeWorker = worker;
    return await new Promise<ComputerDecision>((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
      const req: PracticeWorkerRequest = {
        type: "decide",
        requestId,
        board,
        rack,
        tileBagLength,
        difficulty,
      };
      activeWorker.postMessage(req);
    });
  } catch {
    // If Worker instantiation fails in restricted browsers, run locally.
    const trie = getFallbackTrie();
    return chooseComputerDecision(board, rack, tileBagLength, difficulty, trie);
  }
}

export function disposePracticeEngine(): void {
  resetWorker();
  fallbackTrie = null;
  fallbackWordCount = 0;
}
