/**
 * Every answer a file keeps is read back when the project opens again: one
 * the loader refuses keeps the whole project shut. Each edit below answers
 * with something the plain edits of a scene do not (an id beside a change of
 * a prefab, the ids of copies, a move into another scene, a warning, …);
 * after it, and after its undo and redo, the project opens again and the
 * same requests sent again are answered as the first time. An answer the
 * loader would not read back is left out of the file.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { MutationSuccess } from '@thirdlight/commands';
import { BUILDING_GENERATOR_VERSION } from '@thirdlight/voxel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RetryRecord } from './envelope';
import { openWorkspaceService, type WorkspaceService } from './index';
import { sceneFileBytes } from './store-v4';

const PID = 'demo';
const SCENE = 'scene-main';

interface Sent {
  readonly request: Record<string, unknown>;
  readonly answer: MutationSuccess;
}

let root: string;
let service: WorkspaceService;
let seq = 0;

const open = (): WorkspaceService => openWorkspaceService({ root, backendId: `tb-${'5'.repeat(32)}` });
const query = <T>(op: string, args: Record<string, unknown> = {}): T => {
  const r = service.query({ op, projectId: PID, args } as Parameters<WorkspaceService['query']>[0]);
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r as unknown as T;
};
function send(op: string, args: Record<string, unknown> = {}): Sent {
  seq += 1;
  const request = { op, projectId: PID, requestId: `req-${seq.toString(16).padStart(32, '0')}`, expectedRevision: query<{ revision: number }>('queryProject').revision, origin: { kind: 'browser', clientId: 'read-back' }, args };
  const answer = service.runCommand(request);
  if (!answer.ok) throw new Error(`${op}: ${JSON.stringify(answer.error)}`);
  return { request, answer: answer as MutationSuccess };
}
const made = (op: string, args: Record<string, unknown>): string => send(op, args).answer.createdId as string;

/** Runs the edit, its undo and its redo; the project opened again answers all three as before. */
function readsBack(op: string, args: Record<string, unknown>): MutationSuccess {
  const sent = [send(op, args), send('undo'), send('redo')];
  service.close();
  service = open();
  for (const { request, answer } of sent) {
    // What the edit did to the placed copies is worked out for the live answer and not kept.
    const { assembled: _live, ...change } = answer.change as MutationSuccess['change'] & { assembled?: unknown };
    expect(service.runCommand(request)).toEqual({ ...answer, change, duplicated: true });
  }
  return sent[0]!.answer;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tl-read-back-'));
  service = open();
  expect(service.createProject(PID, 'Demo').ok).toBe(true);
});
afterEach(() => {
  service.dispose();
  rmSync(root, { recursive: true, force: true });
});

