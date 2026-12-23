/**
 * The settings-import file path, end to end.
 *
 * The validator table has its own tests; what is pinned here is the wiring
 * around it in importSettings(): the picked file is read and parsed, and an
 * entry reaches storage only when its key is allowlisted and its value
 * passes that key's validator. A hand-edited export, or one written by an
 * older version of the app, is exactly the input this path has to survive.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { storage } from '../storage.js';
import { showToast } from '../ui.js';
import { SETTING_TYPE_VALIDATORS, importSettings } from '../settings-panel.js';

// The shared setup mock returns the bare key, but the import toast carries the
// number of entries written, so interpolated arguments must stay visible.
vi.mock('../i18n.js', () => ({
  __: (key: string, ...args: unknown[]) => (args.length > 0 ? `${key}:${args.join(',')}` : key),
  __n: (key: string, count: number) => `${key}:${count}`,
  getLang: vi.fn(() => 'ar'),
  toArabicDigits: (v: string | number) => String(v),
  toLatinDigits: (v: string | number) => String(v),
  setLocale: vi.fn(),
  getCurrentLocale: vi.fn(() => 'ar'),
  loadLocale: vi.fn(() => Promise.resolve()),
}));

const fileTexts = new WeakMap<File, string>();
const readFiles: File[] = [];

/** Test double for FileReader: hands the stored text to onload synchronously. */
class FakeFileReader {
  result: string | null = null;
  onload: ((ev: ProgressEvent<FileReader>) => void) | null = null;

  readAsText(file: File): void {
    readFiles.push(file);
    this.result = fileTexts.get(file) ?? '';
    this.onload?.({ target: { result: this.result } } as unknown as ProgressEvent<FileReader>);
  }
}

let fileInput: HTMLInputElement | undefined;

/**
 * Timers the import left pending. It schedules exactly one — the page reload
 * that makes the imported values take effect — and only when at least one
 * entry was written. They are never fired here: jsdom cannot reload a page.
 */
function pendingTimers(): number {
  return vi.getTimerCount();
}

/** Everything importSettings() wrote, as one object. */
function writtenSettings(): Record<string, unknown> {
  return Object.fromEntries(vi.mocked(storage.set).mock.calls);
}

/**
 * The file was read and parsed, and this many entries were written. Asserting
 * it alongside "nothing was written" separates a refused entry from a file
 * the import never got to process.
 */
function expectImported(count: number): void {
  expect(showToast).toHaveBeenCalledWith(`success settings_imported:${count}`, 'success');
}

/**
 * The file was read and parsed, but nothing in it was importable: the user
 * hears an error and the page is not reloaded — there is nothing to apply.
 */
function expectRefused(): void {
  expect(showToast).toHaveBeenCalledWith('settings_no_valid_entries', 'error');
  expect(pendingTimers()).toBe(0);
}

/**
 * Run importSettings() with `text` as the chosen file. Without `text` the
 * dialog was dismissed and no file was selected.
 */
function pickRaw(text?: string): void {
  const createElement = document.createElement.bind(document);
  const spy = vi.spyOn(document, 'createElement');
  spy.mockImplementation(((tagName: string, options?: ElementCreationOptions) => {
    const element = createElement(tagName, options);
    if (tagName.toLowerCase() === 'input') {
      fileInput = element as HTMLInputElement;
    }
    return element;
  }) as typeof document.createElement);
  try {
    importSettings();
  } finally {
    spy.mockRestore();
  }
  if (!fileInput) {
    throw new Error('importSettings() did not create its file input');
  }
  const files: File[] = [];
  if (text !== undefined) {
    const file = new File([''], 'settings.json', { type: 'application/json' });
    fileTexts.set(file, text);
    files.push(file);
  }
  Object.defineProperty(fileInput, 'files', { value: files, configurable: true });
  fileInput.dispatchEvent(new Event('change'));
}

function pick(entries: Record<string, unknown>): void {
  pickRaw(JSON.stringify(entries));
}

