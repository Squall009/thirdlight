/**
 * The catalog's `voxelMaterialMaps` block: its rows' checks, its canonical
 * order, and a build of 512 materials' maps read back whole through the
 * catalog's parts.
 */
import { describe, expect, it } from 'vitest';

import { captureManifestV5, readRuntimeContentSync, voxelMaterialMapIndex, voxelMaterialMapKey, voxelMaterialMapsProblem, type CaptureManifestV5Input, type VoxelMaterialMapRow } from './index';
import { v2Input } from './manifest-test-inputs';

const row = (over: Partial<VoxelMaterialMapRow> = {}): VoxelMaterialMapRow => ({ map: 'albedo', texture: 'stone', id: 'vmap-1', width: 2048, height: 1024, levels: 12, byteLength: 4096, encoding: 'etc1s', materials: [3], ...over });

describe('voxelMaterialMaps rows', () => {
  it('a row names its map, texture, shipped id, size, levels, bytes, encoding and materials', () => {
    expect(voxelMaterialMapsProblem([row(), row({ map: 'normal', encoding: 'uastc' })])).toBeNull();
    expect(voxelMaterialMapsProblem([])).toBeNull();
    expect(voxelMaterialMapsProblem({})).toMatch(/a list/);
    expect(voxelMaterialMapsProblem([row({ map: 'height' as never })])).toMatch(/\.map is one of/);
    expect(voxelMaterialMapsProblem([row({ width: 0 })])).toMatch(/width, height, levels and byteLength/);
    expect(voxelMaterialMapsProblem([row({ levels: 1.5 })])).toMatch(/width, height, levels and byteLength/);
    expect(voxelMaterialMapsProblem([row({ encoding: 'bc7' as never })])).toMatch(/encoding/);
    expect(voxelMaterialMapsProblem([row({ materials: [-1] })])).toMatch(/voxel ids/);
    expect(voxelMaterialMapsProblem([row({ texture: '../x' })])).toMatch(/texture asset id/);
    // One file a (map, texture): the same texture as two maps is two rows, twice as one map is refused.
    expect(voxelMaterialMapsProblem([row(), row({ map: 'orm' })])).toBeNull();
    expect(voxelMaterialMapsProblem([row(), row({ id: 'vmap-2' })])).toMatch(/a second time/);
  });

  it('sets of different sizes sit side by side (no one-size rule): each row keeps its own', () => {
    const rows = [row({ texture: 'big', width: 4096, height: 4096, levels: 13 }), row({ texture: 'small', width: 512, height: 512, levels: 10 })];
    expect(voxelMaterialMapsProblem(rows)).toBeNull();
    const index = voxelMaterialMapIndex(rows);
    expect(index.get(voxelMaterialMapKey('albedo', 'small'))?.width).toBe(512);
    expect(index.get(voxelMaterialMapKey('albedo', 'big'))?.levels).toBe(13);
  });
});

describe('voxelMaterialMaps in a build', () => {
  it('512 materials\' three maps ship as 1,536 rows, read back in order from the catalog', () => {
    const maps = ['albedo', 'normal', 'orm'] as const;
    const rows: VoxelMaterialMapRow[] = [];
    for (let m = 512; m >= 1; m--) for (const map of maps) rows.push(row({ map, texture: `tex-${map}-${String(m).padStart(4, '0')}`, id: `vmap-${map}-${m}`, materials: [m], encoding: map === 'albedo' ? 'etc1s' : 'uastc' }));
    const input = { ...(v2Input() as unknown as CaptureManifestV5Input), scenes: undefined, start: [], dependencies: [], voxelMaterialMaps: rows } as unknown as CaptureManifestV5Input;
    delete (input as { scene?: unknown }).scene;
    const res = captureManifestV5(input);
    if (!res.ok) throw new Error(JSON.stringify(res.error));
    expect(res.root.files.some((f) => f.key === 'voxelMaterialMaps')).toBe(true);
    const files = new Map(res.files.map((f) => [f.path, f.bytes]));
    const read = readRuntimeContentSync(JSON.parse(new TextDecoder().decode(res.bytes)), (p) => files.get(p) ?? null) as unknown as { voxelMaterialMaps: VoxelMaterialMapRow[] };
    expect(read.voxelMaterialMaps).toHaveLength(1536);
    expect(voxelMaterialMapsProblem(read.voxelMaterialMaps)).toBeNull();
    // Map, then texture order; the albedo of material 1 first.
    expect(read.voxelMaterialMaps[0]).toEqual(row({ texture: 'tex-albedo-0001', id: 'vmap-albedo-1', materials: [1] }));
    expect(read.voxelMaterialMaps.map((r) => r.map)).toEqual([...Array(512).fill('albedo'), ...Array(512).fill('normal'), ...Array(512).fill('orm')]);
  });
});
