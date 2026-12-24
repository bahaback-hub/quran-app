import './presentation.css';

import { state } from '../../state.js';
import { dom } from '../../dom.js';
import { storage } from '../../storage.js';
import { togglePlayPause, updatePlayPauseBtn, playCurrentAyah } from '../audio/audio.js';
import { highlightCurrentAyah, loadSurah } from '../../surah-loader.js';
import { exitFullscreen, isFullscreen } from '../../types.js';
import { removeAnimatedBgLayer, removeSceneCanvas } from './pres-backgrounds.js';
import {
  removePresentationVideo,
  syncPresentationVideoPlayback,
  retryPresentationVideoPlayback,
  bindPresentationVideoVisibility,
} from './pres-video.js';
import { closePresentationSharePreview, initPresentationShare } from './presentation-share.js';
import { isTvNavActive } from '../../tv-nav.js';
import { applyPresBgMode, applyPresBgScene, applyPresBgVideo, registerSyncPresentation } from '../../settings.js';
import { setPresentationSyncAdapter } from '../../surah-render.js';

// Display surface (backgrounds, fitted ayah text, buttons, picker state) and
// the presentation-local booleans live in pres-display.ts since round 8.
import {
  updateDisplay,
  updatePresPlayPauseBtn,
  updatePresFullscreenBtn,
  fitPresentationAyahText,
  togglePresTajweed,
  togglePresFullscreen,
  setBackgroundPickerOpen,
  syncBackgroundPickerSelection,
  isBackgroundPickerOpen,
  getPresTajweedEnabled,
  setPresTajweedEnabled,
  setPresFullscreenRequested,
} from './pres-display.js';

// Register the presentation sync hook so settings.ts and surah-render.ts can
// refresh the presentation without importing this module (breaks import cycles).
registerSyncPresentation(syncPresentation);
setPresentationSyncAdapter(syncPresentation);

/** Timeout for auto-hiding presentation controls. */
let _hideControlsTimeout: ReturnType<typeof setTimeout> | null = null;

/**
 * The overlay element the presentation listeners are currently bound to.
 * Element identity (not a boolean) guards re-entry: a second call on the same
 * overlay is a no-op, so handlers can never be bound twice, while a replaced
 * overlay element is rebound instead of silently losing its controls.
 */
let _presentationBoundOverlay: HTMLElement | null = null;

/** Show presentation control buttons and reset auto-hide timer. */
function showControls(): void {
  const overlay = dom.presentationOverlay;
  if (!overlay) {
    return;
  }
  overlay.classList.add('pres-controls-visible');
  if (_hideControlsTimeout) {
    clearTimeout(_hideControlsTimeout);
  }
  _hideControlsTimeout = setTimeout(() => {
    hideControls();
  }, 3000);
}

/** Hide presentation control buttons. */
function hideControls(): void {
  const overlay = dom.presentationOverlay;
  if (!overlay || isBackgroundPickerOpen()) {
    return;
  }
  overlay.classList.remove('pres-controls-visible');
}

function navigateAyah(delta: number): void {
  const surahData = state.surahData as { ayahs?: unknown[] } | null;
  if (!surahData?.ayahs) {
    return;
  }
  const next = state.currentAyahIndex + delta;
  if (next < 0 || next >= surahData.ayahs.length) {
    return;
  }
  state.currentAyahIndex = next;
  updateDisplay();
  // Sync audio: play the new ayah if audio was already playing
  if (state.isPlaying) {
    playCurrentAyah();
  }
  // Sync main surah view highlight
  highlightCurrentAyah();
  if (dom.presentationOverlay) {
    const pBody = dom.presentationBody;
    if (pBody) {
      pBody.scrollTop = 0;
    }
  }
}

async function navigateSurah(delta: number): Promise<void> {
  const targetSurah = state.currentSurah + delta;
  if (targetSurah < 1 || targetSurah > 114 || targetSurah === state.currentSurah) {
    return;
  }
  const wasPlaying = state.isPlaying;
  const targetInfo = state.surahList.find((surah) => surah.number === targetSurah);
  const startAyah = delta < 0 ? targetInfo?.numberOfAyahs || 1 : 1;
  await loadSurah(targetSurah, { startAyah, autoPlay: wasPlaying });
  if (state.presentationMode) {
    updateDisplay();
    showControls();
  }
}

export function togglePresentation(): void {
  if (state.presentationMode) {
    closePresentation();
  } else {
    openPresentation();
  }
}