describe('an answer is read back when the project opens again', () => {
  /** A prefab `stand` (a group with a box in it) and one placed copy; its root as an open prefab names it, and the copy's box. */
  function stand(): { stageRoot: string; part: string } {
    const group = made('createEntity', { kind: 'group', name: 'Stand', sceneId: SCENE });
    made('createEntity', { kind: 'box', name: 'Top', parentId: group });
    send('createPrefab', { prefabId: 'stand', displayName: 'Stand', sourceEntityId: group });
    const stageRoot = query<{ stage: { rootId: string } }>('queryPrefabs', { prefabId: 'stand', stage: true }).stage.rootId;
    const copy = (send('instantiatePrefab', { prefabId: 'stand', sceneId: SCENE }).answer.change as { rootId: string }).rootId;
    const part = query<{ entities: { id: string; parentId?: string }[] }>('queryEntities', { limit: 100, offset: 0 }).entities.find((e) => e.parentId === copy)!.id;
    return { stageRoot, part };
  }

  it('of an object made inside an open prefab', () => {
    expect(readsBack('createEntity', { kind: 'box', name: 'In the prefab', parentId: stand().stageRoot }).change.type).toBe('prefabLinkEdit');
  });

  it('of an object made under a part of a placed copy', () => {
    expect(readsBack('createEntity', { kind: 'box', name: 'On the copy', parentId: stand().part }).change.type).toBe('prefabLinkEdit');
  });

  it('of a prefab placed under a part of a placed copy', () => {
    const answer = readsBack('instantiatePrefab', { prefabId: 'stand', parentId: stand().part });
    expect(answer.change.type).toBe('prefabLinkEdit');
    expect(answer.createdId).toEqual(expect.any(String));
  });

  it('of copies of a scene\'s objects, and of an open prefab\'s', () => {
    const { stageRoot, part } = stand();
    expect(readsBack('pasteEntities', { entityIds: [part] }).copies).toEqual([{ from: part, id: expect.any(String) }]);
    const top = query<{ stage: { entities: { id: string; parentId?: string }[] } }>('queryPrefabs', { prefabId: 'stand', stage: true }).stage.entities.find((e) => e.parentId === stageRoot)!.id;
    expect(readsBack('pasteEntities', { entityIds: [top], offset: [1, 0, 0] }).copies).toEqual([{ from: top, id: expect.any(String) }]);
  });

  it('of objects moved into another scene', () => {
    send('createScene', { sceneId: 'cellar', name: 'Cellar' });
    const box = made('createEntity', { kind: 'box', name: 'Barrel', sceneId: SCENE });
    expect(readsBack('moveEntities', { entityIds: [box], parentId: null, sceneId: 'cellar' }).change.type).toBe('moveEntitiesScene');
  });

  /** A file's publish arguments, its bytes in hand. */
  function held(kind: string, text: string, facts: Record<string, unknown>): Record<string, unknown> {
    const bytes = new TextEncoder().encode(text);
    expect(service.holdAssetBytes(PID, bytes).ok).toBe(true);
    return { kind, sourceDigest: createHash('sha256').update(bytes).digest('hex'), sourceByteLength: bytes.length, ...facts, importedAt: '2026-09-24T10:00:00Z' };
  }
  const MODEL = { importRecipe: { profile: 'gltf-glb', recipeVersion: 1, toolchain: { three: '0.186.0' }, extensions: [] }, metrics: { nodes: 1, meshes: 1, primitives: 1, materials: 1, images: 0, textures: 0, vertices: 3, triangles: 1, animations: 3, animationChannels: 3, clipDurationMs: 2000, decodedGeometryBytes: 36, decodedImageBytes: 0 } };

  it('of a model deleted with the picture its import wrote', () => {
    send('publishAsset', { mode: 'create', assetId: 'skin', displayName: 'skin', folder: 'assets/hero_textures', ...held('texture', 'a picture', { importRecipe: { profile: 'image', recipeVersion: 1, toolchain: { 'asset-pipeline': '0.1.0' } }, metrics: { format: 'png', width: 4, height: 4, decodedBytes: 64 } }) });
    send('publishAsset', { mode: 'create', assetId: 'hero', displayName: 'hero', folder: 'assets', textures: { 0: 'skin' }, ...held('model', 'a model', MODEL) });
    expect(readsBack('deleteAsset', { assetId: 'hero' }).change).toMatchObject({ type: 'deleteResources', removed: [{ kind: 'asset', ids: ['hero', 'skin'] }] });
  });

  it('of an animated model imported again with its clips', () => {
    const facts = held('model', 'a model', MODEL);
    const roles = { idle: { clipIndex: 0, clipName: 'Idle' }, run: { clipIndex: 1, clipName: 'Run' }, airborne: { clipIndex: 2, clipName: 'Jump' } };
    send('publishAsset', { mode: 'create', assetId: 'hero', displayName: 'Hero', ...facts });
    const hero = made('createEntity', { sceneId: SCENE, kind: 'model', name: 'Hero', model: { asset: { assetId: 'hero' } }, components: { modelAnimation: { assetId: 'hero', version: 1, roles } } });
    expect(readsBack('publishAsset', { mode: 'reimport', assetId: 'hero', ...facts, animation: { entityId: hero, roles } }).change).toHaveProperty('animation');
  });

  it('of a building with a warning about what it did not keep', () => {
    made('createEntity', { sceneId: SCENE, kind: 'group', name: 'Town', components: { voxelWorld: { world: 'town' } } });
    const voxelStructure = {
      world: 'town',
      grid: 1,
      footprint: [{ id: 'main', points: [[0, 0], [16, 0], [16, 12], [0, 12]] }],
      storeys: 1,
      storeyHeight: 6,
      foundationDepth: 2,
      roof: { shape: 'gable', overhang: 1, axis: 'x' },
      materials: { wall: 3, floor: 4, roof: 5, foundation: 6, stair: 7 },
      openings: [{ id: 'door', polygon: 'main', edge: 0, storey: 0, at: 4, width: 2, height: 4, sill: 0, prop: 'no-such-door' }],
      stairs: [],
      generator: BUILDING_GENERATOR_VERSION,
    };
    expect(readsBack('createEntity', { sceneId: SCENE, kind: 'group', name: 'House', components: { voxelStructure } }).warnings).toHaveLength(1);
  });

  it('or is not in the file: one the loader would refuse is left out', () => {
    const { answer } = send('createEntity', { kind: 'box', name: 'Box', sceneId: SCENE });
    const file = JSON.parse(readFileSync(join(root, 'projects', PID, 'scenes', `${SCENE}.json`), 'utf8')) as { scene: Parameters<typeof sceneFileBytes>[1]; retry: { records: RetryRecord[] } };
    const kept = file.retry.records[0]!;
    expect(kept.result).toEqual(answer);
    const unknown = { ...kept, requestId: `req-${'f'.repeat(32)}`, result: { ...kept.result, requestId: `req-${'f'.repeat(32)}`, somethingNew: true } } as RetryRecord;
    const written = JSON.parse(new TextDecoder().decode(sceneFileBytes(PID, file.scene, [kept, unknown]))) as typeof file;
    expect(written.retry.records).toEqual([kept]);
  });
});
