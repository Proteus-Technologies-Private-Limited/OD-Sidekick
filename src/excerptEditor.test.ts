/**
 * The excerpt as a document: selecting a part, clearing a part, editing
 * commands, and undo — against core's real screenplay schema, no browser.
 */
import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { testSchema, block } from '@core/test/screenplaySchema';
import type { Excerpt } from './model';
import {
  docToExcerpt, excerptDoc, joinBackward, joinForward, markActive, newHistory, partOf, recordChange, redo, setElementType,
  splitElement, toggleMark, undo, withoutPart, wholeExcerpt,
} from './excerptEditor';
import { captureSelection, excerptSlice, insertPart } from './script';

const docJSON = {
  type: 'doc',
  content: [
    { type: 'sceneHeading', attrs: { sceneUid: 'kitchen' }, content: [{ type: 'text', text: 'INT. KITCHEN - NIGHT' }] },
    block('character', 'ANNA'),
    { type: 'dialogue', content: [{ type: 'text', text: 'You came ' }, { type: 'text', text: 'back', marks: [{ type: 'italic' }] }, { type: 'text', text: '.' }] },
    block('action', 'Rain on the glass.'),
  ],
};

/** An excerpt captured from the script, as the Sidekick files one. */
function excerptOf(text: string, endText: string, extra = 0): Excerpt {
  const doc = testSchema.nodeFromJSON(docJSON);
  let from = -1;
  let to = -1;
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    if (from < 0 && node.text!.includes(text)) from = pos + node.text!.indexOf(text);
    if (node.text!.includes(endText)) to = pos + node.text!.indexOf(endText) + endText.length + extra;
  });
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, from, to) });
  return captureSelection(state)!.excerpt;
}

const stateOf = (excerpt: Excerpt) => EditorState.create({ doc: excerptDoc(testSchema, excerpt)! });

/** Document position of the nth character of the document's text. */
function pos(state: EditorState, text: string, offset = 0): number {
  let found = -1;
  state.doc.descendants((node, at) => {
    if (found < 0 && node.isText && node.text!.includes(text)) found = at + node.text!.indexOf(text) + offset;
  });
  return found;
}

const select = (state: EditorState, from: number, to: number) => state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));

describe('excerptDoc and docToExcerpt', () => {
  it('round-trips an excerpt, keeping elements, marks and open edges', () => {
    const excerpt = excerptOf('ANNA', 'back', 1);
    const doc = excerptDoc(testSchema, excerpt)!;
    expect(doc.childCount).toBe(2);
    const again = docToExcerpt(doc, excerpt);
    expect(again.content).toEqual(excerpt.content);
    expect(again.text).toBe(excerpt.text);
    expect(again.openStart).toBe(excerpt.openStart);
    expect(JSON.stringify(again.content)).toContain('"italic"');
  });

  it('is null for content the schema cannot hold', () => {
    const bad: Excerpt = { content: [{ type: 'notAnElement', content: [] }], openStart: 0, openEnd: 0, text: 'x' };
    expect(excerptDoc(testSchema, bad)).toBeNull();
  });

  it('is an empty excerpt when everything was deleted', () => {
    const doc = testSchema.nodeFromJSON({ type: 'doc', content: [{ type: 'action' }] });
    expect(docToExcerpt(doc).text).toBe('');
    expect(docToExcerpt(doc).content).toEqual([]);
  });

  it('never keeps open edges deeper than the content has', () => {
    const doc = testSchema.nodeFromJSON({ type: 'doc', content: [{ type: 'action' }] });
    // A text-less element still has an inside to be open to; plain text does not.
    const excerpt = docToExcerpt(testSchema.nodeFromJSON({ type: 'doc', content: [block('action', 'Hi')] }), { openStart: 5, openEnd: 5 });
    expect(excerpt.openStart).toBeLessThanOrEqual(1);
    expect(doc.childCount).toBe(1);
    expect(() => excerptSlice(testSchema, excerpt)).not.toThrow();
  });
});

