/**
 * The fluid formats through the commands, against a real backend over HTTP
 * with a project and its voxel world on disk (flat ground, a pit with a
 * lake, a river spline, a fog body and a building beside it): a project
 * holding a liquid material, a lake, a river and a world from before the
 * fluid fields keeps their records byte for byte when other things are
 * edited; each new field (a liquid material's fluid block, a world's sea and
 * water table, a body's source, a spline's flow guide, a stroke's water
 * table preview) is set, read back from the files the backend wrote and
 * refused out of range; and an export ships the records the game's fluids
 * read (the water body, the river's kind and flow, the sea) in the scene
 * files where scenes ship, with none of the authoring-only ones (the
 * structure, the fog body, the river's bed), and the far cache's liquid (and gas)
 * channel and sea mask beside its nodes, which the build's catalog takes.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, decodeSeaMask, emptyFarGasChannel, shippedFarFile, shippedSeaMask, shippedVoxelWorldsProblem, VOXEL_ROLE, type ShippedVoxelWorld, type VoxelRecord } from '@thirdlight/voxel';
import { farCacheDir, farCacheFiles, FarCacheReader, readFarCacheManifest, writeFarGasChannels, writeFarLiquidChannels, writeSeaMask, writeVoxelWorld } from '@thirdlight/workspace';
import { readRuntimeContentSync } from '@thirdlight/project-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fogBodyCreate, splineCreate, splineStartVoxels } from '../../../packages/editor/src/session/voxel-fill';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8571';
const TOKEN = 'fluid-token';
const ADMIN = 'fluid-admin-token';
const PROJECT = 'fluids';
const WORLD = 'shore';
const WORLD_ID = '3a4b5c6d7e8f90a1b2c3d4e5f6a7b8c9';
const WATER = 5;
const ROCK = 1;
const MIST = 20;
const grid = chunkGrid(32);
const PIT = 8;
const MAT = { wall: ROCK, floor: ROCK, roof: ROCK, foundation: ROCK, stair: ROCK };
const HOUSE = { world: WORLD, footprint: [{ id: 'main', points: [[0, 0], [8, 0], [8, 8], [0, 8]] }], storeys: 1, storeyHeight: 4, foundationDepth: 1, roof: { shape: 'flat', overhang: 0, axis: 'x' }, materials: MAT, openings: [], stairs: [] };
/** A liquid material as the editor's "Make a water material" makes it (no fluid block). */
const WATER_MATERIAL = { materialId: 'mat-water', name: 'Water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: WATER, use: 'liquid' } };
const ROCK_MATERIAL = { materialId: 'mat-rock', name: 'Rock', shader: 'standard', params: {}, textures: {}, voxel: { id: ROCK, use: 'terrain' } };
/** A fluid block that sets a field of every group (and the preset's name). */
const FLUID = {
  look: { deepColor: '#0a2f4a', shallowColor: '#3fa0b0', absorption: 0.4, scattering: 0.1, roughness: 0.05, refraction: 0.5, normalMap: 'tex-ripples', normalScale: 1.2, normalTiling: 3, fresnel: 4, glow: false },
  waves: { amplitude: 0.2, wavelength: 8, steepness: 0.5, count: 6, windTurn: 0.5, windDrive: 2 },
  flow: { speedScale: 1.5, stretch: 2, drift: [0.1, -0.05], flowRate: 0.8 },
  foam: { shoreWidth: 2, speedThreshold: 1, interaction: 1.5, texture: 'tex-foam' },
  caustics: { on: false, strength: 1, scale: 3 },
  underwater: { fogColor: '#103040', density: 0.3, tint: '#4080a0', muffle: 0.5 },
  sound: { still: 'snd-lap', flowing: 'snd-run', falling: 'snd-fall' },
  preset: 'lake',
};

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';
let exportRoot = '';
let worldEntity = '';
let lake = '';
let river = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const rid = (): string => `req-${randomBytes(16).toString('hex')}`;
const post = async (body: Record<string, unknown>, token = TOKEN): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const query = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => (await post({ op, projectId: PROJECT, args })).json;
const revision = async (): Promise<number> => (await query('queryProject'))['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const stroke = async (command: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op: 'editVoxels', projectId: PROJECT, requestId: rid(), args: { world: WORLD, command } });
const lineStep = async (op: 'undo' | 'redo'): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), {}, null));

