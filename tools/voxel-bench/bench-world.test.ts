/**
 * A cached bench world: a copy of a project whose files are hard links, a bench placed into it through a real
 * backend over HTTP, while the project it was copied from keeps every byte; released at its making, it is claimed
 * again by a takeover before a run's first command. And its key: it moves with the bench's code, its options, a
 * stored-format version and the town's voxel files, and with nothing else: not the cameras' code, not what a picture
 * or bench run sets on the town and puts back (its tier, its environment, a lamp, plants grown and taken out again).
 */
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createDenseChunk, createWorldStore, valueMaterial, valueRole, valueShape, valueWetness } from '@thirdlight/voxel';
import { FarWorldSource, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope } from '../../tests/support/commands';
import { withPlantsSettled } from '../../tests/support/plants-settled';
import { assetIdOf } from './bench-stand';
import { projectEnvironment, setBenchTier } from './bench-tier';
import { BENCH_WATER_ID, benchWaterGround, placeBenchWater, type BenchWaterApi } from './bench-water';
import { BENCH_WORLDS, benchWorldFarStale, benchWorldFresh, benchWorldKey, benchWorldKeyParts, claimBenchWorld, filesUnder, linkCopyProject, NOT_COPIED, ownBytes, readBenchWorld, regionsDigest, renamedProjectFile, sharedFiles, storedFormats, writeBenchWorld, type BenchWorldKeyParts } from './bench-world';
import { farWorldChunks } from './far-world';
import { answeredRevision } from './flight-camera';
import { LIGHTING_PRESETS } from './lighting-cameras';
import { testTreeGlb } from './prop-stamp-models';
import { MAT } from './world-kit';
import { codeDigest } from './world-cache';