describe('partOf', () => {
  it('is null with nothing selected', () => {
    expect(partOf(stateOf(excerptOf('ANNA', 'back', 1)))).toBeNull();
  });

  it('keeps the formatting of the selected part, and puts it back in the script', () => {
    const state0 = stateOf(excerptOf('ANNA', 'back', 1));
    const state = select(state0, pos(state0, 'You came ', 4), pos(state0, '.', 1));
    const part = partOf(state)!;
    expect(part.excerpt.text).toBe('came back.');
    expect(JSON.stringify(part.excerpt.content)).toContain('"italic"');
    expect(part.excerpt.content.map((n) => n.type)).toEqual(['dialogue']);
    // It can be inserted into a script as a part of a line.
    const script = EditorState.create({ doc: testSchema.nodeFromJSON({ type: 'doc', content: [block('action', 'Anna waits.')] }) });
    const slice = excerptSlice(testSchema, part.excerpt);
    const tr = script.tr.replaceRange(8, 8, slice);
    expect(tr.doc.textContent).toContain('came back.');
  });
});

describe('partOf, open edges', () => {
  it('is open at an end that stops inside an element, and closed where a whole element is taken', () => {
    const state0 = stateOf(excerptOf('ANNA', 'back', 1));
    const inside = partOf(select(state0, pos(state0, 'You came ', 4), pos(state0, '.', 1)))!.excerpt;
    expect([inside.openStart, inside.openEnd]).toEqual([1, 0]);
    const whole = partOf(select(state0, pos(state0, 'You came '), pos(state0, '.', 1)))!.excerpt;
    expect([whole.openStart, whole.openEnd]).toEqual([0, 0]);
    const cut = partOf(select(state0, pos(state0, 'ANNA', 1), pos(state0, 'You came ', 3)))!.excerpt;
    expect([cut.openStart, cut.openEnd]).toEqual([1, 1]);
  });
});

describe('withoutPart', () => {
  it('removes just the part and keeps the rest with its formatting', () => {
    const excerpt = excerptOf('ANNA', 'back', 1);
    const state0 = stateOf(excerpt);
    const from = pos(state0, 'You came ', 4);
    const to = pos(state0, 'back');
    const rest = withoutPart(testSchema, excerpt, { from, to, text: 'came' })!;
    expect(rest.text).toBe('ANNA\n\nYou back.');
    expect(JSON.stringify(rest.content)).toContain('"italic"');
  });

  it('takes an element away with its text, rather than leaving it empty', () => {
    const excerpt = excerptOf('ANNA', 'back', 1);
    const state0 = stateOf(excerpt);
    const rest = withoutPart(testSchema, excerpt, { from: pos(state0, 'You came ') - 1, to: pos(state0, '.', 1) + 1, text: 'You came back.' })!;
    expect(rest.content.map((n) => n.type)).toEqual(['character']);
    expect(rest.text).toBe('ANNA');
  });

  it('keeps the unselected end of an element that was only partly taken', () => {
    const excerpt = excerptOf('ANNA', 'back', 1);
    const state0 = stateOf(excerpt);
    const rest = withoutPart(testSchema, excerpt, { from: pos(state0, 'ANNA', 2), to: pos(state0, 'You came ', 3), text: 'NA\n\nYou' })!;
    expect(rest.content.map((n) => n.type)).toEqual(['character', 'dialogue']);
    expect(rest.text).toBe('AN\n\n came back.');
  });

  it('empties the excerpt when the part is all of it', () => {
    expect(withoutPart(testSchema, excerptOf('ANNA', 'back', 1), null)!.text).toBe('');
  });

  it('refuses when the excerpt no longer has that text there', () => {
    const excerpt = excerptOf('ANNA', 'back', 1);
    expect(withoutPart(testSchema, excerpt, { from: 1, to: 3, text: 'zz' })).toBeNull();
    expect(withoutPart(testSchema, excerpt, { from: 1, to: 9999, text: 'ANNA' })).toBeNull();
  });
});

describe('wholeExcerpt', () => {
  it('has no open edges, so whole elements are placed between elements', () => {
    const excerpt = excerptOf('ANNA', 'back', 1);
    expect(excerpt.openStart).toBeGreaterThan(0);
    expect(wholeExcerpt(excerpt)).toMatchObject({ openStart: 0, openEnd: 0, text: excerpt.text });
  });
});

