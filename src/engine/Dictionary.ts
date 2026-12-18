/**
 * Word list backed by a Set. The game only ever asks "is this a word?", which
 * a Set answers as fast as a trie while using a fraction of the memory (a trie
 * over ~170k words allocates a Map per letter: tens of MB, built on the main
 * thread at startup).
 */
export class Dictionary {
  private words = new Set<string>();
  private loaded: boolean = false;

  /**
   * Load dictionary from an array of words
   */
  loadWords(words: string[]): void {
    for (const word of words) {
      this.addWord(word);
    }
    this.loaded = true;
  }

  /**
   * Load dictionary from a newline-separated string
   */
  loadFromText(text: string): void {
    this.loadWords(text.split('\n'));
  }

  /**
   * Load dictionary from a URL (for browser)
   */
  async loadFromUrl(url: string): Promise<void> {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to load dictionary from ${url}`);
    }
    const text = await response.text();
    this.loadFromText(text);
  }

  /**
   * Add a single word
   */
  addWord(word: string): void {
    const normalized = word.toUpperCase().trim();
    if (normalized.length === 0) return;
    this.words.add(normalized);
  }

  /**
   * Check if a word exists in the dictionary
   */
  isValidWord(word: string): boolean {
    if (!this.loaded) {
      throw new Error('Dictionary not loaded');
    }

    const normalized = word.toUpperCase().trim();
    if (normalized.length < 2) {
      return false; // Minimum word length is 2
    }
    return this.words.has(normalized);
  }

  /**
   * Check if any word starts with a prefix (scans the list; not used in play)
   */
  hasPrefix(prefix: string): boolean {
    const normalized = prefix.toUpperCase().trim();
    for (const word of this.words) {
      if (word.startsWith(normalized)) return true;
    }
    return false;
  }

  /**
   * Get words with a given prefix, in alphabetical order (scans the list; not used in play)
   */
  getWordsWithPrefix(prefix: string, limit: number = 100): string[] {
    const normalized = prefix.toUpperCase().trim();
    const matches: string[] = [];
    for (const word of this.words) {
      if (word.startsWith(normalized)) matches.push(word);
    }
    return matches.sort().slice(0, limit);
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  getWordCount(): number {
    return this.words.size;
  }

  /**
   * Read-only view of all loaded words (used lazily by the Practice move finder).
   */
  getWords(): ReadonlySet<string> {
    return this.words;
  }
}

// Singleton instance for the app
let dictionaryInstance: Dictionary | null = null;

export function getDictionary(): Dictionary {
  if (!dictionaryInstance) {
    dictionaryInstance = new Dictionary();
  }
  return dictionaryInstance;
}

export function resetDictionary(): void {
  dictionaryInstance = null;
}
