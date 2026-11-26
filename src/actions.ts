/**
 * The Sidekick's commands, shared by the menu, the panel, the keyboard
 * shortcuts and drops, so each does exactly the same thing.
 */
import type { Editor } from '@tiptap/core';
import { pluginRegistry } from '@core/plugins/registry';
import { i18next } from '@core/i18n';
import { showToast } from '@core/components/Toast';
import { addTask, readData, updateData } from './data';
import { findType, PANEL_ID, PLUGIN_ID, type Task } from './model';
import { captureSelection, type Capture } from './script';

export const tr = (key: string, options?: Record<string, unknown>): string =>
  String(i18next.t(`${PLUGIN_ID}:${key}`, options ?? {}));

/** The words for a type — its translation when it has one. */
export function typeLabel(type: { label: string; labelKey?: string }): string {
  if (type.labelKey && i18next.exists(type.labelKey)) return String(i18next.t(type.labelKey));
  return type.label;
}

/** Show the Sidekick in the right sidebar. */
export function openPanel(): void {
  document.dispatchEvent(new CustomEvent('plugin-panel:open', { detail: { panelId: PANEL_ID } }));
}

/** A short message for the writer, through core's toast. */
export async function notify(text: string, type: 'info' | 'success' | 'error' = 'info'): Promise<void> {
  try {
    showToast(text, type);
  } catch (err) {
    console.warn('[sidekick] could not show a message', text, err);
  }
}

export type FileResult = { ok: true; task: Task } | { ok: false; error: string };

/** File an already-captured excerpt under a type. */
export function fileCapture(capture: Capture, typeId: string): FileResult {
  let created: Task | null = null;
  const error = updateData((data) => {
    const result = addTask(data, { typeId, excerpt: capture.excerpt, source: capture.source });
    created = result.task;
    return result.data;
  });
  if (error || !created) return { ok: false, error: tr('errors.saveFailed', { message: error ?? 'unknown error' }) };
  return { ok: true, task: created };
}

/** File the editor's current selection under a type. */
export function fileSelection(editor: Editor | null, typeId: string): FileResult {
  if (!editor || editor.isDestroyed) return { ok: false, error: tr('errors.noEditor') };
  let capture: Capture | null;
  try {
    capture = captureSelection(editor.state);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (!capture) return { ok: false, error: tr('errors.noSelection') };
  return fileCapture(capture, typeId);
}

/** File the selection from a menu or shortcut: open the panel and confirm, or say why not. */
export function fileSelectionWithFeedback(editor: Editor | null, typeId: string): boolean {
  const result = fileSelection(editor, typeId);
  if (!result.ok) {
    void notify(result.error, 'error');
    return false;
  }
  const type = findType(readData(), typeId);
  openPanel();
  void notify(tr('task.filed', { type: type ? typeLabel(type) : typeId }), 'success');
  return true;
}

/** Whether there is a selection worth filing (for disabling menu items). */
export function hasSelection(editor: Editor | null): boolean {
  return !!editor && !editor.isDestroyed && !editor.state.selection.empty;
}

/** Ask core which editor is open, for code that is not handed one. */
export function currentEditor(): Editor | null {
  return pluginRegistry.getEditor();
}
