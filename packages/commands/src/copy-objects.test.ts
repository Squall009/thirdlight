/**
 * Copying objects of a scene by naming them (`pasteEntities {entityIds}`):
 * the editor's Duplicate and an agent's. What comes along, where the copies
 * stand and what they are called, what they name inside the copy, and that a
 * prefab's copies stay its copies.
 */

import { describe, expect, it } from 'vitest';
import { assembleSceneEntities, prefabPartId, prefabStageId, type EntityV3 } from '@thirdlight/project-model';
import { MAX_REQUEST_BYTES } from '@thirdlight/project-model/limits';

import { applyMutation, createCommandState } from './index';
import type { CommandState, MutationSuccess } from './index';
import { catalogAssembler } from './prefab-copy-edit';
import { m2EnvelopeV4 } from './test-fixtures';
import { at, boxEntity, cameraEntity, groupEntity, scene, v4State } from './test-scene';

type Ent = { id: string; name?: string; parentId?: string; parentPart?: string; components: Record<string, any> };
type State = CommandState;

const run = (s: State, op: string, args: Record<string, unknown>) => applyMutation(s, at(s, op, args));
function done(s: State, op: string, args: Record<string, unknown>): { s: State; r: MutationSuccess } {
  const out = run(s, op, args);
  if (!out.ok) throw new Error(`${op}: ${JSON.stringify(out.result.error).slice(0, 600)}`);
  return { s: out.state as State, r: out.result };
}
/** The copy an `instantiatePrefab` placed. */
const placedBy = (r: MutationSuccess): string => (r.change as { rootId: string }).rootId;
const refused = (s: State, args: Record<string, unknown>): Record<string, unknown> => {
  const out = run(s, 'pasteEntities', args);
  expect(out.ok).toBe(false);
  return (out.result as unknown as { error: Record<string, unknown> }).error;
};
const stored = (s: State, id: string): Ent => s.scene.entities.find((e) => e.id === id) as unknown as Ent;
/** The scene as the editor and Play see it: linked copies assembled. */
const seen = (s: State): Map<string, Ent> => {
  const made = assembleSceneEntities(s.scene.entities as never, catalogAssembler(s.content));
  return new Map((made.entities as unknown as Ent[]).map((e) => [e.id, e]));
};
const at0 = (x: number, y = 0, z = 0): Record<string, unknown> => ({ position: [x, y, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

describe('copying objects by naming them', () => {
  const crates = (): State => v4State(scene(0, [
    groupEntity('group-000001', { name: 'Shelf', position: [10, 0, 0] }),
    boxEntity('box-000001', { name: 'Crate', parentId: 'group-000001', position: [0, 1, 0] }),
    boxEntity('box-000002', { name: 'Lid', parentId: 'box-000001', position: [0, 1, 0] }),
    boxEntity('box-000003', { name: 'Barrel', position: [3, 0, 0] }),
    boxEntity('box-000004', { position: [4, 0, 0] }),
  ]));

  it('puts each copy beside its original with everything under it, in one undo step, and answers every copy', () => {
    const before = crates();
    const { s, r } = done(before, 'pasteEntities', { entityIds: ['box-000003', 'box-000001', 'box-000002'], offset: [0.5, 0, 0] });
    // The lid came with its crate: two copies at the top, in the scene's order.
    expect(r.copies).toEqual([{ from: 'box-000001', id: 'box-000005' }, { from: 'box-000003', id: 'box-000006' }]);
    expect(r.createdId).toBe('box-000005');
    expect(stored(s, 'box-000005')).toMatchObject({ name: 'Crate copy', parentId: 'group-000001', components: { transform: { position: [0.5, 1, 0] } } });
    expect(stored(s, 'box-000006')).toMatchObject({ name: 'Barrel copy', components: { transform: { position: [3.5, 0, 0] } } });
    expect(stored(s, 'box-000006').parentId).toBeUndefined();
    // What is under a copy keeps its name and its place in it.
    expect(stored(s, 'box-000007')).toMatchObject({ name: 'Lid', parentId: 'box-000005', components: { transform: { position: [0, 1, 0] } } });
    expect(s.scene.entities.length).toBe(before.scene.entities.length + 3);
    const undone = done(s, 'undo', {}).s;
    expect(undone.scene.entities).toEqual(before.scene.entities);
    expect(done(undone, 'redo', {}).s.scene.entities).toEqual(s.scene.entities);
  });

  it('counts the copies of an object, and those of a copy, from the same name', () => {
    let s = done(crates(), 'pasteEntities', { entityIds: ['box-000003'] }).s;
    const second = done(s, 'pasteEntities', { entityIds: ['box-000003'] });
    s = second.s;
    expect(stored(s, second.r.createdId!).name).toBe('Barrel copy 2');
    const ofCopy = done(s, 'pasteEntities', { entityIds: [second.r.createdId!] });
    expect(stored(ofCopy.s, ofCopy.r.createdId!).name).toBe('Barrel copy 3');
    // An object without a name is listed by its id.
    const unnamed = done(s, 'pasteEntities', { entityIds: ['box-000004'] });
    expect(stored(unnamed.s, unnamed.r.createdId!).name).toBe('box-000004 copy');
  });

  it('moves the copies in the world, whatever their parent is turned and scaled by', () => {
    // A quarter turn about y: the parent's x is the world's -z; twice the size.
    const q = Math.SQRT1_2;
    const before = v4State(scene(0, [
      groupEntity('group-000001', { position: [10, 0, 0], rotation: [0, q, 0, q], scale: [2, 2, 2] }),
      boxEntity('box-000001', { parentId: 'group-000001', position: [1, 0, 0], rotation: [0, 0, q, q], scale: [1, 3, 1] }),
    ]));
    const { s, r } = done(before, 'pasteEntities', { entityIds: ['box-000001'], offset: [1, 0, 0] });
    const t = stored(s, r.createdId!).components['transform'];
    expect(t.position.map((v: number) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([1, 0, 0.5]);
    // Only its place changed.
    expect(t.rotation).toEqual(stored(before, 'box-000001').components['transform'].rotation);
    expect(t.scale).toEqual([1, 3, 1]);
  });

  it('leaves the copies where they are in the world when they are put under another parent', () => {
    const { s, r } = done(crates(), 'pasteEntities', { entityIds: ['box-000001'], parentId: null, offset: [0, 0, 2] });
    expect(stored(s, r.createdId!)).toMatchObject({ components: { transform: { position: [10, 1, 2] } } });
    const into = done(crates(), 'pasteEntities', { entityIds: ['box-000003'], parentId: 'group-000001' });
    expect(stored(into.s, into.r.createdId!)).toMatchObject({ parentId: 'group-000001', components: { transform: { position: [-7, 0, 0] } } });
  });

  it('makes what the copies name among themselves the copies, and keeps what they name outside', () => {
    const before = v4State(scene(0, [
      boxEntity('box-000001', { name: 'Hero' }),
      cameraEntity('cam-main', { name: 'Shot' }),
      groupEntity('group-000001', { name: 'Room' }),
      boxEntity('box-000002', { name: 'Prop' }),
    ]));
    let s = done(before, 'setComponent', { entityId: 'cam-main', component: 'virtualCamera', value: { rig: 'follow', target: 'box-000001' } }).s;
    s = done(s, 'setComponent', { entityId: 'group-000001', component: 'cameraRegion', value: { size: [4, 4, 4], camera: 'cam-main' } }).s;
    const both = done(s, 'pasteEntities', { entityIds: ['box-000001', 'cam-main', 'group-000001'] });
    const [hero, shot, room] = both.r.copies!.map((c) => c.id) as [string, string, string];
    expect(stored(both.s, shot).components['virtualCamera'].target).toBe(hero);
    expect(stored(both.s, room).components['cameraRegion'].camera).toBe(shot);
    // The camera alone still follows the one hero there is.
    const alone = done(s, 'pasteEntities', { entityIds: ['cam-main'] });
    expect(stored(alone.s, alone.r.createdId!).components['virtualCamera'].target).toBe('box-000001');
  });

  it('takes thousands of objects in one command', () => {
    const n = 6000;
    const ids = Array.from({ length: n }, (_, i) => `box-${String(i + 1).padStart(6, '0')}`);
    const args = { entityIds: ids, offset: [0, 0, 1] };
    expect(JSON.stringify(args).length).toBeGreaterThan(MAX_REQUEST_BYTES);
    const { s, r } = done(v4State(scene(0, ids.map((id, i) => boxEntity(id, { name: 'Tree', position: [i, 0, 0] })))), 'pasteEntities', args);
    expect(s.scene.entities.length).toBe(2 * n);
    expect(r.copies!.length).toBe(n);
    expect(new Set(r.copies!.map((c) => stored(s, c.id).name))).toEqual(new Set(['Tree copy']));
  });

  it('refuses objects there are not, an object named twice, and values beside names', () => {
    const s = crates();
    expect(refused(s, { entityIds: ['box-000001', 'box-000099'] })).toMatchObject({ code: 'entity_not_found' });
    expect(refused(s, { entityIds: ['box-000001', 'box-000001'] })).toMatchObject({ path: '/args/entityIds' });
    expect(refused(s, { entityIds: [] })).toMatchObject({ path: '/args/entityIds' });
    expect(refused(s, { entityIds: ['box-000001'], entities: [{ id: 'a', components: {} }] })).toMatchObject({ path: '/args/entityIds' });
    expect(refused(s, {})).toMatchObject({ path: '/args/entities' });
    // A folder's copy goes where a folder can be.
    const folder = done(s, 'createEntity', { kind: 'folder', name: 'Boxes' });
    expect(run(folder.s, 'pasteEntities', { entityIds: [folder.r.createdId], parentId: 'group-000001' }).ok).toBe(false);
  });
});

describe('copying linked prefab copies and their parts', () => {
  /** A door prefab (a frame with a panel and, on the panel, a handle prefab's copy) and one copy of it in the scene. */
  function doors(): { s: State; door: string; panel: string; handle: string; grip: string } {
    let s = v4State(scene(0, [
      boxEntity('box-000001', { name: 'Handle' }),
      boxEntity('box-000002', { name: 'Grip', parentId: 'box-000001', position: [0, 0.1, 0] }),
      boxEntity('box-000003', { name: 'Door' }),
      boxEntity('box-000004', { name: 'Panel', parentId: 'box-000003', position: [0.4, 0, 0] }),
      boxEntity('box-000005', { name: 'Lamp', position: [9, 0, 0] }),
    ]));
    s = done(s, 'createPrefab', { prefabId: 'handle', displayName: 'Handle', sourceEntityId: 'box-000001' }).s;
    s = done(s, 'instantiatePrefab', { prefabId: 'handle', parentId: 'box-000004', transform: { position: [0.3, 0, 0] } }).s;
    s = done(s, 'createPrefab', { prefabId: 'door', displayName: 'Door', sourceEntityId: 'box-000003' }).s;
    s = done(s, 'deleteEntity', { entityId: 'box-000001' }).s;
    s = done(s, 'deleteEntity', { entityId: 'box-000003' }).s;
    const placed = done(s, 'instantiatePrefab', { prefabId: 'door', transform: { position: [2, 0, 0] } });
    const door = placedBy(placed.r);
    const parts = [...seen(placed.s).values()].filter((e) => e.id === door || e.id.startsWith(`${door}-`));
    const by = (name: string): string => parts.find((e) => e.name === name)!.id;
    return { s: placed.s, door, panel: by('Panel'), handle: by('Handle'), grip: by('Grip') };
  }
  /** The part of another copy of the prefab that `part` is of `copy`. */
  const partOf = (s: State, copy: string, part: string, of: string): string => {
    const key = (id: string): [string, string][] => [...catalogAssembler(s.content).assembleCopy(stored(s, id) as never).partIds];
    return key(of).find(([k]) => k === key(copy).find(([, id]) => id === part)![0])![1];
  };

  it('keeps a copy a copy, with its changes, and what is on its parts on the parts of the new one', () => {
    const d = doors();
    let s = done(d.s, 'setComponent', { entityId: d.panel, component: 'box', value: { material: { color: '#cc2222' } } }).s;
    const sign = done(s, 'createEntity', { kind: 'box', name: 'Sign', parentId: d.panel });
    s = sign.s;
    const { s: after, r } = done(s, 'pasteEntities', { entityIds: [d.door], offset: [1, 0, 0] });
    const copy = r.createdId!;
    expect(stored(after, copy)).toMatchObject({ name: 'Door copy', components: { transform: { position: [3, 0, 0] }, prefab: { prefabId: 'door', overrides: stored(s, d.door).components['prefab'].overrides } } });
    const all = seen(after);
    expect(all.get(partOf(after, d.door, d.panel, copy))!.components['box'].material.color).toBe('#cc2222');
    const signs = [...all.values()].filter((e) => e.name === 'Sign');
    expect(signs.map((e) => e.parentId)).toEqual([d.panel, partOf(after, d.door, d.panel, copy)]);
    // Two stored objects more: the copy and its sign.
    expect(after.scene.entities.length).toBe(s.scene.entities.length + 2);
  });

  it('makes a reference to a part of a copied copy the same part of the new one', () => {
    const d = doors();
    const shot = done(d.s, 'createEntity', { kind: 'group', name: 'Shot', components: { virtualCamera: { rig: 'follow', target: d.panel } } });
    // The other way round, as a change of the copy: its handle looks at the lamp's copy.
    const s = done(shot.s, 'setComponent', { entityId: d.handle, component: 'virtualCamera', value: { rig: 'follow', target: 'box-000005' } }).s;
    const { s: after, r } = done(s, 'pasteEntities', { entityIds: [shot.r.createdId!, d.door, 'box-000005'] });
    const made = r.copies!.map((c) => stored(after, c.id));
    const [lamp, door, camera] = ['Lamp copy', 'Door copy', 'Shot copy'].map((name) => made.find((e) => e.name === name)!.id) as [string, string, string];
    expect(stored(after, camera).components['virtualCamera'].target).toBe(partOf(after, d.door, d.panel, door));
    expect(seen(after).get(partOf(after, d.door, d.handle, door))!.components['virtualCamera'].target).toBe(lamp);
    expect(seen(after).get(d.handle)!.components['virtualCamera'].target).toBe('box-000005');
  });

  it('makes a part copied alone an ordinary object on the same copy, and a copy nested in it a copy still', () => {
    const d = doors();
    const s = done(d.s, 'setComponent', { entityId: d.grip, component: 'box', value: { material: { color: '#2222cc' } } }).s;
    const { s: after, r } = done(s, 'pasteEntities', { entityIds: [d.panel] });
    const panel = stored(after, r.createdId!);
    expect(panel).toMatchObject({ name: 'Panel copy', parentId: d.door, components: { transform: { position: [0.4, 0, 0] } } });
    expect(panel.components['prefab']).toBeUndefined();
    const handle = after.scene.entities.find((e) => e.parentId === panel.id) as unknown as Ent;
    expect(handle.components['prefab']).toMatchObject({ prefabId: 'handle' });
    const all = seen(after);
    expect([...all.values()].filter((e) => e.name === 'Grip').map((e) => e.components['box'].material.color)).toEqual(['#2222cc', '#2222cc']);
    // The door it was taken from is as it was.
    expect(stored(after, d.door)).toEqual(stored(s, d.door));
  });

  it('copies parts of an open prefab in the prefab: every copy of it gets them, a nested copy as a copy', () => {
    const d = doors();
    const stage = prefabStageId('door');
    const stagePart = (part: string): string => prefabPartId(stage, [...catalogAssembler(d.s.content).assembleCopy(stored(d.s, d.door) as never).partIds].find(([, id]) => id === part)![0]);
    const { s: after, r } = done(d.s, 'pasteEntities', { entityIds: [stagePart(d.handle)], offset: [0, 0.5, 0] });
    const door = after.content!.prefabs.find((p) => p.prefabId === 'door')! as unknown as { entities: { localId: string; name?: string; components: Record<string, any> }[] };
    const made = door.entities.at(-1)!;
    expect(made).toMatchObject({ name: 'Handle copy', components: { transform: { position: [0.3, 0.5, 0] }, prefab: { prefabId: 'handle' } } });
    // The answer names it as the open prefab shows it.
    expect(r.copies).toEqual([{ from: stagePart(d.handle), id: prefabPartId(stage, made.localId) }]);
    expect([...seen(after).values()].filter((e) => e.name === 'Grip').length).toBe(2);
    // Again: the name counts on from the parts' own names.
    const again = done(after, 'pasteEntities', { entityIds: [stagePart(d.handle)] });
    const names = (again.s.content!.prefabs.find((p) => p.prefabId === 'door')! as unknown as { entities: { name?: string }[] }).entities.map((e) => e.name);
    expect(names.at(-1)).toBe('Handle copy 2');
    expect(done(again.s, 'undo', {}).s.content!.prefabs).toEqual(after.content!.prefabs);
    // A prefab has one root.
    expect(refused(d.s, { entityIds: [stage] })['message']).toContain('a prefab has one root');
  });

  it('keeps what a script names, in the copy and in what a copy of a prefab changes', () => {
    const file = m2EnvelopeV4('contracts/commands/prefab-scenario.after.json');
    let s = createCommandState(structuredClone(file.scene), structuredClone(file.content)) as unknown as State;
    // The Station group's lantern has a script whose target is the station.
    const placed = done(s, 'createPrefab', { prefabId: 'stand', displayName: 'Stand', sourceEntityId: 'group-0001' });
    s = done(placed.s, 'createEntity', { kind: 'group', name: 'Marker' }).s;
    const marker = s.scene.entities.at(-1)!.id;
    const second = done(s, 'instantiatePrefab', { prefabId: 'stand' });
    const stand = placedBy(second.r);
    s = second.s;
    const lantern = [...seen(s).values()].find((e) => e.id.startsWith(`${stand}-`) && e.components['behavior'] !== undefined)!;
    expect(lantern.components['behavior'].values.target).toBe(stand);
    s = done(s, 'setBehaviorProperties', { entityId: lantern.id, behaviorId: lantern.components['behavior'].behaviorId, values: { target: marker } }).s;
    const both = done(s, 'pasteEntities', { entityIds: [marker, stand] });
    const [marker2, stand2] = both.r.copies!.map((c) => c.id) as [string, string];
    const lantern2 = [...seen(both.s).values()].find((e) => e.id.startsWith(`${stand2}-`) && e.components['behavior'] !== undefined)!;
    expect(lantern2.components['behavior'].values.target).toBe(marker2);
    expect((stored(both.s, marker2) as unknown as EntityV3).name).toBe('Marker copy');
  });
});