describe('importing settings from a file', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('FileReader', FakeFileReader);
    readFiles.length = 0;
    vi.mocked(storage.set).mockClear();
    vi.mocked(showToast).mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('a well-formed export', () => {
    it('writes every entry to storage and reports how many were imported', () => {
      const exported = {
        font_size: 32,
        night_mode: true,
        city: 'Makkah',
        mushaf_zoom: 150,
        pitch_freq: 440,
        pres_bg_video: 'clouds.mp4',
        tafsir_curtain_reveal: 320,
        tafsir_sheet_height: 55,
        adhkar_settings: {
          adhkar_enabled: true,
          adhkar_sound: false,
          _resetDate: 'Mon Dec 22 2026',
          morning: { enabled: true, time: '06:00', duration: 30 },
          item_morning_1: 3,
        },
      };
      pick(exported);
      expect(writtenSettings()).toEqual(exported);
      expect(showToast).toHaveBeenCalledWith('success settings_imported:9', 'success');
    });

    it('reads the selected file as text', () => {
      pick({ font_size: 32 });
      expect(readFiles).toHaveLength(1);
      expect(readFiles[0]!.name).toBe('settings.json');
    });

    it('schedules the page reload that makes the imported values take effect', () => {
      pick({ font_size: 32 });
      expect(pendingTimers()).toBe(1);
    });
  });

  describe('entries that must not reach storage', () => {
    it('skips keys that are not settings, including prototype keys', () => {
      pick({ app_version: '2.3.1', constructor: { polluted: true }, ['__proto__']: { polluted: true } });
      expect(storage.set).not.toHaveBeenCalled();
      expectRefused();
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    });

    it('skips caches and one-time markers that are not user preferences', () => {
      pick({ font_size: 32, cached_prayer_times: { fajr: '05:10' }, onboarding_seen: true });
      expect(writtenSettings()).toEqual({ font_size: 32 });
    });

    it('skips a null value instead of overwriting the saved setting', () => {
      pick({ font_size: null, city: null });
      expect(storage.set).not.toHaveBeenCalled();
      expectRefused();
    });

    it.each([
      ['a font size outside the presets', 'font_size', 19],
      ['a font size sent as a string', 'font_size', '32'],
      ['a zoom level outside the presets', 'mushaf_zoom', 160],
      ['a zoom level sent as a string', 'mushaf_zoom', '150'],
      ['an empty presentation video', 'pres_bg_video', ''],
      ['a presentation video over 500 characters', 'pres_bg_video', 'x'.repeat(501)],
      ['a negative tafsir curtain delay', 'tafsir_curtain_reveal', -1],
      ['a tafsir curtain delay sent as a string', 'tafsir_curtain_reveal', '320'],
      ['a zero tafsir sheet height', 'tafsir_sheet_height', 0],
      ['a negative tafsir sheet height', 'tafsir_sheet_height', -10],
      ['a tafsir sheet height sent as a string', 'tafsir_sheet_height', '55'],
    ])('refuses %s', (_label, key, value) => {
      pick({ [key]: value });
      expect(storage.set).not.toHaveBeenCalled();
      expectRefused();
    });

    it('refuses a number too large for JSON to hold', () => {
      // 1e999 is valid JSON that parses to Infinity.
      pickRaw('{"tafsir_sheet_height":1e999,"tafsir_curtain_reveal":1e999}');
      expect(storage.set).not.toHaveBeenCalled();
      expectRefused();
    });

    it.each([
      ['adhkar_enabled sent as a string', { adhkar_enabled: 'yes' }],
      ['adhkar_sound sent as a number', { adhkar_sound: 1 }],
      ['_resetDate sent as a number', { _resetDate: 1766361600000 }],
      ['a personal item that is not an object', { personal_adhkar: ['سبحان الله'] }],
    ])('refuses adhkar_settings with %s', (_label, adhkarSettings) => {
      pick({ adhkar_settings: adhkarSettings });
      expect(storage.set).not.toHaveBeenCalled();
      expectRefused();
    });

    it('refuses an allowlisted key whose validator is missing', () => {
      // Defense in depth: a new setting added to the allowlist without a
      // validator must be refused, not imported unchecked — and the rest of
      // the file must still be imported rather than the whole file rejected.
      const validator = SETTING_TYPE_VALIDATORS['pitch_freq']!;
      delete SETTING_TYPE_VALIDATORS['pitch_freq'];
      try {
        pick({ pitch_freq: 440, font_size: 32 });
        expect(writtenSettings()).toEqual({ font_size: 32 });
        expectImported(1);
      } finally {
        SETTING_TYPE_VALIDATORS['pitch_freq'] = validator;
      }
    });
  });

  describe('a file the user could really hand over', () => {
    it('imports the valid entries of a mixed file and counts only those', () => {
      pick({
        font_size: 32,
        font_type: 'Amiri',
        lang: 'en',
        auto_location: false,
        // Leftovers of an older version and a hand edit.
        night_mode: 'true',
        onboarding_seen: true,
        app_version: '2.3.1',
        favorites: '1,2,3',
      });
      expect(writtenSettings()).toEqual({
        font_size: 32,
        font_type: 'Amiri',
        lang: 'en',
        auto_location: false,
      });
      expect(showToast).toHaveBeenCalledWith('success settings_imported:4', 'success');
    });

    it('tells the user about a file that is not valid JSON and writes nothing', () => {
      pickRaw('{"font_size": 32,');
      expect(storage.set).not.toHaveBeenCalled();
      expect(showToast).toHaveBeenCalledWith('error_invalid_data', 'error');
      expect(pendingTimers()).toBe(0);
    });

    it('reports a file with no valid entries and does not reload', () => {
      // Valid JSON, but not a single importable setting: toasting
      // "0 imported" and reloading the page would change nothing.
      pick({ app_version: '2.3.1', onboarding_seen: true });
      expect(storage.set).not.toHaveBeenCalled();
      expect(showToast).toHaveBeenCalledWith('settings_no_valid_entries', 'error');
      expect(pendingTimers()).toBe(0);
    });

    it('does nothing when the dialog is dismissed without a file', () => {
      pickRaw();
      expect(readFiles).toHaveLength(0);
      expect(storage.set).not.toHaveBeenCalled();
      expect(showToast).not.toHaveBeenCalled();
    });
  });
});
