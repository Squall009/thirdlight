/**
 * The biome resource over HTTP against a real backend: `setBiome` writes the
 * biome's own file and keeps every field (canonical form), refuses a rule
 * naming a condition not answered below the media tail by name, refuses a
 * material id no ground material has, takes undo and redo; a material
 * deleted under a biome is listed in Problems and withdrawn by the undo; the
 * biome is renamed and deleted from the project window's commands.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { BIOME_REFUSED_CONDITIONS, canonicalBiome, type BiomeDef } from '@thirdlight/project-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope } from '../../support/commands';

const REPO = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const ORIGIN = 'http://127.0.0.1:8541';
const TOKEN = 'biome-resource-token';
const PROJECT = 'biome-resource';
const GRASS = 3;
const ROCK = 4;
const WATER = 5;

const material = (materialId: string, id: number, use: string): Record<string, unknown> => ({ materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use } });

/** Every field set, the rules' conditions in an order the canonical form changes (and the conditions' sets unsorted). */
const HILLS: BiomeDef = {
  biomeFormat: 1,
  biomeId: 'hills',
  name: 'Hills',
  colour: '#5a8f3c',
  depthM: 1.5,
  rules: [
    { material: ROCK, conditions: { noise: { min: 0.6, scale: 12, seed: 7 }, slope: { min: 40, fade: 5 }, material: [ROCK, GRASS], area: [{ grow: 'outside', min: [0, 0, 0], max: [8, 8, 8] }] } },
    { material: GRASS, conditions: { sky: true, height: { max: 30 }, materialEdge: { min: 2 }, role: ['terrain'] } },
    { material: GRASS },
  ],
  fallback: GRASS,
};