export function openPresentation(): void {
  console.warn('[Presentation] openPresentation() called, mushafMode=' + state.mushafMode);

  // If in mushaf mode, toggle it off SYNCHRONOUSLY before showing presentation.
  // We set the state directly instead of using the async toggleMushafMode to avoid
  // race conditions where the toggle happens after the overlay is already shown.
  if (state.mushafMode) {
    console.warn('[Presentation] Exiting mushaf mode synchronously before opening presentation');
    state.mushafMode = false;
    storage.set('mushaf_mode', false);
    if (dom.pageIndicator) {
      dom.pageIndicator.style.display = 'none';
    }
    // Update view mode buttons to show surah mode (not mushaf)
    document.querySelectorAll('.view-mode-btn').forEach((b: Element) => {
      const active = (b as HTMLElement).dataset['mode'] === 'surah';
      b.classList.toggle('active', active);
      if (typeof (b as HTMLElement).setAttribute === 'function') {
        b.setAttribute('aria-pressed', String(active));
      }
    });
    // Re-render the surah content in the background (async, non-blocking)
    import('../../surah-loader.js')
      .then(({ renderSurah }) => {
        const surahData = state.surahData;
        if (surahData && surahData.number === state.currentSurah) {
          renderSurah(surahData);
        }
      })
      .catch(() => {
        /* noop */
      });
  }

  // Presentation always renders as a clean standalone surface. Remove the
  // reader-only Mushaf class before the overlay appears to prevent CSS leakage.
  document.body.classList.remove('mushaf-active');
  state.presentationMode = true;
  setPresFullscreenRequested(false);
  setBackgroundPickerOpen(false);
  // Sync presentation tajweed with global setting on open
  setPresTajweedEnabled(state.tajweedEnabled);
  // NOTE: presentation styles are a static sheet imported by this module
  // (presentation.css) — no runtime injection needed (CSP: style-src 'self').
  // Wire the overlay controls before the first paint. app.ts also calls
  // initPresentation() from a deferred task (safeLoad with retries), so without
  // this an OK press landing in that window would hit an unwired ⏭/⏮ button
  // and silently do nothing. initPresentation() is idempotent per overlay
  // element, so calling it on every open is safe.
  initPresentation();
  if (dom.presentationOverlay) {
    // CRITICAL: For Android WebView (Capacitor), we use a special CSS class
    // `presentation-visible` that overrides `.hidden { display: none !important }`
    // with `display: flex !important` — this is the ONLY reliable way to make
    // the overlay visible in WebView because inline styles can lose to !important.
    dom.presentationOverlay.classList.remove('hidden');
    dom.presentationOverlay.classList.add('presentation-visible');
    // Also set inline styles as fallback for non-Capacitor browsers
    dom.presentationOverlay.style.display = 'flex';
    dom.presentationOverlay.style.position = 'fixed';
    dom.presentationOverlay.style.inset = '0';
    dom.presentationOverlay.style.zIndex = '99999';
    dom.presentationOverlay.style.width = '100vw';
    dom.presentationOverlay.style.height = '100vh';
    // Background mode is handled by updateDisplay()
    if (state.presBgMode === 'plain') {
      if (document.body.classList.contains('night-mode')) {
        dom.presentationOverlay.classList.remove('pres-light');
      } else {
        dom.presentationOverlay.classList.add('pres-light');
      }
    }
  } else {
    console.error('[Presentation] ERROR: presentationOverlay element not found in DOM!');
  }
  // Set initial tajweed button state
  if (dom.presTajweedBtn) {
    dom.presTajweedBtn.classList.toggle('pres-tajweed-off', !getPresTajweedEnabled());
  }
  document.body.classList.add('presentation-active');
  document.querySelectorAll('.view-mode-btn').forEach((b: Element) => {
    const active = (b as HTMLElement).dataset['mode'] === 'presentation';
    b.classList.toggle('active', active);
    if (typeof (b as HTMLElement).setAttribute === 'function') {
      b.setAttribute('aria-pressed', String(active));
    }
  });
  document.addEventListener('keydown', handleKeyDown);
  // Show controls initially, then auto-hide
  showControls();
  updateDisplay();

  console.warn(
    '[Presentation] openPresentation() completed, overlay display=' +
      (dom.presentationOverlay ? dom.presentationOverlay.style.display : 'element-missing'),
  );
}

