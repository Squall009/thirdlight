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
 * - "Make a water material": a material made from each preset.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore } from '@thirdlight/voxel';
import { writeVoxelWorld } from '@thirdlight/workspace';
import { FLUID_PRESETS, fluidPreset, presetIsFull, type MaterialDef } from '@thirdlight/project-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fluidFieldRows, fluidGraphChoices, materialWithFluid, materialWithFluidField, materialWithGraph, materialWithPreset, type FluidFieldRow, type FluidFieldValue } from '../../../packages/editor/src/session/fluid-edits';
import { convertToGraph } from '../../../packages/editor/src/session/material-graph';
import { starterMedium } from '../../../packages/editor/src/session/world-mode';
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
