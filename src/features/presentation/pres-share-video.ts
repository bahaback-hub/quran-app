/**
 * Share-export video pipeline — Alafasy ayah audio + MediaRecorder capture.
 *
 * Split out of presentation-share-export.ts (round 8). Owns the video
 * constants, the quran.com timing fetch, the live background resolution and
 * the frame-painting/recording loop; the blob cache stays in the parent so
 * image and video caches reset together.
 */
import { state } from '../../state.js';
import { dom } from '../../dom.js';
import { PRESENTATION_VIDEO_SRC, getPresentationVideo } from './pres-video.js';
import { QURAN_COM_API_BASE } from '../../external-sources.js';
import {
  drawCover,
  drawFallbackBackground,
  drawShareOverlay,
  drawShareText,
  drawSulaimaniSignature,
  getImageSource,
  loadCorsImage,
  waitForMediaEvent,
} from './pres-share-canvas.js';

export const VIDEO_EXPORT_WIDTH = 1920;
export const VIDEO_EXPORT_HEIGHT = 1080;
export const VIDEO_EXPORT_FPS = 24;
export const VIDEO_EXPORT_BITRATE = 8_000_000;
export const VIDEO_EXPORT_TAIL_MS = 900;
export const VIDEO_AUDIO_END_GUARD_MS = 140;
export const VIDEO_AUDIO_STALL_MS = 12_000;

export interface AlafasyTiming {
  audioUrl: string;
  startSeconds: number;
  endSeconds: number;
}

export async function getAlafasyTiming(): Promise<AlafasyTiming> {
  const ayah = state.surahData?.ayahs?.[state.currentAyahIndex];
  if (!ayah || !state.currentSurah) {
    throw new Error('No current ayah');
  }
  const response = await fetch(
    `${QURAN_COM_API_BASE}/chapter_recitations/${ALAFASY_QURAN_COM_RECITATION_ID}/${state.currentSurah}?segments=true`,
    { credentials: 'omit' },
  );
  if (!response.ok) {
    throw new Error('Alafasy timing service unavailable');
  }
  const payload = (await response.json()) as {
    audio_file?: {
      audio_url?: string;
      timestamps?: Array<{ verse_key?: string; timestamp_from?: number; timestamp_to?: number }>;
    };
  };
  const verseKey = `${state.currentSurah}:${ayah.numberInSurah}`;
  const timing = payload.audio_file?.timestamps?.find((item) => item.verse_key === verseKey);
  const audioUrl = payload.audio_file?.audio_url;
  if (!audioUrl || !timing || !Number.isFinite(timing.timestamp_from) || !Number.isFinite(timing.timestamp_to)) {
    throw new Error('Alafasy timing data unavailable');
  }
  return {
    audioUrl,
    startSeconds: timing.timestamp_from! / 1000,
    endSeconds: timing.timestamp_to! / 1000,
  };
}

/** Reciter id whose ayah audio the video pipeline can use. */
export const ALAFASY_RECITER_ID = 'ar.alafasy';
const ALAFASY_QURAN_COM_RECITATION_ID = 7;

export function pickVideoMimeType(): string {
  const candidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || '';
}

export function drawVideoFrame(
  ctx: CanvasRenderingContext2D,
  background: CanvasImageSource | null,
  width: number,
  height: number,
): void {
  drawFallbackBackground(ctx, width, height);
  if (background) {
    try {
      drawCover(ctx, background, width, height);
    } catch {
      // Keep the fallback if an animated source changes while the video is exporting.
    }
  }
  const ayah = state.surahData?.ayahs?.[state.currentAyahIndex];
  if (!ayah) {
    return;
  }
  drawShareOverlay(ctx, width, height, true);
  drawShareText(ctx, ayah.text, videoReference(), width, height, true);
  drawSulaimaniSignature(ctx, width, height);
}

interface ExportBackground {
  source: CanvasImageSource | null;
  dispose: () => void;
}

function noOpDispose(): void {
  return;
}

function disposeExportVideo(video: HTMLVideoElement): void {
  video.pause();
  video.removeAttribute('src');
  video.load();
}

export async function resolveVideoBackground(): Promise<ExportBackground> {
  const overlay = dom.presentationOverlay;
  const liveVideo = overlay?.querySelector<HTMLVideoElement>('.pres-video-bg');
  if (state.presBgMode === 'video') {
    const exportVideo = document.createElement('video');
    exportVideo.src =
      liveVideo?.currentSrc || liveVideo?.src || getPresentationVideo(state.presBgVideo).src || PRESENTATION_VIDEO_SRC;
    exportVideo.muted = true;
    exportVideo.defaultMuted = true;
    exportVideo.loop = true;
    exportVideo.playsInline = true;
    exportVideo.preload = 'auto';
    exportVideo.load();
    try {
      await waitForMediaEvent(exportVideo, 'canplay');
      if (liveVideo && Number.isFinite(liveVideo.currentTime)) {
        exportVideo.currentTime = liveVideo.currentTime;
        await waitForMediaEvent(exportVideo, 'seeked');
      }
      await exportVideo.play();
      return { source: exportVideo, dispose: () => disposeExportVideo(exportVideo) };
    } catch {
      disposeExportVideo(exportVideo);
      return { source: null, dispose: noOpDispose };
    }
  }
  const sceneCanvas = overlay?.querySelector<HTMLCanvasElement>('.pres-canvas-bg');
  if (state.presBgMode === 'scene' && sceneCanvas) {
    return { source: sceneCanvas, dispose: noOpDispose };
  }
  const source = getImageSource();
  if (!source) {
    return { source: null, dispose: noOpDispose };
  }
  try {
    return { source: await loadCorsImage(source), dispose: noOpDispose };
  } catch {
    return { source: null, dispose: noOpDispose };
  }
}

/** Reference caption for the recorded frame (same format as the image export). */
let _currentReference: () => string = () => '';

/** Injected by presentation-share-export.ts to reuse its localized reference. */
export function setVideoReferenceSource(fn: () => string): void {
  _currentReference = fn;
}

function videoReference(): string {
  return _currentReference();
}
