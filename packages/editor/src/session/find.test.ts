import { describe, expect, it } from 'vitest';
import { NAME_RANKS } from '@thirdlight/shared';

import type { IndexEntryView } from './catalog';
import { findObjects, findQuery, findSections, foundItems, objectPlace, type FindRow } from './find';
import type { ProjectedEntity } from './projection';

const object = (id: string, name: string, more: Partial<ProjectedEntity> = {}): ProjectedEntity => ({ id, name, parentId: null, ...more }) as ProjectedEntity;
const item = (kind: string, name: string): IndexEntryView => ({ kind, id: name.toLowerCase(), path: `assets/${name}`, name, labels: [] });
const items = (typed: string, total: number, ...entries: IndexEntryView[]): ReturnType<typeof foundItems> => foundItems(typed, { total, entries });
const names = (rows: readonly FindRow[]): string[] => rows.map((r) => (r.type === 'object' ? r.object.name : r.type === 'item' ? r.item.name : `${r.type} ${r.count}`));
const everyScene = (): boolean => true;

describe('what the find box looks for', () => {
  it('looks for objects and items by the words, the closest names first', () => {
    expect(findQuery('old wall')).toEqual({ objects: 'old wall', items: { text: 'old wall', sort: 'match' } });
    expect(findQuery('   ')).toBeNull();
  });

  it('keeps to items for a kind, a label or a badge, and to objects for t:object', () => {
    expect(findQuery('t:material wall')).toEqual({ objects: null, items: { kinds: ['material'], text: 'wall', sort: 'match' } });
    expect(findQuery('l:outdoor wall')?.objects).toBeNull();
    expect(findQuery('f:voxel')?.objects).toBeNull();
    expect(findQuery('t:object wall')).toEqual({ objects: 'wall', items: null });
    expect(findQuery('t:object t:scene wall')).toEqual({ objects: 'wall', items: { kinds: ['object', 'scene'], text: 'wall', sort: 'match' } });
    // A type that names nothing finds nothing.
    expect(findQuery('t:zzz')).toEqual({ objects: null, items: null });
  });
});

describe('objects by name', () => {
  const scene = [object('a', 'Firewall'), object('b', 'Old wall'), object('c', 'Wall 10'), object('d', 'Wall 9'), object('e', 'Wall'), object('wall-of-f', 'Gate'), object('g', 'Tree')];

  it('lists the closest names first, then by name, and says how many there are', () => {
    const found = findObjects('wall', scene, everyScene);
    expect(found.first.map((e) => e.name)).toEqual(['Wall', 'Wall 9', 'Wall 10', 'Old wall', 'Firewall', 'Gate']);
    expect([found.total, found.rank]).toEqual([6, NAME_RANKS.same]);
    expect(findObjects('wall', scene, everyScene, 2).first.map((e) => e.name)).toEqual(['Wall', 'Wall 9']);
    expect(findObjects('fire wall', scene, everyScene).first.map((e) => e.id)).toEqual(['a']);
    expect(findObjects('door', scene, everyScene)).toEqual({ total: 0, inOpenScenes: 0, first: [], rank: NAME_RANKS.same });
  });

  it('takes the open scenes first among names as close, never before a closer name', () => {
    const level = [object('x', 'Wall 1', { sceneId: 'closed' }), object('y', 'Wall 2', { sceneId: 'open' }), object('z', 'Wall', { sceneId: 'closed' })];
    const found = findObjects('wall', level, (e) => e.sceneId === 'open');
    expect(found.first.map((e) => e.id)).toEqual(['z', 'y', 'x']);
    expect(found.inOpenScenes).toBe(1);
  });

  it('lists every object when only t:object is typed', () => {
    expect(findObjects('', scene, everyScene, 3).first.map((e) => e.name)).toEqual(['Firewall', 'Gate', 'Old wall']);
  });

  it('names where an object is, from its scene down', () => {
    const byId = new Map([object('f', 'Ruins'), object('g', 'Tower', { parentId: 'f' }), object('h', 'Door', { parentId: 'g' })].map((e) => [e.id, e]));
    expect(objectPlace(byId.get('h')!, (id) => byId.get(id), 'Level 2')).toBe('Level 2 › Ruins › Tower');
    expect(objectPlace(byId.get('f')!, (id) => byId.get(id), null)).toBe('');
  });
});

describe('the rows of the find box', () => {
  const many = (n: number): ProjectedEntity[] => Array.from({ length: n }, (_, i) => object(`o${i}`, `Wall ${i}`));

  it('puts the side with the closer name first', () => {
    const objects = findObjects('stone', [object('a', 'Stone wall')], everyScene);
    const found = findSections(objects, items('stone', 1, item('material', 'Stone')), false);
    expect(found.map((s) => s.of)).toEqual(['items', 'objects']);
  });

  it('settles names as close by what is being worked in', () => {
    const objects = findObjects('stone', [object('a', 'Stone')], everyScene);
    const same = items('stone', 1, item('material', 'Stone'));
    expect(findSections(objects, same, false).map((s) => s.of)).toEqual(['objects', 'items']);
    expect(findSections(objects, same, true).map((s) => s.of)).toEqual(['items', 'objects']);
  });

  it('shares the rows, and leads to all of what it does not show', () => {
    const objects = findObjects('wall', many(40), everyScene);
    const found = findSections(objects, items('wall', 3, item('material', 'Wall'), item('model', 'Wall a'), item('model', 'Wall b')), false, 8);
    expect(found.map((s) => [s.of, s.total, names(s.rows)])).toEqual([
      ['items', 3, ['Wall', 'Wall a', 'Wall b']],
      ['objects', 40, ['Wall 0', 'Wall 1', 'Wall 2', 'Wall 3', 'Wall 4', 'allObjects 40']],
    ]);
    // Both with more than their half: half each.
    const both = findSections(objects, items('wall', 90, ...Array.from({ length: 8 }, (_, i) => item('model', `Wall ${i}`))), false, 8);
    expect(both.map((s) => s.rows.length)).toEqual([5, 5]);
    expect(names(both[1]!.rows).at(-1)).toBe('allItems 90');
  });

  it('offers the Hierarchy only for what it lists, and no section for nothing found', () => {
    const closed = findObjects('wall', many(20), () => false);
    expect(names(findSections(closed, null, false, 4)[0]!.rows)).toEqual(['Wall 0', 'Wall 1', 'Wall 2', 'Wall 3']);
    expect(findSections(findObjects('door', many(2), everyScene), items('door', 0), false)).toEqual([]);
  });
});
