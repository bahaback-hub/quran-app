/**
 * Static coverage for adhkar-data.ts — pins the contract of the JSON module
 * on the DATA_ONLY_FILES allowlist in scripts/check-per-file-coverage.mjs
 * (same pattern as surahs-data-static.test.ts). The coverage gate treats
 * src/data/adhkar.json as data-only, so this test is what actually guards
 * its structure instead of the (empty) coverage numbers.
 */
import { describe, it, expect } from 'vitest';
import { ADHKAR_DATA } from '../adhkar-data.js';

describe('adhkar-data — static exports', () => {
  it('ADHKAR_DATA.categories is a non-empty list of well-formed categories', () => {
    expect(Array.isArray(ADHKAR_DATA.categories)).toBe(true);
    expect(ADHKAR_DATA.categories.length).toBeGreaterThan(0);
    const seenIds = new Set<string>();
    for (const cat of ADHKAR_DATA.categories) {
      expect(typeof cat.id).toBe('string');
      expect(cat.id.length).toBeGreaterThan(0);
      expect(seenIds.has(cat.id)).toBe(false); // ids unique
      seenIds.add(cat.id);
      expect(typeof cat.icon).toBe('string');
      expect(typeof cat.name).toBe('string');
      expect(typeof cat.defaultDuration).toBe('number');
      expect(cat.defaultTime === null || typeof cat.defaultTime === 'string').toBe(true);
      expect(Array.isArray(cat.items)).toBe(true);
      expect(cat.items.length).toBeGreaterThan(0);
    }
  });

  it('every item in every category is well-formed', () => {
    let itemCount = 0;
    for (const cat of ADHKAR_DATA.categories) {
      const seenItemIds = new Set<string>();
      for (const item of cat.items) {
        expect(typeof item.id).toBe('string');
        expect(item.id.length).toBeGreaterThan(0);
        expect(seenItemIds.has(item.id)).toBe(false); // ids unique per category
        seenItemIds.add(item.id);
        expect(typeof item.text).toBe('string');
        expect(item.text.length).toBeGreaterThan(0);
        expect(typeof item.count).toBe('number');
        expect(item.count).toBeGreaterThan(0);
        expect(typeof item.reference).toBe('string');
        itemCount++;
      }
    }
    expect(itemCount).toBeGreaterThan(10); // the real data pack has dozens
  });
});