export function closePresentation(): void {
  state.presentationMode = false;
  setPresFullscreenRequested(false);
  setBackgroundPickerOpen(false);
  closePresentationSharePreview();
  // Exit fullscreen if active
  if (isFullscreen()) {
    exitFullscreen().catch(() => {
      /* noop */
    });
  }
  if (dom.presentationOverlay) {
    // Remove the presentation-visible class FIRST (it has display: flex !important)
    dom.presentationOverlay.classList.remove('presentation-visible');
    dom.presentationOverlay.classList.add('hidden');
    dom.presentationOverlay.style.display = 'none';
    // Clear all inline positioning styles set by openPresentation
    dom.presentationOverlay.style.position = '';
    dom.presentationOverlay.style.inset = '';
    dom.presentationOverlay.style.zIndex = '';
    dom.presentationOverlay.style.width = '';
    dom.presentationOverlay.style.height = '';
    dom.presentationOverlay.classList.remove(
      'pres-controls-visible',
      'pres-nature',
      'pres-auto',
      'pres-animated',
      'pres-scene',
      'pres-video',
      'pres-light',
    );
    dom.presentationOverlay.style.backgroundImage = '';
    removeAnimatedBgLayer(dom.presentationOverlay);
    removeSceneCanvas(dom.presentationOverlay);
    removePresentationVideo(dom.presentationOverlay);
  }
  if (_hideControlsTimeout) {
    clearTimeout(_hideControlsTimeout);
    _hideControlsTimeout = null;
  }
  document.body.classList.remove('presentation-active');
  document.removeEventListener('keydown', handleKeyDown);
  document.querySelectorAll('.view-mode-btn').forEach((b: Element) => {
    const active = (b as HTMLElement).dataset['mode'] === 'surah';
    b.classList.toggle('active', active);
    if (typeof (b as HTMLElement).setAttribute === 'function') {
      b.setAttribute('aria-pressed', String(active));
    }
  });
}

function handleKeyDown(e: KeyboardEvent): void {
  if (
    (e.target as HTMLElement).tagName === 'INPUT' ||
    (e.target as HTMLElement).tagName === 'TEXTAREA' ||
    (e.target as HTMLElement).tagName === 'SELECT'
  ) {
    return;
  }
  // Any key press shows controls
  showControls();
  if (e.key === 'Escape' && isBackgroundPickerOpen()) {
    e.preventDefault();
    setBackgroundPickerOpen(false, true);
    return;
  }
  switch (e.key) {
    case 'Escape':
      // If in fullscreen, only exit fullscreen — don't close presentation
      if (isFullscreen()) {
        e.preventDefault();
        exitFullscreen().catch(() => {
          /* noop */
        });
      } else {
        closePresentation();
      }
      break;
    case 'ArrowRight':
    case 'ArrowDown':
      if (isTvNavActive()) {
        // TV remote: arrows move focus/the pointer cursor via keyboard.ts.
        // Ayah flipping stays on the dedicated ⏮ ⏭ overlay buttons.
        return;
      }
      e.preventDefault();
      navigateAyah(1);
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      if (isTvNavActive()) {
        // TV remote: arrows move focus/the pointer cursor via keyboard.ts.
        return;
      }
      e.preventDefault();
      navigateAyah(-1);
      break;
    case ' ':
      if (isTvNavActive()) {
        // TV remote: Space/OK activates the focused control via keyboard.ts.
        return;
      }
      e.preventDefault();
      togglePlayPause();
      updatePlayPauseBtn();
      updatePresPlayPauseBtn();
      break;
    default:
      break;
  }
}

/** Handle mouse/touch movement on presentation overlay — show controls. */
function handleOverlayMouseMove(): void {
  showControls();
}

/** Handle fullscreen change event — update button icon and resize canvas. */
function handleFullscreenChange(): void {
  setPresFullscreenRequested(isFullscreen());
  updatePresFullscreenBtn();
  // Rebuild the ayah after the fullscreen state changes so Android receives
  // one continuous Arabic shaping run in fullscreen and restores tajweed on exit.
  if (state.presentationMode) {
    updateDisplay();
  }
  // Resize canvas scene if active
  const overlay = dom.presentationOverlay;
  if (overlay && state.presBgMode === 'scene') {
    const canvas = overlay.querySelector('.pres-canvas-bg') as HTMLCanvasElement | null;
    if (canvas) {
      setTimeout(() => {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
      }, 100);
    }
  }
  if (overlay && state.presBgMode === 'video') {
    syncPresentationVideoPlayback(overlay);
  }
}

