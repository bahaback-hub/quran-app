/**
 * TV remote navigation and the shortcuts that load a module on first use.
 *
 * keyboard.test.ts covers every plain shortcut and the long-press that enters
 * pointer mode. What was never pinned is what the remote does afterwards:
 * whether the arrows move the focus or the pointer (and how fast), how OK
 * behaves once the pointer is on screen, what a Space tap on a control does,
 * that Escape leaves pointer mode and the presentation alone, and that the
 * mushaf and presentation shortcuts reach their lazily loaded modules — or
 * tell the user when the module cannot be loaded.
 *
 * tv-nav and pointer-nav stay real (they own the tvMode / pointerMode state);
 * only the two "move" functions and activateAtCursor are replaced, so the
 * assertions are about which movement was requested, not about jsdom's empty
 * layout boxes.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { state } from '../state.js';
import { dom } from '../dom.js';
import { initKeyboardShortcuts } from '../keyboard.js';
import { togglePlayPause, nextAyah, prevAyah, collapsePlayer } from '../features/audio/audio.js';
import { closeSettings } from '../settings.js';
import { closeFavorites } from '../favorites.js';
import { closeTafsir } from '../tafsir.js';
import { moveTvFocus } from '../tv-nav.js';
import { movePointer, activateAtCursor } from '../pointer-nav.js';
import { moduleLoadFailed } from '../error-boundary.js';
import { toggleMushafMode } from '../features/mushaf/mushaf.js';
import { openPresentation, closePresentation } from '../features/presentation/presentation.js';

vi.mock('../features/audio/audio.js', () => ({
  togglePlayPause: vi.fn(),
  nextAyah: vi.fn(),
  prevAyah: vi.fn(),
  nextSurah: vi.fn(),
  prevSurah: vi.fn(),
  toggleHifdh: vi.fn(),
  toggleRepeat: vi.fn(),
  collapsePlayer: vi.fn(),
}));

vi.mock('../settings.js', () => ({
  toggleNightMode: vi.fn(),
  applyFontSize: vi.fn(),
  closeSettings: vi.fn(),
}));

vi.mock('../favorites.js', () => ({
  toggleFavorite: vi.fn(),
  setBookmark: vi.fn(),
  gotoBookmark: vi.fn(),
  closeFavorites: vi.fn(),
}));

vi.mock('../tafsir.js', () => ({
  toggleTafsir: vi.fn(),
  closeTafsir: vi.fn(),
}));

vi.mock('../features/prayer/prayer.js', () => ({
  stopAzan: vi.fn(),
}));

vi.mock('../error-boundary.js', () => ({
  moduleLoadFailed: vi.fn(),
}));

vi.mock('../tv-nav.js', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('../tv-nav.js');
  return { ...actual, moveTvFocus: vi.fn() };
});

vi.mock('../pointer-nav.js', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('../pointer-nav.js');
  return { ...actual, movePointer: vi.fn(), activateAtCursor: vi.fn() };
});

vi.mock('../features/mushaf/mushaf.js', () => ({
  toggleMushafMode: vi.fn(),
}));
vi.mock('../features/presentation/presentation.js', () => ({
  openPresentation: vi.fn(),
  closePresentation: vi.fn(),
}));

/**
 * Make the next import of a lazily loaded module reject, as it does when the
 * browser cannot fetch the chunk. The module mocks above are cached after
 * their first import, so the registry is cleared and the factory replaced
 * for this one import only.
 */
function failNextLoad(path: string): void {
  vi.resetModules();
  vi.doMock(path, () => {
    throw new Error('chunk load failed');
  });
}

/** Give the module back its working exports after failNextLoad(). */
function restoreLoad(path: string, exports: Record<string, unknown>): void {
  vi.doMock(path, () => exports);
}

// One listener for the whole file: initKeyboardShortcuts adds a new one on
// every call, and a listener per test would fire every shortcut N times.
initKeyboardShortcuts();

/** Long-press that switches pointer mode on or off. */
const OK_LONG_PRESS_MS = 1000;
/** Arrows pressed closer together than this keep accelerating the pointer. */
const POINTER_STREAK_WINDOW_MS = 300;
/** Each test starts a day later than the previous one, so the pointer's
 * acceleration streak never carries over from another test. */
const DAY_MS = 86_400_000;
let clock = Date.UTC(2026, 11, 23);

const ARROWS = ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'] as const;

function keyEvent(
  type: 'keydown' | 'keyup',
  key: string,
  target: EventTarget = document.body,
): ReturnType<typeof vi.fn> {
  const event = new KeyboardEvent(type, { key, bubbles: true });
  Object.defineProperty(event, 'target', { value: target, writable: false });
  // jsdom keeps defaultPrevented false even after preventDefault(), so the
  // call itself is what gets asserted.
  const prevented = vi.fn();
  event.preventDefault = prevented;
  document.dispatchEvent(event);
  return prevented;
}

function keydown(key: string, target?: EventTarget): ReturnType<typeof vi.fn> {
  return keyEvent('keydown', key, target);
}

