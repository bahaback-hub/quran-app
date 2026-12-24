/**
 * Ayah-modal audio cluster — reciter select, per-ayah player, download.
 *
 * Split out of ayah-modal.ts (round 8). The audio code needs the modal's DOM
 * map (M) and the "current ayah" reference, both owned by ayah-modal.ts, so
 * they are injected once via initModalAudio() instead of being re-derived.
 */
import { state } from '../../state.js';
import { showToast } from '../../ui.js';
import { qariOption } from '../../templates.js';
import { CONFIG } from '../../config.js';
import { RECITERS, getReciterById, buildAudioUrl, getReciterDisplayName } from '../../reciters.js';
import { apiFetch } from '../../api-client.js';
import { __ } from '../../i18n.js';
import { setTrustedHtml } from '../../safe-html.js';

/** Reciter entry shape. */
export interface ReciterEntry {
  id: string;
  name: string;
  source: 'api' | 'mp3quran';
  server?: string;
}

/** The slice of the ayah-modal DOM map the audio cluster touches. */
export interface AudioDomMap {
  ayahModalQariSelect: HTMLSelectElement | null;
  ayahModalPlayBtn: HTMLElement | null;
  ayahModalAudioCurrent: HTMLElement | null;
  ayahModalAudioSlider: HTMLInputElement | null;
  ayahModalAudioDuration: HTMLElement | null;
  ayahModalRepeatChk: HTMLInputElement | null;
  ayahModalDownloadBtn: HTMLElement | null;
  ayahModalAudioPlayer: HTMLAudioElement | null;
}

/** Current-ayah accessor injected by ayah-modal.ts (its `current` is module-private). */
export interface CurrentAyah {
  surah: number;
  ayah: number;
  text: string;
  surahName: string;
  index: number;
}

let M: AudioDomMap = {} as AudioDomMap;
let getCurrent: () => CurrentAyah | null = () => null;

let ayahAudios: string[] = [];

let audioLoadSurah: number | null = null;

/** Inject the DOM map + current-ayah accessor. Called once by initAyahModal(). */
export function initModalAudio(domMap: AudioDomMap, currentGetter: () => CurrentAyah | null): void {
  M = domMap;
  getCurrent = currentGetter;
}

export function populateQaris(): void {
  if (!M.ayahModalQariSelect) {
    return;
  }
  setTrustedHtml(
    M.ayahModalQariSelect,
    RECITERS.map((r: ReciterEntry) => qariOption(r.id, getReciterDisplayName(r))).join(''),
  );
}

async function ensureModalAudio(): Promise<void> {
  const current = getCurrent();
  if (!current) {
    return;
  }
  const reciterId: string = M.ayahModalQariSelect?.value || CONFIG.DEFAULT_RECITER;
  if (audioLoadSurah === current.surah && ayahAudios.length) {
    return;
  }
  const reciterInfo: ReciterEntry = getReciterById(reciterId) as ReciterEntry;
  if (reciterInfo.source === 'mp3quran') {
    ayahAudios = [buildAudioUrl(reciterInfo, current.surah)!];
    audioLoadSurah = current.surah;
    return;
  }
  try {
    const d: import('../../types.js').QuranApiResponse<{ ayahs: { audio: string }[] }> = await apiFetch(
      `/surah/${current.surah}/${reciterId}`,
      { silent: true },
    );
    if (d?.data?.ayahs) {
      ayahAudios = d.data.ayahs.map((a: { audio: string }) => a.audio);
      audioLoadSurah = current.surah;
    }
  } catch {
    ayahAudios = [];
    audioLoadSurah = null;
  }
}

