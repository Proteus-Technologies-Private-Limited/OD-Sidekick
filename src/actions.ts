/**
 * The Sidekick's commands, shared by the menu, the panel, the keyboard
 * shortcuts and drops, so each does exactly the same thing.
 */
import type { Editor } from '@tiptap/core';
import type { EditorState } from '@tiptap/pm/state';
import { pluginRegistry, resolvePluginText } from '@core/plugins/registry';
import { i18next } from '@core/i18n';
import { showToast } from '@core/components/Toast';
import { addTask, readData, removeTask, setTaskExcerpt, updateData, updateTask } from './data';
import { findType, PANEL_ID, PLUGIN_ID, type Excerpt, type Task, type TaskType } from './model';
import { withoutPart } from './excerptEditor';
import { captureExternalDrop, captureSelection, draggedSelection, emptyExcerpt, moveSelection, onExcerptDrop, onExcerptDropRefused, sourceAt, unlinkedSource, type Capture, type ExcerptDrag } from './script';

export const tr = (key: string, options?: Record<string, unknown>): string =>
  String(i18next.t(`${PLUGIN_ID}:${key}`, { ...options, defaultValue: key }));

/** The words for a type — its translation when it has one. */
export function typeLabel(type: { label: string; labelKey?: string }): string {
  return resolvePluginText(type.labelKey, type.label);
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
function fileCapture(capture: Capture, typeId: string): FileResult {
  let created: Task | null = null;
  const error = updateData((data) => {
    const result = addTask(data, { typeId, excerpt: capture.excerpt, source: capture.source });
    created = result.task;
    return result.data;
  });
  if (error || !created) return { ok: false, error: tr('errors.saveFailed', { message: error ?? 'unknown error' }) };
  return { ok: true, task: created };
}

function fileFromEditor(editor: Editor, type: TaskType, origin: EditorState): FileResult {
  if (type.scriptLink === 'none') return fileCapture({ excerpt: emptyExcerpt, source: unlinkedSource }, type.id);

  const capture = captureSelection(origin);
  if (!capture) {
    if (type.scriptLink === 'required') return { ok: false, error: tr('errors.noSelection') };
    const source = sourceAt(origin.doc, origin.selection.head, 'cursor');
    return fileCapture({ excerpt: emptyExcerpt, source }, type.id);
  }
  if (type.textAction === 'copy') return fileCapture(capture, type.id);

  const { state, view } = editor;
  if (!editor.isEditable || state.doc !== origin.doc) return { ok: false, error: tr('errors.moveFailed') };
  const transaction = moveSelection(state, origin.selection);
  if (!transaction.docChanged) return { ok: false, error: tr('errors.moveFailed') };
  const source = sourceAt(transaction.doc, transaction.selection.from, 'cursor');

  // Store the excerpt before deleting it. Core may reject the write or the editor transaction.
  const result = fileCapture({ ...capture, source }, type.id);
  if (!result.ok) return result;
  try {
    if (editor.state.doc === state.doc && !editor.isDestroyed) view.dispatch(transaction);
  } catch (err) {
    console.error('[sidekick] could not move the editor selection', err);
  }
  if (editor.state.doc.eq(state.doc)) {
    const error = updateData((data) => removeTask(data, result.task.id));
    return { ok: false, error: error ? tr('errors.saveFailed', { message: error }) : tr('errors.moveFailed') };
  }
  return result;
}

/** File from the current editor, a drag from this editor, or an outside drop. */
export function fileSelection(editor: Editor | null, typeId: string, drop?: DataTransfer): FileResult {
  if (!editor || editor.isDestroyed) return { ok: false, error: tr('errors.noEditor') };
  const type = findType(readData(), typeId);
  if (!type) return { ok: false, error: tr('errors.noType') };
  try {
    if (!drop) return fileFromEditor(editor, type, editor.state);
    if (type.scriptLink === 'none') return { ok: false, error: tr('errors.dropFailed') };
    const origin = draggedSelection(editor, drop);
    if (origin) return fileFromEditor(editor, type, origin);
    if (type.textAction === 'move') return { ok: false, error: tr('errors.moveDrop') };
    const capture = captureExternalDrop(editor.schema, drop);
    return capture ? fileCapture(capture, typeId) : { ok: false, error: tr('errors.dropFailed') };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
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

export function canFile(editor: Editor | null, type: TaskType | undefined): boolean {
  if (!editor || editor.isDestroyed || !type) return false;
  if (type.scriptLink === 'none') return true;
  if (editor.state.selection.empty) return type.scriptLink === 'optional';
  return type.textAction === 'copy' || editor.isEditable;
}

/** Ask core which editor is open, for code that is not handed one. */
export function currentEditor(): Editor | null {
  return pluginRegistry.getEditor();
}

// ── Putting a task's content back into the script ──

/** The part of a task's excerpt that was put back; null when it was all of it. */
export type PutBackPart = { from: number; to: number; text: string } | null;

/**
 * What happens to a task once its content (or a part of it) is back in the
 * script: left alone, marked used, trimmed, or removed. The type's "clear
 * after putting back" setting decides; a part that no longer matches the
 * excerpt clears nothing, so an edit made meanwhile is never lost.
 */
export type PutBackPlan =
  | { action: 'keep' }
  | { action: 'use' }
  | { action: 'trim'; excerpt: Excerpt }
  | { action: 'remove' };

export function planPutBack(editor: Editor | null, task: Task, type: TaskType | undefined, part: PutBackPart): PutBackPlan {
  if (!type?.clearOnInsert) {
    return !part && type?.kind === 'keep' && task.status === 'kept' ? { action: 'use' } : { action: 'keep' };
  }
  if (!editor || editor.isDestroyed) return { action: 'keep' };
  const rest = withoutPart(editor.schema, task.excerpt, part);
  if (!rest) return { action: 'keep' };
  // A kept excerpt with nothing left has nothing left to keep; a to-do keeps its subject and note.
  return !rest.text && type.kind === 'keep' ? { action: 'remove' } : { action: 'trim', excerpt: rest };
}

/** Apply a plan to the open script's record; returns an error message, or null. */
export function applyPutBack(task: Task, plan: PutBackPlan): string | null {
  if (plan.action === 'keep') return null;
  return updateData((data) => {
    if (plan.action === 'use') return updateTask(data, task.id, { status: 'used' });
    if (plan.action === 'remove') return removeTask(data, task.id);
    return setTaskExcerpt(data, task.id, plan.excerpt);
  });
}

/** An excerpt from the Sidekick was dropped into the script: clear what the task's type says to clear. */
function completeExcerptDrop(drag: ExcerptDrag): void {
  const data = readData();
  const task = data.tasks.find((item) => item.id === drag.taskId);
  if (!task) return;
  const type = findType(data, task.typeId);
  const plan = planPutBack(currentEditor(), task, type, drag.part);
  const error = applyPutBack(task, plan);
  if (error) return void notify(tr('errors.saveFailed', { message: error }), 'error');
  void notify(tr(plan.action === 'trim' || plan.action === 'remove' ? 'task.droppedCleared' : 'task.dropped'), 'success');
}

function explainRefusedDrop(reason: string): void {
  const known = reason === 'readOnly' || reason === 'cannotDrop';
  void notify(known ? tr(`errors.${reason}`) : tr('errors.insertFailed', { message: reason }), 'error');
}

onExcerptDrop(completeExcerptDrop);
onExcerptDropRefused(explainRefusedDrop);
