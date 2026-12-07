/**
 * A model's first stamp materials take the colour the page draws it in, against a real backend over HTTP with the
 * files on disk: a model imported with its images extracted (its file's image a one-texel white stand-in) stamps the
 * mean of its extracted texture; a model whose material slot is mapped to a project material stamps that material's
 * colour × the mean of its map texture. Neither is white. A cut-out material's clear texels (here magenta) are never
 * drawn, so they are left out of the mean.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { createWorldStore, chunkGrid } from '@thirdlight/voxel';
import { writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boxMesh, testModelGlb } from '../../../tools/voxel-bench/prop-stamp-models';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';
import { makePng } from '../../support/png-make';

const ORIGIN = 'http://127.0.0.1:8531';
const TOKEN = 'stamp-colours-token';
const PROJECT = 'stampcol';
const grid = chunkGrid(32);

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const ok = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await post(commandEnvelope(op, PROJECT, await revision(), args, null));
  expect(r.status, `${op}: ${JSON.stringify(r.json).slice(0, 600)}`).toBe(200);
  return r.json;
};
type Content = { assets: Array<Record<string, unknown> & { assetId: string; kind: string; displayName?: string }>; materials?: Array<{ materialId: string; params: { color?: string }; voxel?: { id: number } }> };
const content = (): Content => {
  const r = backend._test.service.readCapturedV3(PROJECT);
  if (!r.ok) throw new Error(r.error.code);
  return r.read.content as Content;
};
const assetNamed = (kind: string, name: string): Content['assets'][number] => content().assets.find((a) => a.kind === kind && (a.displayName ?? a.assetId).toLowerCase().includes(name))!;

/** sRGB byte → linear, and linear → the sRGB byte a stamp material's `#rrggbb` holds. */
const lin = (v: number): number => ((v / 255) <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const toByte = (l: number): number => Math.round((l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055) * 255);
const rgbOf = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** The solid stamp material a model's first stamp made, as its `#rrggbb` channels. */
async function stampColour(assetId: string, at: number): Promise<number[]> {
  await ok('createEntity', { sceneId: 'scene-main', kind: 'model', name: `stamped ${assetId}`, static: true, transform: { position: [at, 0, 0] }, model: { asset: { assetId } } });
  const stamp = content().assets.find((a) => a.assetId === assetId)!['voxelStamp'] as { solid: number } | undefined;
  expect(stamp, `${assetId} has its stamp materials`).toBeDefined();
  const m = content().materials!.find((x) => x.voxel?.id === stamp!.solid)!;
  return rgbOf(m.params.color!);
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-stamp-colours-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8532', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Stamp colours').ok).toBe(true);
  const dir = backend._test.service.projectDir(PROJECT)!;
  const s = createWorldStore(grid);
  flatGround(s, -64, 64, -64, 64, 6, 0);
  writeVoxelWorld(join(dir, 'voxels', 'yard'), { worldId: '2f2e3d4c5b6a79889786a5b4c3d2e1f0', edge: 32, layout: 'stacked', footprint: 512 }, s);
  await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Yard', components: { voxelWorld: { world: 'yard' } } });
  // A crate whose one material ("wood") carries a red-brown image in the file, imported with its images extracted.
  mkdirSync(join(dir, 'assets', 'extracted'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'extracted', 'crate.glb'), testModelGlb([{ name: 'crate', mesh: boxMesh([-1, 0, -1], [1, 2, 1]), material: 0 }], [{ name: 'wood', colour: [1, 1, 1], mask: 1 }]));
  await ok('importAssets', { folder: 'assets/extracted', extractTextures: true });
  // A hedge whose cut-out material keeps its first 8 rows (whole 4 × 4 blocks, so a compressed copy does not mix the
  // two) and holds magenta in its clear texels, as an exported leaf card often holds black or a bled colour.
  mkdirSync(join(dir, 'assets', 'cards'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'cards', 'hedge.glb'), testModelGlb([{ name: 'hedge', mesh: boxMesh([-1, 0, -1], [1, 2, 1]), material: 0 }], [{ name: 'leaf', colour: [1, 1, 1], mask: 0.4, clear: [255, 0, 255] }]));
  await ok('importAssets', { folder: 'assets/cards', extractTextures: true });
  // A barrel with a plain white material in the file ("metal"), mapped to a project material: a grey colour × a blue map.
  mkdirSync(join(dir, 'assets', 'mapped'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'mapped', 'barrel.glb'), testModelGlb([{ name: 'barrel', mesh: boxMesh([-1, 0, -1], [1, 2, 1]), material: 0 }], [{ name: 'metal', colour: [1, 1, 1] }]));
  writeFileSync(join(dir, 'assets', 'mapped', 'paint.png'), makePng(16, 16, () => [40, 90, 200, 255]));
  await ok('importAssets', { folder: 'assets/mapped' });
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe("a model's first stamp materials take the colour the page draws it in", () => {
  it('a model with extracted images stamps its extracted texture\'s mean, not the white stand-in', async () => {
    const crate = assetNamed('model', 'crate');
    // The import put the file's image in a texture asset of its own.
    expect(Object.keys((crate['textures'] as Record<string, string> | undefined) ?? {})).toEqual(['0']);
    const got = await stampColour(crate.assetId, 0);
    // The test model's image is (60, 140, 60) everywhere; the factor white: the stamp is that colour (the texture's encode may move it a little).
    const want = [60, 140, 60];
    got.forEach((v, k) => expect(Math.abs(v - want[k]!), `channel ${k}: ${got.join(',')} against ${want.join(',')}`).toBeLessThanOrEqual(6));
  });

  it("a cut-out material stamps its drawn texels' mean, not its clear ones'", async () => {
    const hedge = assetNamed('model', 'hedge');
    const got = await stampColour(hedge.assetId, 16);
    // Counting the 240 clear magenta texels would give about (206, 91, 206).
    const want = [60, 140, 60];
    got.forEach((v, k) => expect(Math.abs(v - want[k]!), `channel ${k}: ${got.join(',')} against ${want.join(',')}`).toBeLessThanOrEqual(6));
  });

  it("a model mapped to a project material stamps that material's colour × its map's mean", async () => {
    const barrel = assetNamed('model', 'barrel');
    const paint = assetNamed('texture', 'paint');
    await ok('setMaterial', { material: { materialId: 'mat-paint', name: 'Paint', shader: 'standard', params: { color: '#808080' }, textures: { map: paint.assetId } } });
    await ok('setAssetOptions', { assetId: barrel.assetId, materials: { metal: 'mat-paint' } });
    const got = await stampColour(barrel.assetId, 8);
    const grey = lin(0x80);
    const want = [40, 90, 200].map((c) => toByte(grey * lin(c)));
    got.forEach((v, k) => expect(Math.abs(v - want[k]!), `channel ${k}: ${got.join(',')} against ${want.join(',')}`).toBeLessThanOrEqual(6));
    expect(got).not.toEqual([255, 255, 255]);
  });
});
