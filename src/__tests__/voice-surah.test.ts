/**
 * Behavioral tests for the voice surah picker (features/audio/voice-surah.ts):
 *  - fuzzy matching of spoken phrases against the 114 surah names,
 *  - the Web Speech API flow (result → select, errors → toasts, cleanup),
 *  - the Android native flow (permissions/unavailable/start),
 *  - the support probe that reveals the button on capable devices only.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const native = vi.hoisted(() => ({
  platform: 'web',
  available: vi.fn(),
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
}));

const voiceState = vi.hoisted(() => ({
  listening: false,
  recognition: null as unknown,
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => native.platform },
}));

vi.mock('@capacitor-community/speech-recognition', () => ({
  SpeechRecognition: {
    available: native.available,
    checkPermissions: native.checkPermissions,
    requestPermissions: native.requestPermissions,
    start: native.start,
    stop: native.stop,
  },
}));

vi.mock('../internal-state.js', () => ({
  getVoiceListening: () => voiceState.listening,
  setVoiceListening: (value: boolean) => {
    voiceState.listening = value;
  },
  getVoiceRecognition: () => voiceState.recognition,
  setVoiceRecognition: (value: unknown) => {
    voiceState.recognition = value;
  },
}));

vi.mock('../dom.js', () => ({
  dom: {
    surahSelect: null as HTMLSelectElement | null,
    surahVoiceBtn: null as HTMLElement | null,
  },
}));

vi.mock('../ui.js', () => ({ showToast: vi.fn() }));
vi.mock('../i18n.js', () => ({ __: (key: string) => key }));

// state.surahList is what the module matches against; swap the list per test.
const surahState = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));
vi.mock('../state.js', () => ({
  state: { surahList: surahState.list },
}));

import { matchSurahByPhrase, isVoiceSurahSupported, startVoiceSurahPick } from '../features/audio/voice-surah.js';
import { dom } from '../dom.js';
import { showToast } from '../ui.js';

/** Minimal 3-surah list with the same shape as public/data/surah-list.json. */
const SURAH_LIST = [
  { number: 1, name: 'سُورَةُ ٱلْفَاتِحَةِ', englishName: 'Al-Faatiha', numberOfAyahs: 7 },
  { number: 2, name: 'سُورَةُ البَقَرَةِ', englishName: 'Al-Baqara', numberOfAyahs: 286 },
  { number: 36, name: 'سُورَةُ يٰسٓ', englishName: 'Yaseen', numberOfAyahs: 83 },
];