describe('the biome resource (commands, its file, Problems over HTTP)', () => {
  let root = '';
  let backend: Backend;
  let teardown: () => Promise<void>;
  const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
  const auth = { authorization: `Bearer ${TOKEN}` };
  const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
    const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };
  const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
  const send = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
  const ok = async (op: string, args: Record<string, unknown>): Promise<void> => {
    const r = await send(op, args);
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  };
  const refusal = (r: { json: Record<string, unknown> }): { code: string; path?: string; message: string } => {
    const e = r.json['error'] as { code: string; path?: string; message: string; details?: Array<{ code: string; path?: string; message: string }> };
    return e.details?.[0] ?? e;
  };
  const biomes = async (): Promise<BiomeDef[]> => ((await post({ op: 'queryGameConfig', projectId: PROJECT, args: {} })).json['biomes'] as BiomeDef[]) ?? [];
  /** The biome check's Problems lines, once `settled` holds of them (the check runs a moment after a change). */
  const problems = async (settled: (lines: string[]) => boolean): Promise<string[]> => {
    let lines: string[] = [];
    for (let i = 0; i < 100; i++) {
      const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/problems`, { headers: auth });
      lines = ((await r.json()) as { problems: { code: string; message: string }[] }).problems.filter((p) => p.code === 'biome_material_missing').map((p) => p.message);
      if (settled(lines)) return lines;
      await new Promise((res) => setTimeout(res, 50));
    }
    return lines;
  };

  beforeAll(async () => {
    root = mkdtempSync(join(testTempBase(), 'tl-biome-resource-'));
    const tb = await createTestBackend({ dataRoot: join(root, 'data'), exportRoot: join(root, 'exports'), engineRoot: REPO, authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8542', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
    backend = tb.backend;
    teardown = tb.teardown;
    expect(backend._test.service.createProject(PROJECT, 'Biomes').ok).toBe(true);
    await ok('setMaterial', { material: material('grass', GRASS, 'terrain') });
    await ok('setMaterial', { material: material('rock', ROCK, 'terrain') });
    await ok('setMaterial', { material: material('water', WATER, 'liquid') });
  }, 120_000);
  afterAll(async () => {
    await teardown();
    rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it('keeps every field in canonical form, in its own file; undo and redo move it', async () => {
    await problems(() => true);
    await ok('setBiome', { biome: HILLS });
    const stored = (await biomes()).find((b) => b.biomeId === 'hills')!;
    expect(stored).toEqual(canonicalBiome(HILLS));
    // Field by field: nothing dropped, the rules in their order, each condition kept (the sets ascending).
    expect(Object.keys(stored)).toEqual(['biomeFormat', 'biomeId', 'name', 'colour', 'depthM', 'rules', 'fallback']);
    expect(stored.rules.map((r) => r.material)).toEqual([ROCK, GRASS, GRASS]);
    expect(Object.keys(stored.rules[0]!.conditions!)).toEqual(['material', 'slope', 'noise', 'area']);
    expect(stored.rules[0]!.conditions!.material).toEqual([GRASS, ROCK]);
    expect(stored.rules[0]!.conditions!.noise).toEqual({ min: 0.6, scale: 12, seed: 7 });
    expect(Object.keys(stored.rules[1]!.conditions!)).toEqual(['role', 'height', 'sky', 'materialEdge']);
    expect(stored.rules[2]!.conditions).toBeUndefined();
    const file = join(backend._test.service.projectDir(PROJECT)!, 'assets', 'biomes', 'hills.biome.json');
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ kind: 'biome', id: 'hills', data: { biomeId: 'hills', depthM: 1.5 } });
    await ok('undo', {});
    expect(await biomes()).toEqual([]);
    await ok('redo', {});
    expect(await biomes()).toEqual([canonicalBiome(HILLS)]);
  }, 60_000);

  it('refuses a rule naming a condition not answered below the media tail, by name, and a material no ground has', async () => {
    expect(BIOME_REFUSED_CONDITIONS).toEqual(['wetness', 'waterDepth', 'construction']);
    for (const name of BIOME_REFUSED_CONDITIONS) {
      const r = await send('setBiome', { biome: { ...HILLS, biomeId: 'wet', rules: [{ material: GRASS, conditions: { [name]: { max: 1 } } }] } });
      expect(r.status).not.toBe(200);
      const e = refusal(r);
      expect(e.code).toBe('biome_condition_refused');
      expect(e.path).toContain(`/rules/0/conditions/${name}`);
      expect(e.message).toContain(name);
    }
    // No material holds 9; a liquid is no ground.
    for (const [biome, path] of [[{ ...HILLS, biomeId: 'odd', rules: [{ material: 9 }] }, '/rules/0/material'], [{ ...HILLS, biomeId: 'odd', fallback: WATER }, '/fallback']] as const) {
      const r = await send('setBiome', { biome });
      expect(r.status).not.toBe(200);
      expect(refusal(r).code).toBe('reference_missing');
      expect(refusal(r).path).toContain(path);
    }
    expect((await biomes()).map((b) => b.biomeId)).toEqual(['hills']);
  }, 60_000);

  it('lists a biome left naming a deleted material in Problems, withdrawn by the undo; still edited; renamed and deleted', async () => {
    await ok('deleteMaterial', { materialId: 'rock' });
    const lines = await problems((l) => l.length === 1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`biome "Hills" (hills) names voxel material ${ROCK} at /rules/0/material`);
    // An id it named before is not refused: the biome is still edited (renamed here).
    await ok('setBiome', { biome: { ...HILLS, name: 'Uplands' } });
    expect((await biomes())[0]!.name).toBe('Uplands');
    await ok('undo', {});
    await ok('undo', {});
    expect(await problems((l) => l.length === 0)).toEqual([]);
    await ok('deleteBiome', { biomeId: 'hills' });
    expect(await biomes()).toEqual([]);
    expect(existsSync(join(backend._test.service.projectDir(PROJECT)!, 'assets', 'biomes', 'hills.biome.json'))).toBe(false);
  }, 60_000);
});
