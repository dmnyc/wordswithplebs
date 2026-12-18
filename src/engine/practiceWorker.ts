import type { BoardTile } from "../types/game";
import type { PracticeDifficulty } from "../prizes/ledger";
import { chooseComputerDecision, type ComputerDecision } from "./MoveFinder";
import { WordTrie } from "./WordTrie";

export type PracticeWorkerRequest =
  | {
      type: "init";
      wordsText: string;
    }
  | {
      type: "decide";
      requestId: number;
      board: Record<string, string | BoardTile>;
      rack: string[];
      tileBagLength: number;
      difficulty: PracticeDifficulty;
    };

export type PracticeWorkerResponse =
  | {
      type: "ready";
      wordCount: number;
      nodeCount: number;
    }
  | {
      type: "decision";
      requestId: number;
      decision: ComputerDecision;
      elapsedMs: number;
    }
  | {
      type: "error";
      requestId?: number;
      message: string;
    };

let trie: WordTrie | null = null;

self.onmessage = (event: MessageEvent<PracticeWorkerRequest>) => {
  const msg = event.data;

  if (msg.type === "init") {
    try {
      trie = WordTrie.fromText(msg.wordsText);
      const response: PracticeWorkerResponse = {
        type: "ready",
        wordCount: trie.wordCount,
        nodeCount: trie.nodeCount,
      };
      self.postMessage(response);
    } catch (err) {
      const response: PracticeWorkerResponse = {
        type: "error",
        message: err instanceof Error ? err.message : "Failed to initialize dictionary trie",
      };
      self.postMessage(response);
    }
    return;
  }

  if (msg.type === "decide") {
    if (!trie) {
      const response: PracticeWorkerResponse = {
        type: "error",
        requestId: msg.requestId,
        message: "Practice dictionary trie not initialized",
      };
      self.postMessage(response);
      return;
    }

    try {
      const start = performance.now();
      const decision = chooseComputerDecision(
        msg.board,
        msg.rack,
        msg.tileBagLength,
        msg.difficulty,
        trie,
      );
      const elapsedMs = performance.now() - start;
      const response: PracticeWorkerResponse = {
        type: "decision",
        requestId: msg.requestId,
        decision,
        elapsedMs,
      };
      self.postMessage(response);
    } catch (err) {
      const response: PracticeWorkerResponse = {
        type: "error",
        requestId: msg.requestId,
        message: err instanceof Error ? err.message : "Move finder failed",
      };
      self.postMessage(response);
    }
  }
};