/** Every JSON file of the project but the voxel worlds, the caches and the history: path → text. */
function projectFiles(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const rel = relative(projectDir, p);
      if (e.isDirectory()) {
        if (!['voxels', 'cache'].includes(e.name) && !e.name.startsWith('.')) walk(p);
      } else if (e.name.endsWith('.json') && !e.name.startsWith('.')) out.set(rel, readFileSync(p, 'utf8'));
    }
  };
  walk(projectDir);
  return out;
}

/** The project's materials and scene objects as the files on disk hold them (wherever in a file's JSON they lie). */
function onDisk(): { materials: Array<Record<string, unknown>>; entities: Map<string, Record<string, unknown>> } {
  const materials: Array<Record<string, unknown>> = [];
  const entities = new Map<string, Record<string, unknown>>();
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (typeof v !== 'object' || v === null) return;
    const o = v as Record<string, unknown>;
    if (typeof o['materialId'] === 'string' && typeof o['shader'] === 'string') materials.push(o);
    if (Array.isArray(o['entities'])) for (const e of o['entities'] as Array<Record<string, unknown>>) if (typeof e?.['id'] === 'string') entities.set(e['id'], e);
    Object.values(o).forEach(visit);
  };
  for (const [, text] of projectFiles()) visit(JSON.parse(text));
  expect(entities.size, 'the scene files are read').toBeGreaterThan(0);
  return { materials, entities };
}
const materialOnDisk = (id: string): Record<string, unknown> | undefined => onDisk().materials.find((m) => m['materialId'] === id);
const componentOnDisk = (entityId: string, component: string): unknown => (onDisk().entities.get(entityId)?.['components'] as Record<string, unknown> | undefined)?.[component];

