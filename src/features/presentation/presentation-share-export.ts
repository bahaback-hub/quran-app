/**
 * Share-media export pipeline: blob caches and the public entry points.
 *
 * Round 8 split: the canvas paint helpers live in `pres-share-canvas.ts` and
 * the Alafasy video recording pipeline in `pres-share-video.ts`. This module
 * keeps the image render + the blob caches (image and video reset together)
 * and re-exports the public surface `presentation-share.ts` consumes.
 */
import { __ } from '../../i18n.js';
import { state } from '../../state.js';
import { dom } from '../../dom.js';
import {
  drawCover,
  drawFallbackBackground,
  drawShareOverlay,
  drawShareText,
  drawSulaimaniSignature,
  getShareDimensions,
  getImageSource,
  loadImage,
  waitForMediaEvent,
} from './pres-share-canvas.js';
import {
  ALAFASY_RECITER_ID,
  VIDEO_AUDIO_END_GUARD_MS,
  VIDEO_AUDIO_STALL_MS,
  VIDEO_EXPORT_BITRATE,
  VIDEO_EXPORT_FPS,
  VIDEO_EXPORT_HEIGHT,
  VIDEO_EXPORT_TAIL_MS,
  VIDEO_EXPORT_WIDTH,
  drawVideoFrame,
  getAlafasyTiming,
  pickVideoMimeType,
  resolveVideoBackground,
  setVideoReferenceSource,
} from './pres-share-video.js';

let shareBlob: Blob | null = null;
let shareBlobKey = '';
let sharePreparation: Promise<Blob> | null = null;
let videoBlob: Blob | null = null;
let videoBlobKey = '';
let videoPreparation: Promise<Blob> | null = null;

export type ImageShareResult = 'shared' | 'cancelled' | 'unavailable';
export type VideoShareResult = ImageShareResult;

export function shareImageFilename(): string {
  const layout = state.presBgMode === 'video' ? 'wide' : 'portrait';
  return `quran-${state.currentSurah}-${state.currentAyahIndex + 1}-${layout}.png`;
}

function getShareBlobKey(): string {
  return [
    state.currentSurah,
    state.currentAyahIndex,
    state.presBgMode,
    state.presBgNature,
    document.body.classList.contains('night-mode') ? 'night' : 'light',
  ].join(':');
}

function getVideoBlobKey(): string {
  return [
    state.currentSurah,
    state.currentAyahIndex,
    state.currentReciter,
    state.presBgMode,
    state.presBgNature,
    state.presBgScene,
    state.presBgVideo,
    document.body.classList.contains('night-mode') ? 'night' : 'light',
  ].join(':');
}

/** True when a recorded video exists for the current ayah and presentation settings. */
export function hasReadyVideo(): boolean {
  return Boolean(videoBlob && videoBlobKey === getVideoBlobKey());
}

/** The recorded video only when it still matches the current ayah/settings. */
export function readyVideoBlob(): Blob | null {
  return hasReadyVideo() ? videoBlob : null;
}

/** The prepared PNG, if the image was already rendered for the current ayah. */
export function getPreparedShareBlob(): Blob | null {
  return shareBlob;
}

/** Drop both caches so the next preview re-renders from the live presentation. */
export function resetShareBlobs(): void {
  shareBlob = null;
  shareBlobKey = '';
  videoBlob = null;
  videoBlobKey = '';
}

export function isAlafasyVideoShareAvailable(): boolean {
  return (
    state.currentReciter === ALAFASY_RECITER_ID &&
    typeof window.MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    typeof window.AudioContext !== 'undefined'
  );
}

export function shareVideoFilename(): string {
  return `quran-${state.currentSurah}-${state.currentAyahIndex + 1}-alafasy-hd.webm`;
}

export function isShareCancellation(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const { name = '', message = '' } = error as { name?: string; message?: string };
  return name === 'AbortError' || /cancel(?:led|ed)?|abort/i.test(message);
}

function localizedSurahName(): string {
  const surah = state.surahData;
  if (!surah) {
    return '';
  }
  if (document.documentElement.lang === 'ar' || !document.documentElement.lang) {
    return surah.name;
  }
  return state.surahList.find((entry) => entry.number === state.currentSurah)?.englishName || surah.name;
}

export function currentReference(): string {
  const ayah = state.surahData?.ayahs?.[state.currentAyahIndex];
  if (!ayah) {
    return '';
  }
  return `${localizedSurahName()} — ${__('ayah')} ${ayah.numberInSurah}`;
}