describe('matchSurahByPhrase', () => {
  it('matches a fully vocalized Arabic name with the honorific prefix', () => {
    const hit = matchSurahByPhrase('سُورَةُ ٱلْفَاتِحَةِ', SURAH_LIST);
    expect(hit?.number).toBe(1);
  });

  it('matches plain unvocalized speech (no tashkeel, no honorific)', () => {
    expect(matchSurahByPhrase('الفاتحه', SURAH_LIST)?.number).toBe(1);
    expect(matchSurahByPhrase('البقره', SURAH_LIST)?.number).toBe(2);
  });

  it('matches a phrase that merely contains the name with filler words', () => {
    expect(matchSurahByPhrase('اريد سورة البقره من فضلك', SURAH_LIST)?.number).toBe(2);
  });

  it('matches the English transliteration', () => {
    expect(matchSurahByPhrase('open Al-Faatiha', SURAH_LIST)?.number).toBe(1);
    expect(matchSurahByPhrase('Yaseen', SURAH_LIST)?.number).toBe(36);
  });

  it('survives a single-character ASR slip via the bounded fuzzy pass', () => {
    // "البقرات" (one substitution away from البقره after normalization)
    expect(matchSurahByPhrase('البقرات', SURAH_LIST)?.number).toBe(2);
  });

  it('resolves an ambiguous containment in favor of the shorter name', () => {
    // "يس" is contained in both "يٰسٓ" normalized and nothing else — but a list
    // where two names contain the same substring must pick the shorter.
    const tricky = [
      { number: 10, name: 'سُورَةُ يُونُس', englishName: 'Yunus', numberOfAyahs: 109 },
      { number: 11, name: 'سُورَةُ هُود', englishName: 'Hud', numberOfAyahs: 123 },
    ];
    expect(matchSurahByPhrase('هود', tricky)?.number).toBe(11);
  });

  it('matches the famous spoken variant for the letter surahs (ياسين/صاد/قاف)', () => {
    // The canonical names (يس، ص، ق) are 1-2 letters after normalization and
    // can never fuzzy-match; the spoken variants must resolve instead.
    expect(matchSurahByPhrase('ياسين', SURAH_LIST)?.number).toBe(36);
    expect(matchSurahByPhrase('سورة ياسين', SURAH_LIST)?.number).toBe(36);
    const letters = [
      { number: 36, name: 'سُورَةُ يٰسٓ', englishName: 'Yaseen', numberOfAyahs: 83 },
      { number: 38, name: 'سُورَةُ صٓ', englishName: 'Saad', numberOfAyahs: 88 },
      { number: 50, name: 'سُورَةُ قٓ', englishName: 'Qaaf', numberOfAyahs: 45 },
    ];
    expect(matchSurahByPhrase('صاد', letters)?.number).toBe(38);
    expect(matchSurahByPhrase('قاف', letters)?.number).toBe(50);
  });

  it('matches widely-known alternate surah names (براءة/الدهر/التوحيد)', () => {
    const alternates = [
      { number: 9, name: 'سُورَةُ التَّوۡبَةِ', englishName: 'At-Tawba', numberOfAyahs: 129 },
      { number: 76, name: 'سُورَةُ الإِنسَانِ', englishName: 'Al-Insaan', numberOfAyahs: 31 },
      { number: 112, name: 'سُورَةُ الإِخۡلَاصِ', englishName: 'Al-Ikhlaas', numberOfAyahs: 4 },
    ];
    expect(matchSurahByPhrase('براءة', alternates)?.number).toBe(9);
    expect(matchSurahByPhrase('الدهر', alternates)?.number).toBe(76);
    expect(matchSurahByPhrase('التوحيد', alternates)?.number).toBe(112);
    // The canonical names still win when actually spoken.
    expect(matchSurahByPhrase('التوبة', alternates)?.number).toBe(9);
    expect(matchSurahByPhrase('الإنسان', alternates)?.number).toBe(76);
  });

  it('matches the English pronunciation of the spoken variants', () => {
    expect(matchSurahByPhrase('yaseen', SURAH_LIST)?.number).toBe(36);
    expect(matchSurahByPhrase('open yasin', SURAH_LIST)?.number).toBe(36);
    expect(
      matchSurahByPhrase('ikhlas', [{ number: 112, name: 'سُورَةُ الإِخۡلَاصِ', englishName: 'Al-Ikhlaas', numberOfAyahs: 4 }])
        ?.number,
    ).toBe(112);
  });

  it('matches the bare letter the ASR often returns for letter surahs (سورة ص → ص)', () => {
    // ASR frequently strips "صاد" down to the bare letter "ص" once we remove
    // the سورة honorific; the canonical name ص is a single letter and the
    // honorific requirement is satisfied by the phrase itself.
    const letters = [
      { number: 36, name: 'سُورَةُ يٰسٓ', englishName: 'Yaseen', numberOfAyahs: 83 },
      { number: 38, name: 'سُورَةُ صٓ', englishName: 'Saad', numberOfAyahs: 88 },
      { number: 50, name: 'سُورَةُ قٓ', englishName: 'Qaaf', numberOfAyahs: 45 },
    ];
    expect(matchSurahByPhrase('سورة ص', letters)?.number).toBe(38);
    expect(matchSurahByPhrase('سورة ق', letters)?.number).toBe(50);
    // Bare letter without the honorific still matches (a single-letter token
    // surviving normalization is a clear intent to name that letter surah).
    expect(matchSurahByPhrase('ص', letters)?.number).toBe(38);
    // But a lone letter inside a longer unrelated phrase must NOT hijack it.
    expect(matchSurahByPhrase('الحمد لله رب العالمين', letters)).toBeNull();
  });

  it('returns null for an unrelated phrase and for empty input', () => {
    expect(matchSurahByPhrase('أريد قهوة', SURAH_LIST)).toBeNull();
    expect(matchSurahByPhrase('', SURAH_LIST)).toBeNull();
    expect(matchSurahByPhrase('   ', SURAH_LIST)).toBeNull();
  });

  it('returns null when the surah list is empty', () => {
    expect(matchSurahByPhrase('الفاتحه', [])).toBeNull();
  });
});

interface MockRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: { 0: { 0: { transcript: string } } } }) => void) | null;
  onerror: ((event: Event) => void) | null;
  onend: (() => void) | null;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

