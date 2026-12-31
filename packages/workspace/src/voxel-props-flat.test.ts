/** What an export ships of a world with props laid into it, on real files: made once, and after an edit only where it was. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';

import { sha256HexNative } from './digest';
import { flattenedFiles } from './voxel-props-store';
import { RegionWorld, type WorldDirOptions } from './voxel-world-files';

const root = mkdtempSync(join(tmpdir(), 'tl-voxel-flat-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const grid = chunkGrid(32);
const OPTS: WorldDirOptions = { grid, worldId: new Uint8Array(16).fill(7), layout: 'stacked', footprint: 512 };
const cell = (material: number) => ({ material, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
/** One cell of a material in each of the places. */
function world(name: string, cells: readonly (readonly [x: number, y: number, z: number, material: number])[]): RegionWorld {
  const s = createWorldStore(grid);
  for (const [x, y, z, m] of cells) s.setVoxel(x, y, z, cell(m));
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  return RegionWorld.create(dir, OPTS, s);
}
const GROUND = [[0, 0, 0, 2], [600, 0, 0, 2], [1200, 0, 0, 2]] as const;
const digests = (m: Awaited<ReturnType<typeof flattenedFiles>>): Record<string, string> => Object.fromEntries([...m].map(([name, f]) => [name, f.digest]));

describe('a world\'s files with its props laid in', () => {
  it('are made once: again only where the ground or the props are others, and then as if made from nothing', async () => {
    const out = join(root, 'out');
    const base = world('base', GROUND);
    const first = await flattenedFiles(base, world('props', [[0, 1, 0, 5], [600, 1, 0, 5]]), out);
    expect([...first.keys()]).toHaveLength(2); // the third holds no prop: it ships as it is
    for (const f of first.values()) expect(sha256HexNative(readFileSync(f.path))).toBe(f.digest);
    // One written again is of now.
    for (const f of first.values()) utimesSync(f.path, 1, 1);
    const again = (): number => [...first.values()].filter((f) => statSync(f.path).mtimeMs > 1000).length;

    expect(digests(await flattenedFiles(base, world('props-same', [[0, 1, 0, 5], [600, 1, 0, 5]]), out))).toEqual(digests(first));
    expect(again()).toBe(0);

    const props = world('props-more', [[0, 1, 0, 5], [600, 1, 0, 5], [600, 2, 0, 5]]);
    const more = await flattenedFiles(base, props, out);
    expect(digests(more)).toEqual(digests(await flattenedFiles(base, props, join(root, 'anew'))));
    expect([...first.keys()].filter((name) => more.get(name)!.digest !== first.get(name)!.digest)).toHaveLength(1);
    expect(again()).toBe(1);

    const dug = world('base-dug', [[0, 0, 0, 3], ...GROUND.slice(1)]);
    expect(digests(await flattenedFiles(dug, props, out))).toEqual(digests(await flattenedFiles(dug, props, join(root, 'anew-dug'))));
  });

  it('are made again when one is gone or cut short, and go with their props', async () => {
    const out = join(root, 'out-lost');
    const base = world('base-lost', GROUND);
    const props = world('props-lost', [[0, 1, 0, 5], [600, 1, 0, 5]]);
    const first = await flattenedFiles(base, props, out);
    const [a, b] = [...first.values()];
    rmSync(a!.path);
    writeFileSync(b!.path, 'cut');
    expect(digests(await flattenedFiles(base, props, out))).toEqual(digests(first));
    for (const f of first.values()) expect(sha256HexNative(readFileSync(f.path))).toBe(f.digest);

    const fewer = await flattenedFiles(base, world('props-fewer', [[0, 1, 0, 5]]), out);
    expect(fewer.size).toBe(1);
    expect(readdirSync(out).filter((n) => n.endsWith('.vxr'))).toEqual([...fewer.keys()]);
  });
});
