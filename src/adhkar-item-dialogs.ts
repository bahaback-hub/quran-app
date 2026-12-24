/**
 * Adhkar item customization dialogs — add / edit / copy / delete / reset.
 *
 * Split out of adhkar.ts (round 8): every function here is an item-level
 * action triggered from the rendered category list (or its delegated click
 * handler in adhkar.ts). The category rendering and counters stay there.
 */
import { state } from './state.js';
import { cloneAdhkarSettings, saveAdhkarSettings } from './adhkar-store.js';
import { confirmAdhkarDialog } from './adhkar-personal.js';
import { showToast } from './ui.js';
import {
  getCategoryItems,
  addCustomAdhkarItem,
  editAdhkarItem,
  deleteAdhkarItem,
  resetAdhkarCustomizations,
} from './adhkar-data.js';
import { __ } from './i18n.js';

/** Re-render the category list after a mutation. Provided by adhkar.ts via
 *  setDialogRerender() to avoid a circular import (adhkar.ts renders the
 *  buttons that call these dialogs; the dialogs call back to re-render). */
let _rerenderCategory: ((categoryId: string) => void) | null = null;

export function setDialogRerender(fn: (categoryId: string) => void): void {
  _rerenderCategory = fn;
}

function rerenderCategory(categoryId: string): void {
  _rerenderCategory?.(categoryId);
}

/**
 * Generic dialog for adding/editing an adhkar item.
 * Used by both "add new" and "edit existing" flows.
 */
export function openItemDialog(opts: {
  categoryId: string;
  itemId?: string;
  initialText?: string;
  initialCount?: number;
  initialReference?: string;
  title: string;
  onSave: (text: string, count: number, reference: string) => void;
}): void {
  // Remove any existing dialog
  document.getElementById('adhkarItemDialog')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'adhkarItemDialog';
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;' +
    'background:rgba(0,0,0,0.5);padding:16px;';

  const modal = document.createElement('div');
  modal.style.cssText =
    'background:var(--bg-primary,#fff);border-radius:16px;padding:24px;min-width:320px;' +
    'max-width:90vw;max-height:90vh;overflow-y:auto;box-shadow:0 8px 32px rgba(0,0,0,0.3);' +
    'direction:rtl;';

  const titleEl = document.createElement('h3');
  titleEl.textContent = opts.title;
  titleEl.style.cssText =
    'margin:0 0 20px;color:var(--text-primary,#000);font-size:18px;font-weight:bold;text-align:center;';

  const textLabel = document.createElement('label');
  textLabel.textContent = __('adhkar_enter_text');
  textLabel.style.cssText = 'display:block;margin-bottom:6px;color:var(--text-secondary,#666);font-size:13px;';

  const textInput = document.createElement('textarea');
  textInput.rows = 4;
  textInput.value = opts.initialText || '';
  textInput.style.cssText =
    'width:100%;margin-bottom:16px;padding:10px;border:2px solid var(--border-soft,#ddd);' +
    'border-radius:8px;font-family:inherit;font-size:14px;resize:vertical;box-sizing:border-box;';

  const countLabel = document.createElement('label');
  countLabel.textContent = __('adhkar_count_label');
  countLabel.style.cssText = 'display:block;margin-bottom:6px;color:var(--text-secondary,#666);font-size:13px;';

  const countInput = document.createElement('input');
  countInput.type = 'number';
  countInput.min = '1';
  countInput.max = '999';
  countInput.value = String(opts.initialCount || 1);
  countInput.style.cssText =
    'width:100%;margin-bottom:16px;padding:10px;border:2px solid var(--border-soft,#ddd);' +
    'border-radius:8px;font-family:inherit;font-size:14px;box-sizing:border-box;';

  const refLabel = document.createElement('label');
  refLabel.textContent = __('adhkar_reference_label');
  refLabel.style.cssText = 'display:block;margin-bottom:6px;color:var(--text-secondary,#666);font-size:13px;';

  const refInput = document.createElement('input');
  refInput.type = 'text';
  refInput.value = opts.initialReference || '';
  refInput.style.cssText =
    'width:100%;margin-bottom:20px;padding:10px;border:2px solid var(--border-soft,#ddd);' +
    'border-radius:8px;font-family:inherit;font-size:14px;box-sizing:border-box;';

  const btnRow = document.createElement('div');
  btnRow.style.cssText = 'display:flex;gap:8px;justify-content:center;';

  const saveBtn = document.createElement('button');
  saveBtn.textContent = __('save');
  saveBtn.style.cssText =
    'flex:1;padding:10px 20px;border:none;border-radius:8px;background:var(--accent,#d97706);' +
    'color:#fff;font-size:14px;font-weight:bold;cursor:pointer;font-family:inherit;';

  const cancelBtn = document.createElement('button');
  cancelBtn.textContent = __('close');
  cancelBtn.style.cssText =
    'flex:1;padding:10px 20px;border:none;border-radius:8px;background:var(--border-soft,#eee);' +
    'color:var(--text-primary,#000);font-size:14px;cursor:pointer;font-family:inherit;';

  function close(): void {
    overlay.remove();
  }

  saveBtn.addEventListener('click', () => {
    const text = textInput.value.trim();
    const count = parseInt(countInput.value, 10) || 1;
    const reference = refInput.value.trim();
    if (!text) {
      showToast(__('adhkar_enter_text'), 'error');
      return;
    }
    opts.onSave(text, count, reference);
    close();
  });

  cancelBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e: MouseEvent) => {
    if (e.target === overlay) {
      close();
    }
  });

  btnRow.appendChild(cancelBtn);
  btnRow.appendChild(saveBtn);
  modal.appendChild(titleEl);
  modal.appendChild(textLabel);
  modal.appendChild(textInput);
  modal.appendChild(countLabel);
  modal.appendChild(countInput);
  modal.appendChild(refLabel);
  modal.appendChild(refInput);
  modal.appendChild(btnRow);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  textInput.focus();
}

