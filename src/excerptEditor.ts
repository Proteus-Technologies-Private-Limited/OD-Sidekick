/**
 * An excerpt as something you can select in and edit: a small ProseMirror
 * editor over the script's own schema.
 *
 * Runtime plugins share only core's `state`, `model`, `view` and `transform`
 * ProseMirror modules (not history, keymap or commands), so the few editing
 * commands the full-screen view needs — Enter, Backspace, Delete, bold /
 * italic / underline, undo and redo — are written here against those four.
 *
 * Everything but `createExcerptView` takes and returns plain state, so it is
 * tested against the real screenplay schema without a browser.
 */
import { Fragment, Slice, type MarkType, type Node as PMNode, type NodeType, type Schema } from '@tiptap/pm/model';
import { EditorState, Selection, type Transaction } from '@tiptap/pm/state';
import { EditorView } from '@tiptap/pm/view';
import type { Excerpt } from './model';
import { emptyExcerpt, excerptFromSlice } from './script';

// ── Excerpt ⇄ document ──

/** The excerpt as a document of the script's schema; null when the schema cannot hold it. */
export function excerptDoc(schema: Schema, excerpt: Excerpt): PMNode | null {
  try {
    const fragment = Fragment.fromJSON(schema, excerpt.content);
    return schema.topNodeType.createAndFill(null, fragment);
  } catch (err) {
    console.warn('[sidekick] could not open an excerpt for selecting or editing; showing it as a picture', err);
    return null;
  }
}

/** How many levels of the fragment's first (or last) node a slice may be open to. */
function maxOpen(fragment: Fragment, side: 'start' | 'end'): number {
  let depth = 0;
  for (let node = side === 'start' ? fragment.firstChild : fragment.lastChild; node && !node.isLeaf; node = side === 'start' ? node.firstChild : node.lastChild) depth += 1;
  return depth;
}

/** The excerpt for a document that was edited, keeping the original's open edges where they still fit. */
export function docToExcerpt(doc: PMNode, base: Pick<Excerpt, 'openStart' | 'openEnd'> = emptyExcerpt): Excerpt {
  const content = doc.content;
  const text = content.textBetween(0, content.size, '\n\n', '\n').trim();
  if (!text) return emptyExcerpt;
  const json = new Slice(content, 0, 0).toJSON() as { content?: Excerpt['content'] } | null;
  return {
    content: json?.content ?? [],
    openStart: Math.min(base.openStart, maxOpen(content, 'start')),
    openEnd: Math.min(base.openEnd, maxOpen(content, 'end')),
    text,
  };
}

/** A part of an excerpt: what to put in the script, and where it sits in the excerpt's own document. */
export interface ExcerptPart {
  excerpt: Excerpt;
  from: number;
  to: number;
}

/** The selected part of an excerpt's document, with its formatting; null when nothing is selected. */
export function partOf(state: EditorState): ExcerptPart | null {
  const { from, to, empty, $from, $to } = state.selection;
  if (empty) return null;
  const excerpt = excerptFromSlice(state.doc.slice(from, to, true));
  if (!excerpt) return null;
  // An end that takes a whole element (its first or last character) is not "open":
  // dropped between elements, the element stays an element instead of merging into a line.
  return {
    excerpt: {
      ...excerpt,
      openStart: excerpt.openStart === 1 && $from.parentOffset === 0 ? 0 : excerpt.openStart,
      openEnd: excerpt.openEnd === 1 && $to.parentOffset === $to.parent.content.size ? 0 : excerpt.openEnd,
    },
    from,
    to,
  };
}

/** The whole excerpt as blocks to place between elements (no open edges). */
export function wholeExcerpt(excerpt: Excerpt): Excerpt {
  return { ...excerpt, openStart: 0, openEnd: 0 };
}

/**
 * What is left of an excerpt after a part of it was put into the script.
 * Null when the part no longer matches (the excerpt changed meanwhile), so
 * nothing is cleared by mistake.
 */
export function withoutPart(schema: Schema, excerpt: Excerpt, part: { from: number; to: number; text: string } | null): Excerpt | null {
  if (!part) return emptyExcerpt;
  const doc = excerptDoc(schema, excerpt);
  if (!doc || part.from < 0 || part.to > doc.content.size || part.from >= part.to) return null;
  if (doc.textBetween(part.from, part.to, '\n\n', '\n').trim() !== part.text) return null;
  // An element whose text was all taken goes with it, rather than staying behind empty;
  // an element only partly taken keeps what was not.
  const ranges: Array<{ from: number; to: number; whole: boolean }> = [];
  doc.nodesBetween(part.from, part.to, (node, pos) => {
    if (!node.isTextblock) return true;
    const start = pos + 1;
    const end = pos + node.nodeSize - 1;
    if (start >= part.from && end <= part.to) ranges.push({ from: pos, to: pos + node.nodeSize, whole: true });
    else if (Math.max(start, part.from) < Math.min(end, part.to)) ranges.push({ from: Math.max(start, part.from), to: Math.min(end, part.to), whole: false });
    return false;
  });
  const tr = EditorState.create({ doc }).tr;
  // Last first, so the positions of the ones before it still hold.
  for (const range of ranges.reverse()) {
    if (range.whole) tr.deleteRange(range.from, range.to);
    else tr.delete(range.from, range.to);
  }
  return docToExcerpt(tr.doc, excerpt);
}

