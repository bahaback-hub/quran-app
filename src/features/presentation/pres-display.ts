/**
 * Presentation display surface — ayah text, background modes, control buttons.
 *
 * Split out of presentation.ts (round 8). Everything that paints the
 * presentation (background modes, the fitted ayah text, navigation button
 * states, the background picker's open state) lives here; presentation.ts
 * keeps the lifecycle (open/close/init) and the keyboard/mouse handlers.
 *
 * The three presentation-local booleans moved with their readers: the shell
 * reaches them through the exported accessors below.
 */
import { __ } from '../../i18n.js';
import { state } from '../../state.js';
import { dom } from '../../dom.js';
import { getFullscreenElement, requestFullscreen, exitFullscreen, isFullscreen } from '../../types.js';
import type { SurahDataLike, TranslationDataLike } from '../../types.js';
import {
  getAutoBackground,
  getNatureBgByMood,
  getRandomNatureBg,
  removeAnimatedBgLayer,
  applyAnimatedBg,
  removeSceneCanvas,
  startSceneAnimation,
} from './pres-backgrounds.js';
import { applyPresentationVideo, removePresentationVideo } from './pres-video.js';
import { buildAyahHtml } from './pres-styles.js';
import { preparePresentationShareImage } from './presentation-share.js';
import { setTrustedHtml } from '../../safe-html.js';

/** Crossfade timeout for the ayah highlight. */
let _prevHighlightTimeout: ReturnType<typeof setTimeout> | null = null;

/** Presentation-local tajweed toggle — independent of the global setting. */
let _presTajweedEnabled = true;

/**
 * Tracks a user-requested fullscreen transition before Android WebView reflects
 * it in document.fullscreenElement. Arabic shaping must already be continuous
 * during that short native transition.
 */
let _presFullscreenRequested = false;

/** Whether the in-presentation background picker is open. */
let _backgroundPickerOpen = false;

export function getPresTajweedEnabled(): boolean {
  return _presTajweedEnabled;
}

export function setPresTajweedEnabled(v: boolean): void {
  _presTajweedEnabled = v;
}

export function setPresFullscreenRequested(v: boolean): void {
  _presFullscreenRequested = v;
}

export function isBackgroundPickerOpen(): boolean {
  return _backgroundPickerOpen;
}

export function setBackgroundPickerOpen(open: boolean, restoreFocus = false): void {
  const picker = dom.presBackgroundPicker;
  const button = dom.presBackgroundBtn;
  _backgroundPickerOpen = open;
  picker?.classList.toggle('hidden', !open);
  button?.setAttribute('aria-expanded', String(open));
  if (!open && restoreFocus) {
    button?.focus();
  }
}

export function syncBackgroundPickerSelection(): void {
  const picker = dom.presBackgroundPicker;
  if (!picker) {
    return;
  }
  picker.querySelectorAll<HTMLButtonElement>('[data-pres-bg-mode]').forEach((option) => {
    const mode = option.dataset['presBgMode'];
    const scene = option.dataset['presBgScene'];
    const video = option.dataset['presBgVideo'];
    const active =
      mode === state.presBgMode && (!scene || scene === state.presBgScene) && (!video || video === state.presBgVideo);
    option.setAttribute('aria-pressed', String(active));
  });
}

/**
 * Fit the current ayah entirely inside the presentation body.
 *
 * Long ayahs previously kept the desktop font size and could exceed the body
 * height. Since the body is centred, that hid both the beginning and the end
 * of the ayah. Keep the normal reading scale whenever it fits, then tighten
 * line spacing and reduce the size in small steps only when required.
 */
export function fitPresentationAyahText(): void {
  const ayahText = dom.presentationAyahText;
  const body = dom.presentationBody;
  if (!ayahText || !body) {
    return;
  }

  ayahText.style.fontSize = '';
  ayahText.style.lineHeight = '';
  body.scrollTop = 0;

  const translation = dom.presentationTranslation;
  const translationVisible = Boolean(translation && translation.style.display !== 'none');
  const translationHeight =
    translationVisible && translation
      ? translation.getBoundingClientRect().height +
        Number.parseFloat(window.getComputedStyle(translation).marginTop || '0')
      : 0;
  const availableHeight = body.clientHeight - translationHeight - 8;
  if (availableHeight <= 0 || ayahText.scrollHeight <= availableHeight) {
    return;
  }

  const minimumSize = window.innerWidth <= 600 ? 19 : 26;
  const computed = window.getComputedStyle(ayahText);
  const measuredSize = Number.parseFloat(computed.fontSize);
  // A size below the readable minimum means the computed style could not give
  // us the design value (some DOM implementations report the initial 16px
  // instead of the cascade). Start from the design scale so the loop below can
  // still bring an overflowing ayah back into view.
  const initialSize =
    Number.isFinite(measuredSize) && measuredSize >= minimumSize ? measuredSize : window.innerWidth <= 600 ? 32 : 60;
  let size = initialSize;

  // First preserve the font size and recover vertical room by using a still
  // comfortable Quranic line height. This is enough for many medium ayahs.
  ayahText.style.lineHeight = '1.9';

  while (ayahText.scrollHeight > availableHeight && size > minimumSize) {
    size = Math.max(minimumSize, size - 2);
    ayahText.style.fontSize = `${size}px`;
  }

  body.scrollTop = 0;
}

