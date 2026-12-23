/**
 * The adhkar panel trigger across the lazy-load boundary.
 *
 * reader-events binds a click handler on the adhkar button that loads the
 * adhkar module on first use and opens the panel; the module's
 * wireAdhkarEvents binds the standing toggle listener, and the idle
 * start-up init calls it as well. Each half is unit-tested on its own but
 * never together, and which one runs first depends on when the user clicks.
 *
 * This file runs the real reader-events handler against the real, lazily
 * imported adhkar module to pin the contract: whatever the order, every
 * click on the button toggles the panel exactly once.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { state } from '../state.js';
import { dom } from '../dom.js';
import { bindMiscEvents } from '../events/reader-events.js';

vi.mock('../adhkar-data.js', () => ({
  ADHKAR_DATA: {
    categories: [
      {
        id: 'morning',
        name: 'أذكار الصباح',
        icon: '🌅',
        defaultTime: '06:00',
        defaultDuration: 30,
        items: [{ id: 'm1', text: 'سبحان الله', count: 33, reference: 'متفق عليه' }],
      },
    ],
  },
  getCategoryItems: () => [{ id: 'm1', text: 'سبحان الله', count: 33, reference: 'متفق عليه' }],
  getEffectiveCategory: () => null,
  addCustomAdhkarItem: () => null,
  editAdhkarItem: () => true,
  deleteAdhkarItem: () => undefined,
  restoreAdhkarItem: () => undefined,
  loadAdhkarCustomizations: () => ({ customItems: {}, itemOverrides: {}, hiddenItems: [] }),
  saveAdhkarCustomizations: () => undefined,
  resetAdhkarCustomizations: () => ({ customItems: {}, itemOverrides: {}, hiddenItems: [] }),
}));

vi.mock('../internal-state.js', async (importOriginal) => {
  const actual = (await importOriginal()) as unknown as Record<string, unknown>;
  return {
    ...actual,
    getAdhkarNotificationTimer: vi.fn(() => null),
    setAdhkarNotificationTimer: vi.fn(),
    getAdhkarAudioCtx: vi.fn(() => null),
    setAdhkarAudioCtx: vi.fn(),
    getAdhkarIntervalId: vi.fn(() => null),
    setAdhkarIntervalId: vi.fn(),
    getEditPersonalAdhkarId: vi.fn(() => null),
    setEditPersonalAdhkarId: vi.fn(),
  };
});

vi.mock('../templates.js', () => ({
  adhkarTab: (id: string, name: string, active: boolean) =>
    `<button class="adhkar-tab${active ? ' active' : ''}" data-tab="${id}">${name}</button>`,
  adhkarCategoryTitle: (name: string, icon: string) => `<div class="adhkar-category-title">${icon} ${name}</div>`,
  escapeHtml: (str: string | null | undefined) => String(str ?? ''),
}));

vi.mock('../adhkar-notifications.js', () => ({
  checkAdhkarNotifications: vi.fn(),
  dismissAdhkarNotification: vi.fn(),
  startAdhkarNotificationScheduler: vi.fn(),
  stopAdhkarNotificationScheduler: vi.fn(),
  showAdhkarNotification: vi.fn(),
  renderNotifAdhkarText: vi.fn(),
}));

// A static import is fine here: reader-events' lazy import() resolves to this
// same module instance, so what is exercised is its handler path, not the
// network fetch.
import { initAdhkarState, wireAdhkarEvents } from '../adhkar.js';

/** The panel element must always mirror state.adhkarPanelOpen. */
function expectPanelOpen(open: boolean): void {
  expect(state.adhkarPanelOpen).toBe(open);
  expect(dom.adhkarPanel!.classList.contains('open')).toBe(open);
}

describe('adhkar panel trigger', () => {
  beforeEach(() => {
    state.adhkarPanelOpen = false;
    state.adhkarActiveTab = null;
    delete document.documentElement.dataset['adhkarEventsBound'];
    document.body.innerHTML = '';
    dom.adhkarBtn = document.createElement('button');
    dom.adhkarPanel = document.createElement('div');
    dom.adhkarTabs = document.createElement('div');
    dom.adhkarContent = document.createElement('div');
    dom.adhkarCloseBtn = document.createElement('button');
    initAdhkarState();
  });

  it('keeps toggling when the button is clicked before the module is wired', async () => {
    // Start-up order A: the user reaches the button before the idle init,
    // so reader-events loads the module and opens the panel itself.
    bindMiscEvents();
    dom.adhkarBtn!.click();
    await vi.waitFor(() => expect(document.documentElement.dataset['adhkarEventsBound']).toBe('true'));
    expectPanelOpen(true);

    dom.adhkarBtn!.click();
    expectPanelOpen(false);
    dom.adhkarBtn!.click();
    expectPanelOpen(true);
  });

  it('toggles once per click when the idle init wired the module first', () => {
    // Start-up order B: the idle init ran before the first click.
    wireAdhkarEvents();
    bindMiscEvents();
    dom.adhkarBtn!.click();
    expectPanelOpen(true);
    dom.adhkarBtn!.click();
    expectPanelOpen(false);
  });

  it('binds the standing toggle listener only once across repeated wiring', () => {
    // Both the idle init and the lazy path call wireAdhkarEvents; a second
    // listener would make every click open and close the panel at once.
    wireAdhkarEvents();
    wireAdhkarEvents();
    dom.adhkarBtn!.click();
    expectPanelOpen(true);
    dom.adhkarBtn!.click();
    expectPanelOpen(false);
  });
});
