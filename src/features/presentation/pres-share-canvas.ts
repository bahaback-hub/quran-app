/**
 * Share-export canvas commons — drawing helpers, loaders and export constants
 * shared by the image and video export pipelines.
 *
 * Split out of presentation-share-export.ts (round 8): both pipelines paint
 * the same frame (background + overlay + ayah + reference + signature), so
 * the paint functions and the constants they read live together here.
 */
import { state } from '../../state.js';
import { dom } from '../../dom.js';
import { getAutoBackground, getNatureBgByMood } from './pres-backgrounds.js';

export const PORTRAIT_EXPORT_WIDTH = 1080;
export const PORTRAIT_EXPORT_HEIGHT = 1920;
export const WIDE_EXPORT_WIDTH = 1920;
export const WIDE_EXPORT_HEIGHT = 1080;
export const GOLD = '#d8b25f';
export const SULAIMANI_SIGNATURE = 'المصحف السليماني';

export function getImageSource(): string | null {
  const overlay = dom.presentationOverlay;
  if (!overlay) {
    return null;
  }
  const layer = overlay.querySelector<HTMLElement>('.pres-bg-layer');
  const candidate = layer?.style.backgroundImage || overlay.style.backgroundImage;
  const match = /url\(["']?(.*?)["']?\)/.exec(candidate || '');
  if (match?.[1]) {
    return match[1];
  }
  if (state.presBgMode === 'auto') {
    return getAutoBackground().src;
  }
  if (state.presBgMode === 'singleNature') {
    return getNatureBgByMood(state.presBgNature)?.src || null;
  }
  return null;
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Background image failed to load'));
    image.src = src;
  });
}

export function loadCorsImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Background image failed CORS check'));
    image.src = src;
  });
}

export function waitForMediaEvent(
  media: HTMLMediaElement,
  eventName: 'loadedmetadata' | 'seeked' | 'canplay',
): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSuccess = (): void => {
      cleanup();
      resolve();
    };
    const onError = (): void => {
      cleanup();
      reject(new Error('Audio could not be loaded'));
    };
    const cleanup = (): void => {
      media.removeEventListener(eventName, onSuccess);
      media.removeEventListener('error', onError);
    };
    media.addEventListener(eventName, onSuccess, { once: true });
    media.addEventListener('error', onError, { once: true });
  });
}

export function getShareDimensions(): { width: number; height: number; isWide: boolean } {
  const isWide = state.presBgMode === 'video';
  return {
    width: isWide ? WIDE_EXPORT_WIDTH : PORTRAIT_EXPORT_WIDTH,
    height: isWide ? WIDE_EXPORT_HEIGHT : PORTRAIT_EXPORT_HEIGHT,
    isWide,
  };
}

export function drawCover(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  width: number,
  height: number,
): void {
  const source = image as HTMLImageElement;
  const video = image as HTMLVideoElement;
  const sourceWidth = video.videoWidth || source.naturalWidth || source.width;
  const sourceHeight = video.videoHeight || source.naturalHeight || source.height;
  if (!sourceWidth || !sourceHeight) {
    return;
  }
  const scale = Math.max(width / sourceWidth, height / sourceHeight);
  const drawWidth = sourceWidth * scale;
  const drawHeight = sourceHeight * scale;
  ctx.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
}

export function drawFallbackBackground(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const dark = document.body.classList.contains('night-mode');
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, dark ? '#08101a' : '#f7f0df');
  gradient.addColorStop(0.55, dark ? '#102a35' : '#d8c6a0');
  gradient.addColorStop(1, dark ? '#182122' : '#8c6a48');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
}

export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) {
    lines.push(line);
  }
  return lines;
}

export function drawShareText(
  ctx: CanvasRenderingContext2D,
  ayahText: string,
  reference: string,
  width: number,
  height: number,
  isWide: boolean,
): void {
  const maxTextWidth = isWide ? 800 : 860;
  let fontSize = isWide
    ? ayahText.length > 200
      ? 56
      : ayahText.length > 115
        ? 72
        : 94
    : ayahText.length > 200
      ? 88
      : ayahText.length > 115
        ? 112
        : 140;
  let lines: string[];
  do {
    ctx.font = `${fontSize}px "KFGQPC HAFS Uthmanic Script", "Amiri", "Traditional Arabic", serif`;
    lines = wrapText(ctx, ayahText, maxTextWidth);
    fontSize -= 4;
  } while (lines.length > (isWide ? 6 : 8) && fontSize >= (isWide ? 44 : 64));

  const lineHeight = Math.round(fontSize * 1.72);
  const contentHeight = lines.length * lineHeight;
  const textX = isWide ? Math.round(width * 0.31) : width / 2;
  const startY = (isWide ? Math.round(height * 0.4) : height / 2) - contentHeight / 2 + lineHeight * 0.2;
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `${fontSize}px "KFGQPC HAFS Uthmanic Script", "Amiri", "Traditional Arabic", serif`;
  ctx.fillStyle = '#fffdf6';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
  ctx.shadowBlur = 18;
  for (const [index, line] of lines.entries()) {
    ctx.fillText(line, textX, startY + index * lineHeight, maxTextWidth);
  }

  ctx.shadowBlur = 0;
  ctx.fillStyle = GOLD;
  ctx.font = '500 46px "Amiri", "Traditional Arabic", serif';
  const referenceY = isWide ? Math.min(height - 100, startY + contentHeight + 82) : height - 156;
  ctx.fillText(reference, textX, referenceY, maxTextWidth);
}

export function drawShareOverlay(ctx: CanvasRenderingContext2D, width: number, height: number, isWide: boolean): void {
  if (isWide) {
    const gradient = ctx.createLinearGradient(0, 0, width, 0);
    gradient.addColorStop(0, 'rgba(0, 0, 0, 0.48)');
    gradient.addColorStop(0.48, 'rgba(0, 0, 0, 0.28)');
    gradient.addColorStop(0.72, 'rgba(0, 0, 0, 0.08)');
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0.02)');
    ctx.fillStyle = gradient;
  } else {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
  }
  ctx.fillRect(0, 0, width, height);
}

export function drawSulaimaniSignature(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  ctx.save();
  ctx.direction = 'rtl';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.globalAlpha = 0.42;
  ctx.fillStyle = '#f8f2e5';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
  ctx.shadowBlur = 8;
  ctx.font = `400 ${Math.round(width * 0.021)}px "Amiri", "Traditional Arabic", serif`;
  ctx.fillText(SULAIMANI_SIGNATURE, Math.round(width * 0.035), height - Math.round(height * 0.065));
  ctx.restore();
}
