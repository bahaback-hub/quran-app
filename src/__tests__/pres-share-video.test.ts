/**
 * Behavioral tests for pres-share-video.ts (split out of
 * presentation-share-export.ts in round 8).
 *
 * jsdom cannot run a real MediaRecorder, so these exercise the units that
 * decide the recording's shape: the quran.com timing fetch (success, missing
 * timestamps, HTTP failure), the MIME negotiation order, the availability
 * probe, and the background resolution matrix (video mode / scene canvas /
 * image source / no source).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockState, mockDom } = vi.hoisted(() => ({
  mockState: {
    currentSurah: 36,
    currentAyahIndex: 0,
    currentReciter: 'ar.alafasy',
    presBgMode: 'plain',
    presBgNature: 'mountains',
    presBgScene: 'stars',
    presBgVideo: 'aurora',
    surahData: {
      ayahs: [{ numberInSurah: 1, text: 'يس' }],
      name: 'يس',
    },
    surahList: [{ number: 36, englishName: 'Yaseen' }],
  } as unknown as Record<string, unknown>,
  mockDom: {
    presentationOverlay: document.createElement('div'),
    presVideoShareBtn: document.createElement('button'),
  },
}));

vi.mock('../state.js', () => ({ state: mockState }));
vi.mock('../dom.js', () => ({ dom: mockDom }));
vi.mock('../i18n.js', () => ({ __: (key: string) => key }));
vi.mock('../external-sources.js', () => ({ QURAN_COM_API_BASE: 'https://api.quran.com/api/v4' }));
vi.mock('../features/presentation/pres-video.js', () => ({
  PRESENTATION_VIDEO_SRC: 'presentations/aurora.mp4',
  getPresentationVideo: vi.fn(() => ({ src: 'presentations/aurora.mp4' })),
}));
vi.mock('../features/presentation/pres-backgrounds.js', () => ({
  getAutoBackground: vi.fn(() => ({ src: 'auto.jpg' })),
  getNatureBgByMood: vi.fn(() => ({ src: 'nature.jpg' })),
}));

import {
  ALAFASY_RECITER_ID,
  getAlafasyTiming,
  pickVideoMimeType,
  resolveVideoBackground,
  drawVideoFrame,
  setVideoReferenceSource,
} from '../features/presentation/pres-share-video.js';

function mockTimingFetch(payload: unknown, ok = true): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve({ ok, json: () => Promise.resolve(payload) })),
  );
}

const ctx = {
  fillRect: vi.fn(),
  createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  measureText: vi.fn(() => ({ width: 80 })),
  drawImage: vi.fn(),
  fillText: vi.fn(),
  save: vi.fn(),
  restore: vi.fn(),
} as unknown as CanvasRenderingContext2D;

beforeEach(() => {
  vi.unstubAllGlobals();
  setVideoReferenceSource(() => 'يس — آية 1');
});

describe('getAlafasyTiming', () => {
  it('returns seconds-normalised timing for the current ayah', async () => {
    mockTimingFetch({
      audio_file: {
        audio_url: 'https://cdn.example/alafasy.mp3',
        timestamps: [{ verse_key: '36:1', timestamp_from: 4000, timestamp_to: 6100 }],
      },
    });
    const timing = await getAlafasyTiming();
    expect(timing.audioUrl).toBe('https://cdn.example/alafasy.mp3');
    expect(timing.startSeconds).toBe(4);
    expect(timing.endSeconds).toBeCloseTo(6.1);
  });

  it('rejects when the verse has no timestamp entry', async () => {
    mockTimingFetch({ audio_file: { audio_url: 'x', timestamps: [{ verse_key: '36:2' }] } });
    await expect(getAlafasyTiming()).rejects.toThrow('Alafasy timing data unavailable');
  });

  it('rejects on a non-ok response', async () => {
    mockTimingFetch({}, false);
    await expect(getAlafasyTiming()).rejects.toThrow('Alafasy timing service unavailable');
  });
});

describe('pickVideoMimeType', () => {
  it('prefers vp9, then vp8, then the plain container', () => {
    vi.stubGlobal(
      'MediaRecorder',
      class {
        static isTypeSupported = vi.fn((t: string) => !t.includes('vp9'));
      },
    );
    expect(pickVideoMimeType()).toBe('video/webm;codecs=vp8,opus');
  });

  it('falls back to an empty string when nothing is supported', () => {
    vi.stubGlobal(
      'MediaRecorder',
      class {
        static isTypeSupported = vi.fn(() => false);
      },
    );
    expect(pickVideoMimeType()).toBe('');
  });
});

describe('resolveVideoBackground', () => {
  it('uses the scene canvas in scene mode', async () => {
    mockState.presBgMode = 'scene';
    const canvas = document.createElement('canvas');
    canvas.className = 'pres-canvas-bg';
    mockDom.presentationOverlay.appendChild(canvas);
    const background = await resolveVideoBackground();
    expect(background.source).toBe(canvas);
    background.dispose();
    canvas.remove();
  });

  it('returns no source when the plain mode has no background image', async () => {
    mockState.presBgMode = 'plain';
    const background = await resolveVideoBackground();
    expect(background.source).toBeNull();
    background.dispose();
  });

  it('exports a dedicated looping video element in video mode', async () => {
    // jsdom resolves media promises, so the happy path completes: the exporter
    // must clone the live background into its own muted, looping video element
    // (never paint straight from the live overlay element).
    mockState.presBgMode = 'video';
    const liveVideo = document.createElement('video');
    liveVideo.className = 'pres-video-bg';
    mockDom.presentationOverlay.appendChild(liveVideo);
    vi.doMock('../features/presentation/pres-share-canvas.js', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../features/presentation/pres-share-canvas.js')>();
      return { ...actual, waitForMediaEvent: vi.fn(() => Promise.resolve()) };
    });
    vi.resetModules();
    const { resolveVideoBackground: resolveLiveVideo } = await import('../features/presentation/pres-share-video.js');
    const background = await resolveLiveVideo();
    const exported = background.source as HTMLVideoElement;
    expect(exported).toBeInstanceOf(HTMLVideoElement);
    expect(exported).not.toBe(liveVideo);
    expect(exported.muted).toBe(true);
    expect(exported.loop).toBe(true);
    expect(exported.playsInline).toBe(true);
    background.dispose(); // disposer pauses and detaches the source
    liveVideo.remove();
    vi.doUnmock('../features/presentation/pres-share-canvas.js');
    vi.resetModules();
  });

  it('returns the loaded image in auto mode', async () => {
    // jsdom never fires Image onload, so the real loader would hang; stub the
    // canvas loader and verify resolveVideoBackground wires the source through.
    mockState.presBgMode = 'auto';
    const fakeImage = {} as HTMLImageElement;
    vi.doMock('../features/presentation/pres-share-canvas.js', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../features/presentation/pres-share-canvas.js')>();
      return { ...actual, loadCorsImage: vi.fn(() => Promise.resolve(fakeImage)) };
    });
    vi.resetModules();
    const { resolveVideoBackground: resolveWithStub } = await import('../features/presentation/pres-share-video.js');
    const background = await resolveWithStub();
    expect(background.source).toBe(fakeImage);
    background.dispose();
    vi.doUnmock('../features/presentation/pres-share-canvas.js');
    vi.resetModules();
  });
});

describe('drawVideoFrame', () => {
  it('paints background, overlay, text and signature with a present ayah', () => {
    mockState.presBgMode = 'plain';
    drawVideoFrame(ctx, null, 1920, 1080);
    expect(ctx.fillText).toHaveBeenCalled();
    expect(ctx.fillRect).toHaveBeenCalled();
  });

  it('skips the text when the ayah is missing', () => {
    const saved = mockState.surahData;
    mockState.surahData = { ayahs: [] };
    (ctx.fillText as ReturnType<typeof vi.fn>).mockClear();
    drawVideoFrame(ctx, null, 1920, 1080);
    expect(ctx.fillText).not.toHaveBeenCalled();
    mockState.surahData = saved;
  });
});

describe('exports', () => {
  it('exposes the Alafasy reciter id the availability probe needs', () => {
    expect(ALAFASY_RECITER_ID).toBe('ar.alafasy');
  });
});
