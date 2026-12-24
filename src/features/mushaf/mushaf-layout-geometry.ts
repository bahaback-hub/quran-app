/**
 * Mushaf page geometry — measure glyphs and lay out lines/words on a page.
 *
 * Split out of mushaf-renderer.ts (round 8). Layout math is pure: it reads
 * only its arguments and the mushaf constants, never the render state, so
 * the painter (mushaf-renderer.ts) and the highlight overlay consumers stay
 * guaranteed to share the exact same coordinates.
 */
import {
  BOTTOM_OFFSET,
  CANVAS_H,
  CANVAS_W,
  PAD_H,
  PAD_V,
  STD_LINES,
  TOP_OFFSET,
  type MushafLineLayout,
  type PageLineBox,
  type PageWordBox,
} from './mushaf-geometry.js';
import type { PageLayoutData, PageWord } from './mushaf-layout-data.js';

/** The Fatiha page and opening of Al-Baqarah use the compact Madinah Mushaf text block. */
const OPENING_PAGE_TEXT_SCALE = 0.82;
const OPENING_PAGE_WORD_GAP_SCALE = 0.2;

/** Font used for a page when the layout data carries no font map. */
export function getPageFont(pageNum: number, fontMap: Record<string, string> | null | undefined): string {
  return fontMap?.[String(pageNum)] || `QCF4_Hafs_${String(Math.min(47, Math.ceil(pageNum / 13))).padStart(2, '0')}`;
}

interface GlyphMeasure {
  width: number;
  ascent: number;
  descent: number;
}

function measureLine(
  ctx: CanvasRenderingContext2D,
  words: PageWord[],
  pageFont: string,
  fontSize: number,
): GlyphMeasure[] {
  return words.map((w) => {
    const fn = w.font || pageFont;
    ctx.font = `${fontSize}px "${fn}"`;
    const m = ctx.measureText(w.char);
    return {
      width: m.width,
      ascent: typeof m.actualBoundingBoxAscent === 'number' ? m.actualBoundingBoxAscent : 0,
      descent: typeof m.actualBoundingBoxDescent === 'number' ? m.actualBoundingBoxDescent : 0,
    };
  });
}

/**
 * Lay out every line/word of a page using the SAME geometry the painter uses
 * (real measured glyph widths, justified gaps, opening-page centering). This is
 * the single source of truth for coordinates, so the highlight overlay and
 * click hit-testing can never drift away from the painted pixels.
 *
 * The returned array keeps the same index order as `data.lines`.
 */
export function computeMushafLineLayout(
  ctx: CanvasRenderingContext2D,
  data: PageLayoutData,
  pageNum: number,
  pageFont: string,
): MushafLineLayout {
  const lines = data.lines;
  if (!lines || lines.length === 0) {
    return {
      lines: [],
      isOpeningPage: false,
      isShortPage: false,
      stdLineHeight: 0,
      pageFontSize: 0,
      availableW: 0,
      textRight: 0,
    };
  }

  const lineCount = lines.length;
  const usableHeight = CANVAS_H - TOP_OFFSET - BOTTOM_OFFSET - PAD_V;
  const isOpeningPage = pageNum === 1 || pageNum === 2;
  const availableW = (CANVAS_W - PAD_H * 2) * (isOpeningPage ? OPENING_PAGE_TEXT_SCALE : 1);
  const textRight = (CANVAS_W + availableW) / 2;

  const stdLineHeight = usableHeight / STD_LINES;
  const baseFontSize = Math.max(26, Math.min(55, stdLineHeight * 0.85));
  const pageFontSize = baseFontSize * (isOpeningPage ? OPENING_PAGE_TEXT_SCALE : 1);

  const isShortPage = lineCount < STD_LINES;
  const lineSpacing = isShortPage ? (usableHeight - stdLineHeight) / Math.max(1, lineCount - 1) : stdLineHeight;

  const layout: PageLineBox[] = [];

  for (let i = 0; i < lineCount; i++) {
    const line = lines[i];
    if (!line?.words || line.words.length === 0) {
      layout.push({
        y: TOP_OFFSET + i * lineSpacing + (isShortPage ? 0 : stdLineHeight / 2),
        lineHeight: lineSpacing,
        gap: 0,
        totalWidth: 0,
        words: [],
      });
      continue;
    }

    const measures = measureLine(ctx, line.words, pageFont, pageFontSize);
    const totalW = measures.reduce((a: number, x: GlyphMeasure) => a + x.width, 0);
    const widths = measures.map((m) => m.width);
    let maxAscent = 0;
    let maxDescent = 0;
    for (const m of measures) {
      if (m.ascent > maxAscent) {
        maxAscent = m.ascent;
      }
      if (m.descent > maxDescent) {
        maxDescent = m.descent;
      }
    }
    const gap = isOpeningPage
      ? pageFontSize * OPENING_PAGE_WORD_GAP_SCALE
      : line.words.length > 1
        ? (availableW - totalW) / (line.words.length - 1)
        : 0;
    const gapFinal = Math.max(0, gap);
    const totalWidth = totalW + gapFinal * Math.max(0, line.words.length - 1);
    const startX = isOpeningPage ? CANVAS_W / 2 + totalWidth / 2 : textRight;
    const y = TOP_OFFSET + i * lineSpacing + (isShortPage ? 0 : stdLineHeight / 2);

    const words: PageWordBox[] = [];
    let x = startX;
    for (let j = 0; j < line.words.length; j++) {
      const w = line.words[j]!;
      words.push({
        x,
        width: widths[j]!,
        char: w.char,
        font: w.font || pageFont,
        type: w.type,
        verse_key: w.verse_key,
        location: w.location,
        word: w.word,
      });
      x -= widths[j]! + gapFinal;
    }

    layout.push({
      y,
      lineHeight: lineSpacing,
      gap: gapFinal,
      totalWidth,
      words,
      inkAscent: maxAscent,
      inkDescent: maxDescent,
    });
  }

  return { lines: layout, isOpeningPage, isShortPage, stdLineHeight: lineSpacing, pageFontSize, availableW, textRight };
}

/** Compute the measured layout for a page with its actual page font. */
export function computeMushafPageGeometry(
  ctx: CanvasRenderingContext2D,
  data: PageLayoutData,
  pageNum: number,
): MushafLineLayout {
  const pageFont = data?.font || getPageFont(pageNum, null);
  return computeMushafLineLayout(ctx, data, pageNum, pageFont);
}