/** A command refused, changing nothing on disk: its answer as text (the paths of what it names). */
async function refused(op: string, args: Record<string, unknown>): Promise<string> {
  const before = projectFiles();
  const r = await cmd(op, args);
  expect(r.status, JSON.stringify(r.json)).not.toBe(200);
  expect(projectFiles()).toEqual(before);
  return JSON.stringify(r.json);
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-fluids-'));
  exportRoot = join(root, 'exports');
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8572', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }, { token: ADMIN, scope: 'admin' }], exportRoot, engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Fluids').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  const s = createWorldStore(grid);
  flatGround(s, -40, 40, -40, 40, 8, 0);
  const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  for (let x = -PIT; x < PIT; x++) for (let z = -PIT; z < PIT; z++) for (let y = -4; y < 0; y++) s.setVoxel(x, y, z, air);
  writeVoxelWorld(join(projectDir, 'voxels', WORLD), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  // The project as it stood before the fluid fields: a liquid material, a world, a lake, a river, fog and a building.
  for (const m of [ROCK_MATERIAL, WATER_MATERIAL]) expect((await cmd('setMaterial', { material: m })).status).toBe(200);
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Shore', components: { voxelWorld: { world: WORLD } } });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
  worldEntity = made.json['createdId'] as string;
  const body = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Lake', transform: { position: [0.25, -1.75, 0.25] }, components: { waterBody: { world: WORLD, level: -0.5, material: WATER, reach: 10 } } });
  expect(body.status, JSON.stringify(body.json)).toBe(200);
  lake = body.json['createdId'] as string;
  // A river laid by the world mode's drag, with its flow section taken out: a river spline from before the flow guide.
  const args = splineCreate({ sceneId: 'scene-main', from: [-15, 0, 12], to: [5, 0, 12], voxels: { ...splineStartVoxels('river', ROCK, WATER)!, bed: { material: ROCK, depth: 1 } } as never })!;
  const { flow: _flow, ...oldSpline } = (args['components'] as { spline: Record<string, unknown> }).spline;
  const r = await cmd('createEntity', { ...args, components: { spline: oldSpline } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  river = r.json['createdId'] as string;
  expect((await cmd('createEntity', fogBodyCreate({ sceneId: 'scene-main', world: WORLD, from: [-18, 0, -18], to: [-12, 0, -12], heightM: 2, material: MIST, density: 8, fadeM: 0 })!)).status).toBe(200);
  const house = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Hut', transform: { position: [10, 0, -15] }, components: { voxelStructure: HOUSE } });
  expect(house.status, JSON.stringify(house.json)).toBe(200);
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('the fluid formats through the commands', () => {
  it('a project without the fluid fields keeps its records byte for byte while other things are edited', async () => {
    const before = onDisk();
    const records = (d: ReturnType<typeof onDisk>): string => JSON.stringify([d.materials.find((m) => m['materialId'] === 'mat-water'), d.entities.get(worldEntity), d.entities.get(lake), d.entities.get(river)]);
    expect(records(before)).not.toContain('"fluid"');
    expect(records(before)).not.toContain('"source"');
    expect(records(before)).not.toContain('"sea"');
    expect(records(before)).not.toContain('"flow"');
    // Another material, and the objects round them, changed: every record of the fluid kinds rewritten as it stood.
    expect((await cmd('setMaterial', { material: { ...ROCK_MATERIAL, name: 'Granite' } })).status).toBe(200);
    expect((await cmd('setTransform', { entityId: lake, transform: { position: [0.25, -1.75, 0.75] } })).status).toBe(200);
    expect((await cmd('setTransform', { entityId: lake, transform: { position: [0.25, -1.75, 0.25] } })).status).toBe(200);
    expect((await cmd('updateEntity', { entityId: worldEntity, name: 'Coast' })).status).toBe(200);
    expect((await cmd('updateEntity', { entityId: worldEntity, name: 'Shore' })).status).toBe(200);
    expect(records(onDisk())).toBe(records(before));
  });

  it("a liquid material's fluid block: set, read back in canonical order, refused out of range or on a material that is not a liquid", async () => {
    // Given in another order: the files hold the groups and fields in the format's order.
    const shuffled = Object.fromEntries(Object.entries(FLUID).reverse().map(([k, v]) => [k, typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v]));
    const set = await cmd('setMaterial', { material: { ...WATER_MATERIAL, voxel: { ...WATER_MATERIAL.voxel, fluid: shuffled } } });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    const m = materialOnDisk('mat-water') as { voxel: { fluid: unknown } };
    expect(JSON.stringify(m.voxel.fluid)).toBe(JSON.stringify(FLUID));
    // An empty block is no block.
    expect((await cmd('setMaterial', { material: { ...WATER_MATERIAL, name: 'Water 2', voxel: { ...WATER_MATERIAL.voxel, fluid: { look: {} } } } })).status).toBe(200);
    expect((materialOnDisk('mat-water') as { voxel: Record<string, unknown> }).voxel).toEqual({ id: WATER, use: 'liquid' });
    const fluidOf = (fluid: unknown): Record<string, unknown> => ({ material: { ...WATER_MATERIAL, voxel: { ...WATER_MATERIAL.voxel, fluid } } });
    for (const [fluid, path] of [
      [{ look: { absorption: 101 } }, '/voxel/fluid/look/absorption'],
      [{ look: { deepColor: 'blue' } }, '/voxel/fluid/look/deepColor'],
      [{ waves: { count: 2.5 } }, '/voxel/fluid/waves/count'],
      [{ waves: { wavelength: 0 } }, '/voxel/fluid/waves/wavelength'],
      [{ flow: { drift: [0, 11] } }, '/voxel/fluid/flow/drift'],
      [{ flow: { flowRate: -1 } }, '/voxel/fluid/flow/flowRate'],
      [{ foam: { texture: 'Not An Id' } }, '/voxel/fluid/foam/texture'],
      [{ caustics: { on: 'yes' } }, '/voxel/fluid/caustics/on'],
      [{ underwater: { muffle: 1.5 } }, '/voxel/fluid/underwater/muffle'],
      [{ sound: { roar: 'snd-x' } }, '/voxel/fluid/sound/roar'],
      [{ glow: true }, '/voxel/fluid/glow'],
      [{ preset: '' }, '/voxel/fluid/preset'],
    ] as const) {
      expect(await refused('setMaterial', fluidOf(fluid)), JSON.stringify(fluid)).toContain(path);
    }
    // A fluid block on a terrain material.
    expect(await refused('setMaterial', { material: { ...ROCK_MATERIAL, voxel: { ...ROCK_MATERIAL.voxel, fluid: { waves: { amplitude: 1 } } } } })).toContain('/voxel/fluid');
    // Kept for the export below, without the assets this project does not hold (an export refuses a missing one).
    const { normalMap: _n, ...look } = FLUID.look;
    const { texture: _t, ...foam } = FLUID.foam;
    const { sound: _s, ...rest } = FLUID;
    expect((await cmd('setMaterial', fluidOf({ ...rest, look, foam }))).status).toBe(200);
  });

  it("a world's sea and water table: set, read back, refused out of range or naming a material that is not a liquid", async () => {
    const value = { world: WORLD, waterTable: { material: WATER, level: -3 }, sea: { material: WATER, level: -1.5 } };
    const set = await cmd('setComponent', { entityId: worldEntity, component: 'voxelWorld', value });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    expect(JSON.stringify(componentOnDisk(worldEntity, 'voxelWorld'))).toBe(JSON.stringify({ world: WORLD, sea: { level: -1.5, material: WATER }, waterTable: { level: -3, material: WATER } }));
    for (const [v, path] of [
      [{ world: WORLD, sea: { level: 1e9, material: WATER } }, 'sea/level'],
      [{ world: WORLD, sea: { level: 0 } }, 'sea/material'],
      [{ world: WORLD, waterTable: { level: 0, material: 0 } }, 'waterTable/material'],
      [{ world: WORLD, waterTable: { level: 0, material: WATER, depth: 2 } }, 'waterTable/depth'],
      [{ world: WORLD, sea: { level: 0, material: ROCK } }, 'sea/material'],
      [{ world: WORLD, waterTable: { level: 0, material: 99 } }, 'waterTable/material'],
    ] as const) {
      expect(await refused('setComponent', { entityId: worldEntity, component: 'voxelWorld', value: v }), JSON.stringify(v)).toContain(path);
    }
  });

  it("a water body's source: set, read back (absent means a finite body), refused when not a flag", async () => {
    const body = componentOnDisk(lake, 'waterBody') as Record<string, unknown>;
    expect(body['source']).toBeUndefined();
    const set = await cmd('setComponent', { entityId: lake, component: 'waterBody', value: { ...body, source: true } });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    expect(JSON.stringify(componentOnDisk(lake, 'waterBody'))).toBe(JSON.stringify({ world: WORLD, level: -0.5, material: WATER, reach: 10, source: true }));
    const no = await refused('setComponent', { entityId: lake, component: 'waterBody', value: { ...body, source: 'yes' } });
    expect(no, no).toContain('source');
  });

  it("a spline's flow guide: the world mode's river start lays one, set, read back, refused out of range", async () => {
    const args = splineCreate({ sceneId: 'scene-main', from: [-15, 0, 25], to: [5, 0, 25], voxels: splineStartVoxels('river', ROCK, WATER)! })!;
    expect((args['components'] as { spline: { flow?: unknown } }).spline.flow).toEqual({});
    const spline = componentOnDisk(river, 'spline') as Record<string, unknown>;
    const set = await cmd('setComponent', { entityId: river, component: 'spline', value: { ...spline, flow: { falloff: 2, width: 3, speed: 1.5 } } });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    expect(JSON.stringify((componentOnDisk(river, 'spline') as Record<string, unknown>)['flow'])).toBe(JSON.stringify({ speed: 1.5, width: 3, falloff: 2 }));
    for (const [flow, path] of [
      [{ speed: -1 }, 'flow/speed'],
      [{ speed: 101 }, 'flow/speed'],
      [{ width: 0 }, 'flow/width'],
      [{ falloff: 1001 }, 'flow/falloff'],
      [{ curl: 1 }, 'flow/curl'],
    ] as const) {
      expect(await refused('setComponent', { entityId: river, component: 'spline', value: { ...spline, flow } }), JSON.stringify(flow)).toContain(path);
    }
  });

  it("a stroke's water table preview: a version 5 stroke carries it and is applied; version 4 and a set refuse it", async () => {
    const dug = await stroke({ v: 5, grid: 0, kind: 'fill', min: [20, -2, 20], max: [21, -1, 21], mode: 'dig', waterTable: true });
    expect(dug.status, JSON.stringify(dug.json)).toBe(200);
    expect((await lineStep('undo')).status).toBe(200);
    const v4 = await stroke({ v: 4, grid: 0, kind: 'fill', min: [20, -2, 20], max: [21, -1, 21], mode: 'dig', waterTable: true });
    expect(v4.status).not.toBe(200);
    expect(JSON.stringify(v4.json)).toContain('/waterTable');
    const set = await stroke({ v: 5, grid: 0, kind: 'set', cells: [20, -2, 20], voxel: { material: ROCK, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 }, waterTable: true });
    expect(set.status).not.toBe(200);
    expect(JSON.stringify(set.json)).toContain('/waterTable');
  });

  it('an export ships the water body, the river kind and flow and the sea where scenes ship, none of the authoring-only records, and the far side files', async () => {
    // The far cache built (the far route builds it), then its liquid channel and the sea mask written beside it.
    const far = farCacheDir(projectDir, WORLD);
    for (let i = 0; i < 120 && !existsSync(join(far, 'far.json')); i++) {
      await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}/far`, { headers: { authorization: `Bearer ${TOKEN}` } });
      await new Promise((ok) => setTimeout(ok, 500));
    }
    const m = readFarCacheManifest(far);
    const node = { level: m.minLevel, nx: 0, ny: -1, nz: 0 };
    const height = new Uint8Array(32 * 32).fill(200);
    const material = new Uint16Array(32 * 32);
    material.fill(WATER, 0, 64);
    writeFarLiquidChannels(far, [{ node, channel: { edge: 32, height, material, depth: new Uint8Array(32 * 32).fill(12) } }]);
    // And a gas channel's node (the far fog's): it ships in `G<level>/` as the liquid's in `Q<level>/`.
    const fog = emptyFarGasChannel(32);
    fog.top.fill(40, 0, 8);
    fog.density.fill(120, 0, 8);
    fog.material.fill(WATER + 1, 0, 8);
    writeFarGasChannels(far, [{ node, channel: fog }]);
    expect(readFarCacheManifest(far).format).toBe(7);
    expect(new FarCacheReader(far).liquidChannel(node)?.material.slice(0, 65)).toEqual(Uint16Array.from([...Array(64).fill(WATER), 0]));
    writeSeaMask(far, { revision: m.revision, x0: -20, z0: -20, width: 40, depth: 40, bits: new Uint8Array(200).fill(0x0f) });

    const r = await fetch(`${base()}/api/v1/admin/projects/${PROJECT}/export`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: '{}' });
    const json = (await r.json()) as { outputDir?: string };
    expect(r.status, JSON.stringify(json)).toBe(200);
    const out = join(exportRoot, String(json.outputDir));
    // The scenes ship in scene.json and scenes/ (the start scene and every other).
    const sceneFiles = [join(out, 'scene.json'), ...(existsSync(join(out, 'scenes')) ? readdirSync(join(out, 'scenes')).map((f) => join(out, 'scenes', f)) : [])].filter((f) => existsSync(f));
    expect(sceneFiles.length).toBeGreaterThan(0);
    const shipped = new Map<string, Record<string, unknown>>();
    for (const f of sceneFiles) {
      const j = JSON.parse(readFileSync(f, 'utf8')) as { entities?: Array<{ id: string; components: Record<string, unknown> }>; scene?: { entities?: Array<{ id: string; components: Record<string, unknown> }> } };
      for (const e of [...(j.entities ?? []), ...(j.scene?.entities ?? [])]) shipped.set(e.id, e.components);
    }
    expect(shipped.get(lake)?.['waterBody']).toEqual({ world: WORLD, level: -0.5, material: WATER, reach: 10, source: true });
    expect(shipped.get(river)?.['spline']).toMatchObject({ voxels: { kind: 'river', material: WATER }, flow: { speed: 1.5, width: 3, falloff: 2 } });
    expect((shipped.get(river)?.['spline'] as { voxels: Record<string, unknown> }).voxels).toEqual({ kind: 'river', material: WATER });
    expect(shipped.get(worldEntity)?.['voxelWorld']).toMatchObject({ sea: { level: -1.5, material: WATER }, waterTable: { level: -3, material: WATER } });
    const all = [...shipped.values()];
    expect(all.filter((c) => c['voxelStructure'] !== undefined || c['fogBody'] !== undefined), 'no structure or fog body record ships').toEqual([]);
    expect(sceneFiles.filter((f) => readFileSync(f, 'utf8').includes('"bed"')).map((f) => relative(out, f)), "no river bed ships").toEqual([]);
    // The catalog's world row lists the liquid channel and the sea mask with the far cache; the catalog takes them.
    const content = readRuntimeContentSync(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')), (path) => (existsSync(join(out, path)) ? new Uint8Array(readFileSync(join(out, path))) : null)) as unknown as { voxelWorlds?: ShippedVoxelWorld[] };
    const worlds = content.voxelWorlds ?? [];
    expect(shippedVoxelWorldsProblem(worlds)).toBeNull();
    const row = worlds.find((w) => w.world === WORLD)!;
    expect(row.far!.files.filter((f) => shippedFarFile(f.name)?.liquid === true).length).toBe(1);
    expect(row.far!.files.filter((f) => shippedFarFile(f.name)?.gas === true).map((f) => f.name).sort(), 'the gas channel files ship').toEqual(farCacheFiles(far).filter((f) => f.startsWith('G')).sort());
    expect(row.far!.files.some((f) => f.name.startsWith('G2/'))).toBe(true);
    const sea = shippedSeaMask(row)!;
    expect(decodeSeaMask(readFileSync(join(out, 'content', 'sha256', sea.digest))).bits[0]).toBe(0x0f);
    rmSync(out, { recursive: true, force: true });
  }, 180_000);
});