/** Re-fit the text on a viewport resize without rebuilding the background. */
function handlePresentationResize(): void {
  if (state.presentationMode) {
    fitPresentationAyahText();
  }
}

export function syncPresentation(): void {
  if (state.presentationMode) {
    updateDisplay();
    updatePresPlayPauseBtn();
  }
}

export function initPresentation(): void {
  // Verify the presentation overlay exists in the DOM
  const overlay = document.getElementById('presentationOverlay');
  if (!overlay) {
    console.error('[Presentation] ERROR: presentationOverlay element not found in DOM!');
    return;
  }
  if (_presentationBoundOverlay === overlay) {
    return;
  }
  console.warn('[Presentation] initPresentation() called');

  initPresentationShare();
  bindPresentationVideoVisibility();
  console.warn('[Presentation] Overlay element found, binding event handlers...');

  if (dom.presentationCloseBtn) {
    dom.presentationCloseBtn.addEventListener('click', closePresentation);
  }
  if (dom.presentationPrevBtn) {
    dom.presentationPrevBtn.addEventListener('click', () => navigateAyah(-1));
  }
  if (dom.presentationNextBtn) {
    dom.presentationNextBtn.addEventListener('click', () => navigateAyah(1));
  }
  if (dom.presentationPrevSurahBtn) {
    dom.presentationPrevSurahBtn.addEventListener('click', () => void navigateSurah(-1));
  }
  if (dom.presentationNextSurahBtn) {
    dom.presentationNextSurahBtn.addEventListener('click', () => void navigateSurah(1));
  }
  dom.presentationOverlay?.addEventListener('click', (e: MouseEvent) => {
    // Don't close on background click when in fullscreen
    const inFs = isFullscreen();
    if (e.target === dom.presentationOverlay && !inFs) {
      closePresentation();
    }
  });

  // Play/Pause button
  if (dom.presPlayPauseBtn) {
    dom.presPlayPauseBtn.addEventListener('click', () => {
      togglePlayPause();
      updatePlayPauseBtn();
      updatePresPlayPauseBtn();
      showControls(); // Reset auto-hide timer
    });
  }

  // Tajweed toggle button (presentation-local)
  if (dom.presTajweedBtn) {
    dom.presTajweedBtn.addEventListener('click', () => {
      togglePresTajweed();
      showControls(); // Reset auto-hide timer
    });
  }

  if (dom.presBackgroundBtn) {
    dom.presBackgroundBtn.addEventListener('click', () => {
      setBackgroundPickerOpen(!isBackgroundPickerOpen());
      syncBackgroundPickerSelection();
      showControls();
    });
  }
  if (dom.presBackgroundPicker) {
    dom.presBackgroundPicker.addEventListener('click', (event: MouseEvent) => {
      const option = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-pres-bg-mode]');
      const mode = option?.dataset['presBgMode'];
      if (!mode) {
        return;
      }
      const scene = option?.dataset['presBgScene'];
      const video = option?.dataset['presBgVideo'];
      if (scene) {
        applyPresBgScene(scene);
      }
      if (video) {
        applyPresBgVideo(video);
      }
      applyPresBgMode(mode as 'plain' | 'nature' | 'animated' | 'scene' | 'video');
      setBackgroundPickerOpen(false, true);
      showControls();
    });
  }

  if (dom.presVideoRetryBtn) {
    dom.presVideoRetryBtn.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
      if (dom.presentationOverlay?.classList.contains('pres-video')) {
        retryPresentationVideoPlayback(dom.presentationOverlay);
      }
      showControls();
    });
  }

  // Fullscreen toggle button
  if (dom.presFullscreenBtn) {
    dom.presFullscreenBtn.addEventListener('click', () => {
      togglePresFullscreen();
      showControls(); // Reset auto-hide timer
    });
  }

  // Mouse/touch movement shows controls
  dom.presentationOverlay?.addEventListener('mousemove', handleOverlayMouseMove);
  dom.presentationOverlay?.addEventListener('touchstart', handleOverlayMouseMove, { passive: true });

  // Fullscreen change event
  document.addEventListener('fullscreenchange', handleFullscreenChange);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
  window.addEventListener('resize', handlePresentationResize);

  _presentationBoundOverlay = overlay;
  console.warn('[Presentation] initPresentation() completed successfully');
}
