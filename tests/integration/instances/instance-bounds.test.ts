/**
 * Instance sets' bounds over HTTP against a real backend in Node: the backend writes `instances.bounds` from the
 * stored buffer wherever a command writes a set (createEntities, setComponent with a new buffer, a set's first
 * buffer, a brush stroke), undo and redo put back what was written; a buffer with no usable box (a float not finite,
 * every scale 0) gives none; a client's own bounds are never refused and never stored (forged ones become the
 * buffer's, a re-sent component is a `no_change`); and a set stored without bounds (written before they existed)
 * keeps none on a no-op, which is a `no_change` with the scene file unchanged, and gains them at its next real write.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestBackend } from '../../../packages/backend/src/testing';
import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { instanceBoundsOfBytes, type InstanceBounds } from '@thirdlight/project-model';
import { mustCommand, sendCommand, type CommandRoute } from '../../support/commands';

const PID = 'bnd';
const REPO = resolve(import.meta.dirname, '..', '..', '..');

type Set = { asset: { assetId: string }; buffer: string; count: number; castShadow?: boolean; bounds?: InstanceBounds };

/** Copies [x, y, z, scale] as stored transforms (no rotation, uniform scale). */
const transforms = (copies: ReadonlyArray<readonly [number, number, number, number]>): number[] => copies.flatMap(([x, y, z, s]) => [x, y, z, 0, 0, 0, 1, s, s, s]);

