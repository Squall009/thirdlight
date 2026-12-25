/**
 * Objects copied by id through the real service: beside their originals in
 * whatever scene those are, into another scene, into a prefab open on its
 * own and out of one, and read once as a paste takes them (the editor's
 * Copy). Every copy that goes elsewhere stands where its original does.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prefabStageId } from '@thirdlight/project-model';
import type { MutationSuccess } from '@thirdlight/commands';

import { openWorkspaceService } from './service';
import type { WorkspaceService } from './index';

const PID = 'demo';
type Ent = { id: string; name?: string; parentId?: string; parentPart?: string; components: Record<string, any> };

describe('objects copied by id', () => {
  const root = join(tmpdir(), `tl-copied-objects-${process.pid}-${Date.now().toString(36)}`);
  let service: WorkspaceService;
  let seq = 0;
  const query = (op: string, args: Record<string, unknown> = {}): Record<string, any> => service.query({ op, projectId: PID, args }) as unknown as Record<string, any>;
  const run = (op: string, args: Record<string, unknown>) => {
    seq += 1;
    return service.runCommand({ op, projectId: PID, expectedRevision: query('queryProject')['revision'], requestId: `req-${(0xc000 + seq).toString(16).padStart(32, '0')}`, args });
  };
  const ok = (op: string, args: Record<string, unknown>): MutationSuccess => {
    const r = run(op, args);
    if (!r.ok) throw new Error(`${op}: ${JSON.stringify(r.error).slice(0, 600)}`);
    return r;
  };
  const refused = (args: Record<string, unknown>): Record<string, any> => {
    const r = run('pasteEntities', args);
    if (r.ok) throw new Error('the paste was not refused');
    return r.error as unknown as Record<string, any>;
  };
  /** The objects of a scene as the editor lists them (prefab copies assembled). */
  const listed = (sceneId: string): Ent[] => query('queryEntities', { sceneId, limit: 1000 })['entities'] as Ent[];
  const entity = (id: string): Ent => query('queryEntity', { entityId: id })['entity'] as Ent;
  const copyOf = (r: MutationSuccess, from: string): Ent => entity(r.copies!.find((c) => c.from === from)!.id);
  const place = (e: Ent): number[] => e.components['transform'].position as number[];
  const group = (name: string, sceneId: string, position: number[]): string => ok('createEntity', { kind: 'group', name, sceneId, transform: { position } }).createdId!;
  const box = (name: string, args: Record<string, unknown>): string => ok('createEntity', { kind: 'box', name, ...args }).createdId!;
  let shelf: string;
  let crate: string;
  let lamp: string;

  beforeAll(() => {
    mkdirSync(root, { recursive: true });
    service = openWorkspaceService({ root });
    expect(service.createProject(PID, 'Demo').ok).toBe(true);
    ok('createScene', { sceneId: 'scene-cellar', name: 'Cellar' });
    shelf = group('Shelf', 'scene-main', [10, 0, 0]);
    crate = box('Crate', { parentId: shelf, transform: { position: [0, 1, 0] } });
    box('Lid', { parentId: crate, transform: { position: [0, 1, 0] } });
    lamp = box('Lamp', { sceneId: 'scene-cellar', transform: { position: [0, 0, 5] } });
  });
  afterAll(() => {
    service.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  it('stand beside their originals, in the scene those are in', () => {
    const r = ok('pasteEntities', { entityIds: [lamp], offset: [0.5, 0, 0] });
    expect(r.sceneId).toBe('scene-cellar');
    expect(copyOf(r, lamp)).toMatchObject({ name: 'Lamp copy', components: { transform: { position: [0.5, 0, 5] } } });
    ok('undo', {});
    expect(listed('scene-cellar').map((e) => e.name)).toEqual(['Lamp']);
    expect(refused({ entityIds: ['nobody-000001'] })).toMatchObject({ code: 'entity_not_found' });
  });

  it('go into the scene named, from any scenes at once: where they stand in the world, called what they were where the name is free', () => {
    const before = listed('scene-main');
    expect(refused({ entityIds: [crate, lamp] })).toMatchObject({ code: 'field_value', path: '/args/entityIds' });
    const r = ok('pasteEntities', { entityIds: [crate, lamp], sceneId: 'scene-cellar', offset: [0, 0, 1] });
    expect(r.sceneId).toBe('scene-cellar');
    const made = copyOf(r, crate);
    expect(made).toMatchObject({ name: 'Crate' });
    expect(made.parentId).toBeUndefined();
    expect(place(made)).toEqual([10, 1, 1]);
    expect(listed('scene-cellar').find((e) => e.parentId === made.id)).toMatchObject({ name: 'Lid', components: { transform: { position: [0, 1, 0] } } });
    expect(copyOf(r, lamp)).toMatchObject({ name: 'Lamp copy', components: { transform: { position: [0, 0, 6] } } });
    expect(listed('scene-main')).toEqual(before);
    ok('undo', {});
    expect(listed('scene-cellar').length).toBe(1);
    // Under an object of the other scene they keep their place too.
    const stand = group('Stand', 'scene-cellar', [4, 0, 0]);
    expect(place(copyOf(ok('pasteEntities', { entityIds: [crate], parentId: stand }), crate))).toEqual([6, 1, 0]);
    ok('undo', {});
    ok('undo', {});
  });

  it('go into a prefab open on its own and out of it, and a copy of a prefab stays one in another scene', () => {
    ok('createPrefab', { prefabId: 'shelf', displayName: 'Shelf', sourceEntityId: shelf });
    const placed = (ok('instantiatePrefab', { prefabId: 'shelf', sceneId: 'scene-main', transform: { position: [0, 0, -3] } }).change as unknown as { rootId: string }).rootId;
    const stage = prefabStageId('shelf');
    const parts = (): Ent[] => query('queryPrefabs', { prefabId: 'shelf', stage: true })['stage'].entities as Ent[];
    // Every copy of the prefab has the lamp now.
    const into = ok('pasteEntities', { entityIds: [lamp], parentId: stage });
    const lampPart = parts().find((e) => e.id === into.copies![0]!.id)!;
    expect(lampPart).toMatchObject({ name: 'Lamp', parentId: stage });
    expect(listed('scene-main').some((e) => e.name === 'Lamp' && e.parentId === placed)).toBe(true);
    // A part of the open prefab, into a scene: an ordinary object there.
    const part = parts().find((e) => e.name === 'Crate')!.id;
    const out = ok('pasteEntities', { entityIds: [part], sceneId: 'scene-cellar' });
    expect(out.sceneId).toBe('scene-cellar');
    const made = copyOf(out, part);
    expect(made.name).toBe('Crate');
    expect(made.components['prefab']).toBeUndefined();
    ok('undo', {});
    // The whole copy, moved to another scene by a paste.
    const linked = copyOf(ok('pasteEntities', { entityIds: [placed], sceneId: 'scene-cellar' }), placed);
    expect(linked.components['prefab']).toMatchObject({ prefabId: 'shelf' });
    expect(place(linked)).toEqual([0, 0, -3]);
    expect(listed('scene-cellar').filter((e) => e.parentId === linked.id).map((e) => e.name).sort()).toEqual(['Crate', 'Lamp']);
    ok('undo', {});
    // The open prefab's root is a copy of the prefab.
    const asCopy = copyOf(ok('pasteEntities', { entityIds: [stage], sceneId: 'scene-cellar' }), stage);
    expect(asCopy.components['prefab']).toMatchObject({ prefabId: 'shelf' });
    ok('undo', {});
  });

  it('are read once as a paste takes them, and paste as they were read after the originals change', () => {
    const read = query('queryEntities', { copyOf: [crate, lamp] });
    expect(read['ok']).toBe(true);
    expect(read['roots']).toEqual([{ id: crate, name: 'Crate' }, { id: lamp, name: 'Lamp' }]);
    const values = read['entities'] as Ent[];
    expect(values.map((e) => e.name)).toEqual(['Crate', 'Lid', 'Lamp']);
    expect(values[0]!.parentId).toBeUndefined();
    expect(place(values[0]!)).toEqual([10, 1, 0]);
    ok('setTransform', { entityId: shelf, transform: { position: [99, 0, 0] } });
    ok('deleteEntity', { entityId: lamp });
    const r = ok('pasteEntities', { entities: values, sceneId: 'scene-cellar' });
    expect(place(copyOf(r, crate))).toEqual([10, 1, 0]);
    expect(copyOf(r, lamp)).toMatchObject({ name: 'Lamp', components: { transform: { position: [0, 0, 5] } } });
    for (const _ of [1, 2, 3]) ok('undo', {});
    // It names its objects and nothing else.
    expect(query('queryEntities', { copyOf: [crate], limit: 5 })).toMatchObject({ ok: false, error: { path: '/args/limit' } });
    expect(query('queryEntities', { copyOf: [] })).toMatchObject({ ok: false, error: { path: '/args/copyOf' } });
    expect(query('queryEntities', { copyOf: ['nobody-000001'] })).toMatchObject({ ok: false, error: { code: 'entity_not_found' } });
  });
});
