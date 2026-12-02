/**
 * The editor's fluid controls through the commands they send, against a real
 * backend over HTTP with a project and its voxel world on disk (flat ground
 * with a pit). Each control's edit is built by the editor's own session
 * function and sent as the editor sends it; what the backend wrote is read
 * back from the files:
 *
 * - the Fluid card: every field of the block set and cleared, each preset
 *   applied (a full block, its colours; a still preset takes a glow away),
 *   the look's graph picked and put back to the built-in look;
 * - "Make a water material": a material made from each preset;
 * - a water body's Source switch; a world's sea and water table switched on
 *   (level and liquid), changed and off, and their levels dragged by their
 *   rings in the Scene view (the handle's grip moved as the pointer moves it,
 *   its commit sent): proven without a real pointer;
 * - the Sculpt rail's water-table preview: a dig armed with it on sends the
 *   edit command's preview field and the ground it opens under the table
 *   fills; off (the default), the same dig stays dry;
 * - the Flow rail: a drag lays a flow guide (one `createEntity` of a spline
 *   with only a `flow` section, writing no voxel), and its arrows, read by
 *   the flow function's point form over a bench-generated pond, follow the
 *   guide the backend stored and are none on the still pond without it.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, flowArrowsIn, flowCellsOf, liquidFlowAt, valueOf, VOXEL_ROLE, type VoxelRecord } from '@thirdlight/voxel';
import { writeVoxelWorld } from '@thirdlight/workspace';
import { DESCRIPTORS, flowFieldOf, FLUID_PRESETS, fluidPreset, presetIsFull, type MaterialDef } from '@thirdlight/project-model';
import { commitValue, dragGrip, gripsOf, handleShapesOf } from '@thirdlight/editor/handles';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fluidFieldRows, fluidGraphChoices, materialWithFluid, materialWithFluidField, materialWithGraph, materialWithPreset, type FluidFieldRow, type FluidFieldValue } from '../../../packages/editor/src/session/fluid-edits';
import { convertToGraph } from '../../../packages/editor/src/session/material-graph';
import { flowGuideCreate, waterBodyCreate } from '../../../packages/editor/src/session/voxel-fill';
import { voxelStrokeCommand } from '../../../packages/editor/src/session/voxel-brush';
import { starterMedium, WORLD_BRUSH_START, worldBrushArming } from '../../../packages/editor/src/session/world-mode';
import { waterSourcePatch, worldWaterOf, worldWaterPatch, worldWaterStart } from '../../../packages/editor/src/session/world-water';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8571';
const TOKEN = 'fluid-editor-token';
const PROJECT = 'fluideditor';
const WORLD = 'shore';
const WORLD_ID = '4b5c6d7e8f90a1b2c3d4e5f6a7b8c9d0';
const WATER = 5;
const ROCK = 1;
const grid = chunkGrid(32);

const WATER_MATERIAL = starterMedium('liquid', 'mat-water', WATER) as unknown as MaterialDef;
const ROCK_MATERIAL = { materialId: 'mat-rock', name: 'Rock', shader: 'standard', params: { color: '#808080' }, textures: {}, voxel: { id: ROCK, use: 'terrain' } } as unknown as MaterialDef;

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const query = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => (await post({ op, projectId: PROJECT, args })).json;
const revision = async (): Promise<number> => (await query('queryProject'))['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const stroke = async (command: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD, command } });
const ok = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await cmd(op, args);
  expect(r.status, `${op}: ${JSON.stringify(r.json).slice(0, 400)}`).toBe(200);
  return r.json;
};

/** Every material record in the project's files, by id. */
function materialsOnDisk(): Map<string, MaterialDef> {
  const out = new Map<string, MaterialDef>();
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (typeof v !== 'object' || v === null) return;
    const o = v as Record<string, unknown>;
    if (typeof o['materialId'] === 'string' && typeof o['shader'] === 'string') out.set(o['materialId'], o as unknown as MaterialDef);
    Object.values(o).forEach(visit);
  };
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!['voxels', 'cache'].includes(e.name) && !e.name.startsWith('.')) walk(p);
      } else if (e.name.endsWith('.json') && !e.name.startsWith('.') && !relative(projectDir, p).startsWith('.')) visit(JSON.parse(readFileSync(p, 'utf8')));
    }
  };
  walk(projectDir);
  return out;
}
const onDisk = (id: string): MaterialDef => materialsOnDisk().get(id)!;

