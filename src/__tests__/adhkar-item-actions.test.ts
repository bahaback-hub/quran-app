/**
 * Item actions of the adhkar panel: the delegated buttons the category view
 * renders (edit / delete / copy / add / reset-to-defaults), the add-edit
 * dialog's validation and dismissal paths, and the Notification permission
 * flow behind the enable toggle.
 *
 * The counter and reset happy paths live in adhkar-coverage.test.ts. This
 * file covers the alternate and error paths: unknown ids, blank input, a
 * declined permission, and a missing Clipboard API.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { state } from '../state.js';
import { dom } from '../dom.js';
import { storage } from '../storage.js';
import { showToast } from '../ui.js';

// The data layer is the only seam these tests need: the panel must react to
// what it is handed (a new item, a rejection, a missing item), not to how
// customizations are persisted.
const dataLayer = vi.hoisted(() => {
  const categories = [
    {
      id: 'morning',
      name: 'أذكار الصباح',
      icon: '🌅',
      defaultTime: '06:00',
      defaultDuration: 30,
      items: [
        { id: 'm1', text: 'سبحان الله', count: 33, reference: 'متفق عليه' },
        { id: 'custom_1', text: 'لا حول ولا قوة إلا بالله', count: 3, reference: '' },
        { id: 'm0', text: 'ذكر بلا عدد', count: 0, reference: '' },
      ],
    },
    {
      id: 'evening',
      name: 'أذكار المساء',
      icon: '🌆',
      defaultTime: '18:00',
      defaultDuration: 30,
      items: [{ id: 'e1', text: 'آية الكرسي', count: 1, reference: 'البقرة 255' }],
    },
  ];
  return {
    categories,
    addCustomAdhkarItem: vi.fn(),
    editAdhkarItem: vi.fn(),
    deleteAdhkarItem: vi.fn(),
    resetAdhkarCustomizations: vi.fn(),
  };
});

vi.mock('../adhkar-data.js', () => {
  const category = (id: string) => dataLayer.categories.find((candidate) => candidate.id === id);
  return {
    ADHKAR_DATA: { categories: dataLayer.categories },
    getCategoryItems: (categoryId: string) => [...(category(categoryId)?.items ?? [])],
    getEffectiveCategory: (categoryId: string) => {
      const found = category(categoryId);
      return found ? { ...found } : null;
    },
    addCustomAdhkarItem: dataLayer.addCustomAdhkarItem,
    editAdhkarItem: dataLayer.editAdhkarItem,
    deleteAdhkarItem: dataLayer.deleteAdhkarItem,
    restoreAdhkarItem: () => undefined,
    loadAdhkarCustomizations: () => ({ customItems: {}, itemOverrides: {}, hiddenItems: [] }),
    saveAdhkarCustomizations: () => undefined,
    resetAdhkarCustomizations: dataLayer.resetAdhkarCustomizations,
  };
});

// The global setup mock only exposes resetInternalState; the adhkar module
// reads a few timers through the real accessors.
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

import { toggleAdhkarPanel, wireAdhkarEvents, renderAdhkarSettingsList } from '../adhkar.js';
import { dismissAdhkarNotification } from '../adhkar-notifications.js';

/* ===================== HELPERS ===================== */

/** Create a complete default adhkar settings object for tests. */
function createTestSettings(overrides: Record<string, unknown> = {}) {
  return {
    adhkar_enabled: false,
    adhkar_sound: false,
    _resetDate: new Date().toDateString(),
    personal_adhkar: [] as Array<{ id: string; text: string; count: number; time: string | null; duration: number }>,
    morning: { enabled: true, time: '06:00', duration: 30 },
    evening: { enabled: true, time: '18:00', duration: 30 },
    item_m1: 0,
    item_custom_1: 0,
    item_e1: 0,
    ...overrides,
  };
}