// The video frame painter needs the same localized reference caption; hand it
// over once instead of duplicating the locale logic in pres-share-video.ts.
setVideoReferenceSource(currentReference);

export function syncPresentationVideoShareTrigger(): void {
  const trigger = dom.presVideoShareBtn;
  if (!trigger) {
    return;
  }
  const available = isAlafasyVideoShareAvailable();
  trigger.classList.toggle('hidden', !available);
  trigger.setAttribute('aria-label', __('presentation_share_video'));
  trigger.setAttribute('title', __('presentation_share_video'));
}

export function getPresentationShareActionKind(videoReady: boolean): 'image' | 'video' {
  return videoReady ? 'video' : 'image';
}

async function renderShareImage(): Promise<Blob> {
  const ayah = state.surahData?.ayahs?.[state.currentAyahIndex];
  if (!ayah) {
    throw new Error('No current ayah');
  }
  await document.fonts?.ready;
  const { width, height, isWide } = getShareDimensions();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas unavailable');
  }
  drawFallbackBackground(ctx, width, height);

  const sceneCanvas = dom.presentationOverlay?.querySelector<HTMLCanvasElement>('.pres-canvas-bg');
  if (state.presBgMode === 'scene' && sceneCanvas) {
    drawCover(ctx, sceneCanvas, width, height);
  } else {
    const source = getImageSource();
    if (source) {
      try {
        drawCover(ctx, await loadImage(source), width, height);
      } catch {
        // The refined fallback background keeps sharing available when an image cannot be read.
      }
    }
  }
  drawShareOverlay(ctx, width, height, isWide);
  drawShareText(ctx, ayah.text, currentReference(), width, height, isWide);
  if (isWide) {
    drawSulaimaniSignature(ctx, width, height);
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG export failed'))), 'image/png');
  });
}

export async function ensureShareBlob(): Promise<Blob> {
  const currentKey = getShareBlobKey();
  if (shareBlob && shareBlobKey === currentKey) {
    return shareBlob;
  }
  if (sharePreparation) {
    return sharePreparation;
  }

  const preparation = renderShareImage();
  sharePreparation = preparation;
  try {
    const blob = await preparation;
    if (getShareBlobKey() === currentKey) {
      shareBlob = blob;
      shareBlobKey = currentKey;
    }
    return blob;
  } finally {
    if (sharePreparation === preparation) {
      sharePreparation = null;
    }
  }
}

