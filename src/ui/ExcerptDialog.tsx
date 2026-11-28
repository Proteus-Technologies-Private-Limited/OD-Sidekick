/**
 * A task's content full screen, to read and to change. Edits are saved to the
 * task as the writer types (and when the view closes), so there is nothing to
 * confirm and nothing lost to a stray click outside.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/core';
import type { MarkType } from '@tiptap/pm/model';
import type { EditorState } from '@tiptap/pm/state';
import { useTranslation } from 'react-i18next';
import { FaBold, FaItalic, FaRedo, FaTimes, FaUnderline, FaUndo } from 'react-icons/fa';
import { setTaskExcerpt, updateData } from '../data';
import { PLUGIN_ID, type Task } from '../model';
import {
  createExcerptView, docToExcerpt, elementTypes, excerptDoc, markActive, setElementType, toggleMark,
  type ExcerptHandle,
} from '../excerptEditor';
import { renderExcerpt } from '../script';

const SAVE_DELAY_MS = 500;

interface Props {
  task: Task;
  typeName: string;
  editor: Editor | null;
  onClose: () => void;
}

/** "sceneHeading" → "Scene heading", for an element the script has no translated name for. */
const humanize = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

interface Toolbar {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  element: string;
  canUndo: boolean;
  canRedo: boolean;
}

