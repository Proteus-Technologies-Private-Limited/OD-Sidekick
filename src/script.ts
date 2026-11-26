/**
 * Everything the Sidekick does with the script itself: capture a selection
 * (or something dragged out of it) with its formatting, find a task's text
 * again, put a kept excerpt back, and draw an excerpt as formatted text.
 *
 * Capture and lookup take an EditorState, not a view, so they are tested
 * against the real screenplay schema without a browser.
 */
import { DOMParser as PMDOMParser, DOMSerializer, Fragment, Slice, type Schema, type Node as PMNode } from '@tiptap/pm/model';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import type { Excerpt, TaskSource } from './model';

/** How much of a selection is kept, so one stray Select All cannot fill the script. */
export const MAX_EXCERPT_CHARS = 20_000;

export interface Capture {
  excerpt: Excerpt;
  source: TaskSource;
}

function textOf(slice: Slice): string {
  return slice.content.textBetween(0, slice.content.size, '\n\n', '\n').trim();
}

/** The scene (heading, uid, index) a document position sits in. */
export function sceneAt(doc: PMNode, pos: number): Omit<TaskSource, 'elementType'> {
  let heading: PMNode | null = null;
  let index = -1;
  doc.forEach((child, offset) => {
    if (offset > pos) return;
    if (child.type.name === 'sceneHeading') {
      heading = child;
      index += 1;
    }
  });
  const found = heading as PMNode | null;
  return {
    sceneHeading: found ? found.textContent.trim() || null : null,
    sceneUid: found && typeof found.attrs.sceneUid === 'string' && found.attrs.sceneUid ? found.attrs.sceneUid : null,
    sceneIndex: index >= 0 ? index : null,
  };
}

function excerptFromSlice(slice: Slice): Excerpt | null {
  const text = textOf(slice);
  if (!text) return null;
  if (text.length > MAX_EXCERPT_CHARS) {
    throw new Error(`That selection is too long to file (${text.length.toLocaleString()} characters; the limit is ${MAX_EXCERPT_CHARS.toLocaleString()}). Select a smaller part.`);
  }
  const json = slice.toJSON() as { content?: Excerpt['content']; openStart?: number; openEnd?: number } | null;
  return {
    content: json?.content ?? [],
    openStart: json?.openStart ?? 0,
    openEnd: json?.openEnd ?? 0,
    text,
  };
}

/** The current selection, with its formatting and where it is; null when nothing is selected. */
export function captureSelection(state: EditorState): Capture | null {
  const { from, to, empty } = state.selection;
  if (empty) return null;
  // includeParents: a selection inside one element keeps that element (its
  // type and attributes) — as ProseMirror's own drag slice does — rather than
  // coming back as bare text.
  const excerpt = excerptFromSlice(state.doc.slice(from, to, true));
  if (!excerpt) return null;
  return {
    excerpt,
    source: { ...sceneAt(state.doc, from), elementType: state.doc.resolve(from).parent.type.name },
  };
}

/**
 * What a drop on the panel carries, best first:
 * 1. the slice ProseMirror is dragging out of this editor — exact, with marks;
 * 2. `text/html` from anywhere (another script, a web page), read through the
 *    screenplay schema so only what the script can hold survives;
 * 3. `text/plain`, one Action per paragraph.
 */
export function captureDrop(editor: Editor, data: DataTransfer | null): Capture | null {
  const { state, view } = editor;
  const dragging = (view as unknown as { dragging?: { slice: Slice } | null }).dragging;
  if (dragging?.slice && dragging.slice.content.size > 0) {
    // A drag out of the editor starts from its selection, so that is where it came from.
    const fromSelection = captureSelection(state);
    const excerpt = excerptFromSlice(dragging.slice);
    if (excerpt) {
      return {
        excerpt,
        source: fromSelection?.source ?? { sceneHeading: null, sceneUid: null, sceneIndex: null, elementType: null },
      };
    }
  }
  const html = data?.getData('text/html');
  if (html) {
    const slice = sliceFromHtml(state.schema, html);
    const excerpt = slice && excerptFromSlice(slice);
    if (excerpt) return { excerpt, source: { sceneHeading: null, sceneUid: null, sceneIndex: null, elementType: null } };
  }
  const text = data?.getData('text/plain');
  if (text?.trim()) {
    const excerpt = excerptFromSlice(sliceFromText(state.schema, text));
    if (excerpt) return { excerpt, source: { sceneHeading: null, sceneUid: null, sceneIndex: null, elementType: null } };
  }
  return null;
}