async function renderShareVideo(onProgress: (percent: number) => void): Promise<Blob> {
  if (!isAlafasyVideoShareAvailable()) {
    throw new Error('Video export unsupported');
  }
  await document.fonts?.ready;
  const timing = await getAlafasyTiming();
  // Quran.com verse timestamps can overlap the first phoneme of the next ayah.
  // Finish slightly before that boundary, then check on every rendered frame.
  const audioEndSeconds = Math.max(timing.startSeconds + 0.25, timing.endSeconds - VIDEO_AUDIO_END_GUARD_MS / 1000);
  const audioDuration = Math.max(0.25, audioEndSeconds - timing.startSeconds);
  const canvas = document.createElement('canvas');
  canvas.width = VIDEO_EXPORT_WIDTH;
  canvas.height = VIDEO_EXPORT_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas unavailable');
  }
  const background = await resolveVideoBackground();
  const audio = document.createElement('audio');
  audio.crossOrigin = 'anonymous';
  audio.preload = 'auto';
  audio.src = timing.audioUrl;
  audio.load();
  await waitForMediaEvent(audio, 'loadedmetadata');
  audio.currentTime = Math.min(timing.startSeconds, Math.max(0, audio.duration - 0.05));
  await waitForMediaEvent(audio, 'seeked');

  const audioContext = new AudioContext();
  const sourceNode = audioContext.createMediaElementSource(audio);
  const recordingDestination = audioContext.createMediaStreamDestination();
  sourceNode.connect(recordingDestination);
  sourceNode.connect(audioContext.destination);
  await audioContext.resume();

  const canvasStream = canvas.captureStream(VIDEO_EXPORT_FPS);
  const stream = new MediaStream([...canvasStream.getVideoTracks(), ...recordingDestination.stream.getAudioTracks()]);
  const mimeType = pickVideoMimeType();
  const recorder = mimeType
    ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: VIDEO_EXPORT_BITRATE, audioBitsPerSecond: 128_000 })
    : new MediaRecorder(stream, { videoBitsPerSecond: VIDEO_EXPORT_BITRATE, audioBitsPerSecond: 128_000 });
  const chunks: BlobPart[] = [];
  let rejectOutput: ((error: Error) => void) | null = null;
  const output = new Promise<Blob>((resolve, reject) => {
    rejectOutput = reject;
    recorder.addEventListener('dataavailable', (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    });
    recorder.addEventListener('error', () => reject(new Error('Video recording failed')), { once: true });
    recorder.addEventListener(
      'stop',
      () => {
        resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
      },
      { once: true },
    );
  });
  let frameId = 0;
  let finished = false;
  let verseAudioEnded = false;
  let tailTimer: number | null = null;
  let stallTimer: number | null = null;
  const stopRecording = (error?: Error): void => {
    if (finished) {
      return;
    }
    finished = true;
    cancelAnimationFrame(frameId);
    if (tailTimer !== null) {
      window.clearTimeout(tailTimer);
    }
    if (stallTimer !== null) {
      window.clearTimeout(stallTimer);
    }
    audio.pause();
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    if (error) {
      rejectOutput?.(error);
    }
  };
  const resetStallTimer = (): void => {
    if (stallTimer !== null) {
      window.clearTimeout(stallTimer);
    }
    stallTimer = window.setTimeout(
      () => stopRecording(new Error('Audio playback stalled during video export')),
      VIDEO_AUDIO_STALL_MS,
    );
  };
  const finishVerseAudio = (): void => {
    if (finished || verseAudioEnded) {
      return;
    }
    verseAudioEnded = true;
    audio.pause();
    onProgress(100);
    tailTimer = window.setTimeout(stopRecording, VIDEO_EXPORT_TAIL_MS);
  };
  const paintFrame = (): void => {
    if (audio.currentTime >= audioEndSeconds) {
      finishVerseAudio();
    }
    drawVideoFrame(ctx, background.source, VIDEO_EXPORT_WIDTH, VIDEO_EXPORT_HEIGHT);
    if (!finished) {
      frameId = requestAnimationFrame(paintFrame);
    }
  };
  audio.addEventListener('timeupdate', () => {
    if (finished) {
      return;
    }
    resetStallTimer();
    const elapsed = Math.max(0, audio.currentTime - timing.startSeconds);
    onProgress(Math.min(100, Math.round((elapsed / audioDuration) * 100)));
    if (audio.currentTime >= audioEndSeconds) {
      finishVerseAudio();
    }
  });
  audio.addEventListener('ended', () => stopRecording(), { once: true });
  audio.addEventListener('error', () => stopRecording(new Error('Audio failed during video export')), { once: true });
  drawVideoFrame(ctx, background.source, VIDEO_EXPORT_WIDTH, VIDEO_EXPORT_HEIGHT);
  recorder.start(500);
  paintFrame();
  resetStallTimer();
  try {
    await audio.play();
  } catch (error) {
    stopRecording(error instanceof Error ? error : new Error('Audio playback could not start'));
  }
  return output.finally(() => {
    cancelAnimationFrame(frameId);
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    sourceNode.disconnect();
    recordingDestination.disconnect();
    stream.getTracks().forEach((track) => track.stop());
    background.dispose();
    void audioContext.close();
  });
}

export async function ensureShareVideo(onProgress: (percent: number) => void): Promise<Blob> {
  const currentKey = getVideoBlobKey();
  if (videoBlob && videoBlobKey === currentKey) {
    return videoBlob;
  }
  if (videoPreparation) {
    return videoPreparation;
  }
  const preparation = renderShareVideo(onProgress);
  videoPreparation = preparation;
  try {
    const blob = await preparation;
    if (getVideoBlobKey() === currentKey) {
      videoBlob = blob;
      videoBlobKey = currentKey;
    }
    return blob;
  } finally {
    if (videoPreparation === preparation) {
      videoPreparation = null;
    }
  }
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('PNG encoding failed'));
    reader.onload = () => {
      const value = typeof reader.result === 'string' ? reader.result : '';
      const base64 = value.split(',', 2)[1];
      if (base64) {
        resolve(base64);
      } else {
        reject(new Error('PNG encoding failed'));
      }
    };
    reader.readAsDataURL(blob);
  });
}

/** Prepare the image while the ayah is on screen, so the click remains a direct
 * user activation for browser and native share sheets. */
export function preparePresentationShareImage(): void {
  void ensureShareBlob().catch((error) => {
    console.warn('[PresentationShare] Failed to prepare image in advance', error);
  });
}