/** Update the play/pause button icon based on current audio state. */
export function updatePresPlayPauseBtn(): void {
  const btn = dom.presPlayPauseBtn;
  if (!btn) {
    return;
  }
  btn.textContent = state.isPlaying ? '⏸' : '▶';
}

/** Toggle tajweed colors in presentation mode only. */
export function togglePresTajweed(): void {
  _presTajweedEnabled = !_presTajweedEnabled;
  const btn = dom.presTajweedBtn;
  if (btn) {
    btn.classList.toggle('pres-tajweed-off', !_presTajweedEnabled);
  }
  updateDisplay();
}

/** Toggle fullscreen mode for the presentation overlay. */
export function togglePresFullscreen(): void {
  const overlay = dom.presentationOverlay;
  if (!overlay) {
    return;
  }
  const fsElement = getFullscreenElement();
  if (fsElement || _presFullscreenRequested) {
    _presFullscreenRequested = false;
    updateDisplay();
    exitFullscreen().catch(() => {
      _presFullscreenRequested = isFullscreen();
      updateDisplay();
    });
  } else {
    // Android WebView may resolve the request before it updates
    // document.fullscreenElement. Mark the request immediately so the ayah is
    // rebuilt as one uninterrupted Arabic run before the native transition.
    _presFullscreenRequested = true;
    updateDisplay();
    requestFullscreen(overlay).catch(() => {
      _presFullscreenRequested = false;
      updateDisplay();
    });
  }
}

/** Update the fullscreen button icon. */
export function updatePresFullscreenBtn(): void {
  const btn = dom.presFullscreenBtn;
  if (!btn) {
    return;
  }
  btn.textContent = isFullscreen() ? '⤓' : '⛶';
}