/** Open the dialog to add a new item to a category. */
export function openAddItemDialog(categoryId: string): void {
  openItemDialog({
    categoryId,
    title: __('adhkar_add_item'),
    onSave: (text, count, reference) => {
      const newItem = addCustomAdhkarItem(categoryId, text, count, reference);
      if (newItem) {
        // Initialize counter for new item
        const newSettings = cloneAdhkarSettings(state.adhkarSettings);
        newSettings[`item_${newItem.id}`] = 0;
        state.adhkarSettings = newSettings;
        saveAdhkarSettings();
        rerenderCategory(categoryId);
        showToast(__('adhkar_saved'), 'success');
      } else {
        showToast(__('adhkar_enter_text'), 'error');
      }
    },
  });
}

/** Open the dialog to edit an existing item. */
export function openEditItemDialog(itemId: string, categoryId: string): void {
  const items = getCategoryItems(categoryId);
  const item = items.find((i) => i.id === itemId);
  if (!item) {
    return;
  }
  openItemDialog({
    categoryId,
    itemId,
    title: __('adhkar_edit_item'),
    initialText: item.text,
    initialCount: item.count,
    initialReference: item.reference,
    onSave: (text, count, reference) => {
      editAdhkarItem(itemId, categoryId, { text, count, reference });
      rerenderCategory(categoryId);
      showToast(__('adhkar_edited'), 'success');
    },
  });
}

/** Copy an adhkar item's text to clipboard. */
export function copyAdhkarItemText(itemId: string, categoryId: string): void {
  const items = getCategoryItems(categoryId);
  const item = items.find((i) => i.id === itemId);
  if (!item) {
    return;
  }
  // execCommand fallback: used when the Clipboard API rejects the write, and
  // as the only path on origins that expose no navigator.clipboard at all
  // (plain HTTP, older WebViews).
  const fallbackCopy = () => {
    const ta = document.createElement('textarea');
    ta.value = item.text;
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(__('copied'), 'success');
    } catch {
      showToast(__('copy_error'), 'error');
    }
    ta.remove();
  };
  try {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(item.text).then(() => showToast(__('copied'), 'success'), fallbackCopy);
    } else {
      fallbackCopy();
    }
  } catch {
    showToast(__('copy_error'), 'error');
  }
}

/** Confirm deletion of an item with a custom modal (no browser confirm()). */
export function confirmDeleteItem(itemId: string, categoryId: string): void {
  // The rendered button can outlive its item (the customization changed
  // elsewhere); edit and copy bail on a missing item, and so must delete —
  // confirming a ghost would delete nothing yet toast "deleted".
  if (!getCategoryItems(categoryId).some((i) => i.id === itemId)) {
    return;
  }
  confirmAdhkarDialog({
    id: 'adhkarDeleteItemModal',
    messageKey: 'adhkar_confirm_delete_item',
    confirmKey: 'delete',
    tone: 'danger',
    minWidth: 280,
    onConfirm: () => {
      deleteAdhkarItem(itemId, categoryId);
      rerenderCategory(categoryId);
      showToast(__('adhkar_deleted'), '');
    },
  });
}

/** Confirm reset of all customizations for a category. */
export function confirmResetCustomizations(categoryId: string): void {
  confirmAdhkarDialog({
    id: 'adhkarResetModal',
    messageKey: 'adhkar_reset_defaults_desc',
    titleKey: 'adhkar_reset_defaults',
    confirmKey: 'adhkar_reset_defaults',
    tone: 'accent',
    minWidth: 320,
    onConfirm: () => {
      // Reset all customizations (affects all categories, but that's the user's choice)
      resetAdhkarCustomizations();
      rerenderCategory(categoryId);
      showToast(__('adhkar_reset'), 'success');
    },
  });
}