const ORIGIN = 'http://127.0.0.1:8551';
const TOKENS: Readonly<Record<string, string>> = { benchworldtown: 'bench-world-town-token', 'bench-world-copy': 'bench-world-copy-token' };
const ADMIN = 'bench-world-admin-token';
const SOURCE = 'benchworldtown';
const COPY = 'bench-world-copy';
const WORLD = 'far';
const grid = chunkGrid(32);
const WATER = Object.freeze({ materialId: 'bench-world-water', name: 'Water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: BENCH_WATER_ID, use: 'liquid' } });

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let sourceDir = '';
let copyDir = '';
const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const benchApiOf = (project: string): BenchWaterApi => {
  const post = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await fetch(`${base()}/api/v1/projects/${project}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKENS[project]!}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return (await r.json()) as Record<string, unknown>;
  };
  const query = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => post({ op, projectId: project, args });
  const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => post(commandEnvelope(op, project, op === 'editVoxels' ? undefined : ((await query('queryProject', {}))['revision'] as number), args, 'bench-world-test'));
  return {
    raw,
    query,
    command: async (op, args) => {
      const r = await raw(op, args);
      if (r['ok'] !== true) throw new Error(`${op}: ${JSON.stringify(r).slice(0, 300)}`);
      return r;
    },
  };
};

/** The bench API's call (admin paths as it sends them), with the admin token, each call's path and op counted. */
const adminCall = (project: string, calls: string[]) => async (path: string, body: unknown = {}, method = 'POST'): Promise<{ status: number; json: Record<string, unknown> }> => {
  calls.push(`${path}${typeof (body as { op?: unknown }).op === 'string' ? ` ${(body as { op: string }).op}` : ''}`);
  const url = `${base()}/api/v1/${path.startsWith('admin/') ? path : `projects/${project}/${path}`}`;
  const r = await fetch(url, { method, headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, ...(method !== 'GET' ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};

/** sha256 of every voxel file of a project, by name. */
const voxelShas = (projectDir: string): Record<string, string> => Object.fromEntries(filesUnder(join(projectDir, 'voxels')).map((f) => [f, createHash('sha256').update(readFileSync(join(projectDir, 'voxels', f))).digest('hex')]));

/** Cells of the bench water's dug ground whose value differs between two worlds. */
function cellsDiffering(a: string, b: string): number {
  const [sa, sb] = [new FarWorldSource(a, [], false), new FarWorldSource(b, [], false)];
  const value = (c: ReturnType<FarWorldSource['chunk']>, at: number): number => (c === null ? 0 : typeof c === 'number' ? c : (c.material[at]! << 12) | (c.role[at]! << 8) | (c.shape[at]! << 4) | c.wetness[at]!);
  let n = 0;
  for (const p of benchWaterGround(['lake'])) {
    for (let i = 0; i < p.cells.length; i += 3) {
      const [x, y, z] = [p.cells[i]!, p.cells[i + 1]!, p.cells[i + 2]!];
      const at = (((x & 31) << 5 | (z & 31)) << 5) | (y & 31);
      if (value(sa.chunk(x >> 5, y >> 5, z >> 5), at) !== value(sb.chunk(x >> 5, y >> 5, z >> 5), at)) n++;
    }
  }
  return n;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-bench-world-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8552', authoringOrigins: [ORIGIN], tokens: [...Object.entries(TOKENS).map(([p, token]) => ({ token, scope: `authoring:${p}` })), { token: ADMIN, scope: 'admin' }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(SOURCE, 'Bench world town').ok).toBe(true);
  sourceDir = backend._test.service.projectDir(SOURCE)!;
  copyDir = join(sourceDir, '..', COPY);
  // The generated world round the lake's bowl (chunks x 9 … 12, z −1 … 0, y −2 … 1), and a column far west of it
  // in region files of its own that the bench never touches.
  const s = createWorldStore(grid);
  const chunks: Array<[number, number, number]> = [];
  for (const cx of [-40, 9, 10, 11, 12]) for (let cy = -2; cy <= 1; cy++) for (let cz = -1; cz <= 0; cz++) chunks.push([cx, cy, cz]);
  for (const [k, cells] of farWorldChunks(chunks)) {
    const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
    if (typeof cells !== 'number') s.importChunk(cx, cy, cz, cells);
    else {
      const d = createDenseChunk(grid);
      d.material.fill(valueMaterial(cells));
      d.role.fill(valueRole(cells));
      d.shape.fill(valueShape(cells));
      d.wetness.fill(valueWetness(cells));
      s.importChunk(cx, cy, cz, d);
    }
  }
  writeVoxelWorld(join(sourceDir, 'voxels', WORLD), { worldId: '6b1d0e2f3a4c5d6e7f8091a2b3c4d5e7', edge: 32, layout: 'stacked', footprint: 512 }, s);
  const town = benchApiOf(SOURCE);
  await town.command('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Far', components: { voxelWorld: { world: WORLD } } });
  await town.command('setMaterial', { material: WATER });
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a cached bench world', () => {
  it('is a linked copy that opens with its bench cells while the town keeps every byte', async () => {
    const before = voxelShas(sourceDir);
    const regions = Object.keys(before).filter((f) => f.endsWith('.vxr'));
    expect(regions.length).toBeGreaterThan(0);
    // The town's own state and the undo's scratch folder are written in place: never copied.
    mkdirSync(join(sourceDir, 'cache', 'voxel-undo', WORLD), { recursive: true });
    writeFileSync(join(sourceDir, 'cache', 'voxel-undo', WORLD, 'u1.tlvu'), 'x');

    const copied = linkCopyProject(sourceDir, copyDir, COPY, 'Bench world copy');
    expect(copied.copied).toBe(3); // project.json, content.json, the one scene
    expect(copied.linked).toBeGreaterThan(regions.length);
    for (const d of NOT_COPIED) expect(() => statSync(join(copyDir, d))).toThrow();
    expect(JSON.parse(readFileSync(join(copyDir, 'project.json'), 'utf8'))).toMatchObject({ id: COPY, name: 'Bench world copy' });
    // Links, not copies: every voxel file the same inode, two names.
    expect(sharedFiles(join(copyDir, 'voxels'), join(sourceDir, 'voxels'))).toBe(Object.keys(before).length);
    for (const f of regions) expect(statSync(join(copyDir, 'voxels', f)).nlink).toBe(2);
    expect(ownBytes(copyDir)).toBeLessThan(ownBytes(sourceDir) + 1); // its own bytes are only the renamed files

    // Opened by a project query, as any project is (a voxel query alone does not open one).
    const opened = await benchApiOf(COPY).query('queryProject', {});
    expect(opened['ok'], JSON.stringify(opened).slice(0, 600)).toBe(true);
    const placed = await placeBenchWater(benchApiOf(COPY), WORLD, ['lake'], () => undefined);
    expect(typeof placed.facts['lake bowl written']).toBe('object');
    // The copy is a project of its own that holds the lake (asked before the file checks below hold this process).
    const q = await benchApiOf(COPY).query('queryEntities', { limit: 100 });
    expect(((q['entities'] ?? []) as Array<{ name?: string }>).map((e) => e.name)).toContain('Bench lake');
    expect(((await benchApiOf(SOURCE).query('queryEntities', { limit: 100 }))['entities'] as Array<{ name?: string }>).map((e) => e.name)).not.toContain('Bench lake');

    // The town: every voxel file byte for byte as before, and its links still there for the files the bench left.
    expect(voxelShas(sourceDir)).toEqual(before);
    const dug = cellsDiffering(join(sourceDir, 'voxels', WORLD), join(copyDir, 'voxels', WORLD));
    expect(dug, 'the bench lake\'s bowl is in the copy, not in the town').toBeGreaterThan(5000);
    const shared = sharedFiles(join(copyDir, 'voxels'), join(sourceDir, 'voxels'));
    expect(shared).toBeGreaterThan(0);
    expect(shared).toBeLessThan(Object.keys(before).length);
    expect(ownBytes(copyDir)).toBeGreaterThan(0);
  }, 180_000);

  it('is fresh only while its far cache is at its world\'s revision on disk', async () => {
    // Read until the backend answers the copy's far cache built at the lake's last command.
    let status = 0;
    for (let i = 0; i < 240 && status !== 200; i++) {
      // A socket the backend closed after the last test's commands may be handed out once: that read is asked again.
      status = await fetch(`${base()}/api/v1/projects/${COPY}/voxels/${WORLD}/far`, { headers: { authorization: `Bearer ${TOKENS[COPY]!}` } }).then((r) => r.status, () => 0);
      if (status !== 200) await new Promise((ok) => setTimeout(ok, 500));
    }
    expect(status).toBe(200);
    expect(benchWorldFarStale(copyDir, WORLD)).toBeNull();
    const key = 'k1';
    writeBenchWorld(copyDir, { bench: 'water', key, parts: { bench: 'water', options: {}, code: '', formats: {}, regions: '' }, source: SOURCE, madeAt: '', facts: {}, seconds: { copy: 0, place: 0, settle: 0 }, files: { linked: 0, copied: 0, ownBytes: 0 } });
    expect(readBenchWorld(copyDir)?.key).toBe(key);
    expect(benchWorldFresh(copyDir, key, WORLD)).toBe(true);
    expect(benchWorldFresh(copyDir, 'k2', WORLD)).toBe(false);
    // The world one command past its cache (a follow-up that landed after the cache was read): not fresh, the reason named.
    const manifest = join(copyDir, 'voxels', WORLD, 'world.json');
    const m = JSON.parse(readFileSync(manifest, 'utf8')) as { revision: number };
    writeFileSync(manifest, JSON.stringify({ ...m, revision: m.revision + 1 }));
    expect(benchWorldFarStale(copyDir, WORLD)).toBe(`built at revision ${m.revision}, the world is at ${m.revision + 1}`);
    expect(benchWorldFresh(copyDir, key, WORLD)).toBe(false);
  }, 180_000);

  it('released by its making, is claimed again by one takeover before a run\'s first command, and an open one is left as it is', async () => {
    const calls: string[] = [];
    const api = adminCall(COPY, calls);
    expect((await api(`admin/projects/${COPY}/release`, {})).status).toBe(200);
    // Released, the project answers no revision: the read throws with the refusal, never sends a null on.
    const refused = (await api('commands', { op: 'queryProject', projectId: COPY, args: {} })).json;
    expect(() => answeredRevision(COPY, refused)).toThrow(/workspace_closed/);
    calls.length = 0;
    expect(await claimBenchWorld(api, COPY)).toBe('taken over');
    expect(calls).toEqual(['commands queryProject', `admin/projects/${COPY}/takeover`, 'commands queryProject']);
    expect(Number.isSafeInteger(answeredRevision(COPY, (await api('commands', { op: 'queryProject', projectId: COPY, args: {} })).json))).toBe(true);
    calls.length = 0;
    expect(await claimBenchWorld(api, COPY)).toBe('open');
    expect(calls).toEqual(['commands queryProject']);
  }, 120_000);
});

describe('a bench world\'s key', () => {
  const parts: BenchWorldKeyParts = { bench: 'water', options: { parts: 'all' }, code: 'c0', formats: storedFormats(), regions: 'r0' };

  it('moves with the bench, its options, its code, a stored-format version and the town\'s voxel files, and with nothing else', () => {
    const k = benchWorldKey(parts);
    expect(benchWorldKey({ ...parts })).toBe(k);
    expect(benchWorldKey({ ...parts, formats: Object.fromEntries(Object.entries(parts.formats).reverse()) }), 'the formats\' order').toBe(k);
    const moved = [
      benchWorldKey({ ...parts, bench: 'forest' }),
      benchWorldKey({ ...parts, options: { parts: 'lake' } }),
      benchWorldKey({ ...parts, code: 'c1' }),
      benchWorldKey({ ...parts, formats: { ...parts.formats, FAR_CACHE_FORMAT: parts.formats['FAR_CACHE_FORMAT']! + 1 } }),
      benchWorldKey({ ...parts, regions: 'r1' }),
    ];
    expect(new Set([k, ...moved]).size).toBe(6);
  });

  it('reads the bench\'s own code (not the packages it imports, not comments) and the town\'s voxel files', () => {
    const dir = mkdtempSync(join(testTempBase(), 'tl-bench-world-key-'));
    try {
      const mod = (body: string): void => writeFileSync(join(dir, 'bench.ts'), `import { chunkGrid } from '@thirdlight/voxel';\n${body}\nexport const g = () => chunkGrid(32);\n`);
      mod('export const n = 1;');
      const a = codeDigest(['./bench'], dir, true);
      mod('// a comment\nexport const n = 1;');
      expect(codeDigest(['./bench'], dir, true), 'a comment').toBe(a);
      mod('export const n = 2;');
      expect(codeDigest(['./bench'], dir, true), 'the bench\'s code').not.toBe(a);

      const town = join(dir, 'town');
      mkdirSync(join(town, 'voxels', WORLD), { recursive: true });
      writeFileSync(join(town, 'voxels', WORLD, 'r.0.0.0.vxr'), 'a');
      writeFileSync(join(town, 'content.json'), '{}');
      const r = regionsDigest(town);
      writeFileSync(join(town, 'content.json'), '{"x":1}');
      expect(regionsDigest(town), 'a file outside voxels/').toBe(r);
      writeFileSync(join(town, 'voxels', WORLD, 'r.0.0.0.vxr'), 'b');
      expect(regionsDigest(town), 'a region file').not.toBe(r);
      cpSync(join(town, 'voxels', WORLD, 'r.0.0.0.vxr'), join(town, 'voxels', WORLD, 'r.1.0.0.vxr'));
      expect(regionsDigest(town), 'a new region file').not.toBe(r);
      // A bench placed and undone on the town: the same cells, only the manifest's revision moved.
      writeFileSync(join(town, 'voxels', WORLD, 'world.json'), JSON.stringify({ worldId: 'w', regions: ['r.0.0.0.vxr'], revision: 7 }));
      const m = regionsDigest(town);
      writeFileSync(join(town, 'voxels', WORLD, 'world.json'), JSON.stringify({ worldId: 'w', regions: ['r.0.0.0.vxr'], revision: 9 }));
      expect(regionsDigest(town), 'the manifest\'s revision alone').toBe(m);
      writeFileSync(join(town, 'voxels', WORLD, 'world.json'), JSON.stringify({ worldId: 'w', regions: ['r.0.0.0.vxr', 'r.1.0.0.vxr'], revision: 9 }));
      expect(regionsDigest(town), 'the manifest\'s region list').not.toBe(m);
      // The key's parts for a real bench: its modules digested from the repository's folder.
      const p = benchWorldKeyParts('water', town, {}, join(process.cwd(), 'tools', 'voxel-bench'));
      expect(p).toMatchObject({ bench: 'water', regions: regionsDigest(town) });
      expect(p.code).toMatch(/^[0-9a-f]{16}$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads the placements\' code without the cameras\' code: a new camera or light-shots option leaves the cover and forest keys', () => {
    const dir = mkdtempSync(join(testTempBase(), 'tl-bench-world-code-'));
    try {
      // The benches' folder and the support code they reach, at the same paths from a root of their own.
      const bench = join(dir, 'tools', 'voxel-bench');
      mkdirSync(bench, { recursive: true });
      for (const f of readdirSync(join(process.cwd(), 'tools', 'voxel-bench'))) if (f.endsWith('.ts')) cpSync(join(process.cwd(), 'tools', 'voxel-bench', f), join(bench, f));
      cpSync(join(process.cwd(), 'tests', 'support'), join(dir, 'tests', 'support'), { recursive: true });
      const codes = (): string[] => (['cover', 'forest', 'water'] as const).map((n) => codeDigest(BENCH_WORLDS[n].modules, bench, true));
      const before = codes();
      appendFileSync(join(bench, 'lighting-cameras.ts'), '\nexport const A_NEW_CAMERA = Object.freeze({ eye: [1, 2, 3], yaw: 0.5 });\n');
      expect(codes(), 'the cameras\' code').toEqual(before);
      appendFileSync(join(bench, 'bench-places.ts'), '\nexport const BENCH_COVER_MORE = Object.freeze({ x: 1 });\n');
      const moved = codes();
      expect([moved[0] !== before[0], moved[1] !== before[1], moved[2] !== before[2]], 'the placements\' places: cover and forest').toEqual([true, true, false]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('holds over what a picture or bench run sets on the town and puts back: its tier, its environment, a lamp, plants grown and taken out', async () => {
    const calls: string[] = [];
    const api = withPlantsSettled(adminCall(SOURCE, calls), SOURCE);
    const command = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const rev = op === 'editVoxels' ? undefined : answeredRevision(SOURCE, (await api('commands', { op: 'queryProject', projectId: SOURCE, args: {} })).json);
      const r = (await api('commands', commandEnvelope(op, SOURCE, rev, args, 'bench-world-test'))).json;
      if (r['ok'] !== true && (r['error'] as { code?: string } | undefined)?.code !== 'no_change') throw new Error(`${op}: ${JSON.stringify(r).slice(0, 300)}`);
      return r;
    };
    const key = (): string => benchWorldKey(benchWorldKeyParts('water', sourceDir, {}, join(process.cwd(), 'tools', 'voxel-bench')));
    const plantTiles = (): number => (existsSync(join(sourceDir, 'voxels', WORLD, 'plants')) ? filesUnder(join(sourceDir, 'voxels', WORLD, 'plants')).length : 0);
    const k0 = key();
    // The tier set for a run and put back (bench-tier.ts, as play-start and light-shots do).
    const tier = await setBenchTier(sourceDir, 'low', command);
    await tier.restore();
    expect(key(), 'the tier set and put back').toBe(k0);
    // The environment's presets set and put back, a lamp placed and taken out (light-shots' prepare and its undo).
    const env = projectEnvironment(sourceDir) ?? {};
    await command('setEnvironment', { environment: { ...env, presets: LIGHTING_PRESETS } });
    await command('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Bench world lamp', transform: { position: [2, 3, 4] }, components: { light: { type: 'point', color: '#ffd9a0', intensity: 2, range: 8 } } });
    expect(key(), 'with the presets and a lamp in').toBe(k0);
    const lampId = ((await api('commands', { op: 'queryEntities', projectId: SOURCE, args: { limit: 100 } })).json['entities'] as Array<{ id: string; name: string }>).find((e) => e.name === 'Bench world lamp')?.id;
    await command('deleteEntity', { entityId: String(lampId) });
    await command('setEnvironment', { environment: env });
    expect(key(), 'the environment put back, the lamp out').toBe(k0);
    // Plants grown on the town's grass (a large-plant follow-up writing tiles), then taken out by a second follow-up.
    const props = join(sourceDir, 'assets', 'props');
    mkdirSync(props, { recursive: true });
    writeFileSync(join(props, 'bench-world-tree.glb'), testTreeGlb({ kind: 'dense' }));
    await command('importAssets', { folder: 'assets/props' });
    const tree = assetIdOf(sourceDir, 'assets/props', 'bench-world-tree.glb');
    await command('setDressing', { dressing: { dressingFormat: 1, dressingId: 'bench-world-woods', name: 'Woods', species: [{ model: tree, class: 'large', density: 0.05, spacing: 4, scale: [0.6, 1.4] }] } });
    const grass = { materialId: 'bench-world-grass', name: 'Grass', shader: 'standard', params: { color: '#52733a' }, textures: {}, voxel: { id: MAT.grass, use: 'terrain' } };
    await command('setMaterial', { material: grass });
    const k1 = key();
    expect(k1, 'the content records alone (an asset, a dressing, a material)').toBe(k0);
    calls.length = 0;
    await command('setMaterial', { material: { ...grass, voxel: { ...grass.voxel, dressing: 'bench-world-woods' } } });
    expect(calls.filter((c) => c === 'commands queryProject').length, 'the follow-up was waited for').toBeGreaterThanOrEqual(2);
    expect(plantTiles(), 'plant tiles written by the follow-up').toBeGreaterThan(0);
    expect(key(), 'the town with plants grown is another town').not.toBe(k0);
    await command('setMaterial', { material: grass });
    expect(plantTiles(), 'the plants taken out').toBe(0);
    expect(key(), 'the plants grown and taken out, their follow-ups settled').toBe(k0);
  }, 300_000);

  it('renames the project in the files that name it, keeping their form', () => {
    expect(renamedProjectFile('project.json', '{\n  "id": "voxel-slice",\n  "name": "Voxel slice test world"\n}', 'voxel-slice', 'bench-town-forest', 'Bench town forest')).toBe('{\n  "id": "bench-town-forest",\n  "name": "Bench town forest"\n}');
    expect(renamedProjectFile('content.json', '{\n  "projectId": "voxel-slice",\n  "x": {"projectId":"voxel-slice"}\n}', 'voxel-slice', 'b', 'B')).toBe('{\n  "projectId": "b",\n  "x": {"projectId":"b"}\n}');
    expect(() => renamedProjectFile('scenes/s.json', '{}', 'voxel-slice', 'b', 'B')).toThrow(/no/);
  });
});
