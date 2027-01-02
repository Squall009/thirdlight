/**
 * Where fog's window holds no gas: each block's distance to the nearest gas, and to the nearest that needs short steps,
 * against ones measured the long way round, as gas comes, moves, changes and goes; and a ray that steps over the air by
 * it against the same ray reading every step.
 */
import type * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { GAS_RUN_BYTES, type GasPart } from '@thirdlight/voxel';

import { FogDensityWindow, type FogWindowRenderer } from './fog-density-window';
import { AIR_BLOCK_TEXELS, AIR_CELL_TEXELS, AIR_FAR, FogEmptyAir } from './fog-empty-air';
import { fogMarchReference, type FogMarchCase, type FogSlotLook, type FogWindowBytes } from './fog-march';

/** A repeatable run of numbers 0 … 1. */
function numbers(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

type Size = readonly [number, number, number];
const around = (d: number, n: number): number => Math.min(((d % n) + n) % n, ((-d % n) + n) % n);

/** By slot: gases of an even one are thin. */
const SHORT = Uint8Array.from({ length: 256 }, (_, slot) => slot % 2);

/** What every block of a texture of `size` texels must hold: the blocks to the nearest one with gas in it or in a cell beside it, and 16 times those to the nearest with gas that needs short steps. */
function measured(size: Size, data: Uint8Array, short: Uint8Array): number[] {
  const any = blocksTo(size, (at) => data[2 * at]! > 0 || data[2 * at + 1]! > 0);
  const needs = blocksTo(size, (at) => short[data[2 * at + 1]!] === 1);
  return any.map((far, k) => far + 16 * needs[k]!);
}

/** Every block's distance to the nearest one with a texel of `gas` in it or in a cell beside it. */
function blocksTo(size: Size, gas: (texel: number) => boolean): number[] {
  const at = (t: number, a: number): number => ((t % size[a]!) + size[a]!) % size[a]!;
  const b = size.map((n) => n / AIR_BLOCK_TEXELS) as [number, number, number];
  const near: [number, number, number][] = [];
  const each = (f: (x: number, y: number, z: number) => void): void => { for (let z = 0; z < b[2]; z++) for (let y = 0; y < b[1]; y++) for (let x = 0; x < b[0]; x++) f(x, y, z); };
  const reach = AIR_CELL_TEXELS;
  each((x, y, z) => {
    for (let k = -reach; k < AIR_BLOCK_TEXELS + reach; k++) for (let j = -reach; j < AIR_BLOCK_TEXELS + reach; j++) for (let i = -reach; i < AIR_BLOCK_TEXELS + reach; i++) {
      const texel = at(8 * x + i, 0) + size[0] * (at(8 * y + j, 1) + size[1] * at(8 * z + k, 2));
      if (gas(texel)) return void near.push([x, y, z]);
    }
  });
  const out: number[] = [];
  each((x, y, z) => out.push(near.reduce((least, [i, j, k]) => Math.min(least, Math.max(around(i - x, b[0]), around(j - y, b[1]), around(k - z, b[2]))), AIR_FAR)));
  return out;
}

describe("fog's empty air", () => {
  it('says how far each block is from the nearest gas, all round the window, as gas comes and goes', () => {
    const size: Size = [64, 32, 64];
    const air = new FogEmptyAir(size);
    const data = new Uint8Array(2 * size[0] * size[1] * size[2]);
    expect(air.settle()).toBe(true);
    expect([...new Set(air.far)]).toEqual([AIR_FAR * 17]);
    const next = numbers(7);
    const puffs: number[][] = [];
    const apart = new Set<boolean>();
    for (let round = 0; round < 16; round++) {
      // A box of whole cells, some way past the window's own first corner, is all air or holds one texel of gas.
      const gone = round % 3 === 2 ? puffs.shift() : undefined;
      const lo = gone ?? [0, 1, 2].map((a) => Math.floor((next() * size[a]!) / 8) * 8 + (round % 2) * 4 - 4);
      if (gone === undefined) puffs.push(lo);
      const box = new Uint8Array(2 * 512);
      const texel = Math.floor(next() * 512);
      // (Thin gas twice as often, and at times a gas of the one kind where there was one of the other.)
      if (gone === undefined) box.set([9, round % 3 === 1 ? 3 : 4], 2 * texel);
      air.filled(box, { lo: lo as unknown as Size, hi: lo.map((v) => v + 8) as unknown as Size }, SHORT);
      for (let i = 0; i < 512; i++) {
        const t = [lo[0]! + (i % 8), lo[1]! + (Math.floor(i / 8) % 8), lo[2]! + Math.floor(i / 64)].map((v, a) => ((v % size[a]!) + size[a]!) % size[a]!);
        data.set(box.subarray(2 * i, 2 * i + 2), 2 * (t[0]! + size[0] * (t[1]! + size[1] * t[2]!)));
      }
      air.settle();
      expect([...air.far], `round ${round}`).toEqual(measured(size, data, SHORT));
      for (const v of air.far) apart.add(v >> 4 > (v & 15));
    }
    expect([...apart].sort(), 'blocks nearer to a thin gas than to one that is not, and others').toEqual([false, true]);
    expect(air.settle(), 'nothing changed').toBe(false);
    const other = new FogEmptyAir(size);
    other.startFrom(air);
    other.settle();
    expect([...other.far]).toEqual([...air.far]);
    air.clear();
    expect(air.settle()).toBe(true);
    expect([...new Set(air.far)]).toEqual([AIR_FAR * 17]);
  });

  it('notes gas that needs short steps where it takes the place of a thin one, and the other way', () => {
    const size: Size = [32, 16, 32];
    const air = new FogEmptyAir(size);
    const gas = (slot: number, last = slot): void => air.filled(Uint8Array.from({ length: 2 * 512 }, (_, i) => (i & 1 ? (i === 1023 ? last : slot) : 7)), { lo: [8, 8, 8], hi: [16, 16, 16] }, SHORT);
    const at = (): number[] => (air.settle(), [air.far[1 + 4 * (1 + 2 * 1)]! % 16, air.far[1 + 4 * (1 + 2 * 1)]! >> 4]);
    gas(4);
    expect(at()).toEqual([0, AIR_FAR]);
    gas(3);
    expect(at()).toEqual([0, 0]);
    gas(2);
    expect(at()).toEqual([0, AIR_FAR]);
    gas(2, 5);
    expect(at(), 'one texel of it, the last of a cell of thin gas').toEqual([0, 0]);
  });

  it('is kept by the window: after moves and changes its texture holds what the gas in the window measures', () => {
    const textures = new Map<object, Uint8Array>();
    const renderer = {
      copyTextureToTexture: () => undefined,
      initTexture: () => undefined,
      backend: {
        get: (t: object) => ({ texture: t }),
        device: { queue: { writeTexture(dst: { texture: THREE.Data3DTexture; origin: { x: number; y: number; z: number } }, data: Uint8Array, layout: { bytesPerRow: number; rowsPerImage: number }, box: { width: number; height: number; depthOrArrayLayers: number }) {
          const { width: W, height: H, depth: D } = dst.texture.image as { width: number; height: number; depth: number };
          const bytes = layout.bytesPerRow / box.width;
          let m = textures.get(dst.texture);
          if (m === undefined) textures.set(dst.texture, (m = new Uint8Array(W * H * D * bytes)));
          for (let z = 0; z < box.depthOrArrayLayers; z++) for (let y = 0; y < box.height; y++) {
            const from = (z * layout.rowsPerImage + y) * layout.bytesPerRow;
            m.set(data.subarray(from, from + box.width * bytes), (dst.origin.x + W * (dst.origin.y + y + H * (dst.origin.z + z))) * bytes);
          }
        } } },
      },
    } as unknown as FogWindowRenderer;
    const runs = new Uint8Array(GAS_RUN_BYTES);
    runs.set([1, 1, 1, 3, 40, 0, 9, 0]);
    const puff: GasPart = { runCount: 1, runs, densities: Uint8Array.of(0x99) };
    const thick: GasPart = { ...puff, runs: puff.runs.map((v, k) => (k === 4 ? 41 : v)) };
    const parts = new Map<string, GasPart>([['8,4,8', puff], ['10,3,6', thick], ['14,4,9', puff]]);
    const thin = new Set([40]);
    const w = new FogDensityWindow({ windowCellM: 0.5, windowCells: [64, 32, 64] }, { chunkEdge: 8, part: (x, y, z) => parts.get(`${x},${y},${z}`) ?? null, thin: (material) => thin.has(material) });
    for (const key of parts.keys()) w.touch(...(key.split(',').map(Number) as [number, number, number]));
    const eyes = [[64, 36, 64], [70, 36, 60], [83, 36, 60], [83, 36, 60], [300, 36, 60], [83, 36, 60], [83, 36, 60]];
    const seen = new Set<string>();
    const kinds = new Set<string>();
    eyes.forEach((eye, k) => {
      if (k === 3) {
        parts.delete('8,4,8');
        w.touch(8, 4, 8);
      }
      // The gases' looks changed: the thin one is not any more, the other is.
      if (k === 6) thin.clear(), thin.add(41);
      w.frame(renderer, eye, [0, 0, 0]);
      const far = [...textures.get(w.airTexture!)!];
      const short = Uint8Array.from(w.slotMaterials, (material) => (material !== 0 && !thin.has(material) ? 1 : 0));
      expect(far, `eye ${k}`).toEqual(measured(w.size as Size, textures.get(w.texture!)!, short));
      seen.add(far.join());
      kinds.add(far.map((v) => v >> 4).join());
    });
    expect(kinds.size, 'and where short steps are needed').toBeGreaterThan(2);
    expect(seen.size, 'the air was another most times').toBeGreaterThan(3);
    w.dispose();
    expect(w.airTexture).toBe(null);
  });

  it('a ray that steps over the air marches the very picture of one that reads every step, lamps and all', () => {
    const size: Size = [64, 32, 64];
    const next = numbers(99);
    const air = new FogEmptyAir(size);
    const data = new Uint8Array(2 * size[0] * size[1] * size[2]);
    for (const [x, y, z] of [[8, 8, 8], [40, 4, 24], [24, 16, 48], [52, 12, 56]] as const) {
      const box = new Uint8Array(2 * 512);
      for (let i = 0; i < 512; i++) {
        box[2 * i] = Math.floor(next() * 200);
        box[2 * i + 1] = 1;
        const at = 2 * (x + (i % 8) + size[0] * (y + (Math.floor(i / 8) % 8) + size[1] * (z + Math.floor(i / 64))));
        data.set(box.subarray(2 * i, 2 * i + 2), at);
      }
      air.filled(box, { lo: [x, y, z], hi: [x + 8, y + 8, z + 8] }, SHORT);
    }
    air.settle();
    const win: FogWindowBytes = { size, texelM: 0.5, boxMin: [-16, -8, -16], phase: [0, 0, 0], data };
    const look: FogSlotLook = { colour: [0.5, 0.4, 0.3], perMetre: 0.6, lit: 1, glow: 0.2, noiseMetres: 0, regrowSeconds: 0 };
    let hits = 0;
    for (let k = 0; k < 300; k++) {
      const eye = [next() * 60 - 30, next() * 10 - 5, next() * 60 - 30] as const;
      const to = [next() * 32 - 16, next() * 16 - 8, next() * 32 - 16].map((v, a) => v - eye[a]!);
      const far = Math.hypot(...to);
      const c: FogMarchCase = {
        eye, dir: to.map((v) => v / far) as unknown as Size, sceneM: 10 + next() * 80, steps: 64, jitter: next(), sunSamples: 2, sunDir: [0, 1, 0], sun: [1, 1, 1], ambient: [0.1, 0.1, 0.1],
        lamps: (p) => [Math.abs(p[0]!), Math.abs(p[1]!), 1], lampStride: 2,
      };
      const every = fogMarchReference(win, new Map([[1, look]]), c);
      expect(fogMarchReference(win, new Map([[1, look]]), { ...c, far: air.far }), `ray ${k}`).toEqual(every);
      if (every.through < 1) hits++;
    }
    expect(hits, 'many of the rays meet gas').toBeGreaterThan(40);
  });
});
