/**
 * Putting a task's content back into the script: the type setting that says
 * whether it is cleared from the Sidekick, what a part leaves behind, and the
 * drag payload that carries it.
 */
import { describe, it, expect } from 'vitest';
import type { Editor } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { testSchema, block } from '@core/test/screenplaySchema';
import { addTask, normalizeData, setTaskExcerpt, setTypeBehavior } from './data';
import { allTypes, emptyData, findType, type Excerpt } from './model';
import { planPutBack } from './actions';
import { captureSelection, readExcerptDrag, writeExcerptDrag, type ExcerptDrag } from './script';
import { unlinkedSource } from './script';

const editor = { schema: testSchema, isDestroyed: false } as unknown as Editor;

function excerpt(): Excerpt {
  const doc = testSchema.nodeFromJSON({ type: 'doc', content: [block('character', 'ANNA'), block('dialogue', 'You came back.')] });
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1, doc.content.size - 1) });
  return captureSelection(state)!.excerpt;
}

function taskOf(typeId: string, clear: boolean) {
  let data = emptyData();
  data = setTypeBehavior(data, typeId, { clearOnInsert: clear });
  const added = addTask(data, { typeId, excerpt: excerpt(), source: unlinkedSource });
  return { data: added.data, task: added.task, type: findType(added.data, typeId) };
}

describe('the clear setting', () => {
  it('is off for every built-in type until the writer turns it on', () => {
    expect(allTypes(emptyData()).every((type) => type.clearOnInsert === false)).toBe(true);
  });

  it('is kept for a built-in type and for a custom one, and survives reading the record again', () => {
    const { data } = taskOf('hold', true);
    expect(findType(data, 'hold')!.clearOnInsert).toBe(true);
    expect(findType(normalizeData(JSON.parse(JSON.stringify(data))), 'hold')!.clearOnInsert).toBe(true);
  });

  it('reads an older record (no setting) as off', () => {
    const data = normalizeData({ typeOverrides: { hold: { textAction: 'copy', scriptLink: 'required' } } });
    expect(findType(data, 'hold')!.clearOnInsert).toBe(false);
  });
});

describe('planPutBack', () => {
  it('leaves a track task alone when the type keeps content', () => {
    const { task, type } = taskOf('rewrite', false);
    expect(planPutBack(editor, task, type, null)).toEqual({ action: 'keep' });
  });

  it('marks a kept excerpt used when the whole of it goes back and the type keeps content', () => {
    const { task, type } = taskOf('alternate', false);
    expect(planPutBack(editor, task, type, null)).toEqual({ action: 'use' });
  });

  it('does not mark a kept excerpt used when only a part went back', () => {
    const { task, type } = taskOf('alternate', false);
    expect(planPutBack(editor, task, type, { from: 1, to: 3, text: 'AN' })).toEqual({ action: 'keep' });
  });

  it('removes a kept excerpt with nothing left when the type clears', () => {
    const { task, type } = taskOf('alternate', true);
    expect(planPutBack(editor, task, type, null)).toEqual({ action: 'remove' });
  });

  it('keeps a to-do with its subject and note, with the excerpt emptied', () => {
    const { task, type } = taskOf('rewrite', true);
    expect(planPutBack(editor, task, type, null)).toMatchObject({ action: 'trim', excerpt: { text: '', content: [] } });
  });

  it('trims only the part that went back', () => {
    const { task, type } = taskOf('alternate', true);
    const plan = planPutBack(editor, task, type, { from: 1, to: 5, text: 'ANNA' });
    expect(plan).toMatchObject({ action: 'trim' });
    expect(plan.action === 'trim' && plan.excerpt.text).toContain('You came back.');
    expect(plan.action === 'trim' && plan.excerpt.text).not.toContain('ANNA');
  });

  it('clears nothing when the excerpt was changed since the part was picked', () => {
    const { task, type } = taskOf('alternate', true);
    expect(planPutBack(editor, task, type, { from: 1, to: 5, text: 'ZZZZ' })).toEqual({ action: 'keep' });
  });

  it('clears nothing without a script to read the excerpt with', () => {
    const { task, type } = taskOf('alternate', true);
    expect(planPutBack(null, task, type, null)).toEqual({ action: 'keep' });
  });
});

describe('setTaskExcerpt', () => {
  it('changes only that task, and stamps it', () => {
    const { data, task } = taskOf('todo', false);
    const other = addTask(data, { typeId: 'todo', excerpt: excerpt(), source: unlinkedSource }).data;
    const next = setTaskExcerpt(other, task.id, { content: [], openStart: 0, openEnd: 0, text: '' }, new Date('2030-01-01T00:00:00Z'));
    expect(next.tasks.find((t) => t.id === task.id)!.excerpt.text).toBe('');
    expect(next.tasks.find((t) => t.id === task.id)!.updatedAt).toBe('2030-01-01T00:00:00.000Z');
    expect(next.tasks.filter((t) => t.id !== task.id)[0].excerpt.text).not.toBe('');
  });
});

/** The parts of DataTransfer the drag payload uses. */
function fakeTransfer() {
  const store = new Map<string, string>();
  return {
    setData: (type: string, value: string) => void store.set(type, value),
    getData: (type: string) => store.get(type) ?? '',
    get types() { return [...store.keys()]; },
  } as unknown as DataTransfer;
}

describe('the drag payload', () => {
  const drag: ExcerptDrag = { taskId: 't1', excerpt: excerpt(), part: { from: 1, to: 5, text: 'ANNA' } };

  it('round-trips a part and a whole excerpt', () => {
    const data = fakeTransfer();
    writeExcerptDrag(data, drag);
    expect(readExcerptDrag(data)).toEqual(drag);
    const whole = fakeTransfer();
    writeExcerptDrag(whole, { ...drag, part: null });
    expect(readExcerptDrag(whole)!.part).toBeNull();
  });

  it('ignores a drag that is not from the Sidekick, or is damaged', () => {
    expect(readExcerptDrag(null)).toBeNull();
    expect(readExcerptDrag(fakeTransfer())).toBeNull();
    const damaged = fakeTransfer();
    damaged.setData('application/x-od-sidekick-excerpt', '{not json');
    expect(readExcerptDrag(damaged)).toBeNull();
    const empty = fakeTransfer();
    empty.setData('application/x-od-sidekick-excerpt', JSON.stringify({ taskId: 'x' }));
    expect(readExcerptDrag(empty)).toBeNull();
  });
});