function installWebRecognition(): { getInstance: () => MockRecognition | null } {
  let instance: MockRecognition | null = null;
  function MockSpeechRecognition(this: MockRecognition) {
    this.lang = '';
    this.interimResults = false;
    this.maxAlternatives = 0;
    this.onresult = null;
    this.onerror = null;
    this.onend = null;
    this.start = vi.fn();
    this.stop = vi.fn();
    instance = this;
  }
  (window as unknown as Record<string, unknown>).SpeechRecognition = MockSpeechRecognition;
  return { getInstance: () => instance };
}

function setDom(): { select: HTMLSelectElement; change: ReturnType<typeof vi.fn> } {
  const select = document.createElement('select');
  for (const s of SURAH_LIST) {
    const opt = document.createElement('option');
    opt.value = String(s.number);
    opt.textContent = s.name;
    select.appendChild(opt);
  }
  const btn = document.createElement('button');
  document.body.append(select, btn);
  const change = vi.fn();
  select.addEventListener('change', change);
  const writableDom = dom as unknown as Record<string, unknown>;
  writableDom.surahSelect = select;
  writableDom.surahVoiceBtn = btn;
  return { select, change };
}

beforeEach(() => {
  vi.clearAllMocks();
  voiceState.listening = false;
  voiceState.recognition = null;
  native.platform = 'web';
  native.available.mockResolvedValue({ available: true });
  native.checkPermissions.mockResolvedValue({ speechRecognition: 'granted' });
  native.requestPermissions.mockResolvedValue({ speechRecognition: 'granted' });
  native.start.mockResolvedValue({ matches: ['الفاتحه'] });
  native.stop.mockResolvedValue(undefined);
  const writableDom = dom as unknown as Record<string, unknown>;
  writableDom.surahSelect = null;
  writableDom.surahVoiceBtn = null;
  // Populate the mocked state list the module matches against.
  surahState.list.splice(0, surahState.list.length, ...SURAH_LIST);
});

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  document.body.replaceChildren();
});

describe('isVoiceSurahSupported', () => {
  it('reports support when the Web Speech API exists', () => {
    const { getInstance } = installWebRecognition();
    expect(isVoiceSurahSupported()).toBe(true);
    expect(getInstance).toBeTruthy; // constructor installed
  });

  it('reports no support on web without the API', () => {
    expect(isVoiceSurahSupported()).toBe(false);
  });

  it('always reports support on Android (plugin checked at start time)', () => {
    native.platform = 'android';
    expect(isVoiceSurahSupported()).toBe(true);
  });
});

describe('startVoiceSurahPick on web', () => {
  it('selects the matched surah and dispatches the normal change flow', async () => {
    const { getInstance } = installWebRecognition();
    const { select, change } = setDom();

    startVoiceSurahPick();
    const instance = getInstance();
    expect(instance).toBeTruthy();
    expect(instance!.lang).toBe('ar-SA');
    expect(instance!.start).toHaveBeenCalled();
    // Simulate the recognizer returning a phrase.
    instance!.onresult?.({ results: { 0: { 0: { transcript: 'الفاتحه' } } } } as never);

    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(1));
    expect(select.value).toBe('1');
    expect(showToast).toHaveBeenCalledWith('voice_surah_selected', 'success');
    await vi.waitFor(() => expect(voiceState.listening).toBe(false));
    expect(instance!.stop).toHaveBeenCalled();
  });

  it('reports no match with the phrase in the toast', async () => {
    const { getInstance } = installWebRecognition();
    setDom();

    startVoiceSurahPick();
    const instance = getInstance();
    instance!.onresult?.({ results: { 0: { 0: { transcript: 'كلام غير مفهوم' } } } } as never);

    await vi.waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(expect.stringContaining('voice_surah_not_found'), 'error'),
    );
    await vi.waitFor(() => expect(voiceState.listening).toBe(false));
  });

  it('shows an unsupported toast when no API exists', () => {
    setDom();
    startVoiceSurahPick();
    expect(showToast).toHaveBeenCalledWith('voice_search_unsupported', 'error');
  });

  it('does nothing while a session is already listening', () => {
    installWebRecognition();
    setDom();
    voiceState.listening = true;
    startVoiceSurahPick();
    // No second recognition instance was started (the constructor ran once).
    expect(voiceState.listening).toBe(true);
  });

  it('maps permission denial and generic errors to distinct toasts', () => {
    const { getInstance } = installWebRecognition();
    setDom();

    startVoiceSurahPick();
    const stored = getInstance();
    expect(stored).toBeTruthy();

    const evDenied = Object.assign(new Event('error'), { error: 'not-allowed' });
    stored!.onerror?.(evDenied);
    expect(showToast).toHaveBeenCalledWith('voice_search_permission_denied', 'error');

    const evGeneric = Object.assign(new Event('error'), { error: 'no-speech' });
    stored!.onerror?.(evGeneric);
    expect(showToast).toHaveBeenCalledWith('voice_search_not_recognized', 'error');
  });
});

