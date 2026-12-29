import { describe, expect, it } from 'vitest';

import { DISTANCE_BRICK_SAMPLES } from './distance-brick-format';
import { decodeFarLight, encodeFarLight, encodeFarLightTile, FAR_LIGHT_FILE_RE, farLightCode, farLightFileName, farLightPlace, farLightOf, farLightTile, readFarLightTile, spreadFarLight } from './far-light';
import { farLightMax, FarLightTracer, LIGHT_HEIGHT_CELLS, LightCells, NO_TOP, type FarLightLook, type LightHeights } from './far-light-trace';

const EDGE = 32;
/** A sky the same bright every way (radiance 1). */
const EVEN = [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0].map((v) => v / 0.282095);
const DARK = new Array<number>(12).fill(0);
/** Colour 1: half the light sent back, no glow; colour 2: black, glowing red. */
const COLOURS = Float32Array.from([0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0, 0, 0, 0, 0, 0, 3, 0, 0]);
const FLAT: LightHeights = { x0: 0, z0: 0, nx: 0, nz: 0, tops: new Int16Array(0), max: NO_TOP };
const Q = { rays: 256, bounces: 3 };

/** Four by two by four chunks: the lower row ground up to cell 16, `solid` over it. */
function box(solid: (x: number, y: number, z: number) => number = () => 0): LightCells {
  const c = new LightCells([0, 0, 0], [4, 2, 4], EDGE);
  for (let cx = 0; cx < 4; cx++) for (let cy = 0; cy < 2; cy++) for (let cz = 0; cz < 4; cz++) {
    const d = new Uint8Array(EDGE ** 3);
    for (let x = 0; x < EDGE; x++) for (let z = 0; z < EDGE; z++) for (let y = 0; y < EDGE; y++) {
      const [wx, wy, wz] = [cx * EDGE + x, cy * EDGE + y, cz * EDGE + z];
      d[(x * EDGE + z) * EDGE + y] = wy < 16 ? 1 : solid(wx, wy, wz);
    }
    c.set(cx, cy, cz, d);
  }
  return c;
}

function light(cells: LightCells, look: Partial<FarLightLook>, p: number[], n = [0, 1, 0], heights = FLAT, q = Q): number[] {
  const out = new Float64Array(4);
  const ok = new FarLightTracer(cells, heights, { sun: null, sky: DARK, lamps: [], ...look }, COLOURS).sample(p, n, 1, 7, q, out);
  expect(ok).toBe(true);
  return [...out];
}