export function ExcerptDialog({ task, typeName, editor, onClose }: Props) {
  const { t, i18n } = useTranslation(PLUGIN_ID);
  const root = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const handle = useRef<ExcerptHandle | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<ReturnType<typeof docToExcerpt> | null>(null);
  const base = useRef(task.excerpt);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(true);
  const [bar, setBar] = useState<Toolbar>({ bold: false, italic: false, underline: false, element: '', canUndo: false, canRedo: false });
  const [unreadable, setUnreadable] = useState(false);
  const returnFocus = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const excerpt = pending.current;
    if (!excerpt) return;
    pending.current = null;
    const message = updateData((data) => setTaskExcerpt(data, task.id, excerpt));
    if (message) {
      // Keep what was typed so the next change retries the save.
      pending.current = excerpt;
      setError(t('errors.saveFailed', { message }));
      setSaved(false);
    } else {
      setError(null);
      setSaved(true);
    }
  }, [task.id, t]);

  const sync = useCallback((state: EditorState) => {
    const { schema } = state;
    const active = state.selection.$from.parent.type.name;
    const h = handle.current;
    setBar({
      bold: !!schema.marks.bold && markActive(state, schema.marks.bold),
      italic: !!schema.marks.italic && markActive(state, schema.marks.italic),
      underline: !!schema.marks.underline && markActive(state, schema.marks.underline),
      element: active,
      canUndo: !!h && h.history.undo.length > 0,
      canRedo: !!h && h.history.redo.length > 0,
    });
  }, []);

  // Build the editor once, from the excerpt as it was when the view opened.
  useEffect(() => {
    const mount = page.current;
    const schema = editor && !editor.isDestroyed ? editor.schema : null;
    if (!mount || !schema) return;
    const doc = excerptDoc(schema, base.current);
    if (!doc) {
      setUnreadable(true);
      return;
    }
    let created: ExcerptHandle;
    try {
      created = createExcerptView(mount, doc, {
        editable: true,
        onState: sync,
        onChange: (next) => {
          pending.current = docToExcerpt(next, base.current);
          setSaved(false);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(flush, SAVE_DELAY_MS);
        },
      });
    } catch (err) {
      console.error('[sidekick] could not open the excerpt for editing', err);
      setError(t('dialog.openFailed', { message: err instanceof Error ? err.message : String(err) }));
      setUnreadable(true);
      return;
    }
    handle.current = created;
    sync(created.view.state);
    created.view.focus();
    return () => {
      flush();
      created.destroy();
      handle.current = null;
    };
  }, [editor, flush, sync, t]);

  // Give focus back to what opened the view.
  useEffect(() => () => {
    const el = returnFocus.current;
    if (el instanceof HTMLElement && el.isConnected) el.focus();
  }, []);

  const close = useCallback(() => {
    flush();
    onClose();
  }, [flush, onClose]);

  /** Escape closes; Tab stays inside the view. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled), select, [contenteditable="true"]') ?? []);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    const inEditor = !!active && !!page.current?.contains(active);
    // Tab in the text is left to the editor; only the buttons wrap around.
    if (inEditor) return;
    if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
  };

  const run = (command: Parameters<ExcerptHandle['run']>[0]) => {
    const h = handle.current;
    if (!h) return;
    h.run(command);
    h.view.focus();
  };

  const elements = editor && !editor.isDestroyed ? elementTypes(editor.schema) : [];
  const marks: Record<string, MarkType | undefined> = editor && !editor.isDestroyed ? editor.schema.marks : {};
  const plain = unreadable && editor && !editor.isDestroyed ? renderExcerpt(editor.schema, task.excerpt) : null;

  return createPortal(
    <div className="sk-dialog" ref={root} role="dialog" aria-modal="true" aria-labelledby="sk-dialog-title" onKeyDown={onKeyDown}>
      <header className="sk-dialog__header">
        <div className="sk-dialog__heading">
          <h2 id="sk-dialog-title" className="sk-dialog__title">{task.subject}</h2>
          <span className="sk-dialog__type">{typeName}</span>
        </div>
        <span className="sk-dialog__saved" role="status">{saved ? t('dialog.saved') : t('dialog.saving')}</span>
        <button type="button" className="sk-action" onClick={close} aria-label={t('dialog.close')} title={t('dialog.closeTitle')}>
          <FaTimes aria-hidden /> {t('dialog.done')}
        </button>
      </header>

      <div className="sk-dialog__toolbar" role="toolbar" aria-label={t('dialog.toolbar')}>
        <button type="button" className="sk-icon-button" onClick={() => handle.current?.undo() && handle.current.view.focus()} disabled={!bar.canUndo} aria-label={t('dialog.undo')} title={t('dialog.undo')}><FaUndo aria-hidden /></button>
        <button type="button" className="sk-icon-button" onClick={() => handle.current?.redo() && handle.current.view.focus()} disabled={!bar.canRedo} aria-label={t('dialog.redo')} title={t('dialog.redo')}><FaRedo aria-hidden /></button>
        <span className="sk-dialog__sep" aria-hidden />
        {marks.bold && <button type="button" className="sk-icon-button" aria-pressed={bar.bold} onClick={() => run(toggleMark(marks.bold!))} aria-label={t('dialog.bold')} title={t('dialog.bold')}><FaBold aria-hidden /></button>}
        {marks.italic && <button type="button" className="sk-icon-button" aria-pressed={bar.italic} onClick={() => run(toggleMark(marks.italic!))} aria-label={t('dialog.italic')} title={t('dialog.italic')}><FaItalic aria-hidden /></button>}
        {marks.underline && <button type="button" className="sk-icon-button" aria-pressed={bar.underline} onClick={() => run(toggleMark(marks.underline!))} aria-label={t('dialog.underline')} title={t('dialog.underline')}><FaUnderline aria-hidden /></button>}
        {elements.length > 0 && (
          <>
            <span className="sk-dialog__sep" aria-hidden />
            <label className="sk-visually-hidden" htmlFor="sk-dialog-element">{t('dialog.element')}</label>
            <select
              id="sk-dialog-element"
              className="sk-select"
              value={elements.some((type) => type.name === bar.element) ? bar.element : ''}
              onChange={(e) => {
                const type = elements.find((item) => item.name === e.target.value);
                if (type) run(setElementType(type));
              }}
            >
              {!elements.some((type) => type.name === bar.element) && <option value="" disabled>{t('dialog.elementMixed')}</option>}
              {elements.map((type) => <option key={type.name} value={type.name}>{i18n.exists(`${PLUGIN_ID}:element.${type.name}`) ? t(`element.${type.name}`) : humanize(type.name)}</option>)}
            </select>
          </>
        )}
      </div>

      {error && <div className="sk-banner sk-banner--error" role="alert"><span>{error}</span></div>}

      <div className="sk-dialog__scroll">
        {unreadable ? (
          <div className="sk-dialog__page sk-dialog__page--plain">
            <p className="sk-help">{t('dialog.cannotEdit')}</p>
            {plain ? <div className="sk-excerpt sk-excerpt--page" ref={(el) => { if (el && !el.firstChild) el.append(plain); }} /> : <pre className="sk-excerpt sk-excerpt--plain">{task.excerpt.text}</pre>}
          </div>
        ) : (
          <div className="sk-dialog__page sk-excerpt sk-excerpt--page" ref={page} />
        )}
      </div>
      <p className="sk-dialog__help sk-help">{t('dialog.help')}</p>
    </div>,
    document.body,
  );
}