describe('instance set bounds over HTTP', () => {
  let tb: TestBackend;
  let url: string;
  let token: string;
  let close: () => Promise<void>;
  let route: CommandRoute;
  let model: string;
  const ids: string[] = [];
  const connect = (base: string, t: string): void => {
    url = base;
    token = t;
    route = { projectId: PID, command: async (body) => (await api(`${url}/api/v1/projects/${PID}/commands`, { body, token, origin: null })).json as Record<string, unknown> };
  };
  beforeAll(async () => {
    tb = await startBackend({ engineRoot: REPO });
    close = tb.teardown;
    const made = await api(`${tb.authUrl}/api/v1/admin/projects`, { body: { projectId: PID, name: 'Bounds', template: 'starter' }, token: tb.adminToken, origin: null });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    connect(tb.authUrl, tb.adminToken);
    const assets = (await route.command({ op: 'queryAssets', projectId: PID, args: { limit: 50, offset: 0 } }))['assets'] as { assetId: string; kind: string }[];
    model = assets.find((a) => a.kind === 'model')!.assetId;
  }, 60_000);
  afterAll(async () => {
    await close();
  });

  const projectDir = (): string => join(tb.root, 'data', 'projects', PID);
  const publish = async (t: number[]): Promise<string> => {
    const r = await api(`${url}/api/v1/projects/${PID}/content/buffers`, { body: { transforms: t }, token, origin: null });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    return (r.json as { digest: string }).digest;
  };
  const set = async (entityId: string): Promise<Set> => ((await route.command({ op: 'queryEntity', projectId: PID, args: { entityId } }))['entity'] as { components: { instances: Set } }).components.instances;
  /** The bounds of a set's stored buffer, read back over HTTP. */
  const storedBounds = async (s: Set): Promise<InstanceBounds | undefined> => {
    const r = await fetch(`${url}/api/v1/projects/${PID}/content/buffers/${s.buffer}`, { headers: { authorization: `Bearer ${token}` } });
    expect(r.status).toBe(200);
    return instanceBoundsOfBytes(new Uint8Array(await r.arrayBuffer()), s.count);
  };
  const named = async (name: string): Promise<string> => {
    const list = (await route.command({ op: 'queryEntities', projectId: PID, args: { limit: 500, offset: 0 } }))['entities'] as Array<{ id: string; name: string }>;
    return list.find((e) => e.name === name)!.id;
  };
  const code = (r: Record<string, unknown>): unknown => (r['error'] as { code?: unknown } | undefined)?.code;

  it('createEntities of three sets: each gets its buffer’s box, a forged one in the request replaced, not refused', async () => {
    const a = await publish(transforms([[1, 0, 2, 1], [-3, 4, 10, 2.5], [7, -1, -6, 0.5]]));
    const b = await publish(transforms([[100, 0, 100, 1]]));
    const c = await publish(transforms([[-50, 2, 30, 1.25], [-40, 2, 31, 0.75]]));
    const forged = { min: [9, 9, 9], max: [1, 1, 1], scale: -1 };
    await mustCommand(route, 'createEntities', {
      sceneId: 'scene-main',
      entities: [
        { kind: 'group', name: 'Set A', components: { instances: { asset: { assetId: model }, buffer: a, count: 3 } } },
        { kind: 'group', name: 'Set B', components: { instances: { asset: { assetId: model }, buffer: b, count: 1, bounds: forged } } },
        { kind: 'group', name: 'Set C', components: { instances: { asset: { assetId: model }, buffer: c, count: 2 } } },
      ],
    });
    for (const n of ['Set A', 'Set B', 'Set C']) ids.push(await named(n));
    const sets = await Promise.all(ids.map(set));
    expect(sets[0]!.bounds).toEqual({ min: [-3, -1, -6], max: [7, 4, 10], scale: 2.5 });
    expect(sets[1]!.bounds).toEqual({ min: [100, 0, 100], max: [100, 0, 100], scale: 1 });
    for (const s of sets) expect(s.bounds).toEqual(await storedBounds(s));
  }, 60_000);

  it('setComponent with a new buffer: the new box; undo the old box with the old buffer; redo the new', async () => {
    const id = ids[0]!;
    const before = await set(id);
    const wider = await publish(transforms([[-200, 0, -200, 1], [300, 50, 250, 3]]));
    await mustCommand(route, 'setComponent', { entityId: id, component: 'instances', value: { ...before, buffer: wider, count: 2 } });
    const after = await set(id);
    expect(after.bounds).toEqual({ min: [-200, 0, -200], max: [300, 50, 250], scale: 3 });
    expect(after.bounds).toEqual(await storedBounds(after));
    await mustCommand(route, 'undo', {});
    expect(await set(id)).toEqual(before);
    await mustCommand(route, 'redo', {});
    expect(await set(id)).toEqual(after);
  }, 60_000);

  it('a set’s first buffer fills its bounds; a buffer with every scale 0 or a float not finite gives none', async () => {
    const id = String((await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Filled later' }))['createdId']);
    const first = await publish(transforms([[5, 6, 7, 1]]));
    await mustCommand(route, 'setComponent', { entityId: id, component: 'instances', value: { asset: { assetId: model }, buffer: first, count: 1 } });
    expect((await set(id)).bounds).toEqual({ min: [5, 6, 7], max: [5, 6, 7], scale: 1 });
    // Every scale 0: no box worth a tile.
    const flat = await publish(transforms([[5, 6, 7, 0], [8, 6, 7, 0]]));
    await mustCommand(route, 'setComponent', { entityId: id, component: 'instances', value: { asset: { assetId: model }, buffer: flat, count: 2 } });
    expect((await set(id)).bounds).toBeUndefined();
    // A buffer holding a NaN (the publish route refuses one; a blob already in the store need not have come through it).
    const nan = new Float32Array(transforms([[1, 2, 3, 1], [4, 5, 6, 1]]));
    nan[11] = Number.NaN;
    const bytes = new Uint8Array(nan.buffer);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const blobs = [join(projectDir(), 'thirdlight', 'sources', 'sha256'), join(projectDir(), 'sources', 'sha256')].find((d) => existsSync(d) && readdirSync(d).includes(first))!;
    writeFileSync(join(blobs, digest), bytes);
    await mustCommand(route, 'setComponent', { entityId: id, component: 'instances', value: { asset: { assetId: model }, buffer: digest, count: 2 } });
    const s = await set(id);
    expect(s.buffer).toBe(digest);
    expect(s.bounds).toBeUndefined();
    // Undo: the zero-scale set, still without; again: the first box back.
    await mustCommand(route, 'undo', {});
    expect((await set(id)).buffer).toBe(flat);
    expect((await set(id)).bounds).toBeUndefined();
    await mustCommand(route, 'undo', {});
    expect((await set(id)).bounds).toEqual({ min: [5, 6, 7], max: [5, 6, 7], scale: 1 });
  }, 60_000);

  it('a client’s bounds: forged ones with a real change stored as the buffer’s; a re-sent component or a forged box alone is no_change', async () => {
    const id = ids[2]!;
    const before = await set(id);
    expect(before.bounds).toBeDefined();
    const revision = async (): Promise<number> => Number((await route.command({ op: 'queryProject', projectId: PID, args: {} }))['revision']);
    const r0 = await revision();
    expect(code(await sendCommand(route, 'setComponent', { entityId: id, component: 'instances', value: before }))).toBe('no_change');
    expect(code(await sendCommand(route, 'setComponent', { entityId: id, component: 'instances', value: { ...before, bounds: { min: [0, 0, 0], max: [1, 1, 1], scale: 9 } } }))).toBe('no_change');
    expect(code(await sendCommand(route, 'setComponent', { entityId: id, component: 'instances', value: { ...before, bounds: 'nonsense' } }))).toBe('no_change');
    expect(await revision()).toBe(r0);
    await mustCommand(route, 'setComponent', { entityId: id, component: 'instances', value: { ...before, castShadow: true, bounds: { min: [0, 0, 0], max: [1, 1, 1], scale: 9 } } });
    const after = await set(id);
    expect(after.castShadow).toBe(true);
    expect(after.bounds).toEqual(before.bounds);
    expect(after.bounds).toEqual(await storedBounds(after));
  }, 60_000);

  it('a brush stroke: the stroke’s buffer’s box; undo puts the old one back', async () => {
    const id = ids[1]!;
    const before = await set(id);
    const brush = { radius: 2, density: 1.5, spacing: 0.4, scale: [0.5, 0.7], yaw: 180, align: 1, seed: 3 };
    const dabs = [[-20, 2, -16], [-17, 2, -15]];
    // The surface is the stroke's own (the editor's): one entry a candidate, flat ground at y = 2.
    const probe = await sendCommand(route, 'paintInstances', { entityId: id, mode: 'paint', dabs, brush, surface: [] });
    const candidates = Number(/the stroke has (\d+)/.exec((probe['error'] as { message?: string } | undefined)?.message ?? '')?.[1]);
    expect(candidates).toBeGreaterThan(5);
    await mustCommand(route, 'paintInstances', { entityId: id, mode: 'paint', dabs, brush, surface: Array.from({ length: candidates }, () => [2, 0, 0]) });
    const after = await set(id);
    expect(after.count).toBeGreaterThan(1);
    expect(after.bounds).toEqual(await storedBounds(after));
    expect(after.bounds!.min[0]).toBeLessThan(-15);
    expect(after.bounds!.max[0]).toBe(100);
    await mustCommand(route, 'undo', {});
    expect(await set(id)).toEqual(before);
  }, 60_000);

  it('a set stored without bounds: a no-op is no_change with the scene file unchanged; a real change fills them, undo takes them away', async () => {
    const id = ids[2]!;
    // The same data root under a new backend, its scene file written as before bounds existed.
    const root = join(tb.root, 'data');
    await tb.backend.close();
    const file = readdirSync(join(projectDir(), 'scenes')).map((f) => join(projectDir(), 'scenes', f)).find((f) => readFileSync(f, 'utf8').includes(id))!;
    const doc = JSON.parse(readFileSync(file, 'utf8')) as { scene: { entities: Array<{ id: string; components: { instances?: Record<string, unknown> } }> } };
    for (const e of doc.scene.entities) delete e.components.instances?.['bounds'];
    writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
    const second = await createTestBackend({ authoringOrigin: 'http://127.0.0.1:8501', previewOrigin: 'http://127.0.0.1:8502', authoringOrigins: ['http://127.0.0.1:8501'], tokens: [{ token: tb.adminToken, scope: 'admin' }], dataRoot: root });
    close = second.teardown;
    connect(`http://127.0.0.1:${second.backend.portAuthoring}`, tb.adminToken);
    const stored = await set(id);
    expect(stored.bounds).toBeUndefined();
    const bytes = readFileSync(file);
    // The component as read, and with a forged box: nothing to do.
    expect(code(await sendCommand(route, 'setComponent', { entityId: id, component: 'instances', value: stored }))).toBe('no_change');
    expect(code(await sendCommand(route, 'setComponent', { entityId: id, component: 'instances', value: { ...stored, bounds: { min: [0, 0, 0], max: [1, 1, 1], scale: 1 } } }))).toBe('no_change');
    expect(readFileSync(file).equals(bytes)).toBe(true);
    // Another set the command does not write keeps none (a stored set gains them at its own next write).
    await mustCommand(route, 'setComponent', { entityId: id, component: 'instances', value: { ...stored, castShadow: false } });
    const filled = await set(id);
    expect(filled.bounds).toEqual(await storedBounds(filled));
    expect(filled.bounds).toBeDefined();
    expect((await set(ids[0]!)).bounds).toBeUndefined();
    await mustCommand(route, 'undo', {});
    expect(await set(id)).toEqual(stored);
  }, 60_000);
});
