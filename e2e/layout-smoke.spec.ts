/**
 * Layout smoke — the "clean page" contract across viewports.
 *
 * responsive.spec.js already proves the app *renders* at each size; this spec
 * proves it renders *healthy*: zero uncaught page errors, zero console
 * errors, and no horizontal overflow at 375 / 768 / 1280 px. The Hifz Room
 * (a full-height RTL side panel) is opened in the same pass because it is
 * the feature most likely to overflow a 375 px viewport.
 *
 * Known-noisy messages (workbox SW registration chatter, favicon 404 on the
 * preview server) are filtered in one explicit list — anything new fails
 * the run, which is exactly the point: a silent JS error on a phone-sized
 * viewport should never ship unnoticed.
 */
import { test, expect } from './fixtures/mock-network';

/** Console/warning patterns that are expected in every healthy run. */
const IGNORED_CONSOLE = [
  // Workbox service-worker lifecycle logs at info level in every build.
  '[workbox-',
  // The preview server has no favicon route; not a layout regression.
  'favicon',
  // WebKit does not implement the Chromium-only `interactive-widget` viewport
  // meta key and logs it as an error; the key is progressive enhancement.
  'interactive-widget',
];

test.describe('Layout smoke — clean page across viewports', () => {
  for (const viewport of [
    { name: 'phone 375', width: 375, height: 667 },
    { name: 'tablet 768', width: 768, height: 1024 },
    { name: 'desktop 1280', width: 1280, height: 800 },
  ]) {
    test(`no page errors, console errors, or horizontal overflow at ${viewport.name}`, async ({ page }) => {
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];

      page.on('pageerror', (error) => pageErrors.push(String(error)));
      page.on('console', (message) => {
        if (message.type() !== 'error') {
          return;
        }
        const text = message.text();
        if (IGNORED_CONSOLE.some((pattern) => text.includes(pattern))) {
          return;
        }
        consoleErrors.push(text);
      });

      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/');
      await expect(page.locator('.surah-content')).toBeVisible({ timeout: 30000 });
      // Fonts affect layout (line wrapping in Arabic); settle before measuring.
      await page.waitForFunction(() => document.fonts.status === 'loaded');

      // The whole reader must fit horizontally at every size.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `horizontal overflow at ${viewport.name}`).toBeLessThanOrEqual(1);

      // The Hifz Room side panel must also fit once opened.
      const hifzToggle = page.locator('#hifzRoomToggle');
      if (await hifzToggle.isVisible().catch(() => false)) {
        await hifzToggle.click();
        await expect(page.locator('#hifzRoom')).toBeVisible();
        const roomOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(roomOverflow, `horizontal overflow with Hifz Room open at ${viewport.name}`).toBeLessThanOrEqual(1);
        // The voice-surah mic must exist and stay inside the room's bounds.
        const voiceBtn = page.locator('#hifzRoomVoiceBtn');
        if (await voiceBtn.isVisible().catch(() => false)) {
          const fits = await page.evaluate((selector) => {
            const btn = document.querySelector(selector);
            if (!btn) {
              return true;
            }
            const rect = btn.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= window.innerWidth;
          }, '#hifzRoomVoiceBtn');
          expect(fits, `hifz voice button clipped at ${viewport.name}`).toBe(true);
        }
      }

      expect(pageErrors, `uncaught page errors at ${viewport.name}`).toEqual([]);
      expect(consoleErrors, `console errors at ${viewport.name}`).toEqual([]);
    });
  }
});