/** Set up all dom elements needed by the adhkar module. */
function setupDOM() {
  dom.adhkarBtn = document.createElement('button');
  dom.adhkarPanel = document.createElement('div');
  dom.adhkarCloseBtn = document.createElement('button');
  dom.adhkarTabs = document.createElement('div');
  dom.adhkarContent = document.createElement('div');
  dom.adhkarEnabledToggle = document.createElement('input');
  dom.adhkarSoundToggle = document.createElement('input');
  dom.adhkarSettingsList = document.createElement('div');
  dom.adhkarNotification = document.createElement('div');
  dom.adhkarNotifIcon = document.createElement('div');
  dom.adhkarNotifTitle = document.createElement('div');
  dom.adhkarNotifText = document.createElement('div');
  dom.adhkarNotifProgress = document.createElement('div');
  dom.adhkarNotifShareBtn = document.createElement('button');
  dom.adhkarNotifOpenBtn = document.createElement('button');
  dom.adhkarNotifDismissBtn = document.createElement('button');
  dom.adhkarAddOverlay = document.createElement('div');
  dom.adhkarAddCloseBtn = document.createElement('button');
  dom.adhkarAddText = document.createElement('input');
  dom.adhkarAddCount = document.createElement('input');
  dom.adhkarAddTime = document.createElement('input');
  dom.adhkarAddDuration = document.createElement('input');
  dom.adhkarAddSaveBtn = document.createElement('button');
  // switchAdhkarTab looks the tabs up through document.querySelectorAll.
  document.body.appendChild(dom.adhkarTabs!);
  document.body.appendChild(dom.adhkarContent!);
}

/**
 * jsdom has neither navigator.clipboard nor document.execCommand, so the
 * stubs below are own properties; deleting them restores the clean state.
 */
function restoreBrowserStubs() {
  delete (navigator as { clipboard?: unknown }).clipboard;
  delete (document as { execCommand?: unknown }).execCommand;
}

/** Reset state and dom before each test. */
function resetAll() {
  state.adhkarSettings = null;
  state.adhkarPanelOpen = false;
  state.adhkarActiveTab = null;
  document.body.innerHTML = '';
  delete document.documentElement.dataset['adhkarEventsBound'];
  setupDOM();
  dataLayer.addCustomAdhkarItem.mockReset();
  dataLayer.editAdhkarItem.mockReset();
  dataLayer.editAdhkarItem.mockReturnValue(true);
  dataLayer.deleteAdhkarItem.mockReset();
  dataLayer.resetAdhkarCustomizations.mockReset();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  restoreBrowserStubs();
}

/** Open the panel on the default (morning) tab with the given settings. */
function openPanel(overrides: Record<string, unknown> = {}): void {
  state.adhkarSettings = createTestSettings(overrides);
  toggleAdhkarPanel();
}

/** Click a rendered `[data-action]` button, optionally for one item. */
function clickAction(action: string, itemId?: string): void {
  const selector = itemId ? `[data-action="${action}"][data-item-id="${itemId}"]` : `[data-action="${action}"]`;
  const button = dom.adhkarContent!.querySelector<HTMLElement>(selector);
  expect(button, `no button matches ${selector}`).not.toBeNull();
  button!.click();
}

/** The add-edit dialog and its controls, asserting that it is open. */
function itemDialog() {
  const dialog = document.getElementById('adhkarItemDialog');
  expect(dialog, 'the item dialog should be open').not.toBeNull();
  const buttons = dialog!.querySelectorAll('button');
  return {
    title: dialog!.querySelector('h3')!,
    text: dialog!.querySelector('textarea')!,
    count: dialog!.querySelector<HTMLInputElement>('input[type="number"]')!,
    reference: dialog!.querySelector<HTMLInputElement>('input[type="text"]')!,
    cancel: buttons[0]!,
    save: buttons[1]!,
  };
}

