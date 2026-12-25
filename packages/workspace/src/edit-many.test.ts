/**
 * An edit of several objects through the real service and filesystem: every
 * object is written by the one command and is still so after the project is
 * opened again, one undo takes all of them back, objects of two scenes are
 * refused with nothing written, and parts of linked prefab copies may be
 * among them (each copy keeps its own overrides).
 */
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { prefabPartId, type AssemblyEntity } from '@thirdlight/project-model';

import { openWorkspaceService } from './service';
import type { WorkspaceService } from './index';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const PID = 'demo';
let seq = 0;
type Answer = { ok: boolean; createdId?: string; change?: { rootId?: string; entities?: { id: string }[] }; error?: { path?: string } };
function send(s: WorkspaceService, op: string, args: Record<string, unknown>): Answer {
  seq += 1;
  const { revision } = s.query({ op: 'queryProject', projectId: PID }) as unknown as { revision: number };
  return s.runCommand({ op, projectId: PID, expectedRevision: revision, requestId: `req-${(0xed00 + seq).toString(16).padStart(32, '0')}`, args }) as unknown as Answer;
}
function ok(s: WorkspaceService, op: string, args: Record<string, unknown>): Answer {
  const r = send(s, op, args);
  expect(r.ok, JSON.stringify(r).slice(0, 600)).toBe(true);
  return r;
}

function project(tag: string): () => WorkspaceService {
  const root = join(tmpdir(), `tl-edit-many-${tag}-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(root, { recursive: true });
  roots.push(root);
  const open = (): WorkspaceService => openWorkspaceService({ root });
  const s = open();
  expect(s.createProject(PID, 'Demo').ok).toBe(true);
  s.close();
  return open;
}

/** The start scene as Play reads it (linked copies assembled), and the project's prefabs. */
function captured(s: WorkspaceService) {
  const read = s.readCapturedV3(PID);
  if (!read.ok) throw new Error(read.error.code);
  const { scene, content } = read.read as unknown as { scene: { entities: AssemblyEntity[] }; content: { prefabs: { prefabId: string; entities: { localId: string; name?: string; components: { light?: unknown } }[] }[] } };
  return { ...scene, ...content };
}
const objects = (s: WorkspaceService): ((id: string) => AssemblyEntity) => {
  const { entities } = captured(s);
  return (id) => entities.find((e) => e.id === id)!;
};
const light = (e: AssemblyEntity): unknown => (e.components as { light?: unknown }).light;
const place = (e: AssemblyEntity): unknown => (e.components as { transform: { position: unknown } }).transform.position;
const MAIN = 'scene-main';
const lamp = (intensity: number) => ({ type: 'point', color: '#ffffff', intensity });
const lamps = (s: WorkspaceService, n: number, sceneId = MAIN): string[] =>
  ok(s, 'createEntities', { entities: Array.from({ length: n }, (_, i) => ({ kind: 'group', name: `Lamp ${i}`, transform: { position: [i, 2, 0] }, components: { light: lamp(i + 1) } })), sceneId }).change!.entities!.map((e) => e.id);

describe('an edit of several objects', () => {
  it('is stored for each of them, and one undo takes it back', () => {
    const open = project('stored');
    let s = open();
    const [a, b, c] = lamps(s, 3) as [string, string, string];
    ok(s, 'setComponent', { entityId: a, component: 'light', value: { intensity: 9 }, entityIds: [b, c] });
    ok(s, 'setTransform', { entityId: a, transform: { position: [0, 3, 0] }, entityIds: [b, c], transforms: [{ position: [1, 3, 0] }, { position: [2, 3, 0] }] });
    ok(s, 'updateEntity', { entityId: a, static: true, entityIds: [b, c] });
    s.close();

    s = open();
    let at = objects(s);
    expect([a, b, c].map((id) => light(at(id)))).toEqual([9, 9, 9].map(lamp));
    expect([a, b, c].map((id) => place(at(id)))).toEqual([[0, 3, 0], [1, 3, 0], [2, 3, 0]]);
    expect([a, b, c].map((id) => (at(id) as { static?: boolean }).static)).toEqual([true, true, true]);
    // One undo takes the whole edit back (the history is the session's).
    ok(s, 'setComponent', { entityId: a, component: 'light', value: { intensity: 5 }, entityIds: [b, c] });
    expect([a, b, c].map((id) => light(objects(s)(id)))).toEqual([5, 5, 5].map(lamp));
    ok(s, 'undo', {});
    s.close();

    s = open();
    at = objects(s);
    expect([a, b, c].map((id) => light(at(id)))).toEqual([9, 9, 9].map(lamp));
    s.close();
  });

  it('is refused for objects of two scenes, with nothing written', () => {
    const s = project('scenes')();
    const [here] = lamps(s, 1) as [string];
    ok(s, 'createScene', { sceneId: 'cellar', name: 'Cellar' });
    const [there] = lamps(s, 1, 'cellar') as [string];
    const refused = send(s, 'setComponent', { entityId: here, component: 'light', value: { intensity: 9 }, entityIds: [there] });
    expect(refused.ok).toBe(false);
    expect(refused.error!.path).toBe('/args/entityIds');
    expect(light(objects(s)(here))).toEqual(lamp(1));
    s.close();
  });

  it('takes parts of linked prefab copies along with plain objects: each copy keeps its own overrides', () => {
    const open = project('copies');
    let s = open();
    const post = ok(s, 'createEntity', { kind: 'box', name: 'Post', sceneId: MAIN }).createdId!;
    ok(s, 'createEntity', { kind: 'group', name: 'Lantern', parentId: post, components: { light: lamp(1) } });
    ok(s, 'createPrefab', { prefabId: 'post', displayName: 'Post', sourceEntityId: post });
    ok(s, 'deleteEntity', { entityId: post });
    const lanternPart = () => captured(s).prefabs.find((p) => p.prefabId === 'post')!.entities.find((e) => e.name === 'Lantern')!;
    const lantern = lanternPart().localId;
    const copies = [0, 1].map((x) => ok(s, 'instantiatePrefab', { prefabId: 'post', transform: { position: [x, 0, 0] }, sceneId: MAIN }).change!.rootId!);
    const [plain] = lamps(s, 1) as [string];
    const parts = copies.map((id) => prefabPartId(id, lantern));
    ok(s, 'setComponent', { entityId: plain, component: 'light', value: { intensity: 7 }, entityIds: parts });
    s.close();

    s = open();
    const at = objects(s);
    expect([plain, ...parts].map((id) => light(at(id)))).toEqual([7, 7, 7].map(lamp));
    expect(lanternPart().components.light).toEqual(lamp(1));
    s.close();
  });
});
