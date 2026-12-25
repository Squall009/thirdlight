/** One edit of every chosen object: what each gets, and one command per scene as one undo step. */
import { describe, expect, it } from 'vitest';

import { byScene, chosenObjects, componentEdits, editArgs, editScenes, mapEdits, rootsOf, sameArgs, takenTransform, withEntry } from './edit-selection';
import type { ProjectedEntity } from './projection';

const object = (id: string, sceneId?: string): ProjectedEntity => ({ id, name: id, parentId: null, ...(sceneId !== undefined ? { sceneId } : {}), components: {} }) as unknown as ProjectedEntity;

describe('the chosen objects', () => {
  const all = ['a', 'b', 'c', 'd'].map((id) => object(id));

  it('are the one shown and then the others, in document order', () => {
    expect(chosenObjects(all, all[2]!, ['d', 'a', 'c']).map((e) => e.id)).toEqual(['c', 'a', 'd']);
    expect(chosenObjects(all, all[2]!, ['c']).map((e) => e.id)).toEqual(['c']);
    expect(chosenObjects(all, null, ['a', 'b'])).toEqual([]);
  });

  it('keep the shown object as it is drawn, whatever the list holds of it', () => {
    const dragged = { ...all[1]!, position: [1, 2, 3] } as ProjectedEntity;
    expect(chosenObjects(all, dragged, ['a', 'b'])[0]).toBe(dragged);
  });

  it('are told apart by scene', () => {
    const over = [object('a', 's1'), object('b', 's2'), object('c', 's1')];
    expect(byScene(over).map((s) => s.map((e) => e.id))).toEqual([['a', 'c'], ['b']]);
  });
});

describe('the chosen objects that others go with', () => {
  it('are those no other chosen one is above, however far up', () => {
    const all = new Map([object('a'), { ...object('b'), parentId: 'a' }, { ...object('c'), parentId: 'b' }, object('d')].map((e) => [e.id, e]));
    const roots = (...ids: string[]): string[] => rootsOf(ids, (id) => all.get(id)).map((e) => e.id);
    expect(roots('c', 'a', 'd')).toEqual(['a', 'd']);
    expect(roots('c', 'b')).toEqual(['b']);
    expect(roots('d', 'gone', 'c')).toEqual(['d', 'c']);
  });
});

describe('the arguments of an edit', () => {
  it('name one object alone, and several with what they share once', () => {
    expect(editArgs([{ id: 'a', value: { x: 1 } }], 'value', 'values', { component: 'light' })).toEqual({ entityId: 'a', component: 'light', value: { x: 1 } });
    expect(editArgs([{ id: 'a', value: { x: 1 } }, { id: 'b', value: { x: 1 } }], 'value', 'values')).toEqual({ entityId: 'a', value: { x: 1 }, entityIds: ['b'] });
    expect(editArgs([{ id: 'a', value: null }, { id: 'b', value: null }], 'value', 'values')).toEqual({ entityId: 'a', value: null, entityIds: ['b'] });
    expect(editArgs([], 'value', 'values')).toBeNull();
  });

  it('give each object its own when they differ', () => {
    expect(editArgs([{ id: 'a', value: { x: 1 } }, { id: 'b', value: { x: 2 } }], 'transform', 'transforms')).toEqual({ entityId: 'a', transform: { x: 1 }, entityIds: ['b'], transforms: [{ x: 2 }] });
  });

  it('do the same to each', () => {
    expect(sameArgs([{ id: 'a' }, { id: 'b' }], { static: true })).toEqual({ entityId: 'a', static: true, entityIds: ['b'] });
    expect(sameArgs([{ id: 'a' }], { static: true })).toEqual({ entityId: 'a', static: true });
    expect(sameArgs([], { static: true })).toBeNull();
  });
});

describe('a transform value typed for several objects', () => {
  it('leaves out what an object may not do: a spawn point turns and scales nowhere, a round collider evenly', () => {
    const plain = object('plain');
    const spawn = { ...object('spawn'), components: { playerSpawn: {} } };
    const ball = { ...object('ball'), components: { collider: { shape: { type: 'sphere', radius: 1 } } } };
    const turned = { position: [1, 2, 3], rotation: [0, 0, 1, 0], scale: [2, 1, 1] };
    expect(takenTransform(turned, plain)).toEqual(turned);
    expect(takenTransform(turned, spawn)).toEqual({ position: [1, 2, 3] });
    expect(takenTransform({ scale: [2, 2, 2] }, spawn)).toBeNull();
    expect(takenTransform(turned, ball)).toEqual({ position: [1, 2, 3], rotation: [0, 0, 1, 0] });
    expect(takenTransform({ scale: [2, 2, 2] }, ball)).toEqual({ scale: [2, 2, 2] });
  });
});

