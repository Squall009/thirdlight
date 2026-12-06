/**
 * The far glow's bench data (bench-far-glow.ts): the roof tile record from a project on disk set glowing through one
 * command, everything else in it kept, and the undo taking back exactly that step.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { testTempBase } from '@thirdlight/backend/testing';
import { describe, expect, it } from 'vitest';
import { BENCH_FAR_GLOW, farGlowRecord, placeBenchFarGlow } from './bench-far-glow';

const ROOF = { materialId: 'voxel-roof-tile', name: 'Roof tile', shader: 'standard', params: { color: '#c07a62' }, textures: {}, voxel: { id: 13, use: 'construction', surfaces: { wall: { albedo: 'a', normal: 'n', orm: 'o' } } } };

describe('the far glow (bench data)', () => {
  it('sets the roof tile glowing through one command, the rest of its record kept, and undoes that step', async () => {
    expect(farGlowRecord(ROOF)).toEqual({ ...ROOF, params: { color: '#c07a62', emissive: BENCH_FAR_GLOW.emissive, emissiveIntensity: BENCH_FAR_GLOW.emissiveIntensity } });
    const dir = mkdtempSync(join(testTempBase(), 'bench-far-glow-'));
    try {
      mkdirSync(join(dir, 'assets', 'materials'), { recursive: true });
      writeFileSync(join(dir, 'assets', 'materials', 'voxel-roof-tile.material.json'), JSON.stringify({ tlresource: 1, kind: 'material', id: 'voxel-roof-tile', data: ROOF }));
      const sent: Array<[string, Record<string, unknown>]> = [];
      const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (sent.push([op, args]), { ok: true });
      const placed = await placeBenchFarGlow({ raw, projectDir: dir });
      expect(placed.facts).toEqual({ ...BENCH_FAR_GLOW, voxelId: 13 });
      expect(sent).toEqual([['setMaterial', { material: farGlowRecord(ROOF) }]]);
      await placed.undo();
      expect(sent.map(([op]) => op)).toEqual(['setMaterial', 'undo']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