/** HTML parsed in an inert template: nothing in it runs, loads or renders. */
function sliceFromHtml(schema: Schema, html: string): Slice | null {
  try {
    const template = document.createElement('template');
    template.innerHTML = html;
    return PMDOMParser.fromSchema(schema).parseSlice(template.content);
  } catch (err) {
    console.warn('[sidekick] could not read the dropped HTML; using its text', err);
    return null;
  }
}

function sliceFromText(schema: Schema, text: string): Slice {
  const action = schema.nodes.action ?? schema.topNodeType.contentMatch.defaultType;
  if (!action) return Slice.empty;
  const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  return new Slice(Fragment.from(paragraphs.map((p) => action.create(null, schema.text(p)))), 0, 0);
}

// ── Finding a task in the script ──

export interface Located {
  from: number;
  to: number;
  /** True when the text itself was found; false when only its scene was. */
  exact: boolean;
}

/** The first line of the excerpt worth searching for. */
function firstLineOf(excerpt: Excerpt): string {
  return excerpt.text.split('\n').map((l) => l.trim()).find((l) => l.length >= 3) ?? excerpt.text.trim();
}

/**
 * Where a task's text is now. Positions move as the script is edited, and an
 * FDX or Fountain round trip renumbers everything, so the text is searched
 * for — first inside the scene it came from, then anywhere — and the scene
 * heading is the fallback.
 */
export function locate(doc: PMNode, excerpt: Excerpt, source: TaskSource): Located | null {
  // Searched by its start (a long line may since have been edited near its
  // end); a hit selects the whole first line when it is all still there.
  const line = firstLineOf(excerpt);
  const needle = line.slice(0, 120);
  const hits: Array<{ from: number; to: number }> = [];
  if (needle) {
    doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      const text = node.textContent;
      let at = text.indexOf(needle);
      while (at >= 0) {
        const length = text.startsWith(line, at) ? line.length : needle.length;
        hits.push(textRange(node, pos, at, length));
        at = text.indexOf(needle, at + 1);
      }
      return false;
    });
  }
  const scene = findScene(doc, source);
  if (hits.length) {
    const inScene = scene ? hits.find((h) => h.from >= scene.from && h.from < scene.end) : undefined;
    return { ...(inScene ?? hits[0]), exact: true };
  }
  return scene ? { from: scene.from + 1, to: scene.from + 1, exact: false } : null;
}

/**
 * The document position of a text offset inside a textblock, counting the way
 * `textContent` does: text by character, and a leaf such as a hard break by
 * its leaf text (one "\n").
 */
function posAtTextOffset(block: PMNode, blockPos: number, offset: number): number {
  let seen = 0;
  let result = blockPos + 1 + block.content.size;
  let done = false;
  block.forEach((child, childOffset) => {
    if (done) return;
    const start = blockPos + 1 + childOffset;
    const length = child.isText ? child.text!.length : child.textContent.length;
    if (child.isText ? offset <= seen + length : offset < seen + length) {
      result = child.isText ? start + (offset - seen) : start;
      done = true;
      return;
    }
    seen += length;
  });
  return result;
}

/** A text offset and length inside a textblock, as document positions. */
function textRange(block: PMNode, blockPos: number, offset: number, length: number): { from: number; to: number } {
  return { from: posAtTextOffset(block, blockPos, offset), to: posAtTextOffset(block, blockPos, offset + length) };
}

function findScene(doc: PMNode, source: TaskSource): { from: number; end: number } | null {
  const heads: Array<{ pos: number; node: PMNode }> = [];
  doc.forEach((child, offset) => {
    if (child.type.name === 'sceneHeading') heads.push({ pos: offset, node: child });
  });
  let i = source.sceneUid ? heads.findIndex((h) => h.node.attrs.sceneUid === source.sceneUid) : -1;
  if (i < 0 && source.sceneHeading) {
    const wanted = source.sceneHeading.trim().toUpperCase();
    const matches = heads.map((h, idx) => (h.node.textContent.trim().toUpperCase() === wanted ? idx : -1)).filter((idx) => idx >= 0);
    // Several scenes can share a heading; the one at the same place wins.
    i = matches.find((idx) => idx === source.sceneIndex) ?? matches[0] ?? -1;
  }
  if (i < 0) return null;
  return { from: heads[i].pos, end: heads[i + 1]?.pos ?? doc.content.size };
}

/** The nearest ancestor of `el` that scrolls vertically. */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