/** The cancel / confirm buttons of a confirmation dialog, asserting it is open. */
function confirmDialog(id: string) {
  const dialog = document.getElementById(id);
  expect(dialog, `${id} should be open`).not.toBeNull();
  const buttons = dialog!.querySelectorAll('button');
  return { cancel: buttons[0]!, confirm: buttons[1]! };
}

/** Let a resolved promise's callbacks (and their timers) run. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Replace navigator.clipboard; `undefined` models a browser without the API. */
function stubClipboard(writeText?: ReturnType<typeof vi.fn>): void {
  Object.defineProperty(navigator, 'clipboard', {
    value: writeText ? { writeText } : undefined,
    configurable: true,
    writable: true,
  });
}

/** Replace document.execCommand and return the spy. */
function stubExecCommand(impl?: () => void): ReturnType<typeof vi.fn> {
  const execCommand = vi.fn(impl);
  Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true, writable: true });
  return execCommand;
}

/** Replace the Notification global; `outcome` is what requestPermission settles with. */
function stubNotification(permission: string, outcome: 'granted' | 'denied' | Error): ReturnType<typeof vi.fn> {
  const requestPermission = vi.fn();
  if (outcome instanceof Error) {
    requestPermission.mockRejectedValue(outcome);
  } else {
    requestPermission.mockResolvedValue(outcome);
  }
  vi.stubGlobal('Notification', { permission, requestPermission });
  return requestPermission;
}

/* ===================== ITEM ACTION BUTTONS ===================== */