export function toggleModalAudio(): void {
  const current = getCurrent();
  if (!current) {
    return;
  }
  const player: HTMLAudioElement | null = M.ayahModalAudioPlayer;
  if (!player) {
    return;
  }
  if (!player.paused) {
    player.pause();
    M.ayahModalPlayBtn!.textContent = __('ayah_modal_play');
    return;
  }

  // Use existing state audio if same surah is loaded
  const cur = current; // capture to satisfy TS null check after early return above
  const surahData = state.surahData as Record<string, unknown> | null;
  if (surahData?.['number'] === cur!.surah && state.ayahsAudios?.length) {
    // Find surah-internal index instead of using absolute Quran index
    const surahAyahs = (surahData as Record<string, unknown[]>)['ayahs'];
    let surahInternalIdx = -1;
    if (Array.isArray(surahAyahs)) {
      surahInternalIdx = surahAyahs.findIndex(
        (a: unknown) => (a as Record<string, unknown>)?.['numberInSurah'] === cur!.ayah,
      );
    }
    const audioIdx = surahInternalIdx >= 0 ? surahInternalIdx : cur!.ayah - 1;
    const url: string | undefined = state.ayahsAudios[audioIdx];
    if (url) {
      player.src = url;
      player
        .play()
        .then(() => {
          M.ayahModalPlayBtn!.textContent = __('ayah_modal_pause');
        })
        .catch(() => showToast(__('audio_error'), 'error'));
      return;
    }
  }

  ensureModalAudio().then(() => {
    const current = getCurrent();
    if (!current) {
      return;
    }
    // Use the ayah's 1-based number to index into ayahAudios (sorted by ayah order).
    // ayahAudios[0] would always play the first ayah of the surah, regardless of
    // which ayah the user opened the modal for.
    const audioIdx = Math.max(0, current.ayah - 1);
    const url: string | undefined = ayahAudios[audioIdx];
    if (!url) {
      showToast(__('no_audio_ayah'), 'error');
      return;
    }
    player.src = url;
    player
      .play()
      .then(() => {
        M.ayahModalPlayBtn!.textContent = __('ayah_modal_pause');
      })
      .catch(() => showToast(__('audio_error'), 'error'));
  });
}

export function pauseModalAudio(): void {
  const player: HTMLAudioElement | null = M.ayahModalAudioPlayer;
  if (player) {
    player.pause();
    M.ayahModalPlayBtn!.textContent = __('ayah_modal_play');
  }
}

export function resetAudio(): void {
  const player: HTMLAudioElement | null = M.ayahModalAudioPlayer;
  const slider: HTMLInputElement | null = M.ayahModalAudioSlider;
  if (player) {
    player.pause();
    player.removeAttribute('src');
    player.load();
  }
  M.ayahModalPlayBtn!.textContent = __('ayah_modal_play');
  M.ayahModalAudioCurrent!.textContent = '0:00';
  M.ayahModalAudioDuration!.textContent = '0:00';
  if (slider) {
    slider.value = '0';
    slider.max = '100';
  }
  audioLoadSurah = null;
  ayahAudios = [];
}

export function onAudioTime(): void {
  const p: HTMLAudioElement | null = M.ayahModalAudioPlayer;
  const slider: HTMLInputElement | null = M.ayahModalAudioSlider;
  if (!p || !p.duration) {
    return;
  }
  M.ayahModalAudioCurrent!.textContent = formatTime(p.currentTime);
  if (slider) {
    slider.value = String(Math.floor(p.currentTime));
  }
}

export function onAudioEnded(): void {
  const player: HTMLAudioElement | null = M.ayahModalAudioPlayer;
  const chk: HTMLInputElement | null = M.ayahModalRepeatChk;
  M.ayahModalPlayBtn!.textContent = __('ayah_modal_play');
  if (chk?.checked && player) {
    player.currentTime = 0;
    player.play().catch(() => {
      /* noop */
    });
  }
}

export function formatTime(secs: number): string {
  if (!secs || !isFinite(secs)) {
    return '0:00';
  }
  const m: number = Math.floor(secs / 60);
  const s: number = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function downloadModalAyah(): void {
  const current = getCurrent();
  if (!current) {
    return;
  }
  const player: HTMLAudioElement | null = M.ayahModalAudioPlayer;
  if (!player || !player.src) {
    showToast(__('play_ayah_first'), 'error');
    return;
  }
  const a: HTMLAnchorElement = document.createElement('a');
  a.href = player.src;
  a.download = `ayah-${current.surah}-${current.ayah}.mp3`;
  a.click();
}