describe('editing commands', () => {
  const dialogue = () => stateOf(excerptOf('ANNA', 'back', 1));

  it('Enter splits an element and keeps its type', () => {
    const state = dialogue();
    const at = pos(state, 'You came ', 3);
    let next = select(state, at, at);
    splitElement(next, (tr) => { next = next.apply(tr); });
    expect(next.doc.childCount).toBe(3);
    expect(next.doc.child(1).textContent).toBe('You');
    expect(next.doc.child(2).type.name).toBe('dialogue');
  });

  it('Backspace at the start of an element joins it to the one before', () => {
    const state = dialogue();
    const at = pos(state, 'You came ');
    let next = select(state, at, at);
    expect(joinBackward(next, (tr) => { next = next.apply(tr); })).toBe(true);
    expect(next.doc.childCount).toBe(1);
    expect(next.doc.textContent).toContain('ANNAYou came');
  });

  it('Backspace at the very start does nothing, and Delete at the end does nothing', () => {
    const state = dialogue();
    const start = select(state, 1, 1);
    expect(joinBackward(start, (tr) => { throw new Error(`unexpected ${tr}`); })).toBe(true);
    const end = state.doc.content.size - 1;
    expect(joinForward(select(state, end, end), (tr) => { throw new Error(`unexpected ${tr}`); })).toBe(true);
  });

  it('Delete at the end of an element joins the next into it', () => {
    const state = dialogue();
    const at = pos(state, 'ANNA', 4);
    let next = select(state, at, at);
    joinForward(next, (tr) => { next = next.apply(tr); });
    expect(next.doc.childCount).toBe(1);
  });

  it('leaves Backspace to the browser inside text', () => {
    const state = dialogue();
    const at = pos(state, 'You came ', 3);
    expect(joinBackward(select(state, at, at))).toBe(false);
  });

  it('toggles a mark over a selection, and reports it', () => {
    const state0 = dialogue();
    const bold = testSchema.marks.bold;
    const from = pos(state0, 'ANNA');
    let state = select(state0, from, from + 4);
    expect(markActive(state, bold)).toBe(false);
    toggleMark(bold)(state, (tr) => { state = state.apply(tr); });
    expect(markActive(state, bold)).toBe(true);
    toggleMark(bold)(state, (tr) => { state = state.apply(tr); });
    expect(markActive(state, bold)).toBe(false);
  });

  it('changes the element type', () => {
    const state0 = dialogue();
    const at = pos(state0, 'ANNA');
    let state = select(state0, at, at);
    expect(setElementType(testSchema.nodes.dialogue)(state, (tr) => { state = state.apply(tr); })).toBe(true);
    expect(state.doc.child(0).type.name).toBe('dialogue');
    // Already that type: nothing to do.
    expect(setElementType(testSchema.nodes.dialogue)(state)).toBe(false);
  });
});

describe('undo and redo', () => {
  it('steps back and forward, and groups quick typing into one step', () => {
    let state = stateOf(excerptOf('ANNA', 'back', 1));
    const history = newHistory();
    const original = state.doc;
    const type = (text: string, at: number) => {
      recordChange(history, state.doc, at);
      state = state.apply(state.tr.insertText(text, 2));
    };
    type('a', 1000);
    type('b', 1200); // within 600 ms of the last: the same step
    type('c', 3000); // a new step
    expect(history.undo).toHaveLength(2);

    state = state.apply(undo(history, state)!);
    expect(state.doc.textContent).toMatch(/^Aba/);
    expect(state.doc.textContent).not.toContain('Acba');
    state = state.apply(undo(history, state)!);
    expect(state.doc.eq(original)).toBe(true);
    expect(undo(history, state)).toBeNull();

    state = state.apply(redo(history, state)!);
    expect(state.doc.textContent).toMatch(/^Aba/);
    expect(history.redo).toHaveLength(1);
  });

  it('a new edit clears what could be redone', () => {
    let state = stateOf(excerptOf('ANNA', 'back', 1));
    const history = newHistory();
    recordChange(history, state.doc, 1000);
    state = state.apply(state.tr.insertText('x', 2));
    state = state.apply(undo(history, state)!);
    expect(history.redo).toHaveLength(1);
    recordChange(history, state.doc, 5000);
    expect(history.redo).toHaveLength(0);
  });
});

describe('insertPart', () => {
  it('is exported for the button route', () => {
    expect(typeof insertPart).toBe('function');
  });
});