export function updateDisplay(): void {
  if (!state.presentationMode) {
    return;
  }

  // Apply background based on presBgMode setting
  const overlay = dom.presentationOverlay;
  if (overlay) {
    overlay.classList.remove('pres-nature', 'pres-auto', 'pres-animated', 'pres-scene', 'pres-video');
    if (state.presBgMode === 'nature') {
      removePresentationVideo(overlay);
      removeAnimatedBgLayer(overlay);
      removeSceneCanvas(overlay);
      const bg = getRandomNatureBg();
      overlay.style.backgroundImage = `url('${bg.src}')`;
      overlay.classList.add('pres-nature');
      overlay.classList.remove('pres-light');
    } else if (state.presBgMode === 'singleNature') {
      removePresentationVideo(overlay);
      removeAnimatedBgLayer(overlay);
      removeSceneCanvas(overlay);
      const bg = getNatureBgByMood(state.presBgNature) || getRandomNatureBg();
      overlay.style.backgroundImage = `url('${bg.src}')`;
      overlay.classList.add('pres-nature');
      overlay.classList.remove('pres-light');
    } else if (state.presBgMode === 'auto') {
      removePresentationVideo(overlay);
      removeAnimatedBgLayer(overlay);
      removeSceneCanvas(overlay);
      const bg = getAutoBackground();
      overlay.style.backgroundImage = `url('${bg.src}')`;
      overlay.classList.add('pres-auto');
      overlay.classList.remove('pres-light');
    } else if (state.presBgMode === 'animated') {
      removePresentationVideo(overlay);
      removeSceneCanvas(overlay);
      overlay.style.backgroundImage = 'none';
      const bg = getRandomNatureBg();
      applyAnimatedBg(overlay, bg.src);
      overlay.classList.add('pres-animated');
      overlay.classList.remove('pres-light');
    } else if (state.presBgMode === 'scene') {
      removePresentationVideo(overlay);
      removeAnimatedBgLayer(overlay);
      overlay.style.backgroundImage = 'none';
      // Only recreate canvas if scene changed or not running
      const existingCanvas = overlay.querySelector('.pres-canvas-bg') as HTMLCanvasElement | null;
      const currentScene = existingCanvas?.dataset['scene'];
      if (!existingCanvas || currentScene !== state.presBgScene) {
        startSceneAnimation(overlay, state.presBgScene);
      }
      overlay.classList.add('pres-scene');
      overlay.classList.remove('pres-light');
    } else if (state.presBgMode === 'video') {
      removeAnimatedBgLayer(overlay);
      removeSceneCanvas(overlay);
      applyPresentationVideo(overlay, state.presBgVideo);
      overlay.classList.remove('pres-light');
    } else {
      removePresentationVideo(overlay);
      removeAnimatedBgLayer(overlay);
      removeSceneCanvas(overlay);
      overlay.style.backgroundImage = '';
      if (!document.body.classList.contains('night-mode')) {
        overlay.classList.add('pres-light');
      }
    }
  }
  syncBackgroundPickerSelection();

  const surahData = state.surahData as SurahDataLike | null;
  const ayah = surahData?.ayahs?.[state.currentAyahIndex];
  updateSurahNavigationButtons();
  if (!ayah) {
    if (dom.presentationAyahText) {
      dom.presentationAyahText.textContent = '—';
    }
    if (dom.presentationAyahNum) {
      dom.presentationAyahNum.textContent = '—';
    }
    if (dom.presentationTitle) {
      dom.presentationTitle.textContent = '—';
    }
    if (dom.presentationCounter) {
      dom.presentationCounter.textContent = __('pres_counter_zero');
    }
    if (dom.presentationTranslation) {
      dom.presentationTranslation.style.display = 'none';
    }
    return;
  }
  if (dom.presentationAyahText) {
    // Android WebView can split Arabic shaping runs at the coloured inline
    // tajweed spans in fullscreen. Render a single uninterrupted text run
    // there; normal presentation mode keeps its local tajweed colours.
    const usePresentationTajweed = _presTajweedEnabled && !isFullscreen() && !_presFullscreenRequested;
    setTrustedHtml(
      dom.presentationAyahText,
      buildAyahHtml(ayah.text, state.currentSurah, ayah.numberInSurah, usePresentationTajweed),
    );
  }

  if (dom.presentationAyahNum) {
    dom.presentationAyahNum.textContent = `${__('ayah')} ${ayah.numberInSurah}`;
  }
  const surahName = surahData?.name || '';
  if (dom.presentationTitle) {
    dom.presentationTitle.textContent = surahName;
  }
  const total = surahData?.ayahs?.length || 0;
  if (dom.presentationCounter) {
    dom.presentationCounter.textContent = `${ayah.numberInSurah} / ${total}`;
  }
  const translationData = state.translationData as TranslationDataLike | null;
  if (state.translationEnabled && translationData?.ayahs?.[state.currentAyahIndex]) {
    if (dom.presentationTranslation) {
      dom.presentationTranslation.textContent = translationData.ayahs[state.currentAyahIndex]!.text;
      dom.presentationTranslation.style.display = '';
    }
  } else {
    if (dom.presentationTranslation) {
      dom.presentationTranslation.style.display = 'none';
    }
  }
  fitPresentationAyahText();
  // Smooth crossfade transition: fade out → update already done above → fade in
  if (_prevHighlightTimeout) {
    clearTimeout(_prevHighlightTimeout);
  }
  const ayahEl = dom.presentationAyahText;
  if (ayahEl) {
    ayahEl.style.transition = 'opacity 0.4s ease';
    ayahEl.style.opacity = '0.7';
    _prevHighlightTimeout = setTimeout(() => {
      if (ayahEl) {
        ayahEl.style.opacity = '1';
      }
    }, 100);
  }
  // Update play/pause button state
  updatePresPlayPauseBtn();
  preparePresentationShareImage();
}

export function updateSurahNavigationButtons(): void {
  const applyState = (button: HTMLElement | null, disabled: boolean): void => {
    if (!button) {
      return;
    }
    button.toggleAttribute('disabled', disabled);
    button.setAttribute('aria-disabled', String(disabled));
  };
  applyState(dom.presentationPrevSurahBtn, state.currentSurah <= 1);
  applyState(dom.presentationNextSurahBtn, state.currentSurah >= 114);
}
