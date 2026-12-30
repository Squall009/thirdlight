import { describe, expect, it } from 'vitest';

import { FarLightTracer, LightCells, NO_TOP, type LightHeights } from './far-light-trace';
import { openRows } from './derived-shader';
import { encodeNearLightTile, NEAR_LIGHT_FILE_RE, NEAR_LIGHT_HOLDS, nearLightBricks, nearLightFileName, nearLightGridKey, nearLightKey, NearLightChunkReader, packNearLight, readNearLightTile, type NearSolid } from './near-light';
import { traceNearLight } from './near-light-bake';

/** Ground to cell 8; a wall two cells thick from x 16 on, high as the chunk. */
const street: NearSolid = (x, y) => y < 8 || (x >= 16 && x < 18);
const FLAT: LightHeights = { x0: 0, z0: 0, nx: 0, nz: 0, tops: new Int16Array(0), max: NO_TOP };
const COLOURS = Float32Array.from([0, 0, 0, 0, 0, 0, 0.6, 0.3, 0.1, 0, 0, 0]);
const EVEN = [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0].map((v) => v / 0.282095);

function lit(solid: NearSolid): ReturnType<typeof traceNearLight> {
  const cells = new LightCells([0, 0, 0], [1, 1, 1], 32);
  const d = new Uint8Array(32 ** 3);
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 32; y++) d[(x * 32 + z) * 32 + y] = solid(x, y, z) ? 1 : 0;
  cells.set(0, 0, 0, d);
  return traceNearLight(new FarLightTracer(cells, FLAT, { sun: null, sky: EVEN, lamps: [] }, COLOURS), [0, 0, 0], nearLightBricks(inside(solid)));
}
/** Nothing known past the chunk. */
const inside = (solid: NearSolid): NearSolid => (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < 32 && y < 32 && z < 32 && solid(x, y, z);
const brick = (x: number, y: number, z: number): number => (((x >> 2) * 8 + (z >> 2)) * 8 + (y >> 2));
const value = (x: number, y: number, z: number, f: number): number => (((x & 3) + 4 * ((y & 3) + 4 * (z & 3))) * 6 + f) * 3;

describe('the near field’s baked light', () => {
  it('keeps the bricks that touch what is solid, a value where a face has something behind it', () => {
    const bricks = nearLightBricks(inside(street));
    const at = (x: number, y: number, z: number) => bricks.find((b) => b.index === brick(x, y, z));
    // The ground's own bricks are solid through; the air over it is kept, the open air a brick up is not.
    expect(at(0, 4, 0)).toBeUndefined();
    expect(at(0, 8, 0)!.backed[0]).toBe(NEAR_LIGHT_HOLDS | (1 << 2));
    expect(at(0, 12, 0)).toBeUndefined();
    // Beside the wall: x 15 has it behind its −X face, on the ground its +Y one too.
    expect(at(15, 8, 0)!.backed[3]).toBe(NEAR_LIGHT_HOLDS | (1 << 1) | (1 << 2));
    // x 18 and 19 share the wall's brick, which is not solid through.
    expect(at(18, 20, 0)!.backed[2]).toBe(NEAR_LIGHT_HOLDS | (1 << 0));
    expect(at(18, 20, 0)!.backed[0]).toBe(0);
  });

  it('open ground holds the whole of an even sky, the wall’s foot less, and takes the wall’s colour', () => {
    const l = lit(street);
    const of = (x: number, y: number, z: number, f: number): number[] => [...l.find((b) => b.index === brick(x, y, z))!.light.subarray(value(x, y, z, f), value(x, y, z, f) + 3)];
    const open = of(1, 8, 16, 2);
    const foot = of(15, 8, 16, 2);
    expect(open[0]).toBeGreaterThan(0.75 * Math.PI);
    expect(foot[0]).toBeLessThan(0.85 * open[0]!);
    expect(foot[0]! / foot[2]!, 'the wall sends back more red than blue').toBeGreaterThan(1.1);
  });

  it('reads back what was packed, within a step, through a tile', () => {
    const l = lit(street);
    const max = 4;
    const raw = packNearLight(l, max);
    const key = nearLightKey(street);
    const tile = readNearLightTile(encodeNearLightTile([{ cx: -3, cy: 0, cz: 5, key, bytes: raw.length, packed: raw }]));
    const c = tile.get('-3,0,5')!;
    expect([c.key, c.bytes]).toEqual([key, raw.length]);
    let seen = 0;
    const read = new NearLightChunkReader(c.packed, max);
    const light = new Float32Array(64 * 6 * 3);
    expect([read.has(0), read.read(0, light)]).toEqual([false, false]);
    for (const b of l) {
      expect(read.index(seen++)).toBe(b.index);
      expect(read.read(b.index, light)).toBe(true);
      for (let cell = 0; cell < 64; cell++) expect(read.holds(b.index, cell)).toBe((b.backed[cell]! & NEAR_LIGHT_HOLDS) !== 0);
      for (let cell = 0; cell < 64; cell++) for (let f = 0; f < 6; f++) {
        if (((b.backed[cell]! >> f) & 1) === 0) continue;
        const o = (cell * 6 + f) * 3;
        const lum = (a: ArrayLike<number>, k: number): number => 0.2126 * a[k]! + 0.7152 * a[k + 1]! + 0.0722 * a[k + 2]!;
        expect(Math.abs(lum(light, o) - lum(b.light, o))).toBeLessThan(0.03 * lum(b.light, o) + 0.001);
      }
    }
    expect(seen).toBe(l.length);
    expect(() => new NearLightChunkReader(c.packed.subarray(0, c.packed.length - 1), max)).toThrow(/length/);
    expect(() => readNearLightTile(new Uint8Array(40))).toThrow(/not a light tile/);
  });

  it('a chunk one cell of which changed has another key', () => {
    const key = nearLightKey(street);
    expect(nearLightKey((x, y, z) => street(x, y, z) && !(x === 16 && y === 31 && z === 3))).not.toBe(key);
    expect(nearLightKey(street)).toBe(key);
    // The same from a page's shader grid, its border left out.
    const grid = new Uint16Array(34 ** 3).fill(9);
    for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 32; y++) grid[((x + 1) * 34 + z + 1) * 34 + y + 1] = street(x, y, z) ? 7 : 0;
    expect(nearLightGridKey(openRows(grid, 32))).toBe(key);
    expect(nearLightGridKey(null)).toBe(nearLightKey(() => false));
    expect(nearLightGridKey(null, 7)).toBe(nearLightKey(() => true));
    expect(NEAR_LIGHT_FILE_RE.exec(nearLightFileName('0123abcd', -2, 7))?.slice(1)).toEqual(['0123abcd', '-2', '7']);
  });
});