describe('sending an edit', () => {
  /** A client, and objects that can change while a command waits its turn. */
  function client(objects: ProjectedEntity[]) {
    const held = new Map(objects.map((o) => [o.id, o]));
    const groups: number[] = [];
    const c = {
      grouped: async <T>(action: (scope: unknown) => Promise<T>): Promise<T> => {
        groups.push(1);
        return action(c);
      },
    };
    return { c: c as never, objectOf: (id: string) => held.get(id), held, groups };
  }
  const args = (objects: ProjectedEntity[]): Record<string, unknown> | null => sameArgs(objects.filter((o) => o.name !== 'skip'), { static: true });

  it('is one command in one scene, and one for each scene as one step', async () => {
    const one = client([object('a', 's1'), object('b', 's1')]);
    const sent: unknown[] = [];
    const send = async (_c: unknown, make: () => Record<string, unknown>): Promise<boolean> => (sent.push(make()), true);
    expect(await editScenes(one.c, one.objectOf, ['a', 'b'], args, send)).toBe(true);
    expect(sent).toEqual([{ entityId: 'a', static: true, entityIds: ['b'] }]);
    expect(one.groups).toHaveLength(0);

    const two = client([object('a', 's1'), object('b', 's2')]);
    sent.length = 0;
    await editScenes(two.c, two.objectOf, ['a', 'b'], args, send);
    expect(sent).toEqual([{ entityId: 'a', static: true }, { entityId: 'b', static: true }]);
    expect(two.groups).toHaveLength(1);
  });

  it('sends nothing for a scene it changes nothing in, nor for objects that are gone', async () => {
    const { c, objectOf, groups } = client([object('a', 's1'), { ...object('b', 's2'), name: 'skip' }]);
    const sent: unknown[] = [];
    expect(await editScenes(c, objectOf, ['a', 'b', 'gone'], args, async (_c, make) => (sent.push(make()), true))).toBe(true);
    expect(sent).toEqual([{ entityId: 'a', static: true }]);
    expect(groups).toHaveLength(0);
  });

  it('makes the arguments again when the command goes out', async () => {
    const { c, objectOf, held } = client([object('a'), object('b')]);
    const sent: unknown[] = [];
    await editScenes(c, objectOf, ['a', 'b'], args, async (_c, make) => {
      held.delete('b');
      sent.push(make());
      return true;
    });
    expect(sent).toEqual([{ entityId: 'a', static: true }]);
  });

  it('stops at the first scene that refuses', async () => {
    const { c, objectOf } = client([object('a', 's1'), object('b', 's2')]);
    let sent = 0;
    expect(await editScenes(c, objectOf, ['a', 'b'], args, async () => ((sent += 1), false))).toBe(false);
    expect(sent).toBe(1);
  });
});

describe('what a change gives each object', () => {
  const lamp = (id: string, components: Record<string, unknown>): ProjectedEntity => ({ ...object(id), components }) as ProjectedEntity;

  it('is made from its own value; one it leaves as it is, or that has no such component, gets no edit', () => {
    const lamps = [lamp('a', { light: { power: 1 } }), lamp('b', { light: { power: 5, range: 2 } }), lamp('c', {}), lamp('d', { light: { power: 9 } })];
    expect(componentEdits(lamps, 'light', (now) => (now['power'] === 9 ? null : { power: Number(now['power']) + 1 }))).toEqual([{ id: 'a', value: { power: 2 } }, { id: 'b', value: { power: 6 } }]);
    expect(componentEdits(lamps, 'light', null).map((e) => [e.id, e.value])).toEqual([['a', null], ['b', null], ['d', null]]);
    expect(componentEdits(lamps, 'light', (_now, o) => (o.id === 'b' ? { power: 0 } : null))).toEqual([{ id: 'b', value: { power: 0 } }]);
  });

  it('is a whole map for a map component, which an object may not have yet', () => {
    const walls = [lamp('a', { materials: { trim: 'm1' } }), lamp('b', {}), lamp('c', { materials: { '*': 'm2' } }), lamp('d', { materials: { body: 'm2' } })];
    expect(mapEdits(walls, 'materials', (own) => withEntry(own, ['*'], 'm2'))).toEqual([{ id: 'a', value: { trim: 'm1', '*': 'm2' } }, { id: 'b', value: { '*': 'm2' } }, { id: 'd', value: { body: 'm2', '*': 'm2' } }]);
    expect(mapEdits(walls, 'materials', (own) => withEntry(own, ['*'], undefined))).toEqual([{ id: 'c', value: null }]);
  });
});

describe('one entry of a map', () => {
  it('is set, or taken out with the maps it leaves empty', () => {
    expect(withEntry(undefined, ['m1', 'glow'], 2)).toEqual({ m1: { glow: 2 } });
    expect(withEntry({ m1: { tint: '#000' }, m2: { wet: 1 } }, ['m1', 'glow'], 2)).toEqual({ m1: { tint: '#000', glow: 2 }, m2: { wet: 1 } });
    expect(withEntry({ m1: { glow: 5 }, m2: { wet: 1 } }, ['m1', 'glow'], undefined)).toEqual({ m2: { wet: 1 } });
    expect(withEntry({ m1: { glow: 5 } }, ['m1', 'glow'], undefined)).toBeNull();
    expect(withEntry({ body: 'mat-1' }, ['trim'], undefined)).toEqual({ body: 'mat-1' });
  });

  it('leaves the map it is made from as it was', () => {
    const own = { m1: { glow: 1 } };
    withEntry(own, ['m1', 'glow'], 2);
    expect(own).toEqual({ m1: { glow: 1 } });
  });
});
