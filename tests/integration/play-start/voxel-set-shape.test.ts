/**
 * The backend's voxel set check names a set KTX2 the material pool cannot lay in a slot for its shape (not square, or
 * a side not a power of two): one Problems line a material and texture (`voxel_texture_shape`), the binding kept (no
 * refusal), none for a square power-of-two file; withdrawn once the set names a square one. A real backend over
 * HTTP, textures imported from files on disk.
 */
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pngBytes } from '@thirdlight/shared';

import { mustCommand } from '../../support/commands';
import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { encodeKtx2 } from '../../../packages/backend/src/texture-encode';

const PID = 'demo-0001';

/** A `w` × `h` RGBA PNG of a plain colour. */
function plainPng(w: number, h: number): Uint8Array {
  const row = w * 4 + 1;
  const raw = new Uint8Array(h * row);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([120, 90, 60, 255], y * row + 1 + x * 4);
  return pngBytes({ width: w, height: h, bitDepth: 8, colorType: 6, idat: new Uint8Array(deflateSync(raw)) });
}

describe('voxel set check: shape', () => {
  let tb: TestBackend;
  beforeAll(async () => {
    tb = await startBackend({});
  });
  afterAll(async () => {
    await tb.teardown();
  });
  const route = { projectId: PID, command: async (body: Record<string, unknown>) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
  const problems = async (): Promise<{ code: string; message: string }[]> => ((await api(`${tb.authUrl}/api/v1/projects/${PID}/problems`, { method: 'GET', token: tb.adminToken, origin: null })).json as { problems: { code: string; message: string }[] }).problems;

  it('names a wide and a non-power-of-two KTX2 once each, keeps their binding, and withdraws the line when the set changes', async () => {
    const dir = join(tb.root, 'data', 'projects', PID, 'assets', 'voxel-shape');
    mkdirSync(dir, { recursive: true });
    for (const [name, w, h] of [['square', 64, 64], ['wide', 128, 64], ['npot', 96, 96]] as const) {
      const k = await encodeKtx2(plainPng(w, h), 'color');
      if (!k.ok) throw new Error(k.message);
      const file = join(dir, `${name}.ktx2`);
      writeFileSync(file, k.ktx2);
      utimesSync(file, (Date.now() - 60_000) / 1000, (Date.now() - 60_000) / 1000);
    }
    await mustCommand(route, 'importAssets', { folder: 'assets/voxel-shape' });
    const assets = (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'queryAssets', projectId: PID, args: { limit: 100 } }, token: tb.adminToken, origin: null })).json as { assets: Array<{ assetId: string; sourcePath?: string }> };
    const tex = (name: string): string => assets.assets.find((a) => a.sourcePath === `assets/voxel-shape/${name}.ktx2`)!.assetId;
    // Bound, not refused: the command takes every single-image KTX2 with its chain, whatever its shape.
    await mustCommand(route, 'setMaterial', { material: { materialId: 'shaped', name: 'Shaped', shader: 'standard', params: {}, textures: {}, voxel: { id: 21, use: 'construction', surfaces: { wall: { albedo: tex('wide') }, floor: { albedo: tex('npot'), normal: tex('square') } } } } });
    const shape = (await problems()).filter((p) => p.code === 'voxel_texture_shape');
    expect(shape.map((p) => p.message).sort()).toEqual(
      [
        `Voxel material "Shaped" (shaped) draws its mean colour, never the texels, of texture "${tex('npot')}": it is 96 × 96, its side not a power of two; re-import it square with a power-of-two side.`,
        `Voxel material "Shaped" (shaped) draws its mean colour, never the texels, of texture "${tex('wide')}": it is 128 × 64, not square; re-import it square with a power-of-two side.`,
      ].sort(),
    );
    expect((await problems()).filter((p) => p.code === 'voxel_texture_not_ktx2')).toEqual([]);
    // The set names a square file now: both lines withdrawn.
    await mustCommand(route, 'setMaterial', { material: { materialId: 'shaped', name: 'Shaped', shader: 'standard', params: {}, textures: {}, voxel: { id: 21, use: 'construction', surfaces: { wall: { albedo: tex('square') } } } } });
    expect((await problems()).filter((p) => p.code === 'voxel_texture_shape')).toEqual([]);
  }, 60_000);
});