// ── Commands (state in, transaction out) ──

export type Dispatch = (tr: Transaction) => void;
export type Command = (state: EditorState, dispatch?: Dispatch) => boolean;

/** Enter: split the element at the caret (the new one keeps the element type). */
export const splitElement: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if (!$from.parent.isTextblock) return false;
  if (dispatch) {
    const tr = state.tr.deleteSelection();
    const pos = tr.selection.from;
    if (!tr.doc.resolve(pos).parent.isTextblock) return false;
    tr.split(pos);
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/** Shift-Enter: a line break inside the element, when the script has one. */
export const insertLineBreak: Command = (state, dispatch) => {
  const type = state.schema.nodes.hardBreak;
  if (!type || !state.selection.$from.parent.inlineContent) return false;
  if (dispatch) dispatch(state.tr.replaceSelectionWith(type.create()).scrollIntoView());
  return true;
};

/** Backspace at the start of an element joins it to the one before; elsewhere the browser deletes. */
export const joinBackward: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== 0 || !$from.parent.isTextblock) return false;
  const before = $from.before();
  const prev = state.doc.resolve(before).nodeBefore;
  // At the very start there is nothing to join to; swallow the key so the browser does not try.
  if (!prev) return true;
  if (!prev.isTextblock) return false;
  if (dispatch) {
    const tr = state.tr.join(before);
    dispatch(tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(before, -1)), -1)).scrollIntoView());
  }
  return true;
};

/** Delete at the end of an element joins the next one into it. */
export const joinForward: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== $from.parent.content.size || !$from.parent.isTextblock) return false;
  const after = $from.after();
  const next = state.doc.resolve(after).nodeAfter;
  if (!next) return true;
  if (!next.isTextblock) return false;
  if (dispatch) dispatch(state.tr.join(after).scrollIntoView());
  return true;
};