/** A scene object as the files hold it (in a file's `entities` list). */
function entityOnDisk(id: string): { id: string; components: Record<string, unknown> } {
  let found: { id: string; components: Record<string, unknown> } | undefined;
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (typeof v !== 'object' || v === null) return;
    const o = v as Record<string, unknown>;
    if (Array.isArray(o['entities'])) for (const e of o['entities'] as Array<Record<string, unknown>>) if (e?.['id'] === id) found = e as typeof found;
    Object.values(o).forEach(visit);
  };
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!['voxels', 'cache'].includes(e.name) && !e.name.startsWith('.')) walk(p);
      } else if (e.name.endsWith('.json') && !e.name.startsWith('.')) visit(JSON.parse(readFileSync(p, 'utf8')));
    }
  };
  walk(projectDir);
  expect(found, id).toBeDefined();
  return found!;
}
/** The editor's projection of an object, as far as the handles read it. */
const projected = (id: string): Parameters<typeof handleShapesOf>[0] => ({ id, name: id, parentId: null, kind: 'entity', components: entityOnDisk(id).components }) as unknown as Parameters<typeof handleShapesOf>[0];

/** A value the card's control could send for a row: inside its range, and not the engine's default. */
function sample(row: FluidFieldRow): FluidFieldValue {
  switch (row.kind) {
    case 'color':
      return '#123456';
    case 'bool':
      return row.key === 'glow' || row.key === 'on' ? false : true;
    case 'vec2':
      return [0.25, -0.5];
    case 'texture':
      return 'tex-fluid';
    case 'audio':
      return 'snd-fluid';
    case 'number': {
      const lo = row.min ?? 0;
      const hi = Math.min(row.max ?? lo + 1, lo + 10);
      const v = lo + (hi - lo) * 0.37;
      return row.int === true ? Math.max(1, Math.round(v)) : Math.round(v * 1000) / 1000;
    }
  }
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-fluid-editor-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8572', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Fluid editor').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  const s = createWorldStore(grid);
  flatGround(s, -40, 40, -40, 40, 8, 0);
  writeVoxelWorld(join(projectDir, 'voxels', WORLD), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  for (const m of [ROCK_MATERIAL, WATER_MATERIAL]) await ok('setMaterial', { material: m });
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe("the material Inspector's Fluid card", () => {
  it('every field of the block: set by its control, read back, cleared back to nothing', async () => {
    const rows = fluidFieldRows();
    // Every field of the format's table has a row (assets included).
    expect(rows.length).toBe(35);
    for (const row of rows) {
      const v = sample(row);
      const before = onDisk('mat-water');
      await ok('setMaterial', { material: materialWithFluidField(before, row.group, row.key, v) });
      const got = (onDisk('mat-water').voxel?.fluid?.[row.group] as Record<string, unknown> | undefined)?.[row.key];
      expect(got, `${row.group}.${row.key}`).toEqual(v);
      await ok('setMaterial', { material: materialWithFluidField(onDisk('mat-water'), row.group, row.key, undefined) });
      expect(onDisk('mat-water').voxel?.fluid, `${row.group}.${row.key} cleared`).toBeUndefined();
    }
    // The record is back to what "Make a water material" made.
    expect(onDisk('mat-water')).toEqual(WATER_MATERIAL);
  }, 120_000);

  it('a preset applied: its whole block and colours; a still preset after a glowing one takes the glow away', async () => {
    for (const p of FLUID_PRESETS) {
      expect(presetIsFull(p), p.name).toBe(true);
      await ok('setMaterial', { material: materialWithPreset(onDisk('mat-water'), p) });
      const m = onDisk('mat-water');
      expect(m.voxel?.fluid, p.name).toEqual(p.fluid);
      expect(m.voxel?.fluid?.preset).toBe(p.name);
      expect(m.params, p.name).toEqual(p.params);
    }
    // Acid (the last) glows; lake does not.
    expect(onDisk('mat-water').params['emissiveIntensity']).toBeGreaterThan(0);
    await ok('setMaterial', { material: materialWithPreset(onDisk('mat-water'), fluidPreset('lake')!) });
    expect(onDisk('mat-water').params).toEqual({ color: fluidPreset('lake')!.params.color });
    // A field changed after the preset stays the material's own, the preset's name kept.
    await ok('setMaterial', { material: materialWithFluidField(onDisk('mat-water'), 'waves', 'amplitude', 0.4) });
    expect(onDisk('mat-water').voxel?.fluid).toMatchObject({ preset: 'lake', waves: { amplitude: 0.4, count: 4 } });
    await ok('setMaterial', { material: materialWithFluid(onDisk('mat-water'), undefined) });
  }, 60_000);

  it("the look's graph: a graph material's graph copied in, then the built-in look again", async () => {
    const made = convertToGraph({ materialId: 'mat-glass', name: 'Glass', shader: 'standard', params: { color: '#88aacc', roughness: 0.2 }, textures: {} } as unknown as MaterialDef);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    await ok('setMaterial', { material: made.material });
    const choices = fluidGraphChoices([...materialsOnDisk().values()], 'mat-water');
    expect(choices.map((m) => m.materialId)).toEqual(['mat-glass']);
    await ok('setMaterial', { material: materialWithGraph(onDisk('mat-water'), choices[0]!) });
    const water = onDisk('mat-water');
    expect(water.graph).toEqual(onDisk('mat-glass').graph);
    expect(water.voxel).toEqual(WATER_MATERIAL.voxel);
    // A liquid with its own graph is no choice for itself.
    expect(fluidGraphChoices([...materialsOnDisk().values()], 'mat-water').map((m) => m.materialId)).toEqual(['mat-glass']);
    await ok('setMaterial', { material: materialWithGraph(water, null) });
    expect(onDisk('mat-water')).toEqual(WATER_MATERIAL);
  }, 60_000);

  it('"Make a water material" makes a valid liquid from each preset', async () => {
    let id = 40;
    for (const p of FLUID_PRESETS) {
      const material = starterMedium('liquid', `mat-${p.name}`, id++, p);
      await ok('setMaterial', { material });
      const m = onDisk(`mat-${p.name}`);
      expect(m.voxel).toMatchObject({ use: 'liquid', fluid: p.fluid });
      expect(m.name).toBe(p.label);
    }
  }, 60_000);
});

describe("a world's sea and water table, and a body's source", () => {
  let world = '';
  let lake = '';
  beforeAll(async () => {
    world = (await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Shore', transform: { position: [0, 2.2, 0] }, components: { voxelWorld: { world: WORLD } } }))['createdId'] as string;
    lake = (await ok('createEntity', waterBodyCreate({ sceneId: 'scene-main', world: WORLD, seed: [0, -2, 0], levelM: -0.5, material: WATER })))['createdId'] as string;
  }, 60_000);

  it("a water body's Source switch: on stores source, off leaves the field out", async () => {
    const body = entityOnDisk(lake).components['waterBody'] as Record<string, unknown>;
    expect(body['source']).toBeUndefined();
    await ok('setComponent', { entityId: lake, component: 'waterBody', value: waterSourcePatch(true) });
    expect(entityOnDisk(lake).components['waterBody']).toEqual({ ...body, source: true });
    await ok('setComponent', { entityId: lake, component: 'waterBody', value: waterSourcePatch(false) });
    expect(entityOnDisk(lake).components['waterBody']).toEqual(body);
  });

  it('the sea and the water table: on at the object\'s height in the first liquid, a level and a liquid changed, off', async () => {
    const liquids = [{ id: WATER }, { id: 41 }];
    const value = (): Record<string, unknown> => entityOnDisk(world).components['voxelWorld'] as Record<string, unknown>;
    for (const key of ['sea', 'waterTable'] as const) {
      const start = worldWaterStart(2.2, liquids)!;
      expect(start).toEqual({ level: 2, material: WATER });
      await ok('setComponent', { entityId: world, component: 'voxelWorld', value: worldWaterPatch(key, start) });
      expect(worldWaterOf(value(), key)).toEqual(start);
      // The ocean material made above (voxel id 40) is a liquid; the next control moves the level.
      await ok('setComponent', { entityId: world, component: 'voxelWorld', value: worldWaterPatch(key, { level: -1.5, material: 40 }) });
      expect(value()[key]).toEqual({ level: -1.5, material: 40 });
    }
    // Both at once, the other settings kept; off takes only its own.
    expect(value()).toEqual({ world: WORLD, sea: { level: -1.5, material: 40 }, waterTable: { level: -1.5, material: 40 } });
    await ok('setComponent', { entityId: world, component: 'voxelWorld', value: worldWaterPatch('sea', null) });
    expect(value()).toEqual({ world: WORLD, waterTable: { level: -1.5, material: 40 } });
    // A terrain material is refused as a sea's liquid (the backend's rule; the picker lists liquids only).
    const r = await cmd('setComponent', { entityId: world, component: 'voxelWorld', value: worldWaterPatch('sea', { level: 0, material: ROCK }) });
    expect(r.status).not.toBe(200);
  });

  it('their levels dragged by a ring over the world object: one setComponent, the level snapped to the quarter metre', async () => {
    await ok('setComponent', { entityId: world, component: 'voxelWorld', value: { ...worldWaterPatch('sea', { level: 1, material: WATER }), ...worldWaterPatch('waterTable', { level: -1.5, material: 40 }) } });
    const shapes = handleShapesOf(projected(world), DESCRIPTORS);
    expect(shapes.map((x) => x.label)).toEqual(['Sea level', 'Water table level']);
    for (const [label, key, to] of [['Sea level', 'sea', 3.26], ['Water table level', 'waterTable', -4.1]] as const) {
      const shape = shapes.find((x) => x.label === label)!;
      const grip = gripsOf(shape).find((g) => g.id === 'height')!;
      // The ring stands over the object (at 2.2 m): its grip at the level, measured from the object's height.
      expect(grip.at.y + 2.2).toBeCloseTo((entityOnDisk(world).components['voxelWorld'] as Record<string, { level: number }>)[key]!.level, 6);
      const edit = commitValue(dragGrip(shape, 'height', { x: grip.at.x, y: to - 2.2, z: grip.at.z }, true));
      expect(edit?.ok, JSON.stringify(edit)).toBe(true);
      await ok('setComponent', { entityId: world, component: 'voxelWorld', value: (edit as { value: Record<string, unknown> }).value });
    }
    expect(entityOnDisk(world).components['voxelWorld']).toEqual({ world: WORLD, sea: { level: 3.25, material: WATER }, waterTable: { level: -4, material: 40 } });
    // A world with neither has no ring.
    await ok('setComponent', { entityId: world, component: 'voxelWorld', value: { ...worldWaterPatch('sea', null), ...worldWaterPatch('waterTable', null) } });
    expect(entityOnDisk(world).components['voxelWorld']).toEqual({ world: WORLD });
    expect(handleShapesOf(projected(world), DESCRIPTORS)).toEqual([]);
  });

  it("the Sculpt rail's water-table preview: a dig armed with it on fills what it opens under the table; off, it stays dry", async () => {
    // The lake out of the way (a body follows every dig in its reach and reports its water too).
    await ok('deleteEntity', { entityId: lake });
    // The table at -3 m: rows -7 and under lie below it.
    await ok('setComponent', { entityId: world, component: 'voxelWorld', value: worldWaterPatch('waterTable', { level: -3, material: WATER }) });
    const palettes = { solid: [{ id: ROCK, materialId: 'mat-rock', name: 'Rock', use: 'terrain' as const, base: 'Rock', variant: false, family: false }], paint: [], gas: [], liquid: [] };
    const dig = (tablePreview: boolean): Record<string, unknown> => {
      const a = worldBrushArming('sculpt', { ...WORLD_BRUSH_START, sculpt: 'dig', tablePreview }, palettes);
      return voxelStrokeCommand({ grid: 0, kind: a.kind, shape: 'box', across: 3, soft: false, cells: [[20, -7, 20], [20, -4, 20]], ...(a.waterTable === true ? { waterTable: true } : {}) })!;
    };
    expect(WORLD_BRUSH_START.tablePreview).toBe(false);
    expect(dig(false)['waterTable']).toBeUndefined();
    expect(dig(true)['waterTable']).toBe(true);
    // An Add made with the preview on opens no ground: it carries no preview.
    const add = worldBrushArming('sculpt', { ...WORLD_BRUSH_START, sculpt: 'add', tablePreview: true }, palettes);
    expect(voxelStrokeCommand({ grid: 0, kind: add.kind, shape: 'box', across: 3, soft: false, cells: [[20, 1, 20]], voxel: add.voxel!, waterTable: add.waterTable === true })!['waterTable']).toBeUndefined();
    const dry = await stroke(dig(false));
    expect(dry.status, JSON.stringify(dry.json)).toBe(200);
    expect(dry.json['water']).toBeUndefined();
    expect((await cmd('undo', {})).status).toBe(200);
    const wet = await stroke(dig(true));
    expect(wet.status, JSON.stringify(wet.json)).toBe(200);
    const water = wet.json['water'] as { box: Record<string, number> };
    expect(water.box.minY).toBeLessThanOrEqual(-7);
    expect(water.box.maxY).toBeLessThan(-6);
    expect((await cmd('undo', {})).status).toBe(200);
  });
});

describe('the Flow rail', () => {
  it('a drag lays a flow guide (a spline with only a flow section, no voxel written); its arrows follow it over a pond, none on the still pond', async () => {
    const before = await revision();
    const armed = worldBrushArming('flow', { ...WORLD_BRUSH_START, flowSpeed: 2, flowWidth: 6, flowFalloff: 3 }, { solid: [], paint: [], gas: [], liquid: [] }, 'scene-main');
    expect(armed.fill).toMatchObject({ kind: 'flow', material: null, sceneId: 'scene-main', guide: { speed: 2, widthM: 6, falloffM: 3 } });
    // A click is no stretch: nothing is sent.
    expect(flowGuideCreate({ sceneId: 'scene-main', from: [0, 0, 0], to: [0.5, 0, 0], guide: armed.fill!.guide! })).toBeNull();
    const made = await ok('createEntity', flowGuideCreate({ sceneId: 'scene-main', from: [-6, 0, 0.25], to: [6, 0, 0.25], guide: armed.fill!.guide! })!);
    const guide = entityOnDisk(made['createdId'] as string);
    expect(guide.components['spline']).toEqual({ points: [{ at: [0, 0, 0] }, { at: [12, 0, 0] }], width: 6, flow: { speed: 2, falloff: 3 } });
    // One scene change, no voxel written.
    expect(await revision()).toBe(before + 1);

    // A pond the bench's generator makes: flat ground with a pit 1.5 m deep filled to the brim (still: no guide reads 0).
    const s = createWorldStore(grid);
    flatGround(s, -40, 40, -40, 40, 8, 0);
    const water: VoxelRecord = { material: WATER, role: VOXEL_ROLE.liquid, shape: 15, wetness: 0 };
    for (let x = -16; x < 16; x++) for (let z = -8; z < 8; z++) for (let y = -3; y < 0; y++) s.setVoxel(x, y, z, water);
    const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
    const cells = flowCellsOf((x, y, z) => valueOf(s.voxelAt(x, y, z, r)));
    const box = { minX: -20, maxX: 20, minY: -8, maxY: 4, minZ: -12, maxZ: 12 };
    expect(flowArrowsIn(cells, null, box)).toEqual([]);
    // The guide as the backend stored it, read as Play and the Scene view read it.
    const field = flowFieldOf([guide], [WATER_MATERIAL]);
    const arrows = flowArrowsIn(cells, field, box);
    expect(arrows.length / 6).toBeGreaterThan(8);
    for (let i = 0; i < arrows.length; i += 6) {
      const [x, y, z, fx, fy, fz] = arrows.slice(i, i + 6) as [number, number, number, number, number, number];
      // On the surface, inside the pond, flowing +x as the drag ran, each the point form's answer there.
      expect(y).toBe(0);
      expect(Math.abs(x)).toBeLessThan(8);
      expect(fx).toBeGreaterThan(0);
      expect(Math.abs(fz)).toBeLessThan(fx);
      expect([fx, fy, fz]).toEqual([...liquidFlowAt(cells, field, x, y - 0.01, z)!.flow]);
    }
    // At the guide's middle, full speed along it.
    const mid = arrows.findIndex((_, i) => i % 6 === 0 && Math.abs(arrows[i + 2]! - 0.25) < 1e-9 && Math.abs(arrows[i]! - 0.25) < 1e-9);
    expect(mid).toBeGreaterThanOrEqual(0);
    expect(arrows[mid + 3]).toBeCloseTo(2, 6);
  });
});