describe('the far field’s traced light', () => {
  it('open ground takes the whole of an even sky and all of the sun', () => {
    const [r, , , sun] = light(box(), { sky: EVEN, sun: { dir: [0, 1, 0], colour: [1, 1, 1] } }, [64, 16, 64]);
    expect(r).toBeCloseTo(Math.PI, 5);
    expect(sun).toBe(1);
  });

  it('the foot of a high wall loses about half the sky, less what the wall sends back', () => {
    const wall = box((x) => (x >= 66 ? 1 : 0));
    const [r] = light(wall, { sky: EVEN }, [65.5, 16, 64]);
    expect(r).toBeGreaterThan(0.5 * Math.PI);
    expect(r).toBeLessThan(0.85 * Math.PI);
  });

  it('a roof keeps the sun and the sky off', () => {
    const roof = box((_x, y) => (y === 20 ? 1 : 0));
    const [r, , , sun] = light(roof, { sky: EVEN, sun: { dir: [0, 1, 0], colour: [1, 1, 1] } }, [64, 16, 64]);
    expect(sun).toBe(0);
    expect(r).toBeLessThan(0.05 * Math.PI);
  });

  it('a lamp gives what the wall it lights sends back, none on open ground: its own light is drawn live', () => {
    const lamp = [32, 8 + 4, 32, 40, 16, 16, 16, 2, 0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const at = (cells: LightCells): number => light(cells, { lamps: lamp }, [64, 16, 64], [0, 1, 0], FLAT, { rays: 256, bounces: 0 })[0]!;
    expect(at(box())).toBe(0);
    const wall = at(box((x, y) => (x >= 72 && y < 32 ? 1 : 0)));
    expect(wall).toBeGreaterThan(0.02);
    expect(wall).toBeLessThan(0.5);
    // The wall in the dark: a slab between it and the lamp.
    expect(at(box((x, y) => ((x >= 72 && y < 32) || y === 20 ? 1 : 0)))).toBe(0);
  });

  it('a glowing wall lights the ground before it', () => {
    const [r, g] = light(box((x, y) => (x >= 66 && y < 24 ? 2 : 0)), {}, [64.5, 16, 64]);
    expect(r).toBeGreaterThan(0.5);
    expect(g).toBe(0);
  });

  it('a tower past the box shades, by the tops of its columns', () => {
    const tops = new Int16Array(64 * 64).fill(16);
    for (let z = 0; z < 64; z++) tops[z * 64 + 40] = 400; // At x = 320 cells.
    const heights: LightHeights = { x0: 0, z0: 0, nx: 64, nz: 64, tops, max: 400 };
    const low = Math.SQRT1_2;
    const east = { sky: EVEN, sun: { dir: [low, low, 0], colour: [1, 1, 1] } };
    expect(light(box(), east, [64, 16, 64], [0, 1, 0], heights)[3]).toBe(0);
    expect(light(box(), { ...east, sun: { dir: [-low, low, 0], colour: [1, 1, 1] } }, [64, 16, 64], [0, 1, 0], heights)[3]).toBe(1);
    expect(LIGHT_HEIGHT_CELLS).toBe(8);
  });

  it('a sample with no surface near it has no light of its own', () => {
    const out = new Float64Array(4);
    expect(new FarLightTracer(box(), FLAT, { sun: null, sky: EVEN, lamps: [] }, COLOURS).sample([64, 40, 64], [0, 1, 0], 1, 1, Q, out)).toBe(false);
  });

  it('is the same light each time', () => {
    const at = (): number[] => light(box((x) => (x >= 70 ? 1 : 0)), { sky: EVEN }, [64, 16, 64]);
    expect(at()).toEqual(at());
  });
});

describe('the far light as it is kept', () => {
  it('a byte holds a dim value within a tenth and a bright one within a fiftieth', () => {
    for (const [v, off] of [[0.01, 0.1], [0.1, 0.05], [1, 0.03], [7, 0.02]] as const) expect(Math.abs(decodeFarLight(encodeFarLight(v, 8), 8) / v - 1)).toBeLessThan(off);
    expect(encodeFarLight(0, 8)).toBe(0);
    expect(encodeFarLight(99, 8)).toBe(255);
  });

  it('a tile gives its nodes back', () => {
    const lightOf = (seed: number): Uint8Array => Uint8Array.from({ length: DISTANCE_BRICK_SAMPLES * 4 }, (_, i) => (i * seed) & 0xff);
    const nodes = [{ nx: -3, ny: 1, nz: 2, key: 0xfffffff0, bricks: [-1, 0, -1, -1, -1, -1, -1, -1], light: lightOf(3) }, { nx: -1, ny: 0, nz: 3, key: 5, bricks: [0, -1, -1, -1, -1, -1, -1, -1], light: lightOf(7) }];
    const t = readFarLightTile(encodeFarLightTile(2, nodes, (b) => b.map((v) => v ^ 0x55)));
    expect(t.level).toBe(2);
    for (const n of nodes) {
      const e = t.nodes.get(`${n.nx},${n.ny},${n.nz}`)!;
      expect(e.key).toBe(n.key);
      const got = farLightOf(e.packed.map((v) => v ^ 0x55));
      expect(got.light).toEqual(n.light);
      expect([...got.bricks].map((v) => v - 1)).toEqual(n.bricks);
    }
    expect(() => readFarLightTile(new Uint8Array(20))).toThrow('not a light tile');
  });

  it('names a tile by its bake, level and place', () => {
    const name = farLightFileName('0a1b2c3d', farLightTile({ level: 2, nx: -1, ny: 0, nz: 9 }));
    expect(name).toBe('0a1b2c3d.l2.-1.2.light');
    expect(FAR_LIGHT_FILE_RE.test(name)).toBe(true);
  });

  it('spreads the lit samples’ light over a brick, and leaves an unlit brick be', () => {
    const bytes = new Uint8Array(DISTANCE_BRICK_SAMPLES * 4);
    const has = new Uint8Array(DISTANCE_BRICK_SAMPLES);
    expect(spreadFarLight(bytes, has, 0)).toBe(false);
    bytes.set([10, 20, 30, 40], 4 * 400);
    has[400] = 1;
    expect(spreadFarLight(bytes, has, 0)).toBe(true);
    expect([...bytes.subarray(0, 4)]).toEqual([10, 20, 30, 40]);
    expect(has.every((v) => v === 1)).toBe(true);
  });

  it('a finer node’s brick finds its share of the light’s brick', () => {
    expect(farLightPlace(0)).toBeNull();
    expect(farLightPlace(farLightCode(0, 3, 2, 1))).toEqual({ at: [0, 0, 0], share: 1 });
    expect(farLightPlace(farLightCode(1, 3, 2, 1))).toEqual({ at: [0.5, 0, 0.5], share: 0.5 });
    expect(farLightPlace(farLightCode(2, 7, 2, 1))).toEqual({ at: [0.75, 0.5, 0.25], share: 0.25 });
    const codes = new Set<number>([0, 1]);
    for (const f of [1, 2] as const) for (let i = 0; i < 8 ** f; i++) codes.add(farLightCode(f, i % 2 ** f, Math.floor(i / 2 ** f) % 2 ** f, Math.floor(i / 4 ** f)));
    expect(codes.size).toBe(2 + 8 + 64);
  });

  it('its range holds the sky, the sun’s bounce and a lamp', () => {
    expect(farLightMax({ sun: null, sky: DARK, lamps: [] })).toBe(0.5);
    expect(farLightMax({ sun: { dir: [0, 1, 0], colour: [10, 8, 6] }, sky: EVEN, lamps: [] })).toBeCloseTo(1.5 * Math.PI + 6, 5);
  });
});