function keyup(key: string, target?: EventTarget): void {
  keyEvent('keyup', key, target);
}

/** An element in the document that has the focus, as after moveTvFocus. */
function focused<K extends 'button' | 'input' | 'select'>(tag: K): HTMLElement {
  const element = document.createElement(tag);
  document.body.append(element);
  element.focus();
  return element;
}

/** Clicks the element received. */
function clicksOf(element: HTMLElement): string[] {
  const clicks: string[] = [];
  element.addEventListener('click', () => clicks.push('click'));
  return clicks;
}

/** Hold OK on the page text until pointer mode switches on. */
function enterPointerMode(): void {
  keydown('Enter');
  vi.advanceTimersByTime(OK_LONG_PRESS_MS);
  keyup('Enter');
  expect(state.pointerMode).toBe(true);
}

function pointerMoves(): unknown[][] {
  return vi.mocked(movePointer).mock.calls;
}

beforeEach(() => {
  vi.clearAllMocks();
  clock += DAY_MS;
  vi.useFakeTimers();
  vi.setSystemTime(clock);
  state.tvMode = false;
  state.pointerMode = false;
  state.presentationMode = false;
  state.azanPlaying = false;
  dom.player = null;
});

afterEach(() => {
  // End any OK press still pending, so its timer cannot fire in a later test.
  state.tvMode = true;
  keyup('Enter');
  vi.useRealTimers();
  state.tvMode = false;
  state.pointerMode = false;
  document.body.classList.remove('tv-pointer');
  document.body.innerHTML = '';
});

describe('TV remote: arrow keys', () => {
  it('moves the focus between controls instead of flipping pages', () => {
    state.tvMode = true;
    const prevented = ARROWS.map((key) => keydown(key));
    expect(prevented.every((spy) => spy.mock.calls.length === 1)).toBe(true);
    expect(vi.mocked(moveTvFocus).mock.calls).toEqual([['ArrowRight'], ['ArrowLeft'], ['ArrowUp'], ['ArrowDown']]);
    expect(nextAyah).not.toHaveBeenCalled();
    expect(prevAyah).not.toHaveBeenCalled();
  });

  it('moves the pointer rather than the focus while pointer mode is on', () => {
    state.tvMode = true;
    enterPointerMode();
    vi.mocked(moveTvFocus).mockClear();
    for (const key of ARROWS) {
      keydown(key);
    }
    expect(moveTvFocus).not.toHaveBeenCalled();
    expect(pointerMoves().map(([direction]) => direction)).toEqual([...ARROWS]);
  });

  it('speeds the pointer up while the arrows keep coming, then starts over after a pause', () => {
    state.tvMode = true;
    enterPointerMode();
    vi.mocked(movePointer).mockClear();

    keydown('ArrowRight');
    vi.advanceTimersByTime(100);
    keydown('ArrowRight');
    vi.advanceTimersByTime(100);
    keydown('ArrowRight');
    expect(pointerMoves()).toEqual([
      ['ArrowRight', 0],
      ['ArrowRight', 1],
      ['ArrowRight', 2],
    ]);

    vi.advanceTimersByTime(POINTER_STREAK_WINDOW_MS);
    keydown('ArrowRight');
    expect(movePointer).toHaveBeenLastCalledWith('ArrowRight', 0);
  });

  it('leaves Up and Down to the page outside TV mode', () => {
    state.tvMode = false;
    keydown('ArrowUp');
    keydown('ArrowDown');
    expect(moveTvFocus).not.toHaveBeenCalled();
    expect(movePointer).not.toHaveBeenCalled();
  });

  describe('with the focus in a text field', () => {
    it('hands Up and Down to the focus navigation so the remote can leave the field', () => {
      state.tvMode = true;
      const input = focused('input');
      const down = keydown('ArrowDown', input);
      const up = keydown('ArrowUp', input);
      expect(down).toHaveBeenCalledTimes(1);
      expect(up).toHaveBeenCalledTimes(1);
      expect(vi.mocked(moveTvFocus).mock.calls).toEqual([['ArrowDown'], ['ArrowUp']]);
    });

    it('keeps Left and Right for the caret', () => {
      state.tvMode = true;
      const input = focused('input');
      const left = keydown('ArrowLeft', input);
      const right = keydown('ArrowRight', input);
      expect(left).not.toHaveBeenCalled();
      expect(right).not.toHaveBeenCalled();
      expect(moveTvFocus).not.toHaveBeenCalled();
      expect(prevAyah).not.toHaveBeenCalled();
      expect(nextAyah).not.toHaveBeenCalled();
    });

    it('leaves a select to the system picker', () => {
      state.tvMode = true;
      const select = focused('select');
      const down = keydown('ArrowDown', select);
      expect(down).not.toHaveBeenCalled();
      expect(moveTvFocus).not.toHaveBeenCalled();
    });

    it('leaves Enter to the field instead of treating it as OK', () => {
      // The search box submits with Enter; the remote's OK must not turn
      // into play/pause while the user is typing.
      state.tvMode = true;
      const input = focused('input');
      keydown('Enter', input);
      keyup('Enter');
      expect(togglePlayPause).not.toHaveBeenCalled();
      expect(state.pointerMode).toBe(false);
    });
  });
});