describe('item action buttons', () => {
  beforeEach(resetAll);

  it('opens the edit dialog prefilled with the item text, count and reference', () => {
    openPanel();
    clickAction('edit-item', 'm1');
    const dialog = itemDialog();
    expect(dialog.title.textContent).toBe('adhkar_edit_item');
    expect(dialog.text.value).toBe('سبحان الله');
    expect(dialog.count.value).toBe('33');
    expect(dialog.reference.value).toBe('متفق عليه');
  });

  it('saves the edited text, count and reference', () => {
    openPanel();
    clickAction('edit-item', 'm1');
    const dialog = itemDialog();
    dialog.text.value = '  لا إله إلا الله  ';
    dialog.count.value = '10';
    dialog.reference.value = 'صحيح البخاري';
    dialog.save.click();
    expect(dataLayer.editAdhkarItem).toHaveBeenCalledWith('m1', 'morning', {
      text: 'لا إله إلا الله',
      count: 10,
      reference: 'صحيح البخاري',
    });
    expect(showToast).toHaveBeenCalledWith('adhkar_edited', 'success');
    expect(document.getElementById('adhkarItemDialog')).toBeNull();
  });

  it('refuses to save a blank text and keeps the dialog open', () => {
    openPanel();
    clickAction('edit-item', 'm1');
    const dialog = itemDialog();
    dialog.text.value = '   ';
    dialog.save.click();
    expect(showToast).toHaveBeenCalledWith('adhkar_enter_text', 'error');
    expect(dataLayer.editAdhkarItem).not.toHaveBeenCalled();
    expect(document.getElementById('adhkarItemDialog')).not.toBeNull();
  });

  it('treats a cleared count as 1', () => {
    openPanel();
    clickAction('edit-item', 'm1');
    const dialog = itemDialog();
    dialog.count.value = '';
    dialog.save.click();
    expect(dataLayer.editAdhkarItem).toHaveBeenCalledWith('m1', 'morning', {
      text: 'سبحان الله',
      count: 1,
      reference: 'متفق عليه',
    });
  });

  it('closes without saving when the backdrop is clicked', () => {
    openPanel();
    clickAction('edit-item', 'm1');
    itemDialog();
    document.getElementById('adhkarItemDialog')!.click();
    expect(document.getElementById('adhkarItemDialog')).toBeNull();
    expect(dataLayer.editAdhkarItem).not.toHaveBeenCalled();
  });

  it('closes without saving when cancel is clicked', () => {
    openPanel();
    clickAction('edit-item', 'm1');
    itemDialog().cancel.click();
    expect(document.getElementById('adhkarItemDialog')).toBeNull();
    expect(dataLayer.editAdhkarItem).not.toHaveBeenCalled();
  });

  it('ignores edit and copy for an item the category does not contain', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    openPanel();
    // A stale row can outlive the item it pointed at (after a reset to
    // defaults); its buttons must do nothing rather than throw.
    dom.adhkarContent!.insertAdjacentHTML(
      'beforeend',
      '<button data-action="edit-item" data-item-id="ghost" data-category="morning"></button>' +
        '<button data-action="copy-item" data-item-id="ghost" data-category="morning"></button>',
    );
    clickAction('edit-item', 'ghost');
    clickAction('copy-item', 'ghost');
    expect(document.getElementById('adhkarItemDialog')).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('adds a new item and starts its counter at zero', () => {
    dataLayer.addCustomAdhkarItem.mockReturnValue({ id: 'custom_9', text: 'أستغفر الله', count: 100, reference: '' });
    openPanel();
    clickAction('add-item');
    const dialog = itemDialog();
    expect(dialog.text.value).toBe('');
    expect(dialog.count.value).toBe('1');
    expect(dialog.reference.value).toBe('');
    dialog.text.value = 'أستغفر الله';
    dialog.count.value = '100';
    dialog.save.click();
    expect(dataLayer.addCustomAdhkarItem).toHaveBeenCalledWith('morning', 'أستغفر الله', 100, '');
    expect(state.adhkarSettings!.item_custom_9).toBe(0);
    expect(storage.set).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('adhkar_saved', 'success');
  });

  it('reports an error when the data layer rejects the new item', () => {
    dataLayer.addCustomAdhkarItem.mockReturnValue(null);
    openPanel();
    clickAction('add-item');
    const dialog = itemDialog();
    dialog.text.value = 'أستغفر الله';
    dialog.save.click();
    expect(showToast).toHaveBeenCalledWith('adhkar_enter_text', 'error');
    expect(showToast).not.toHaveBeenCalledWith('adhkar_saved', 'success');
  });

  it('asks before deleting an item, then deletes it on confirm', () => {
    openPanel();
    clickAction('delete-item', 'm1');
    expect(dataLayer.deleteAdhkarItem).not.toHaveBeenCalled();
    confirmDialog('adhkarDeleteItemModal').confirm.click();
    expect(dataLayer.deleteAdhkarItem).toHaveBeenCalledWith('m1', 'morning');
    expect(showToast).toHaveBeenCalledWith('adhkar_deleted', '');
    expect(document.getElementById('adhkarDeleteItemModal')).toBeNull();
  });

  it('keeps the item when the delete confirmation is cancelled', () => {
    openPanel();
    clickAction('delete-item', 'm1');
    confirmDialog('adhkarDeleteItemModal').cancel.click();
    expect(dataLayer.deleteAdhkarItem).not.toHaveBeenCalled();
    expect(document.getElementById('adhkarDeleteItemModal')).toBeNull();
  });

  it('does not confirm deletion of an item that no longer exists', () => {
    openPanel();
    // The panel was rendered while the item existed; the customization then
    // changed elsewhere (another tab, a restore), so the clicked button is
    // stale. Edit and copy already bail on a missing item — delete must too.
    const morning = dataLayer.categories[0]!;
    const originalItems = morning.items;
    morning.items = originalItems.filter((i) => i.id !== 'm1');
    try {
      clickAction('delete-item', 'm1');
      expect(document.getElementById('adhkarDeleteItemModal')).toBeNull();
      expect(dataLayer.deleteAdhkarItem).not.toHaveBeenCalled();
    } finally {
      morning.items = originalItems;
    }
  });

  it('asks before resetting customizations, then resets them on confirm', () => {
    openPanel();
    clickAction('reset-custom');
    expect(dataLayer.resetAdhkarCustomizations).not.toHaveBeenCalled();
    confirmDialog('adhkarResetModal').confirm.click();
    expect(dataLayer.resetAdhkarCustomizations).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('adhkar_reset', 'success');
  });
});

/* ===================== COPYING AN ITEM ===================== */

describe('copying an item', () => {
  beforeEach(resetAll);

  it('copies through the Clipboard API and confirms', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    openPanel();
    clickAction('copy-item', 'm1');
    await flush();
    expect(writeText).toHaveBeenCalledWith('سبحان الله');
    expect(showToast).toHaveBeenCalledWith('copied', 'success');
  });

  it('falls back to execCommand when the Clipboard API rejects the write', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('NotAllowedError')));
    const execCommand = stubExecCommand();
    openPanel();
    clickAction('copy-item', 'm1');
    await flush();
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(showToast).toHaveBeenCalledWith('copied', 'success');
  });

  it('falls back to execCommand when the browser has no Clipboard API', async () => {
    // Plain-HTTP origins and older Android WebViews expose no
    // navigator.clipboard at all; this is the case the fallback exists for.
    stubClipboard();
    const execCommand = stubExecCommand();
    openPanel();
    clickAction('copy-item', 'm1');
    await flush();
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(showToast).toHaveBeenCalledWith('copied', 'success');
  });

  it('reports an error when the fallback throws as well', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('NotAllowedError')));
    stubExecCommand(() => {
      throw new Error('unsupported');
    });
    openPanel();
    clickAction('copy-item', 'm1');
    await flush();
    expect(showToast).toHaveBeenCalledWith('copy_error', 'error');
    expect(showToast).not.toHaveBeenCalledWith('copied', 'success');
  });
});

