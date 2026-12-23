/**
 * Fallback and error paths of the i18n layer: concurrent loads of one
 * language, an unsupported language code, start-up detection without a
 * browser language, which languages get preloaded, and the plural /
 * placeholder fallbacks (a missing plural form, a missing argument).
 *
 * The real bundles carry complete plural objects, so the incomplete ones
 * live in a mocked German bundle. The Arabic plural categories are checked
 * against the real Arabic bundle.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { LangCode } from '../i18n.js';

vi.unmock('../i18n.js');

// Deliberately incomplete: real bundles never miss a plural form.
vi.mock('../translations/de.js', () => ({
  default: {
    error_title: 'Ein Fehler ist aufgetreten',
    str_count: '{count} Einträge',
    str_named: '{count} von {autor}',
    interp_two: '{0} und {1}',
    plural_other_only: { other: '{count} Stück' },
    plural_one_only: { one: 'ein Stück' },
    array_value: ['a', 'b'],
  },
}));

const store: Record<string, unknown> = {};
vi.mock('../storage.js', () => ({
  storage: {
    get: vi.fn((key: string) => (key in store ? store[key] : null)),
    set: vi.fn((key: string, val: unknown) => {
      store[key] = val;
      return true;
    }),
    remove: vi.fn((key: string) => {
      delete store[key];
    }),
  },
}));

const originalLanguage = navigator.language;

/** initI18n preloads alternate languages this long after it finishes. */
const PRELOAD_DELAY_MS = 3000;

function setBrowserLanguage(value: string): void {
  Object.defineProperty(navigator, 'language', { value, configurable: true });
}

/** Start the app with `saved` as the saved language and let the preload run. */
async function startWith(saved: LangCode) {
  store.lang = saved;
  const i18n = await import('../i18n.js');
  await i18n.initI18n();
  await vi.advanceTimersByTimeAsync(PRELOAD_DELAY_MS);
  // The preloads import real bundles; let those imports settle on real timers.
  vi.useRealTimers();
  return i18n;
}

describe('i18n fallbacks', () => {
  beforeEach(() => {
    for (const key of Object.keys(store)) {
      delete store[key];
    }
    vi.resetModules();
  });

  afterEach(() => {
    setBrowserLanguage(originalLanguage);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('loading translation bundles', () => {
    it('shares one in-flight load between concurrent requests for the same language', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const i18n = await import('../i18n.js');
      await Promise.all([i18n.setLang('de'), i18n.setLang('de')]);
      // Each completed load logs once in development builds.
      const loads = warn.mock.calls.filter(([message]) => String(message).includes('Loaded "de" bundle'));
      expect(loads).toHaveLength(1);
      expect(i18n.getLoadedLangs()).toContain('de');
    });

    it('rejects an unsupported language code', async () => {
      const i18n = await import('../i18n.js');
      await expect(i18n.setLang('xx' as unknown as LangCode)).rejects.toThrow('Unknown language: xx');
      expect(i18n.getLoadedLangs()).not.toContain('xx');
    });
  });

  describe('detecting the start language', () => {
    it('starts in Arabic when there is neither a saved language nor a browser language', async () => {
      setBrowserLanguage('');
      const i18n = await import('../i18n.js');
      await i18n.initI18n();
      expect(i18n.getLang()).toBe('ar');
      expect(document.documentElement.dir).toBe('rtl');
    });
  });

  describe('preloading likely languages', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('preloads the browser language for an English user', async () => {
      setBrowserLanguage('tr-TR');
      const i18n = await startWith('en');
      await vi.waitFor(() => expect(i18n.getLoadedLangs()).toContain('tr'));
    });

    it('preloads English for a user of another language', async () => {
      setBrowserLanguage('tr-TR');
      const i18n = await startWith('tr');
      await vi.waitFor(() => expect(i18n.getLoadedLangs()).toContain('en'));
    });

    it('does not preload a browser language the app does not support', async () => {
      setBrowserLanguage('xx-YY');
      const i18n = await startWith('tr');
      await vi.waitFor(() => expect(i18n.getLoadedLangs()).toContain('en'));
      expect([...i18n.getLoadedLangs()].sort()).toEqual(['ar', 'en', 'tr']);
    });

    it('preloads nothing for an English user without a browser language', async () => {
      setBrowserLanguage('');
      const i18n = await startWith('en');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect([...i18n.getLoadedLangs()].sort()).toEqual(['ar', 'en']);
    });
  });

  describe('plural forms and placeholders', () => {
    it('picks the Arabic plural category for the count and writes it in Arabic-Indic digits', async () => {
      const i18n = await import('../i18n.js');
      await i18n.setLang('ar');
      expect(i18n.__n('sleep_timer_set', 1)).toBe('تم تعيين مؤقت النوم: دقيقة واحدة');
      expect(i18n.__n('sleep_timer_set', 2)).toBe('تم تعيين مؤقت النوم: دقيقتان');
      expect(i18n.__n('sleep_timer_set', 5)).toBe('تم تعيين مؤقت النوم: ٥ دقائق');
      expect(i18n.__n('sleep_timer_set', 15)).toBe('تم تعيين مؤقت النوم: ١٥ دقيقة');
      expect(i18n.__n('sleep_timer_set', 100)).toBe('تم تعيين مؤقت النوم: ١٠٠ دقيقة');
    });

    it('falls back to the "other" form for a category the bundle does not define', async () => {
      // Arabic has a "zero" category; sleep_timer_set has no "zero" form.
      const i18n = await import('../i18n.js');
      await i18n.setLang('ar');
      expect(i18n.__n('sleep_timer_set', 0)).toBe('تم تعيين مؤقت النوم: ٠ دقيقة');
    });

    it('substitutes {count} into a plain string and keeps Latin digits outside Arabic', async () => {
      const i18n = await import('../i18n.js');
      await i18n.setLang('de');
      expect(i18n.__n('str_count', 3)).toBe('3 Einträge');
    });

    it('keeps a named placeholder that was not supplied and fills it when it is', async () => {
      const i18n = await import('../i18n.js');
      await i18n.setLang('de');
      expect(i18n.__n('str_named', 2)).toBe('2 von {autor}');
      expect(i18n.__n('str_named', 2, { autor: 'Al-Fatiha' })).toBe('2 von Al-Fatiha');
    });

    it('falls back to "other" when the language has no form for the count', async () => {
      const i18n = await import('../i18n.js');
      await i18n.setLang('de');
      expect(i18n.__n('plural_other_only', 1)).toBe('1 Stück');
      // The second lookup reuses the cached plural rules for the language.
      expect(i18n.__n('plural_other_only', 2)).toBe('2 Stück');
    });

    it('falls back to the first defined form when neither the rule form nor "other" exists', async () => {
      const i18n = await import('../i18n.js');
      await i18n.setLang('de');
      // "two" matches neither the "one" form nor "other"; the incomplete
      // bundle must still render its one defined form, not an empty string
      // that would surface as a blank toast.
      expect(i18n.__n('plural_one_only', 2)).toBe('ein Stück');
      expect(i18n.__n('plural_one_only', 1)).toBe('ein Stück');
    });

    it('returns the key when the translation is an array', async () => {
      const i18n = await import('../i18n.js');
      await i18n.setLang('de');
      expect(i18n.__n('array_value', 1)).toBe('array_value');
    });

    it('keeps a positional placeholder that was not supplied', async () => {
      const i18n = await import('../i18n.js');
      await i18n.setLang('de');
      expect(i18n.__('interp_two', 'A')).toBe('A und {1}');
      expect(i18n.__('interp_two', 'A', 'B')).toBe('A und B');
    });
  });
});