describe('TV remote: the OK key', () => {
  it('treats a Space tap on a control as OK and does not enter pointer mode afterwards', () => {
    state.tvMode = true;
    const button = focused('button');
    const clicks = clicksOf(button);

    keydown(' ', button);
    // Space was taken as OK, not as play/pause.
    expect(togglePlayPause).not.toHaveBeenCalled();

    keyup(' ');
    expect(clicks).toEqual(['click']);

    // The release cancelled the pending long-press.
    vi.advanceTimersByTime(OK_LONG_PRESS_MS + 100);
    expect(state.pointerMode).toBe(false);
  });

  it('activates whatever is under the pointer on a tap of OK', () => {
    state.tvMode = true;
    enterPointerMode();

    keydown('Enter');
    keyup('Enter');
    expect(activateAtCursor).toHaveBeenCalledTimes(1);
    expect(state.pointerMode).toBe(true);
  });

  it('leaves pointer mode on a long-press of OK', () => {
    state.tvMode = true;
    enterPointerMode();

    keydown('Enter');
    vi.advanceTimersByTime(OK_LONG_PRESS_MS);
    expect(state.pointerMode).toBe(false);
    expect(document.body.classList.contains('tv-pointer')).toBe(false);

    keyup('Enter');
    expect(activateAtCursor).not.toHaveBeenCalled();
  });

  it('does not activate the covered control when OK is released after a long-press', () => {
    state.tvMode = true;
    const button = focused('button');
    const clicks = clicksOf(button);

    keydown('Enter', button);
    vi.advanceTimersByTime(OK_LONG_PRESS_MS);
    expect(state.pointerMode).toBe(true);

    keyup('Enter');
    expect(clicks).toEqual([]);
  });
});

describe('Escape', () => {
  it('leaves pointer mode first and keeps the open panels, then closes them on the next press', () => {
    state.tvMode = true;
    enterPointerMode();

    keydown('Escape');
    expect(state.pointerMode).toBe(false);
    expect(closeSettings).not.toHaveBeenCalled();
    expect(closeFavorites).not.toHaveBeenCalled();
    expect(closeTafsir).not.toHaveBeenCalled();

    keydown('Escape');
    expect(closeSettings).toHaveBeenCalledTimes(1);
    expect(closeFavorites).toHaveBeenCalledTimes(1);
    expect(closeTafsir).toHaveBeenCalledTimes(1);
  });

  it('lets the presentation handle Escape while it is open', () => {
    state.presentationMode = true;
    keydown('Escape');
    expect(closeSettings).not.toHaveBeenCalled();
    expect(closeFavorites).not.toHaveBeenCalled();
    expect(closeTafsir).not.toHaveBeenCalled();
    expect(collapsePlayer).not.toHaveBeenCalled();
  });
});

describe('shortcuts that load a module on first use', () => {
  beforeEach(() => {
    // The lazy imports need the real event loop.
    vi.useRealTimers();
  });

  it('toggles the mushaf with m or M', async () => {
    keydown('m');
    keydown('M');
    await vi.waitFor(() => expect(toggleMushafMode).toHaveBeenCalledTimes(2));
  });

  it('opens the presentation with p and closes it with the next press', async () => {
    keydown('p');
    await vi.waitFor(() => expect(openPresentation).toHaveBeenCalledTimes(1));

    state.presentationMode = true;
    keydown('P');
    await vi.waitFor(() => expect(closePresentation).toHaveBeenCalledTimes(1));
    expect(openPresentation).toHaveBeenCalledTimes(1);
  });

  it('tells the user when the mushaf cannot be loaded, and tries again on the next press', async () => {
    failNextLoad('../features/mushaf/mushaf.js');
    keydown('m');
    await vi.waitFor(() => expect(moduleLoadFailed).toHaveBeenCalledWith('reading_mode_mushaf', expect.any(Error)));
    expect(toggleMushafMode).not.toHaveBeenCalled();

    restoreLoad('../features/mushaf/mushaf.js', { toggleMushafMode });
    keydown('m');
    await vi.waitFor(() => expect(toggleMushafMode).toHaveBeenCalledTimes(1));
  });

  it('tells the user when the presentation cannot be loaded, and tries again on the next press', async () => {
    failNextLoad('../features/presentation/presentation.js');
    keydown('p');
    await vi.waitFor(() => expect(moduleLoadFailed).toHaveBeenCalledWith('pres_dlg', expect.any(Error)));
    expect(openPresentation).not.toHaveBeenCalled();

    restoreLoad('../features/presentation/presentation.js', { openPresentation, closePresentation });
    keydown('p');
    await vi.waitFor(() => expect(openPresentation).toHaveBeenCalledTimes(1));
  });
});
