import { CONFIG } from './config.js';
import { storage } from './storage.js';
import { dom } from './dom.js';
import { showToast } from './ui.js';
import { __ } from './i18n.js';
import { surahLoadError } from './templates.js';
import { state, immutableMapDelete, SurahInfo } from './state.js';
import { recordReadingSession } from './reading-stats.js';
import type { SurahData } from './types.js';
import { cacheSurahToIDB } from './surah-cache.js';
import type { CachedSurahEntry } from './surah-cache.js';
import { renderSurah } from './surah-render.js';
import type { LoadSurahOptions } from './surah-render.js';

// Re-export surah-list helpers so existing callers of surah-loader.loadSurahList /
// populateReciterSelect / buildSurahOffsets continue to work without changing import paths.
// The functions are imported lazily inside surah-loader where needed (via dynamic import
// or direct calls through the surah-list module).
export { loadSurahList, populateReciterSelect, buildSurahOffsets } from './surah-list.js';

// Re-export the render cluster (now in surah-render.ts) so existing callers of
// surah-loader.renderSurah / highlightCurrentAyah / updatePlayerInfo /
// updateCurrentSurahLocale continue to work without import-path changes.
export { renderSurah, highlightCurrentAyah, updatePlayerInfo, updateCurrentSurahLocale } from './surah-render.js';

export { loadAudioUrlsForSession, reloadCurrentSurahAudio, calculateAyahTimings } from './surah-audio.js';

// The load strategies (memory/IDB cache, network fetch, offline fallbacks and
// the debounced background refresh) live in surah-load-paths.ts since round 8;
// this module re-exports nothing from it — loadSurah imports what it needs.
import {
  beginSurahLoad,
  tryMemoryCache,
  tryIdbCache,
  showSurahLoadingNotice,
  fetchSurahTextData,
  loadNetworkAudioAndTranslation,
  renderOfflineFallback,
  prepareTajweedForSurah,
} from './surah-load-paths.js';
import { setSurahCacheEntry, nextLoadGeneration, isCurrentLoad } from './surah-audio.js';
import { setTrustedHtml } from './safe-html.js';
import { loadingBar } from './ui.js';
import { finalizeSurahLoad } from './surah-render.js';

/* ===================== LOAD & RENDER SURAH ===================== */

/**
 * Load a surah (text + audio + translation), render it, finalize.
 *
 * The body is a small orchestrator over the paths in surah-load-paths.ts:
 * memory cache → IndexedDB cache → network, with the offline fallbacks on
 * failure.
 */
export async function loadSurah(surahNum: number, opts: LoadSurahOptions = {}): Promise<void> {
  if (!surahNum) {
    return;
  }
  const currentLoad = nextLoadGeneration();
  const ctx = beginSurahLoad(surahNum, currentLoad);

  if (await tryMemoryCache(surahNum, opts, ctx)) {
    return;
  }
  if (await tryIdbCache(surahNum, opts, ctx)) {
    return;
  }

  const surahLabel = state.surahList.find((s: SurahInfo) => s.number === surahNum)?.name || String(surahNum);
  showSurahLoadingNotice(`${__('loading_surah')} ${surahLabel}`);

  try {
    const textData = await fetchSurahTextData(surahNum, ctx.signal);
    if (!isCurrentLoad(currentLoad)) {
      return;
    }
    state.surahData = textData as SurahData;

    await prepareTajweedForSurah(surahNum);
    if (!isCurrentLoad(currentLoad)) {
      return;
    }
    renderSurah(textData);
    const autoPlay = opts.autoPlay;
    finalizeSurahLoad({ ...opts, autoPlay: false });
    recordReadingSession(surahNum, textData.ayahs.length);
    loadingBar.hide();

    // Load audio and translation independently (don't block render)
    if (!(await loadNetworkAudioAndTranslation(surahNum, textData, autoPlay, ctx))) {
      return;
    }

    if (state.surahCache.size >= CONFIG.CACHE_LIMIT) {
      const firstKey = state.surahCache.keys().next().value;
      if (firstKey) {
        immutableMapDelete(state, 'surahCache', firstKey);
      }
    }
    const cacheEntry: CachedSurahEntry = {
      text: textData,
      audios: state.ayahsAudios,
      timings: state.ayahTimings,
      translation: state.translationData,
    };
    setSurahCacheEntry(ctx.cacheKey, cacheEntry);
    // Also persist to IndexedDB for offline access
    cacheSurahToIDB(ctx.cacheKey, cacheEntry);
  } catch (e: unknown) {
    if (await renderOfflineFallback(e, surahNum, opts, ctx)) {
      return;
    }
    if (!isCurrentLoad(currentLoad)) {
      return;
    }
    if (dom.surahContent) {
      setTrustedHtml(dom.surahContent, surahLoadError());
    }
    loadingBar.hide();
  } finally {
    // Only clear loading state if this is still the active load
    // (prevents a stale load from clearing a newer load's indicator)
    if (isCurrentLoad(currentLoad)) {
      state.loadingSurah = null;
      dom.surahContent?.classList.remove('is-loading');
      dom.surahContent?.setAttribute('aria-busy', 'false');
    }
  }
}

/* ===================== TRANSLATION ===================== */

/**
 * Toggle the translation overlay on/off.
 * Persists the preference to storage and reloads the current surah
 * with or without translation data.
 */
export function toggleTranslation(): void {
  state.translationEnabled = !state.translationEnabled;
  storage.set('translation_enabled', state.translationEnabled);
  if (state.translationEnabled && !state.currentTranslation) {
    state.currentTranslation = dom.translationSelect?.value || 'en.sahih';
    storage.set('translation_edition', state.currentTranslation);
  }
  if (dom.translationSelect) {
    dom.translationSelect.value = state.translationEnabled ? state.currentTranslation || '' : '';
  }
  showToast(state.translationEnabled ? __('translation_on') : __('translation_off'), 'success');
  if (state.currentSurah) {
    loadSurah(state.currentSurah);
  }
}
