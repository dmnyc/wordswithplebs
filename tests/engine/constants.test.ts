import { describe, it, expect } from 'vitest';
import {
  BOARD_SIZE,
  RACK_SIZE,
  BINGO_BONUS,
  ZAP_BONUS_POINTS,
  LETTER_VALUES,
  TILE_DISTRIBUTION,
  getMultiplier,
  createTileBag,
  shuffleArray,
  CENTER_POSITION,
} from '../../src/engine/constants';

describe('constants', () => {
  describe('basic values', () => {
    it('should have correct board size', () => {
      expect(BOARD_SIZE).toBe(15);
    });

    it('should have correct rack size', () => {
      expect(RACK_SIZE).toBe(7);
    });

    it('should have correct center position', () => {
      expect(CENTER_POSITION.x).toBe(7);
      expect(CENTER_POSITION.y).toBe(7);
    });

    it('should have Words With Zaps bonus constants', () => {
      expect(BINGO_BONUS).toBe(42);
      expect(ZAP_BONUS_POINTS).toBe(21);
    });
  });

  describe('LETTER_VALUES', () => {
    it('should have correct Words With Zaps values for letters', () => {
      expect(LETTER_VALUES['A']).toBe(1);
      expect(LETTER_VALUES['E']).toBe(1);
      expect(LETTER_VALUES['C']).toBe(4);
      expect(LETTER_VALUES['Q']).toBe(10);
      expect(LETTER_VALUES['X']).toBe(9);
      expect(LETTER_VALUES['Z']).toBe(11);
    });

    it('should have BLANK worth 0', () => {
      expect(LETTER_VALUES['BLANK']).toBe(0);
    });

    it('should have all 26 letters plus BLANK', () => {
      expect(Object.keys(LETTER_VALUES)).toHaveLength(27);
    });
  });

  describe('TILE_DISTRIBUTION', () => {
    it('should total 99 tiles', () => {
      const total = Object.values(TILE_DISTRIBUTION).reduce((a, b) => a + b, 0);
      expect(total).toBe(99);
    });

    it('should have correct counts for common letters', () => {
      expect(TILE_DISTRIBUTION['E']).toBe(11);
      expect(TILE_DISTRIBUTION['A']).toBe(9);
      expect(TILE_DISTRIBUTION['Q']).toBe(1);
      expect(TILE_DISTRIBUTION['Z']).toBe(1);
    });

    it('should have 4 blank tiles', () => {
      expect(TILE_DISTRIBUTION['BLANK']).toBe(4);
    });
  });

  describe('getMultiplier', () => {
    it('should return ZAP for corner positions and center', () => {
      expect(getMultiplier(0, 0)).toBe('ZAP');
      expect(getMultiplier(0, 14)).toBe('ZAP');
      expect(getMultiplier(14, 0)).toBe('ZAP');
      expect(getMultiplier(14, 14)).toBe('ZAP');
      expect(getMultiplier(7, 7)).toBe('ZAP');
    });

    it('should return DW for double word positions', () => {
      expect(getMultiplier(7, 1)).toBe('DW');
      expect(getMultiplier(2, 2)).toBe('DW');
      expect(getMultiplier(12, 2)).toBe('DW');
      expect(getMultiplier(1, 7)).toBe('DW');
      expect(getMultiplier(13, 7)).toBe('DW');
      expect(getMultiplier(12, 12)).toBe('DW');
    });

    it('should return QL for quadruple letter positions', () => {
      expect(getMultiplier(4, 0)).toBe('QL');
      expect(getMultiplier(10, 0)).toBe('QL');
      expect(getMultiplier(0, 4)).toBe('QL');
      expect(getMultiplier(7, 4)).toBe('QL');
      expect(getMultiplier(4, 7)).toBe('QL');
    });

    it('should return DL for double letter positions', () => {
      expect(getMultiplier(5, 3)).toBe('DL');
      expect(getMultiplier(3, 5)).toBe('DL');
      expect(getMultiplier(6, 6)).toBe('DL');
      expect(getMultiplier(8, 8)).toBe('DL');
    });

    it('should return null for regular positions', () => {
      expect(getMultiplier(1, 0)).toBeNull();
      expect(getMultiplier(4, 5)).toBeNull();
    });
  });

  describe('createTileBag', () => {
    it('should create bag with 99 tiles', () => {
      const bag = createTileBag();
      expect(bag).toHaveLength(99);
    });

    it('should have correct letter counts', () => {
      const bag = createTileBag();
      const counts: Record<string, number> = {};
      for (const tile of bag) {
        counts[tile] = (counts[tile] || 0) + 1;
      }
      expect(counts['E']).toBe(11);
      expect(counts['A']).toBe(9);
      expect(counts['Z']).toBe(1);
      expect(counts['BLANK']).toBe(4);
    });
  });

  describe('shuffleArray', () => {
    it('should return array of same length', () => {
      const arr = [1, 2, 3, 4, 5];
      const shuffled = shuffleArray(arr);
      expect(shuffled).toHaveLength(arr.length);
    });

    it('should contain all original elements', () => {
      const arr = [1, 2, 3, 4, 5];
      const shuffled = shuffleArray(arr);
      expect(shuffled.sort()).toEqual(arr.sort());
    });

    it('should not modify original array', () => {
      const arr = [1, 2, 3, 4, 5];
      const original = [...arr];
      shuffleArray(arr);
      expect(arr).toEqual(original);
    });

    it('should produce different orderings (probabilistic)', () => {
      const arr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const results = new Set<string>();
      for (let i = 0; i < 100; i++) {
        results.add(shuffleArray(arr).join(','));
      }
      expect(results.size).toBeGreaterThan(50);
    });
  });
});

describe('NIP and BIP bonus words', async () => {
  const { isBonusWord } = await import('../../src/engine/constants');
  it('counts NIP, NIPS, BIP and BIPS as bonus words', () => {
    for (const w of ['NIP', 'nips', 'BIP', 'bips']) expect(isBonusWord(w)).toBe(true);
  });
});

describe('Nostr bonus words', async () => {
  const { BITCOIN_BONUS_WORDS, NOSTR_BONUS_WORDS, BONUS_WORDS, isBonusWord } =
    await import('../../src/engine/constants');
  const { bonusKind } = await import('../../src/utils/moveCard');
  const { readFileSync } = await import('node:fs');
  const dictionary = new Set(
    readFileSync('public/dictionaries/wwzwords1.txt', 'utf8').split('\n'),
  );

  it('counts the protocol words and their forms', () => {
    for (const w of ['zapped', 'ZAPPING', 'NOSTRICH', 'SIGNERS', 'BUNKER', 'OUTBOXES', 'REPOSTED', 'BLOSSOM', 'RELAYED']) {
      expect(isBonusWord(w), w).toBe(true);
    }
  });

  it('colors every Nostr word purple and every Bitcoin word orange', () => {
    for (const w of NOSTR_BONUS_WORDS) expect(bonusKind(w), w).toBe('nostr');
    for (const w of BITCOIN_BONUS_WORDS) expect(bonusKind(w), w).toBe('bitcoin');
  });

  it('keeps the two lists apart and every bonus word playable', () => {
    expect(BONUS_WORDS.size).toBe(BITCOIN_BONUS_WORDS.size + NOSTR_BONUS_WORDS.size);
    for (const w of BONUS_WORDS) expect(dictionary.has(w), w).toBe(true);
  });
});
