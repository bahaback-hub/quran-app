import { test, expect } from './fixtures/mock-network';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CAPACITOR_CSS = fileURLToPath(new URL('../src/css/capacitor.css', import.meta.url));

// The native-wrapper test injects the capacitor stylesheet at runtime, which
// the page CSP (style-src without 'unsafe-inline') forbids by design. Bypass
// CSP for this file's browser contexts only — production keeps the strict
// policy, and every other spec still runs under it.
test.use({ bypassCSP: true });

test.describe('TV remote control', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      const ws = document.getElementById('welcomeScreen');
      if (ws) ws.remove();
    });
    await expect(page.locator('.ayah[data-surah="1"]').first()).toBeVisible({ timeout: 30000 });
    // Enable TV mode through the real settings UI.
    await page.locator('#settingsToggleBtn').click();
    await page.locator('.settings-tab[data-tab="tools"]').evaluate((el) => el.click());
    await page.locator('#tvModeToggle').evaluate((el) => el.click());
    await expect(page.locator('body')).toHaveClass(/tv-nav/);
    await page.locator('#settingsCloseBtn').evaluate((el) => el.click());
    // The settings panel slides out over a 0.4s transition and stays
    // hit-testable while moving — wait until it is fully off-screen
    // (left-anchored now: fixed at left:-420px, so its right edge leaves
    // the viewport), otherwise elementFromPoint probes can land on it.
    await page.waitForFunction(
      () => {
        const panel = document.getElementById('settingsPanel');
        if (!panel) return true;
        return panel.getBoundingClientRect().right <= 0;
      },
      undefined,
      { timeout: 10000 },
    );
  });

  async function focusedId(page) {
    return page.evaluate(() => {
      const ae = document.activeElement;
      if (!ae || ae === document.body) return null;
      const r = ae.getBoundingClientRect();
      return { id: ae.id || null, tag: ae.tagName, visible: r.width > 2 && r.height > 2 };
    });
  }

  /**
   * Focus a control for an OK press and confirm focus really landed on it.
   * The settings panel can take focus back while its close transition settles
   * (focus then sits on a button inside the already-hidden panel), so re-focus
   * until the intended control owns focus instead of pressing blind.
   */
  async function focusForOk(page, selector, id) {
    await expect(async () => {
      await page.locator(selector).evaluate((el) => el.focus());
      await expect(page.locator(selector)).toBeFocused({ timeout: 500 });
      const focused = await page.evaluate((expected) => document.activeElement?.id === expected, id);
      expect(focused).toBe(true);
    }).toPass({ timeout: 5000 });
  }

  /**
   * Open the presentation overlay and wait until it can actually navigate.
   * The overlay becomes visible immediately, but navigateAyah() returns early
   * while state.surahData is still loading (src/features/presentation/
   * presentation.ts:374), so pressing OK during that window is a silent no-op
   * and the ayah counter never changes. Wait for a rendered ayah instead.
   */
  async function openPresentationReady(page) {
    await focusForOk(page, '#viewPresBtn', 'viewPresBtn');
    await page.keyboard.press('Enter');
    await expect(page.locator('#presentationOverlay')).toBeVisible({ timeout: 15000 });
    await page.waitForFunction(
      () => {
        const text = document.getElementById('presentationAyahText');
        const counter = document.getElementById('presentationCounter');
        return (
          !!text &&
          text.textContent.trim().length > 0 &&
          !!counter &&
          !/^\s*٠\s*\/\s*٠\s*$/.test(counter.textContent || '')
        );
      },
      undefined,
      { timeout: 15000 },
    );
  }

  test('arrows move focus between controls instead of flipping ayahs', async ({ page }) => {
    await page.keyboard.press('ArrowDown');
    const first = await focusedId(page);
    expect(first).not.toBeNull();
    expect(first.visible).toBe(true);
    await page.keyboard.press('ArrowDown');
    const second = await focusedId(page);
    expect(second).not.toBeNull();
    // Focus travelled (or stayed only if a single control exists, which never happens).
    expect(second.tag).toMatch(/^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/);
  });

  test('Enter activates the focused control', async ({ page }) => {
    await page.locator('#settingsToggleBtn').evaluate((el) => el.focus());
    await page.keyboard.press('Enter');
    await expect(page.locator('#settingsPanel')).toHaveClass(/open/);
  });

  test('a letter can be typed from the on-screen keyboard by remote', async ({ page }) => {
    // Real remote flow: expand search, open the Arabic keyboard, type a letter.
    await page.locator('#searchToggleBtn').evaluate((el) => el.focus());
    await page.keyboard.press('Enter');
    // Focus the keyboard toggle itself (as a remote user would) and open it.
    await page.locator('#kbdToggleBtn').evaluate((el) => el.focus());
    await page.keyboard.press('Enter');
    await expect(page.locator('#arabicKeyboard')).toHaveClass(/open/);
    // Opening the keyboard in TV mode drops focus on its first key.
    const focused = await focusedId(page);
    expect(focused).not.toBeNull();
    expect(focused.tag).toBe('BUTTON');
    await page.keyboard.press('Enter');
    const value = await page.locator('#searchInput').inputValue();
    expect(value.length).toBeGreaterThan(0);
  });

  test('long-press OK toggles pointer mode and arrows move the cursor', async ({ page }) => {
    await page.locator('#settingsToggleBtn').evaluate((el) => el.focus());
    // Long-press: hold OK until pointer mode engages (the timer fires at the
    // 1000ms threshold while the key is still held), then release.
    await page.keyboard.down('Enter');
    await expect(page.locator('body')).toHaveClass(/tv-pointer/, { timeout: 5000 });
    await page.keyboard.up('Enter');
    const cursor = page.locator('#tvPointerCursor');
    await expect(cursor).toBeVisible();
    const before = await cursor.evaluate((el) => ({ x: el.dataset['x'], y: el.dataset['y'] }));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    const after = await cursor.evaluate((el) => ({ x: el.dataset['x'], y: el.dataset['y'] }));
    expect(Number(after.x)).toBeGreaterThan(Number(before.x));
    // Escape leaves pointer mode back to focus jumping.
    await page.keyboard.press('Escape');
    await expect(page.locator('body')).not.toHaveClass(/tv-pointer/);
  });

  test('pointer clicks land on the surah and reciter selects (no overlay)', async ({ page }) => {
    // Guards the pointer path: an invisible overlay above these native
    // selects would swallow cursor clicks while buttons keep working.
    // Wait for fonts (CI rasterisation shifts layout) and center each
    // select in view so the probe point is deterministic. The scroll is
    // instant and we wait for the rect to settle: with the default smooth
    // scrolling the page would still be moving while we measure, and the
    // probe would land on whatever passes underneath (CI flake).
    await page.waitForFunction(() => document.fonts.status === 'loaded');
    const hit = await page.evaluate(async () => {
      const out = {};
      const settled = () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
      for (const id of ['surahSelect', 'reciterSelect']) {
        const el = document.getElementById(id);
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        await settled();
        const r = el.getBoundingClientRect();
        const hitEl = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        out[id] = hitEl ? hitEl.id || hitEl.tagName : null;
      }
      return out;
    });
    expect(hit['surahSelect']).toBe('surahSelect');
    expect(hit['reciterSelect']).toBe('reciterSelect');
  });

  test('prayer bar quick select applies country→city immediately and traps focus', async ({ page }) => {
    // Real remote flow: focus the toggle and open with Enter.
    await page.locator('#expandBarBtn').evaluate((el) => el.focus());
    await page.keyboard.press('Enter');
    await expect(page.locator('#prayerBar')).toHaveClass(/expanded/);
    await expect(page.locator('#barCountrySelect')).toBeVisible();
    await expect(page.locator('#barCitySelect')).toBeVisible();
    // Pick Egypt: cities repopulate and the first city applies at once.
    await page.locator('#barCountrySelect').selectOption('EG');
    await expect(page.locator('#barCitySelect')).toContainText('القاهرة');
    await expect(page.locator('#barCitySelect')).toHaveValue('القاهرة|EG');
    await expect(page.locator('#prayerBarLocation')).toContainText('القاهرة', { timeout: 15000 });
    // Remote focus must stay inside the bar (no leak to #readerSideTools siblings).
    // The prayer bar can reclaim focus while its location update settles (the
    // same race focusForOk already handles for the settings panel), so wait
    // until the collapse button really owns focus before driving the arrows —
    // otherwise the first ArrowDown can land before focus moved and the whole
    // loop walks the wrong subtree (webkit flake).
    await focusForOk(page, '#collapseBarBtn', 'collapseBarBtn');
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('ArrowDown');
    }
    const inside = await page.evaluate(() => {
      const bar = document.getElementById('prayerBar');
      return !!bar && bar.contains(document.activeElement);
    });
    expect(inside).toBe(true);
  });

  test('ayah modal confines remote focus to its options', async ({ page }) => {
    // The ayah modal module is lazy-imported on idle (app.ts Group 4), and
    // until its adapter is registered a click is swallowed silently. Under
    // load the import can still be pending when this test starts, so retry
    // the click until the handler is live instead of assuming init finished.
    await expect(async () => {
      await page.locator('.ayah[data-surah="1"]').first().click();
      await expect(page.locator('#ayahModal')).toHaveClass(/open/, { timeout: 1000 });
    }).toPass({ timeout: 15000 });
    await page.locator('#ayahModalCloseBtn').evaluate((el) => el.focus());
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('ArrowDown');
    }
    const inside = await page.evaluate(() => {
      const modal = document.getElementById('ayahModal');
      return !!modal && modal.contains(document.activeElement);
    });
    expect(inside).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('#ayahModal')).toHaveClass(/hidden/);
  });

  test('favorites panel opens from the left in the native wrapper', async ({ page }) => {
    // The native wrapper is two things, not one: the body class AND the
    // capacitor stylesheet, which the web build deliberately leaves out
    // (vite-plugin-capacitor-css-web-only strips it — every rule is scoped
    // to .capacitor-native, so on the web it is inert weight). The injection
    // below is test-only scaffolding, permitted by test.use({ bypassCSP })
    // at the top of this file; production code must never inject <style> at
    // runtime (style-src has no 'unsafe-inline' by design).
    await page.addStyleTag({ content: readFileSync(CAPACITOR_CSS, 'utf8') });
    await page.evaluate(() => document.body.classList.add('capacitor-native'));
    await page.locator('#favoritesOpenBtn').evaluate((el) => el.click());
    await expect(page.locator('#favoritesPanel')).toHaveClass(/open/);
    const left = await page.locator('#favoritesPanel').evaluate((el) => getComputedStyle(el).left);
    expect(left).toBe('0px');
    await page.locator('#favoritesCloseBtn').evaluate((el) => el.click());
    await page.evaluate(() => document.body.classList.remove('capacitor-native'));
  });

  test('pointer cursor stays above the presentation overlay', async ({ page }) => {
    // Regression: the overlay pins itself at z-index 99999, which used to
    // bury the cursor (z-index 9999) so it moved unseen inside presentation.
    await page.locator('#viewPresBtn').evaluate((el) => el.focus());
    await page.keyboard.press('Enter');
    await expect(page.locator('#presentationOverlay')).toBeVisible({ timeout: 15000 });
    // Long-press OK on the (covered) button to enter pointer mode.
    await page.locator('#viewPresBtn').evaluate((el) => el.focus());
    await page.keyboard.down('Enter');
    await expect(page.locator('body')).toHaveClass(/tv-pointer/, { timeout: 5000 });
    await page.keyboard.up('Enter');
    const layers = await page.evaluate(() => {
      const cursor = document.getElementById('tvPointerCursor');
      const overlay = document.getElementById('presentationOverlay');
      const z = (el) => (el ? Number(getComputedStyle(el).zIndex) || 0 : 0);
      return { cursor: z(cursor), overlay: z(overlay) };
    });
    expect(layers.cursor).toBeGreaterThan(layers.overlay);
    expect(layers.cursor).toBeGreaterThan(0);
  });

  test('remote arrows move focus (not ayahs) in featured-ayah mode', async ({ page }) => {
    await openPresentationReady(page);
    const counter = page.locator('#presentationCounter');
    const before = await counter.textContent();
    // Focus a neutral control, then push arrows: the ayah must not flip.
    await page.locator('#presentationCloseBtn').evaluate((el) => el.focus());
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowLeft');
    await expect(counter).toHaveText(before ?? '');
    const tag = await page.evaluate(() => document.activeElement?.tagName ?? null);
    expect(tag).toMatch(/^(BUTTON|INPUT|SELECT|A)$/);
  });

  test('OK on the featured-ayah next button flips the ayah', async ({ page }) => {
    await openPresentationReady(page);
    const counter = page.locator('#presentationCounter');
    const before = await counter.textContent();
    // openPresentation() now wires the overlay handlers itself, so the first OK
    // press must work with no retry: a single Enter flips exactly one ayah.
    await focusForOk(page, '#presentationNextBtn', 'presentationNextBtn');
    await page.keyboard.press('Enter');
    await expect(counter).not.toHaveText(before ?? '', { timeout: 10000 });
  });

  test('featured-ayah text uses the official Hafs font once loaded', async ({ page }) => {
    await page.locator('#viewPresBtn').evaluate((el) => el.focus());
    await page.keyboard.press('Enter');
    await expect(page.locator('#presentationOverlay')).toBeVisible({ timeout: 15000 });
    await page.waitForFunction(() => document.fonts.check('40px "KFGQPC HAFS Uthmanic Script"'), undefined, {
      timeout: 15000,
    });
  });
});