/** Turn a mark on or off for the selection (or for what is typed next, at a caret). */
export function toggleMark(type: MarkType): Command {
  return (state, dispatch) => {
    const { from, to, empty, $from } = state.selection;
    if (empty) {
      const marks = state.storedMarks ?? $from.marks();
      if (dispatch) dispatch(state.tr.setStoredMarks(type.isInSet(marks) ? type.removeFromSet(marks) : type.create().addToSet(marks)));
      return true;
    }
    if (dispatch) {
      const tr = state.tr;
      if (state.doc.rangeHasMark(from, to, type)) tr.removeMark(from, to, type);
      else tr.addMark(from, to, type.create());
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/** Whether the selection has the mark throughout (for the toolbar's pressed state). */
export function markActive(state: EditorState, type: MarkType): boolean {
  const { from, to, empty, $from } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks ?? $from.marks());
  return state.doc.rangeHasMark(from, to, type);
}

/** Change the element type of every element the selection touches. */
export function setElementType(type: NodeType): Command {
  return (state, dispatch) => {
    const { from, to } = state.selection;
    let ok = false;
    state.doc.nodesBetween(from, to, (node) => {
      if (node.isTextblock && node.type !== type && type.validContent(node.content)) ok = true;
      return !node.isTextblock;
    });
    if (!ok) return false;
    if (dispatch) dispatch(state.tr.setBlockType(from, to, type).scrollIntoView());
    return true;
  };
}

/** The element types an excerpt's text can be switched between. */
export function elementTypes(schema: Schema): NodeType[] {
  return Object.values(schema.nodes).filter((type) => type.isTextblock && type.spec.group === 'block' && !type.spec.code);
}

// ── Undo / redo ──
//
// Whole-document snapshots: excerpts are short (the Sidekick keeps at most
// 20,000 characters), so this is simpler and safer than step inversion.

export interface History {
  undo: PMNode[];
  redo: PMNode[];
  lastAt: number;
}

const HISTORY_LIMIT = 100;
const GROUP_MS = 600;

export const newHistory = (): History => ({ undo: [], redo: [], lastAt: 0 });

/** Note a change that is about to be applied (typing within 600 ms is one step). */
export function recordChange(history: History, before: PMNode, now = Date.now()): void {
  if (history.undo.length === 0 || now - history.lastAt > GROUP_MS) {
    history.undo.push(before);
    if (history.undo.length > HISTORY_LIMIT) history.undo.shift();
  }
  history.lastAt = now;
  history.redo = [];
}

function replaceDoc(state: EditorState, doc: PMNode): Transaction {
  const tr = state.tr.replaceWith(0, state.doc.content.size, doc.content);
  const at = Math.min(state.selection.from, tr.doc.content.size);
  return tr.setSelection(Selection.near(tr.doc.resolve(at))).scrollIntoView();
}

/** Step back; the returned transaction must be dispatched with `historyMeta`. */
export function undo(history: History, state: EditorState): Transaction | null {
  const previous = history.undo.pop();
  if (!previous) return null;
  history.redo.push(state.doc);
  history.lastAt = 0;
  return replaceDoc(state, previous);
}

export function redo(history: History, state: EditorState): Transaction | null {
  const next = history.redo.pop();
  if (!next) return null;
  history.undo.push(state.doc);
  history.lastAt = 0;
  return replaceDoc(state, next);
}

export const historyMeta = 'od-sidekick-history';

// ── The view ──

export interface ExcerptViewOptions {
  editable: boolean;
  /** Called with the new document after every change the writer makes. */
  onChange?: (doc: PMNode) => void;
  /** Called after every state change (selection, marks, document). */
  onState?: (state: EditorState) => void;
  className?: string;
}

export interface ExcerptHandle {
  view: EditorView;
  history: History;
  run: (command: Command) => boolean;
  undo: () => boolean;
  redo: () => boolean;
  destroy: () => void;
}

/** Mount an excerpt's document in `mount`. Selectable always; editable on request. */
export function createExcerptView(mount: HTMLElement, doc: PMNode, options: ExcerptViewOptions): ExcerptHandle {
  const history = newHistory();
  const { schema } = doc.type;
  let handle: ExcerptHandle;

  const apply = (view: EditorView, tr: Transaction) => {
    if (tr.docChanged && !tr.getMeta(historyMeta)) recordChange(history, view.state.doc);
    const next = view.state.apply(tr);
    view.updateState(next);
    options.onState?.(next);
    if (tr.docChanged) options.onChange?.(next.doc);
  };

  const run = (command: Command): boolean => {
    try {
      return command(handle.view.state, (tr) => apply(handle.view, tr));
    } catch (err) {
      console.warn('[sidekick] that edit could not be applied to the excerpt', err);
      return false;
    }
  };
  const stepHistory = (step: typeof undo) => {
    const tr = step(history, handle.view.state);
    if (!tr) return false;
    apply(handle.view, tr.setMeta(historyMeta, true));
    return true;
  };

  const marks = [['Mod-b', schema.marks.bold], ['Mod-i', schema.marks.italic], ['Mod-u', schema.marks.underline]] as const;
  const keys: Record<string, () => boolean> = {
    Enter: () => run(splitElement),
    'Shift-Enter': () => run(insertLineBreak),
    Backspace: () => run(joinBackward),
    Delete: () => run(joinForward),
    'Mod-z': () => stepHistory(undo),
    'Shift-Mod-z': () => stepHistory(redo),
    'Mod-y': () => stepHistory(redo),
    ...Object.fromEntries(marks.filter(([, type]) => type).map(([key, type]) => [key, () => run(toggleMark(type!))])),
  };
  const chord = (event: KeyboardEvent) => `${event.shiftKey ? 'Shift-' : ''}${event.metaKey || event.ctrlKey ? 'Mod-' : ''}${event.key.length === 1 ? event.key.toLowerCase() : event.key}`;

  const view = new EditorView(mount, {
    state: EditorState.create({ doc, selection: Selection.atStart(doc) }),
    editable: () => options.editable,
    attributes: { class: `sk-pm${options.className ? ` ${options.className}` : ''}`, spellcheck: 'true' },
    dispatchTransaction: (tr) => apply(view, tr),
    handleKeyDown: (_view, event) => {
      if (!options.editable || event.isComposing) return false;
      const handler = keys[chord(event)];
      if (!handler || !handler()) return false;
      event.preventDefault();
      return true;
    },
    handleDOMEvents: {
      // The browser's own Edit → Undo would undo against a DOM it did not build.
      beforeinput: (_view, event) => {
        const type = (event as InputEvent).inputType;
        if (type !== 'historyUndo' && type !== 'historyRedo') return false;
        event.preventDefault();
        stepHistory(type === 'historyUndo' ? undo : redo);
        return true;
      },
    },
  });

  handle = {
    view,
    history,
    run,
    undo: () => stepHistory(undo),
    redo: () => stepHistory(redo),
    destroy: () => view.destroy(),
  };
  options.onState?.(view.state);
  return handle;
}