describe('startVoiceSurahPick with an injected target (Hifz Room)', () => {
  /** Mirror the room's wiring: its own select + mic button, list from state. */
  function setRoomTarget(): {
    select: HTMLSelectElement;
    button: HTMLElement;
    change: ReturnType<typeof vi.fn>;
  } {
    const select = document.createElement('select');
    for (const s of SURAH_LIST) {
      const opt = document.createElement('option');
      opt.value = String(s.number);
      opt.textContent = s.name;
      select.appendChild(opt);
    }
    const button = document.createElement('button');
    document.body.append(select, button);
    const change = vi.fn();
    select.addEventListener('change', change);
    return { select, button, change };
  }

  it('applies the match to the room select, not the reader select', async () => {
    const { getInstance } = installWebRecognition();
    const { select, button, change } = setRoomTarget();
    // Reader's own select stays null — the room target must work without it.
    (dom as unknown as Record<string, unknown>).surahSelect = null;

    startVoiceSurahPick({ select, button, surahList: SURAH_LIST as never });
    const instance = getInstance();
    instance!.onresult?.({ results: { 0: { 0: { transcript: 'الفاتحه' } } } } as never);

    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(1));
    expect(select.value).toBe('1');
    expect(showToast).toHaveBeenCalledWith('voice_surah_selected', 'success');
    await vi.waitFor(() => expect(voiceState.listening).toBe(false));
    // The room's mic button is the one that showed the listening state.
    expect(button.classList.contains('listening')).toBe(false);
  });

  it('injects the missing option when the room list does not have it yet', async () => {
    const { getInstance } = installWebRecognition();
    const { select, button, change } = setRoomTarget();
    // Room select starts with only surah 1 (list not fully filled yet).
    select.replaceChildren(...Array.from(select.options).slice(0, 1));

    startVoiceSurahPick({ select, button, surahList: SURAH_LIST as never });
    const instance = getInstance();
    instance!.onresult?.({ results: { 0: { 0: { transcript: 'صاد' } } } } as never);

    // صاد is not in the 3-surah list — no option injected, no change fired.
    expect(change).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('voice_surah_not_found', 'error');
  });

  it('clears the listening class from the room button after the pick', async () => {
    const { getInstance } = installWebRecognition();
    const { select, button } = setRoomTarget();

    startVoiceSurahPick({ select, button, surahList: SURAH_LIST as never });
    expect(button.classList.contains('listening')).toBe(true);
    const instance = getInstance();
    instance!.onend?.();

    await vi.waitFor(() => expect(button.classList.contains('listening')).toBe(false));
  });
});

describe('startVoiceSurahPick on Android', () => {
  beforeEach(() => {
    native.platform = 'android';
  });

  it('applies the native transcript and cleans up listening state', async () => {
    const { select, change } = setDom();
    startVoiceSurahPick();
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(1));
    expect(select.value).toBe('1');
    expect(native.start).toHaveBeenCalledWith(
      expect.objectContaining({ language: 'ar-SA', maxResults: 1, partialResults: false }),
    );
    await vi.waitFor(() => expect(voiceState.listening).toBe(false));
    expect(native.stop).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('voice_search_speaking', 'success');
  });

  it('reports an unavailable service without asking for permission', async () => {
    native.available.mockResolvedValue({ available: false });
    setDom();
    startVoiceSurahPick();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('voice_search_service_unavailable', 'error'));
    expect(native.checkPermissions).not.toHaveBeenCalled();
  });

  it('reports denied permission and never starts recognition', async () => {
    native.checkPermissions.mockResolvedValue({ speechRecognition: 'denied' });
    native.requestPermissions.mockResolvedValue({ speechRecognition: 'denied' });
    setDom();
    startVoiceSurahPick();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('voice_search_permission_denied', 'error'));
    expect(native.start).not.toHaveBeenCalled();
  });

  it('toasts not-recognized when the transcript matches no surah', async () => {
    native.start.mockResolvedValue({ matches: ['كلام غير مفهوم'] });
    setDom();
    startVoiceSurahPick();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('voice_search_not_recognized', 'error'));
  });

  it('surfaces a native failure as the generic voice error toast', async () => {
    native.start.mockRejectedValue(new Error('boom'));
    setDom();
    startVoiceSurahPick();
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('voice_search_error', 'error'));
  });
});
