/**
 * An excerpt drawn as the script draws it: built by the script's own schema
 * (so the element classes and marks are the editor's), shown at a reduced
 * scale through core's own `--script-scale` / `--indent-scale` variables.
 *
 * It is a read-only ProseMirror view, so part of it can be selected — with
 * its elements and formatting — and then dragged into the script or put there
 * with a button. Dragging with no selection is done from the card's handle.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { useTranslation } from 'react-i18next';
import { PLUGIN_ID, type Excerpt } from '../model';
import { renderExcerpt, writeExcerptDrag } from '../script';
import { createExcerptView, excerptDoc, partOf, type ExcerptHandle, type ExcerptPart } from '../excerptEditor';

/** Beyond this the excerpt is folded until the writer asks for all of it. */
const FOLD_CHARS = 280;

interface Props {
  editor: Editor | null;
  excerpt: Excerpt;
  taskId: string;
  /** The selected part, or null when nothing in the excerpt is selected. */
  onPart?: (part: ExcerptPart | null) => void;
}

export function ExcerptView({ editor, excerpt, taskId, onPart }: Props) {
  const { t } = useTranslation(PLUGIN_ID);
  const box = useRef<HTMLDivElement>(null);
  const onPartRef = useRef(onPart);
  onPartRef.current = onPart;
  const long = excerpt.text.length > FOLD_CHARS;
  const [open, setOpen] = useState(false);
  // The record is re-read whenever anything in it changes; redraw only when this excerpt did.
  const signature = useMemo(() => JSON.stringify(excerpt.content), [excerpt.content]);
  const excerptRef = useRef(excerpt);
  excerptRef.current = excerpt;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.replaceChildren();
    onPartRef.current?.(null);
    const current = excerptRef.current;
    const schema = editor && !editor.isDestroyed ? editor.schema : null;
    const doc = schema ? excerptDoc(schema, current) : null;
    if (!doc) {
      // No script to read it with (or a schema that cannot): the excerpt's plain
      // picture if there is one, else its text.
      const fragment = schema ? renderExcerpt(schema, current) : null;
      if (fragment) {
        el.replaceChildren(fragment);
        el.classList.remove('sk-excerpt--plain');
      } else {
        el.textContent = current.text;
        el.classList.add('sk-excerpt--plain');
      }
      return;
    }
    el.classList.remove('sk-excerpt--plain');
    let handle: ExcerptHandle | null = null;
    let lastSelection = '';
    try {
      handle = createExcerptView(el, doc, {
        editable: false,
        onState: (state) => {
          // Report a change of selection, not every transaction.
          const key = `${state.selection.from}:${state.selection.to}`;
          if (key === lastSelection) return;
          lastSelection = key;
          try {
            onPartRef.current?.(partOf(state));
          } catch (err) {
            console.warn('[sidekick] could not read the selected part of an excerpt', err);
            onPartRef.current?.(null);
          }
        },
      });
    } catch (err) {
      console.error('[sidekick] could not show an excerpt for selecting; showing its text', err);
      el.textContent = current.text;
      el.classList.add('sk-excerpt--plain');
      return;
    }
    const view = handle.view;
    // ProseMirror writes the text and HTML of the drag first; add the exact part for the script.
    const tag = (event: DragEvent) => {
      if (!event.dataTransfer) return;
      try {
        const part = partOf(view.state);
        if (!part) return;
        writeExcerptDrag(event.dataTransfer, {
          taskId,
          excerpt: part.excerpt,
          part: { from: part.from, to: part.to, text: part.excerpt.text },
        });
      } catch (err) {
        console.warn('[sidekick] could not prepare the selected part to drag', err);
      }
    };
    view.dom.addEventListener('dragstart', tag);
    return () => {
      view.dom.removeEventListener('dragstart', tag);
      handle?.destroy();
      onPartRef.current?.(null);
    };
  }, [editor, signature, taskId]);

  return (
    <div className="sk-excerpt-wrap">
      <div ref={box} className={`sk-excerpt${long && !open ? ' sk-excerpt--folded' : ''}`} />
      {long && (
        <button type="button" className="sk-link" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? t('task.less') : t('task.more')}
        </button>
      )}
    </div>
  );
}