/**
 * Scroll the script so document position `pos` sits a third of the way down
 * the view. ProseMirror's own scrollIntoView does not move OpenDraft's
 * paginated, zoomable page, so this scrolls the page's container directly —
 * the way core's scene navigator does.
 */
export function scrollToPosition(editor: Editor, pos: number): void {
  const { view } = editor;
  const container = scrollParent(view.dom as HTMLElement);
  if (!container) return;
  try {
    const coords = view.coordsAtPos(Math.max(0, Math.min(pos, view.state.doc.content.size)));
    const box = container.getBoundingClientRect();
    const target = container.scrollTop + (coords.top - box.top) - container.clientHeight / 3;
    container.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
  } catch (err) {
    console.warn('[sidekick] could not scroll to the task in the script', err);
  }
}

/** Select the task's text (or its scene) and bring it into view. Null when it is nowhere. */
export function revealInScript(editor: Editor, excerpt: Excerpt, source: TaskSource): Located | null {
  const found = locate(editor.state.doc, excerpt, source);
  if (!found) return null;
  const { state, view } = editor;
  const selection = TextSelection.create(state.doc, found.from, found.to);
  view.dispatch(state.tr.setSelection(selection));
  // Focus without letting the browser jump the page, then scroll ourselves
  // once the selection is drawn.
  try {
    (view.dom as HTMLElement).focus({ preventScroll: true });
  } catch {
    view.focus();
  }
  requestAnimationFrame(() => scrollToPosition(editor, found.from));
  return found;
}

// ── Putting an excerpt back ──

/** The excerpt as a slice of this script's schema; throws if the schema cannot hold it. */
export function excerptSlice(schema: Schema, excerpt: Excerpt): Slice {
  return Slice.fromJSON(schema, { content: excerpt.content, openStart: excerpt.openStart, openEnd: excerpt.openEnd });
}

/**
 * The transaction that puts an excerpt back: as whole elements of their own,
 * with their formatting, below the element the cursor is in — never merged
 * into it, never replacing what is selected. The inserted text ends up
 * selected, so the writer sees what came in.
 *
 * A selection that started or ended inside an element was stored "open" there;
 * re-inserting it open would glue it onto the neighbouring element, so it goes
 * back closed. Content that cannot stand at the top level of the script (a
 * cell of a dual-dialogue column, say) goes in at the cursor instead.
 */
export function insertTransaction(state: EditorState, excerpt: Excerpt): Transaction {
  const schema = state.schema;
  const nodes = Fragment.fromJSON(schema, excerpt.content);
  const { $to } = state.selection;
  const after = $to.depth >= 1 ? $to.after(1) : $to.pos;
  const index = state.doc.resolve(after).index();
  if (nodes.size > 0 && state.doc.canReplace(index, index, nodes)) {
    const tr = state.tr.insert(after, nodes);
    const end = after + nodes.size;
    const from = Math.min(after + 1, end);
    return tr.setSelection(TextSelection.between(tr.doc.resolve(from), tr.doc.resolve(Math.max(from, end - 1)))).scrollIntoView();
  }
  const at = $to.pos;
  return state.tr.replaceRange(at, at, excerptSlice(schema, excerpt)).scrollIntoView();
}

/** Insert the excerpt (see insertTransaction) and return focus to the script. */
export function insertExcerpt(editor: Editor, excerpt: Excerpt): void {
  editor.view.dispatch(insertTransaction(editor.state, excerpt));
  try {
    (editor.view.dom as HTMLElement).focus({ preventScroll: true });
  } catch {
    editor.view.focus();
  }
  const at = editor.state.selection.from;
  requestAnimationFrame(() => scrollToPosition(editor, at));
}

// ── Drawing an excerpt ──

/**
 * The excerpt as DOM built by the script's own schema — the same markup the
 * editor draws (`data-type` per element, `<strong>`/`<em>`/`<u>` for marks).
 * Built from the schema, never from stored HTML, so nothing in a task can
 * inject markup. Null when the schema cannot read it (e.g. a type the script
 * no longer has); the caller shows the plain text.
 */
export function renderExcerpt(schema: Schema, excerpt: Excerpt): DocumentFragment | HTMLElement | null {
  try {
    const fragment = Fragment.fromJSON(schema, excerpt.content);
    return DOMSerializer.fromSchema(schema).serializeFragment(fragment);
  } catch (err) {
    console.warn('[sidekick] could not draw an excerpt with its formatting; showing its text', err);
    return null;
  }
}
