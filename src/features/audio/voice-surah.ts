/**
 * Voice surah picker — speak a surah name, get it selected.
 *
 * Reuses the app's existing speech infrastructure (the same Web Speech API /
 * Capacitor SpeechRecognition split that the general voice search uses, see
 * features/search/search-ui-voice.ts), but instead of filling the search
 * input, the recognized phrase is fuzzy-matched against the 114 surah names
 * (Arabic + transliterated English) and the winning surah is applied to
 * #surahSelect through the normal change flow.
 *
 * Matching strategy (normalizeExactText from utils.ts does the heavy lifting):
 *   1. normalized containment — the phrase contains a normalized surah name
 *      (strips "سورة" prefixes and tashkeel from both sides),
 *   2. token overlap — every significant token of the name appears in the
 *      phrase (handles word-order and filler words),
 *   3. bounded Levenshtein on the closest token pair (handles ASR slips like
 *      البقره/البقرات). The first strategy that produces exactly one match
 *      wins; ties are resolved by shortest name (least ambiguous).
 *   4. spoken aliases — the famous variants people actually say (ياسين for
 *      يس, صاد for ص, قاف for ق, الدهر, براءة, التوحيد) run through the
 *      exact same three passes as the canonical name.
 */
import { Capacitor } from '@capacitor/core';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';
import {
  getVoiceListening,
  setVoiceListening,
  setVoiceRecognition,
  getVoiceRecognition,
} from '../../internal-state.js';
import { dom } from '../../dom.js';
import { state, SurahInfo } from '../../state.js';
import { showToast } from '../../ui.js';
import { __ } from '../../i18n.js';
import { normalizeExactText } from '../../utils.js';

/* ===================== SPEECH RECOGNITION (shared shape) ===================== */

/** SpeechRecognition API types (not in standard TS DOM lib; mirrors search-ui-voice.ts). */
interface SpeechRecognitionEvent extends Event {
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionResultList {
  [index: number]: SpeechRecognitionResult;
}

interface SpeechRecognitionResult {
  [index: number]: SpeechRecognitionAlternative;
}

interface SpeechRecognitionAlternative {
  transcript: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEvent) => void) | null;
  onerror: ((e: Event) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionInstance;
}

/* ===================== PHRASE → SURAH MATCHING ===================== */

/**
 * Famous spoken variants for surahs people name differently than the mushaf:
 *  - the letter surahs (يس، ص، ق) are always SPOKEN as their letter names
 *    (ياسين، صاد، قاف) — and after normalization the canonical names are 1-2
 *    letters, below every matcher's minimum length, so they can never match;
 *  - widely known alternate names attested in tafsir (براءة for التوبة، الدهر
 *    للإنسان، التوحيد للإخلاص، فاتحة الكتاب وأم القرآن للفاتحة);
 *  - Latin pronunciations of those names, for the English-transliteration
 *    pass (canonical "Al-Ikhlaas" never matches a spoken "ikhlas").
 * Aliases run through the exact same matching passes (containment / prefix /
 * token overlap / fuzzy) as the canonical names, so "سورة ياسين" and "open
 * Yaseen" both resolve to 36.
 */
const SPOKEN_ALIASES: Readonly<Record<number, readonly string[]>> = {
  36: ['ياسين', 'yaseen', 'yasin', 'yasien'], // يس
  38: ['صاد', 'sad', 'saad'], // ص
  50: ['قاف', 'qaf', 'qaaf'], // ق
  9: ['براءة', 'baraa', 'barat'], // التوبة
  76: ['الدهر', 'dahr', 'insan'], // الإنسان
  112: ['التوحيد', 'ikhlas', 'tawhid', 'tawheed'], // الإخلاص
  78: ['naba'], // النبأ — spoken without the "An-" article
  1: ['فاتحة الكتاب', 'ام القران'], // الفاتحة
  17: ['اسراء', 'اسرا'], // الإسراء — ASR hamza/alif slips drop the article
};

/** Strip the "سورة"/"surah" honorific and numbering filler from a spoken phrase. */
function stripHonorifics(phrase: string): string {
  return phrase
    .replace(/سُورَةُ|سُورَة|سورة|سوره|سور|سورۃ/g, ' ')
    .replace(/\bsurah?tou?\b|\bsura\b|\bsurat\b|\bsurah\b|\bthe\b|\bsura\b/gi, ' ')
    .replace(/\d+/g, ' ');
}

