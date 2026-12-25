/** What clicks and boxes in the Scene view choose, and what a drag of the gizmo moves. */
import { describe, expect, it } from 'vitest';

import { boxedObjects, boxedSelection, movedObjects, NOTHING_SELECTED, pickedSelection, pickHow, withoutGone, type Selection } from './scene-pick';

const sel = (...ids: string[]): Selection => ({ ids, primary: ids.at(-1) ?? null });
const keys = (x: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }>) => ({ ctrlKey: false, metaKey: false, shiftKey: false, ...x });

describe('a click in the Scene view', () => {
  it('replaces the selection, or with a key held adds to it', () => {
    expect([keys({}), keys({ ctrlKey: true }), keys({ metaKey: true }), keys({ shiftKey: true }), keys({ ctrlKey: true, shiftKey: true })].map(pickHow)).toEqual(['replace', 'toggle', 'toggle', 'add', 'toggle']);
  });

  it('plain: chooses only the object, and nothing on empty ground', () => {
    expect(pickedSelection(sel('a', 'b'), 'c', 'replace')).toEqual(sel('c'));
    expect(pickedSelection(sel('a', 'b'), null, 'replace')).toEqual(NOTHING_SELECTED);
  });

  it('Ctrl: takes the object in or out; the one shown is the last one still chosen', () => {
    expect(pickedSelection(sel('a'), 'b', 'toggle')).toEqual(sel('a', 'b'));
    expect(pickedSelection(sel('a', 'b', 'c'), 'c', 'toggle')).toEqual(sel('a', 'b'));
    expect(pickedSelection(sel('a', 'b', 'c'), 'a', 'toggle')).toEqual(sel('b', 'c'));
    expect(pickedSelection(sel('a'), 'a', 'toggle')).toEqual(NOTHING_SELECTED);
  });

  it('Shift: only takes in; a chosen object becomes the one shown', () => {
    expect(pickedSelection(sel('a', 'b'), 'a', 'add')).toEqual(sel('b', 'a'));
    expect(pickedSelection(sel('a'), 'b', 'add')).toEqual(sel('a', 'b'));
  });

  it('that misses everything keeps the selection while adding', () => {
    const now = sel('a', 'b');
    expect(pickedSelection(now, null, 'toggle')).toBe(now);
    expect(pickedSelection(now, null, 'add')).toBe(now);
  });
});

describe('a box in the Scene view', () => {
  it('replaces the selection or adds to it, and keeps showing the object still chosen', () => {
    expect(boxedSelection(sel('a', 'x'), ['b', 'c'], false)).toEqual(sel('b', 'c'));
    expect(boxedSelection(sel('a', 'b'), ['b', 'c'], false)).toEqual({ ids: ['b', 'c'], primary: 'b' });
    expect(boxedSelection(sel('a', 'b'), ['b', 'c'], true)).toEqual({ ids: ['a', 'b', 'c'], primary: 'b' });
    expect(boxedSelection(sel('a'), [], false)).toEqual(NOTHING_SELECTED);
  });

  /** A house copy with a door and a lamp copy nested in it, a crate with a cup on it, a light, a folder. */
  const objects = [
    { id: 'house', parentId: null, prefab: { root: true } },
    { id: 'door', parentId: 'house', prefab: {} },
    { id: 'lamp', parentId: 'door', prefab: { root: true } },
    { id: 'bulb', parentId: 'lamp', prefab: {} },
    { id: 'wreath', parentId: 'door' },
    { id: 'crate', parentId: null },
    { id: 'cup', parentId: 'crate' },
    { id: 'sun', parentId: null },
    { id: 'folder', parentId: null },
  ];
  const within = (drawn: Record<string, boolean>, icons: Record<string, boolean> = {}): string[] =>
    boxedObjects(objects, { drawn: new Map(Object.entries(drawn)), icons: new Map(Object.entries(icons)) }, (o) => (o.prefab as { root?: true } | undefined)?.root === true);

  it('chooses what is drawn wholly inside, and by its icon only what draws nothing', () => {
    expect(within({ crate: false, cup: true }, { sun: true })).toEqual(['cup', 'sun']);
    expect(within({ crate: true, cup: true }, { crate: false, sun: false })).toEqual(['crate', 'cup']);
    expect(within({})).toEqual([]);
  });

  it('chooses a linked prefab copy as one thing, whatever its own icon does', () => {
    expect(within({ door: true, bulb: true, wreath: true }, { house: false, lamp: false })).toEqual(['house', 'wreath']);
    expect(within({}, { house: true, lamp: true })).toEqual(['house']);
  });

  it('chooses no part of a copy that sticks out, but a copy nested in it', () => {
    expect(within({ door: true, bulb: false }, { house: true })).toEqual([]);
    expect(within({ door: false, bulb: true })).toEqual(['lamp']);
  });

  it('takes a part whose copy starts out of sight as standing for itself', () => {
    expect(boxedObjects([{ id: 'part', parentId: 'gone', prefab: {} }], { drawn: new Map([['part', true]]), icons: new Map() }, () => false)).toEqual(['part']);
  });
});

describe('the selection as objects go', () => {
  it('leaves out what is gone, and is the same one when nothing is', () => {
    const now = sel('a', 'b', 'c');
    expect(withoutGone(now, (id) => id === 'c')).toEqual(sel('a', 'b'));
    expect(withoutGone(now, (id) => id === 'a')).toEqual({ ids: ['b', 'c'], primary: 'c' });
    expect(withoutGone(now, () => false)).toBe(now);
    expect(withoutGone(now, () => true)).toEqual(NOTHING_SELECTED);
  });
});

describe('what a drag of the gizmo moves', () => {
  const parents: Record<string, string> = { hand: 'arm', arm: 'body', cup: 'table', files: 'root' };
  const parentOf = (id: string): string | null => parents[id] ?? null;
  const all = (): boolean => true;

  it('is every chosen object, the one shown first', () => {
    expect(movedObjects({ ids: ['a', 'b', 'c'], primary: 'b' }, parentOf, all)).toEqual(['b', 'a', 'c']);
    expect(movedObjects(NOTHING_SELECTED, parentOf, all)).toEqual([]);
  });

  it('leaves out what goes with a chosen object above it, also when the one shown does', () => {
    expect(movedObjects(sel('body', 'cup', 'hand'), parentOf, all)).toEqual(['body', 'cup']);
    expect(movedObjects(sel('hand', 'cup'), parentOf, all)).toEqual(['cup', 'hand']);
  });

  it('leaves out what cannot move; the gizmo then stands on the last that can', () => {
    expect(movedObjects(sel('a', 'b', 'folder'), parentOf, (id) => id !== 'folder')).toEqual(['b', 'a']);
    // A folder above does not carry it: folders have no place of their own.
    expect(movedObjects(sel('body', 'arm'), parentOf, (id) => id !== 'body')).toEqual(['arm']);
    expect(movedObjects(sel('folder'), parentOf, () => false)).toEqual([]);
  });

  it('puts the gizmo on an object that can do what it does, when one is chosen', () => {
    expect(movedObjects(sel('a', 'b', 'spawn'), parentOf, all, (id) => id !== 'spawn')).toEqual(['b', 'a', 'spawn']);
    expect(movedObjects(sel('spawn'), parentOf, all, () => false)).toEqual(['spawn']);
  });
});