/* ===================== CATEGORY VIEW EDGE VALUES ===================== */

describe('category view edge values', () => {
  beforeEach(resetAll);

  it('marks a custom item and gives an item without a target count no progress', () => {
    openPanel();
    const custom = dom.adhkarContent!.querySelector('.adhkar-item[data-item-id="custom_1"]')!;
    expect(custom.classList.contains('custom-item')).toBe(true);
    const uncounted = dom.adhkarContent!.querySelector('.adhkar-item[data-item-id="m0"] .adhkar-progress-fill')!;
    expect(uncounted.getAttribute('data-progress')).toBe('0');
  });

  it('falls back to the category defaults when the saved time or duration has the wrong type', () => {
    openPanel({ morning: { enabled: true, time: 20261105, duration: Number.NaN } });
    expect(dom.adhkarContent!.querySelector<HTMLInputElement>('.adhkar-cat-time')!.value).toBe('06:00');
    expect(dom.adhkarContent!.querySelector<HTMLInputElement>('.adhkar-cat-duration')!.value).toBe('30');
  });

  it('treats a cleared duration in the panel as 1 minute', () => {
    openPanel();
    const duration = dom.adhkarContent!.querySelector<HTMLInputElement>('.adhkar-cat-duration')!;
    duration.value = '';
    duration.dispatchEvent(new Event('change', { bubbles: true }));
    expect((state.adhkarSettings!.morning as { duration: number }).duration).toBe(1);
  });

  it('falls back to the defaults and to 1 minute in the settings list as well', () => {
    state.adhkarSettings = createTestSettings({ morning: { time: 20261105, duration: Number.NaN } });
    renderAdhkarSettingsList();
    expect(dom.adhkarSettingsList!.querySelector<HTMLInputElement>('[data-adhkar-time="morning"]')!.value).toBe('');
    expect(dom.adhkarSettingsList!.querySelector<HTMLInputElement>('[data-adhkar-duration="morning"]')!.value).toBe(
      '30',
    );

    const duration = dom.adhkarSettingsList!.querySelector<HTMLInputElement>('[data-adhkar-duration="evening"]')!;
    duration.value = '';
    duration.dispatchEvent(new Event('change'));
    expect((state.adhkarSettings!.evening as { duration: number }).duration).toBe(1);
  });

  it('advances the counter of an item whose row is not on screen', () => {
    openPanel();
    // The evening item exists, but only the morning tab is rendered.
    dom.adhkarContent!.insertAdjacentHTML(
      'beforeend',
      '<button data-action="increment" data-item-id="e1" data-category="evening"></button>',
    );
    clickAction('increment', 'e1');
    expect(state.adhkarSettings!.item_e1).toBe(1);
  });
});