/** Strip tashkeel, unify alef/ya/ta variants, lowercase, drop non-letters. */
function normalizePhrase(text: string): string {
  const arabic = normalizeExactText(text);
  const latin = text
    .toLowerCase()
    .replace(/['’`-]/g, '')
    .replace(/[^a-z\s]/g, ' ');
  return `${arabic} ${latin}`.replace(/\s+/g, ' ').trim();
}

/** Score how well a normalized phrase matches one surah (higher = better). */
export interface SurahMatchScore {
  surah: SurahInfo;
  score: number;
}

/** Bounded Levenshtein distance (cap at len+1); used for single-token ASR slips. */
function levenshtein(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  if (Math.abs(a.length - b.length) > 2) {
    return Math.max(a.length, b.length);
  }
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j]! + 1, // deletion
        cur[j - 1]! + 1, // insertion
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1), // substitution
      );
    }
    for (let k = 0; k < prev.length; k++) {
      prev[k] = cur[k]!;
    }
  }
  return prev[b.length]!;
}

/**
 * Match a spoken phrase against the loaded surah list.
 * Exported for unit tests.
 */
export function matchSurahByPhrase(phrase: string, surahList: SurahInfo[]): SurahInfo | null {
  // A bare single-letter surah name (ص، ق) is only trusted when the speaker
  // actually said "سورة" first — a lone "ص" out of context would otherwise
  // hijack every short phrase. ASR frequently returns the bare letter even
  // when the user said "سورة صاد", because stripHonorifics removes سورة.
  const hadHonorific = /س\s*و\s*ر\s*[ةه]|سور|surah?|sura/i.test(phrase);
  const cleaned = stripHonorifics(phrase).trim();
  if (!cleaned || surahList.length === 0) {
    return null;
  }
  const hay = normalizePhrase(cleaned);
  if (!hay) {
    return null;
  }
  const tokensAll = hay.split(' ');
  const tokens = tokensAll.filter((t) => t.length > 1);
  // Remaining single-character tokens (ASR for a bare letter name).
  const singleLetters = new Set(tokensAll.filter((t) => t.length === 1));

  // Single-letter canonical names (يس normalizes to يس... after tashkeel
  // stripping, ص/ق stay single letters): match when spoken as that letter.
  if ((hadHonorific || singleLetters.size > 0) && singleLetters.size > 0) {
    for (const s of surahList) {
      const nameAr = normalizeExactText(s.name.replace(/^سُورَةُ\s*/u, '').trim());
      if (nameAr.length === 1 && singleLetters.has(nameAr)) {
        return s;
      }
    }
  }

  let best: { surah: SurahInfo; score: number } | null = null;
  let exactContainment: SurahInfo | null = null;

  for (const s of surahList) {
    // Arabic name without the honorific prefix, and its English transliteration.
    const nameAr = normalizeExactText(s.name.replace(/^سُورَةُ\s*/u, '').trim());
    const nameEn = (s.englishName || '')
      .toLowerCase()
      .replace(/['’`-]/g, '')
      .replace(/[^a-z\s]/g, ' ')
      .trim();
    // Spoken aliases (ياسين for يس…) behave exactly like the canonical
    // name: same passes, same scores, minus one point so the canonical name
    // wins any tie against its own alias.
    const aliases = SPOKEN_ALIASES[s.number] ?? [];
    const namesAr = [nameAr, ...aliases.map((a) => normalizeExactText(a)).filter((a) => a !== nameAr)];

    // 1) normalized containment — either the phrase contains the whole name,
    //    or the name is a prefix of a phrase token (ASR loves plural/suffix
    //    slips: "البقرات" starts with البقره — distance 2, prefix 100%).
    for (const [i, nameA] of namesAr.entries()) {
      const isAlias = i > 0;
      if (nameA.length >= 2 && hay.includes(nameA)) {
        if (exactContainment === null) {
          exactContainment = s;
        } else if (exactContainment.number !== s.number) {
          // Two containment hits: keep the shorter (less ambiguous) name.
          const cur = normalizeExactText((exactContainment.name || '').replace(/^سُورَةُ\s*/u, ''));
          const mine = isAlias ? nameA : nameAr;
          if (mine.length < cur.length) {
            exactContainment = s;
          }
        }
      } else if (nameA.length >= 3) {
        const nameTokens = nameA.split(/\s+/);
        // ASR slip: a spoken token STARTS WITH the name (البقرات ← البقره)
        // or the name starts with a spoken token. Arabic ta-marbuta/ha and
        // final ta/ha endings are equivalent for speech, so compare the
        // common-prefix share of the shorter token instead of raw startsWith.
        const prefixHit = nameTokens.every((nt) =>
          tokens.some((pt) => {
            const shorter = pt.length < nt.length ? pt : nt;
            const longer = pt.length < nt.length ? nt : pt;
            if (shorter.length < 3) {
              return false;
            }
            const common = [...shorter].findIndex((ch, i) => ch !== longer[i]);
            const shared = common === -1 ? shorter.length : common;
            // ≥80% of the shorter token shared counts as a prefix hit
            // (البقرات/البقره share 5/6 = 83%; a real mismatch shares less).
            return shared / shorter.length >= 0.8;
          }),
        );
        if (nameTokens.length > 0 && prefixHit) {
          const score = 4 + nameTokens.length - (isAlias ? 1 : 0);
          if (!best || score > best.score) {
            best = { surah: s, score };
          }
        }
      }
    }

    // 2) token overlap — the full canonical transliteration, or any single
    //    spoken alias token (each alias alone identifies the surah).
    const nameEnTokens = nameEn.split(/\s+/).filter((t) => t.length > 1);
    const aliasEnTokens = aliases
      .map((a) =>
        a
          .toLowerCase()
          .replace(/['’`-]/g, '')
          .replace(/[^a-z\s]/g, ' ')
          .trim(),
      )
      .filter((a) => a.length > 1 && !nameEnTokens.includes(a))
      .flatMap((a) => a.split(/\s+/).filter((t) => t.length > 1));
    const canonicalHit = nameEnTokens.length > 0 && nameEnTokens.every((tok) => tokens.includes(tok));
    const aliasHit = aliasEnTokens.some((tok) => tokens.includes(tok));
    if (canonicalHit || aliasHit) {
      const score = canonicalHit ? 3 + nameEnTokens.length : 3;
      if (
        !best ||
        score > best.score ||
        (score === best.score && nameAr.length < normalizeExactText(best.surah.name.replace(/^سُورَةُ\s*/u, '')).length)
      ) {
        best = { surah: s, score };
      }
      continue;
    }

    // Fuzzy: every name token within Levenshtein ≤1 of some phrase token.
    for (const [i, nameA] of namesAr.entries()) {
      const isAlias = i > 0;
      if (nameA.length < 3) {
        continue;
      }
      const nameTokens = nameA.split(/\s+/);
      let fuzzyHits = 0;
      for (const nt of nameTokens) {
        const hit = tokens.some((pt) => levenshtein(pt, nt) <= 1);
        if (hit) {
          fuzzyHits++;
        }
      }
      if (nameTokens.length > 0 && fuzzyHits === nameTokens.length) {
        const score = 2 + fuzzyHits - (isAlias ? 1 : 0);
        if (!best || score > best.score) {
          best = { surah: s, score };
        }
      }
    }
  }

  if (exactContainment) {
    return exactContainment;
  }
  if (best && best.score >= 2) {
    return best.surah;
  }
  return null;
}

/* ===================== VOICE PICK CONTROL ===================== */

/** True when either speech path can run on this device. */
export function isVoiceSurahSupported(): boolean {
  if (Capacitor.getPlatform() === 'android') {
    return true; // native plugin availability is checked at start time
  }
  const w = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

/** Select the matched surah in #surahSelect and fire the normal change flow. */
function applySurahByNumber(surahNum: number): void {
  const select = dom.surahSelect;
  if (!select) {
    return;
  }
  select.value = String(surahNum);
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Handle a recognized phrase: match, apply, and report via toast. */
function handleVoiceSurahTranscript(transcript: string | undefined): boolean {
  const phrase = transcript?.trim();
  if (!phrase || !dom.surahSelect) {
    return false;
  }
  const match = matchSurahByPhrase(phrase, state.surahList);
  if (!match) {
    showToast(__('voice_surah_not_found').replace('{phrase}', phrase.slice(0, 40)), 'error');
    return false;
  }
  applySurahByNumber(match.number);
  showToast(__('voice_surah_selected').replace('{surah}', match.name.replace(/^سُورَةُ\s*/u, '').trim()), 'success');
  return true;
}

/**
 * Target the picker at a different surah select + mic button pair.
 * The Hifz Room reuses the whole engine but applies its match to
 * #hifzRoomSurah (whose change listener refreshes the ayah selects),
 * keeping one listening state and one toast vocabulary for both rooms.
 */
export interface VoiceSurahPickTarget {
  select: HTMLSelectElement;
  button: HTMLElement | null;
  surahList: SurahInfo[];
}

/** Handle a recognized phrase for an injected target: match and apply. */
function handleTargetedTranscript(target: VoiceSurahPickTarget, transcript: string | undefined): boolean {
  const phrase = transcript?.trim();
  if (!phrase) {
    return false;
  }
  const match = matchSurahByPhrase(phrase, target.surahList);
  if (!match) {
    showToast(__('voice_surah_not_found').replace('{phrase}', phrase.slice(0, 40)), 'error');
    return false;
  }
  target.select.value = String(match.number);
  if (target.select.value !== String(match.number)) {
    // Option not present yet (list not filled) — inject it so the change
    // flow below still lands on the right surah.
    const option = document.createElement('option');
    option.value = String(match.number);
    option.textContent = match.name;
    target.select.append(option);
    target.select.value = String(match.number);
  }
  target.select.dispatchEvent(new Event('change', { bubbles: true }));
  showToast(__('voice_surah_selected').replace('{surah}', match.name.replace(/^سُورَةُ\s*/u, '').trim()), 'success');
  return true;
}

/** Active injected target (Hifz Room pick); null for the reader's own select. */
let _activeTarget: VoiceSurahPickTarget | null = null;

/**
 * Start a voice surah pick. Mirrors startVoiceSearch() (search-ui-voice.ts):
 * Web Speech API on web, Capacitor SpeechRecognition on Android, with the
 * same permission/unavailable error surfaces. An optional target redirects the
 * recognized match onto another select (the Hifz Room's #hifzRoomSurah).
 */
export function startVoiceSurahPick(target?: VoiceSurahPickTarget): void {
  _activeTarget = target ?? null;
  if (Capacitor.getPlatform() === 'android') {
    void startNativeVoiceSurahPick();
    return;
  }
  const SpeechRecognitionCtor =
    (window as Window & { SpeechRecognition?: SpeechRecognitionConstructor }).SpeechRecognition ||
    (window as Window & { webkitSpeechRecognition?: SpeechRecognitionConstructor }).webkitSpeechRecognition;
  if (!SpeechRecognitionCtor) {
    showToast(__('voice_search_unsupported'), 'error');
    return;
  }
  if (getVoiceListening()) {
    return;
  }
  const recognition = new SpeechRecognitionCtor();
  recognition.lang = 'ar-SA';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  setVoiceListening(true);
  (target?.button ?? dom.surahVoiceBtn)?.classList.add('listening');
  showToast(__('voice_search_speaking'), 'success');
  recognition.onresult = (e: SpeechRecognitionEvent) => {
    const transcript = e.results[0]![0]!.transcript;
    if (_activeTarget) {
      handleTargetedTranscript(_activeTarget, transcript);
    } else {
      handleVoiceSurahTranscript(transcript);
    }
    stopVoiceSurahPick();
  };
  recognition.onerror = (event: Event) => {
    const code = (event as Event & { error?: string }).error;
    showToast(
      code === 'not-allowed' || code === 'service-not-allowed'
        ? __('voice_search_permission_denied')
        : __('voice_search_not_recognized'),
      'error',
    );
    stopVoiceSurahPick();
  };
  recognition.onend = () => stopVoiceSurahPick();
  recognition.start();
  setVoiceRecognition(recognition);
}

/** Native (Android) speech recognition path, mirroring search-ui-voice.ts. */
async function startNativeVoiceSurahPick(): Promise<void> {
  if (getVoiceListening()) {
    return;
  }
  try {
    const availability = await SpeechRecognition.available();
    if (!availability.available) {
      showToast(__('voice_search_service_unavailable'), 'error');
      return;
    }
    let permission = await SpeechRecognition.checkPermissions();
    if (permission.speechRecognition !== 'granted') {
      permission = await SpeechRecognition.requestPermissions();
    }
    if (permission.speechRecognition !== 'granted') {
      showToast(__('voice_search_permission_denied'), 'error');
      return;
    }
    setVoiceListening(true);
    (_activeTarget?.button ?? dom.surahVoiceBtn)?.classList.add('listening');
    showToast(__('voice_search_speaking'), 'success');
    const result = await SpeechRecognition.start({
      language: 'ar-SA',
      maxResults: 1,
      prompt: __('voice_surah_prompt'),
      popup: true,
      partialResults: false,
    });
    const transcript = result.matches?.[0];
    const handled = _activeTarget
      ? handleTargetedTranscript(_activeTarget, transcript)
      : handleVoiceSurahTranscript(transcript);
    if (!handled) {
      showToast(__('voice_search_not_recognized'), 'error');
    }
  } catch (error) {
    console.warn('[VoiceSurahPick] Native recognition failed', error);
    showToast(__('voice_search_error'), 'error');
  } finally {
    stopVoiceSurahPick();
  }
}

function stopVoiceSurahPick(): void {
  setVoiceListening(false);
  (_activeTarget?.button ?? dom.surahVoiceBtn)?.classList.remove('listening');
  _activeTarget = null;
  if (Capacitor.getPlatform() === 'android') {
    void SpeechRecognition.stop().catch(() => {
      /* recognition may already have ended after returning a final match */
    });
  }
  const recognition = getVoiceRecognition();
  if (recognition) {
    try {
      (recognition as SpeechRecognitionInstance).stop();
    } catch {
      /* noop */
    }
    setVoiceRecognition(null);
  }
}
