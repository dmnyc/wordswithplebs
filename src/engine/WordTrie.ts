import { BOARD_SIZE } from "./constants";

const CHAR_CODE_A = 65;
const WORD_FLAG = 0x80;
const LETTER_MASK = 0x1f;
const ALPHABET_SIZE = 26;

/**
 * Compact flat typed-array Left-Child Right-Sibling (LCRS) trie with a 26-bit
 * child bitmask per node.
 *
 * Designed for the Practice move finder: ~13 bytes per node (~5.5 MB for the
 * full 172k-word dictionary), zero per-node JS object allocations, O(1)
 * bitmask rejection for child lookups, and fast iteration over existing
 * children during anchor/cross-check search.
 */
export class WordTrie {
  /** Bit 7 = isWord, bits 0..4 = letter index (0..25). Root is index 0. */
  readonly nodeMeta: Uint8Array;
  /** 26-bit mask of letters present as direct children of each node. */
  readonly childMask: Uint32Array;
  /** Index of first child node (0 = none). */
  readonly firstChild: Int32Array;
  /** Index of next sibling node (0 = none). */
  readonly nextSibling: Int32Array;
  /** Direct 26-entry lookup table for root's children (0 = none). */
  readonly rootChildren: Int32Array;
  readonly nodeCount: number;
  readonly wordCount: number;

  private constructor(
    nodeMeta: Uint8Array,
    childMask: Uint32Array,
    firstChild: Int32Array,
    nextSibling: Int32Array,
    rootChildren: Int32Array,
    nodeCount: number,
    wordCount: number,
  ) {
    this.nodeMeta = nodeMeta;
    this.childMask = childMask;
    this.firstChild = firstChild;
    this.nextSibling = nextSibling;
    this.rootChildren = rootChildren;
    this.nodeCount = nodeCount;
    this.wordCount = wordCount;
  }

  /**
   * Build a WordTrie from an iterable of words.
   * Only words of length 2..BOARD_SIZE containing A-Z are indexed.
   */
  static fromWords(words: Iterable<string>, maxLength: number = BOARD_SIZE): WordTrie {
    let capacity = 4096;
    let nodeMeta = new Uint8Array(capacity);
    let childMask = new Uint32Array(capacity);
    let firstChild = new Int32Array(capacity);
    let nextSibling = new Int32Array(capacity);
    const rootChildren = new Int32Array(ALPHABET_SIZE);

    let nodeCount = 1; // 0 is root
    let wordCount = 0;

    const ensureCapacity = (needed: number) => {
      if (needed <= capacity) return;
      while (capacity < needed) capacity *= 2;

      const nextMeta = new Uint8Array(capacity);
      nextMeta.set(nodeMeta);
      nodeMeta = nextMeta;

      const nextMask = new Uint32Array(capacity);
      nextMask.set(childMask);
      childMask = nextMask;

      const nextFirst = new Int32Array(capacity);
      nextFirst.set(firstChild);
      firstChild = nextFirst;

      const nextSib = new Int32Array(capacity);
      nextSib.set(nextSibling);
      nextSibling = nextSib;
    };

    for (const raw of words) {
      const trimmed = raw.trim();
      const len = trimmed.length;
      if (len < 2 || len > maxLength) continue;

      const upper = trimmed.toUpperCase();
      // Validate strictly A-Z before allocating nodes
      let valid = true;
      for (let i = 0; i < len; i++) {
        const code = upper.charCodeAt(i) - CHAR_CODE_A;
        if (code < 0 || code >= ALPHABET_SIZE) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;

      let curr = 0;
      for (let i = 0; i < len; i++) {
        const letterIdx = upper.charCodeAt(i) - CHAR_CODE_A;
        const bit = 1 << letterIdx;
        let child = 0;

        if (curr === 0) {
          child = rootChildren[letterIdx];
        } else if ((childMask[curr] & bit) !== 0) {
          let c = firstChild[curr];
          while (c !== 0) {
            if ((nodeMeta[c] & LETTER_MASK) === letterIdx) {
              child = c;
              break;
            }
            c = nextSibling[c];
          }
        }

        if (child === 0) {
          ensureCapacity(nodeCount + 1);
          child = nodeCount++;
          nodeMeta[child] = letterIdx;
          nextSibling[child] = firstChild[curr];
          firstChild[curr] = child;
          childMask[curr] |= bit;
          if (curr === 0) {
            rootChildren[letterIdx] = child;
          }
        }
        curr = child;
      }

      if ((nodeMeta[curr] & WORD_FLAG) === 0) {
        nodeMeta[curr] |= WORD_FLAG;
        wordCount++;
      }
    }

    // Trim buffers to exact size so we don't keep unused growth slack.
    return new WordTrie(
      nodeMeta.slice(0, nodeCount),
      childMask.slice(0, nodeCount),
      firstChild.slice(0, nodeCount),
      nextSibling.slice(0, nodeCount),
      rootChildren,
      nodeCount,
      wordCount,
    );
  }

  /** Build a WordTrie from newline-separated dictionary text. */
  static fromText(text: string, maxLength: number = BOARD_SIZE): WordTrie {
    return WordTrie.fromWords(text.split(/\r?\n/), maxLength);
  }

  /** Return child node index for `letterIdx` (0..25), or 0 if absent. */
  getChild(node: number, letterIdx: number): number {
    if (node === 0) {
      return this.rootChildren[letterIdx];
    }
    const bit = 1 << letterIdx;
    if ((this.childMask[node] & bit) === 0) return 0;
    let c = this.firstChild[node];
    while (c !== 0) {
      if ((this.nodeMeta[c] & LETTER_MASK) === letterIdx) {
        return c;
      }
      c = this.nextSibling[c];
    }
    return 0;
  }

  /** Return true if `node` terminates a valid dictionary word. */
  isWord(node: number): boolean {
    return (this.nodeMeta[node] & WORD_FLAG) !== 0;
  }

  /** Return the letter index (0..25) stored on `node`. */
  getLetter(node: number): number {
    return this.nodeMeta[node] & LETTER_MASK;
  }

  /** Check whether `word` exists in the trie. */
  hasWord(word: string): boolean {
    const upper = word.trim().toUpperCase();
    if (upper.length < 2) return false;
    let node = 0;
    for (let i = 0; i < upper.length; i++) {
      const idx = upper.charCodeAt(i) - CHAR_CODE_A;
      if (idx < 0 || idx >= ALPHABET_SIZE) return false;
      node = this.getChild(node, idx);
      if (node === 0) return false;
    }
    return this.isWord(node);
  }
}