/* ===================== ENABLING ADHKAR AND NOTIFICATION PERMISSION ===================== */

describe('enabling adhkar and the Notification permission', () => {
  beforeEach(resetAll);

  it('requests the permission on enabling and confirms when it is granted', async () => {
    state.adhkarSettings = createTestSettings();
    const requestPermission = stubNotification('default', 'granted');
    wireAdhkarEvents();
    dom.adhkarEnabledToggle!.click();
    await flush();
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('notification_active', 'success');
    expect(state.adhkarSettings!.adhkar_enabled).toBe(true);
    expect(dom.adhkarEnabledToggle!.classList.contains('on')).toBe(true);
  });

  it('warns when the permission is denied but still enables adhkar', async () => {
    state.adhkarSettings = createTestSettings();
    stubNotification('default', 'denied');
    wireAdhkarEvents();
    dom.adhkarEnabledToggle!.click();
    await flush();
    expect(showToast).toHaveBeenCalledWith('notification_paused', 'warning');
    expect(showToast).not.toHaveBeenCalledWith('notification_active', 'success');
    expect(state.adhkarSettings!.adhkar_enabled).toBe(true);
  });

  it('still enables adhkar when the browser throws from requestPermission', async () => {
    state.adhkarSettings = createTestSettings();
    stubNotification('default', new Error('already requested'));
    wireAdhkarEvents();
    dom.adhkarEnabledToggle!.click();
    await flush();
    expect(state.adhkarSettings!.adhkar_enabled).toBe(true);
    expect(storage.set).toHaveBeenCalled();
  });

  it('does not ask again when the permission was already decided', async () => {
    state.adhkarSettings = createTestSettings();
    const requestPermission = stubNotification('granted', 'granted');
    wireAdhkarEvents();
    dom.adhkarEnabledToggle!.click();
    await flush();
    expect(requestPermission).not.toHaveBeenCalled();
    expect(state.adhkarSettings!.adhkar_enabled).toBe(true);
  });
});

/* ===================== NOTIFICATION OPEN BUTTON ===================== */

describe('notification open button', () => {
  beforeEach(resetAll);

  it('opens the panel on the notification category', () => {
    state.adhkarSettings = createTestSettings();
    dom.adhkarNotification!.dataset['category'] = 'evening';
    wireAdhkarEvents();
    dom.adhkarNotifOpenBtn!.click();
    expect(dismissAdhkarNotification).toHaveBeenCalled();
    expect(state.adhkarPanelOpen).toBe(true);
    expect(state.adhkarActiveTab).toBe('evening');
    expect(document.querySelector('.adhkar-tab[data-tab="evening"]')!.classList.contains('active')).toBe(true);
  });

  it('does not close a panel that is already open', () => {
    openPanel();
    dom.adhkarNotification!.dataset['category'] = 'evening';
    wireAdhkarEvents();
    dom.adhkarNotifOpenBtn!.click();
    expect(state.adhkarPanelOpen).toBe(true);
    expect(dom.adhkarPanel!.classList.contains('open')).toBe(true);
    expect(state.adhkarActiveTab).toBe('evening');
  });

  it('stays on the current tab when the notification carries no category', () => {
    openPanel();
    wireAdhkarEvents();
    dom.adhkarNotifOpenBtn!.click();
    expect(state.adhkarPanelOpen).toBe(true);
    expect(state.adhkarActiveTab).toBe('morning');
  });
});
