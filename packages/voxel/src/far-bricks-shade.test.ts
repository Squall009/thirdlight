/**
 * The far bricks' baked shading against the fine shading the draw made per
 * pixel: bricks built from a real store (rough ground of several
 * materials and wetness, a roof block), every surface point found by
 * marching down through them; the baked samples read as the draw's one
 * filtered read give the fine shading's colour within a few percent, and
 * the far job bakes the same occlusion the bake function makes.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid } from './coords';
import { BRICK_HIT_VOXELS, DISTANCE_BRICK_CELLS, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE } from './distance-brick-format';
import { FAR_BRICK_BUILD, farBrickCount, farBrickField, type FarBricks } from './far-bricks';
import { brickFarNodeBy, farBricksFromFaces } from './far-bricks-faces';
import { bakeFarBrick, bakeFarBrickGlow, bakeFarBrickGlowInto, bakeFineFarBrick, FAR_BRICK_AO_FLOOR, FAR_BRICK_BAKED_BYTES, FAR_GLOW_COLOUR_FLOOR, farGlowColour, FAR_GLOW_MATERIALS, FAR_GLOW_RATIO_MAX, FAR_PALETTE_WORDS, farBakedAt, farBakedGlowAt, farGlowOf, farGlowRatio, farGlowShare, hasAnyFarGlow, farBrickFineShade, farBrickOcclusion, farBrickOcclusionAt } from './far-bricks-shade';
import { farNeighbourIndex } from './far-mesh';
import { createWorldStore } from './palette-store';
import { MATERIAL_BITS, recordValue, SHAPE_FULL, VOXEL_ROLE } from './record';
import type { StoredChunk } from './stream-job';

const grid = chunkGrid(32);
const ROCK = 7;
const GRASS = 9;
const GRAVEL = 11;
const ROOF = 12;
const LAMP = 13;

/** A palette of distinct linear colours by word (as the GPU's read-back holds them: bytes). */
function testPalette(): Uint8Array {
  const p = new Uint8Array(FAR_PALETTE_WORDS * 4);
  for (let w = 0; w < FAR_PALETTE_WORDS; w++) {
    const m = w & ((1 << MATERIAL_BITS) - 1);
    const wet = w >> MATERIAL_BITS;
    const dark = 1 - wet * 0.08;
    p.set([Math.round(((m * 67) % 200 + 40) * dark), Math.round(((m * 131) % 180 + 50) * dark), Math.round(((m * 29) % 160 + 30) * dark), 255], w * 4);
  }
  return p;
}

/** Rough ground (a two-octave height, grass over rock, gravel in the hollows, wet low ground) and a roof block, in finer cells. */
function roughStore(): ReturnType<typeof createWorldStore> {
  const s = createWorldStore(grid);
  for (let x = -24; x < 152; x++) for (let z = -24; z < 152; z++) {
    const h = 80 + Math.round(5 * Math.sin(x / 9) * Math.cos(z / 11) + 2 * Math.sin((x + 2 * z) / 4));
    for (let y = h - 14; y < h; y++) {
      const top = y === h - 1;
      const material = top ? (h < 77 ? GRAVEL : GRASS) : ROCK;
      s.setVoxel(x, y, z, { material, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: h < 78 ? 3 : 0 });
    }
  }
  for (let x = 40; x < 48; x++) for (let z = 40; z < 50; z++) for (let y = 80; y < 92; y++) s.setVoxel(x, y, z, { material: ROOF, role: VOXEL_ROLE.wall, shape: SHAPE_FULL, wetness: 0 });
  return s;
}

/** Surface points of every stored block: straight down columns on a 0.37-cell lattice, the first point the field is within a hit. */
function surfacePoints(b: FarBricks): Array<{ block: number; p: [number, number, number] }> {
  const out: Array<{ block: number; p: [number, number, number] }> = [];
  for (let k = 0; k < farBrickCount(b); k++) for (let x = 0.1; x < DISTANCE_BRICK_CELLS; x += 0.37) for (let z = 0.1; z < DISTANCE_BRICK_CELLS; z += 0.37) {
    for (let y = DISTANCE_BRICK_CELLS; y >= 0; y -= 0.02) {
      if (farBrickField(b.samples, k, [x, y, z]) < BRICK_HIT_VOXELS) {
        out.push({ block: k, p: [x, y, z] });
        break;
      }
    }
  }
  return out;
}

describe('far bricks baked shading', () => {
  it('gives the fine shading per pixel within a few percent from one filtered read of baked samples', () => {
    const b0 = farBricksFromFaces(grid, roughStore(), [0, 1, 0], 2);
    const b: FarBricks = { ...b0, occlusion: farBrickOcclusion(b0) };
    const palette = testPalette();
    const colourOf = (w: number): [number, number, number] => [palette[w * 4]! / 255, palette[w * 4 + 1]! / 255, palette[w * 4 + 2]! / 255];
    const points = surfacePoints(b);
    expect(points.length).toBeGreaterThan(2000);
    const baked = new Uint8Array(DISTANCE_BRICK_SAMPLES * FAR_BRICK_BAKED_BYTES);
    let bakedBlock = -1;
    const err: number[] = [];
    let blendErr = 0;
    let aoSpread = 0;
    for (const { block, p } of points) {
      if (block !== bakedBlock) {
        bakeFarBrick(b, block, palette, baked);
        bakedBlock = block;
      }
      const want = farBrickFineShade(b, block, p, colourOf);
      const got = farBakedAt(baked, p);
      const ao = FAR_BRICK_AO_FLOOR + (1 - FAR_BRICK_AO_FLOOR) * got.occlusion;
      aoSpread = Math.max(aoSpread, 1 - ao);
      err.push(Math.max(...[0, 1, 2].map((c) => Math.abs(got.colour[c]! * ao - want[c]!))));
      // The colour blend alone (the occlusion at the point divided out): the same blend of the same bytes.
      const atPoint = FAR_BRICK_AO_FLOOR + (1 - FAR_BRICK_AO_FLOOR) * farBrickOcclusionAt(b.samples, block, p);
      blendErr = Math.max(blendErr, ...[0, 1, 2].map((c) => Math.abs(got.colour[c]! - want[c]! / atPoint)));
    }
    err.sort((x, y) => x - y);
    const mean = err.reduce((s, e) => s + e, 0) / err.length;
    // The colour blend is the same trilinear blend of the palette's bytes (float rounding only); what differs is the
    // occlusion, taken at the samples and blended instead of at the point: about a percent of the colour on average
    // (measured 1.2 %, median 0.8 %, p90 3.3 %), a few percent at nearly all points (p99 5.7 %).
    expect(blendErr).toBeLessThan(1e-6);
    expect(mean).toBeLessThan(0.015);
    expect(err[Math.floor(err.length * 0.9)]!).toBeLessThan(0.04);
    expect(err[Math.floor(err.length * 0.99)]!).toBeLessThan(0.07);
    // The scene has occlusion to bake (hollows and the block's foot), so the comparison is not of open ground only.
    expect(aoSpread).toBeGreaterThan(0.1);
  });

  it('bakes the occlusion in the far job when the build asks for it', () => {
    const rock = recordValue(ROCK, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
    // The node's children (a 4³ block round it, y fastest): rock below the node's top, air above.
    const cells: Array<StoredChunk | null> = [];
    for (let dx = -1; dx <= 2; dx++) for (let dz = -1; dz <= 2; dz++) for (let dy = -1; dy <= 2; dy++) cells.push(dy < 2 ? { uniform: rock } : null);
    const own: Array<StoredChunk | null> = new Array<StoredChunk | null>(27).fill(null);
    own[farNeighbourIndex(0, 0, 0)] = { uniform: rock };
    const decompress = (): Uint8Array => {
      throw new Error('no stored entries here');
    };
    const input = { level: 3, node: [0, -1, 0] as [number, number, number], cells: own, fine: { level: 2, scale: 2, cells } };
    const plain = brickFarNodeBy(createWorldStore(grid), { ...input, build: { ...FAR_BRICK_BUILD, occlusion: false } }, decompress);
    const job = brickFarNodeBy(createWorldStore(grid), { ...input, build: FAR_BRICK_BUILD }, decompress);
    expect(plain.occlusion).toBeUndefined();
    expect(farBrickCount(job)).toBeGreaterThan(0);
    expect([...job.samples]).toEqual([...plain.samples]);
    expect([...job.occlusion!]).toEqual([...farBrickOcclusion(plain)]);
    // Open flat ground: the surface's samples (the top sample row of the top bricks) are fully open.
    const top = job.occlusion!.filter((_, i) => Math.floor((i % DISTANCE_BRICK_SAMPLES) / 9) % 9 === 8);
    expect(Math.min(...top)).toBeGreaterThan(250);
  });

  it('gives a glowing material\'s word its glow and a dark one none, and bakes a mixed brick\'s samples their glow share, read filtered as the shade reads it', () => {
    const palette = testPalette();
    const glow = new Float32Array(FAR_GLOW_MATERIALS * 3);
    glow.set([2, 1.6, 0.8], LAMP * 3);
    const wet = (m: number, w: number): number => m | (w << MATERIAL_BITS);
    // By look word: the material's glow whatever its wetness; a material that does not glow gives none.
    expect(farGlowOf(glow, wet(LAMP, 3))).toEqual([2, 1.6, 0.8].map((v) => Math.fround(v)));
    expect(farGlowOf(glow, ROCK)).toEqual([0, 0, 0]);
    expect(farGlowShare(palette, glow, ROCK)).toBe(0);
    expect(farGlowShare(palette, glow, wet(ROCK, 2))).toBe(0);
    // A glowing word's byte reads back as its glow over its far colour (the channels' sums), within the byte's step.
    for (const w of [LAMP, wet(LAMP, 3)]) {
      const byte = farGlowShare(palette, glow, w);
      const want = (Math.fround(2) + Math.fround(1.6) + Math.fround(0.8)) / ((palette[w * 4]! + palette[w * 4 + 1]! + palette[w * 4 + 2]!) / 255);
      expect(byte).toBeGreaterThan(0);
      expect(Math.abs(farGlowRatio(byte / 255) - want) / want).toBeLessThan(0.03);
    }
    // A glow past the ratio's top is drawn at the top; a glow too dim for a step still shows.
    const bright = new Float32Array(glow);
    bright.set([500, 500, 500], LAMP * 3);
    expect(farGlowShare(palette, bright, LAMP)).toBe(255);
    expect(farGlowRatio(1)).toBe(FAR_GLOW_RATIO_MAX);
    const dim = new Float32Array(glow);
    dim.set([1e-6, 0, 0], LAMP * 3);
    expect(farGlowShare(palette, dim, LAMP)).toBe(1);
    // A brick of rock ground with a lamp strip along its top: the lamp's samples carry their share, the rock's none.
    const s = createWorldStore(grid);
    for (let x = -8; x < 72; x++) for (let z = -8; z < 72; z++) for (let y = 70; y < 80; y++) {
      const lamp = y === 79 && x >= 20 && x < 28;
      s.setVoxel(x, y, z, { material: lamp ? LAMP : ROCK, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
    }
    const b = farBricksFromFaces(grid, s, [0, 1, 0], 2);
    const baked = new Uint8Array(DISTANCE_BRICK_SAMPLES * FAR_BRICK_BAKED_BYTES);
    const glows = new Uint8Array(DISTANCE_BRICK_SAMPLES);
    let mixed = -1;
    for (let k = 0; k < farBrickCount(b) && mixed < 0; k++) {
      const looks = b.looks.subarray(k * DISTANCE_BRICK_SAMPLES, (k + 1) * DISTANCE_BRICK_SAMPLES);
      if (looks.includes(LAMP) && looks.includes(ROCK)) mixed = k;
    }
    expect(mixed, 'a brick holding both materials').toBeGreaterThanOrEqual(0);
    bakeFarBrick(b, mixed, palette, baked);
    bakeFarBrickGlow(b, mixed, palette, glow, glows);
    const S = DISTANCE_BRICK_SIDE;
    const o = mixed * DISTANCE_BRICK_SAMPLES;
    let lampSamples = 0;
    let edge: { p: number[]; q: number[] } | null = null;
    for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i++) {
      const word = b.looks[o + i]!;
      expect(glows[i]).toBe(word === LAMP ? farGlowShare(palette, glow, LAMP) : 0);
      if (word !== LAMP) continue;
      lampSamples++;
      const x = i % S;
      const y = Math.floor(i / S) % S;
      const z = Math.floor(i / (S * S));
      if (edge === null && x + 1 < S && b.looks[o + i + 1] !== LAMP) edge = { p: [x, y, z], q: [x + 1, y, z] };
    }
    expect(lampSamples).toBeGreaterThan(0);
    expect(edge, 'a lamp sample beside a rock one').not.toBeNull();
    // At a lamp sample the shade's glow is its colour times its ratio; halfway to a rock sample it carries part of it.
    const full = farBakedGlowAt(baked, glows, edge!.p);
    const c = farBakedAt(baked, edge!.p).colour;
    const ratio = farGlowRatio(farGlowShare(palette, glow, LAMP) / 255);
    for (let k = 0; k < 3; k++) expect(full[k]!).toBeCloseTo(c[k]! * ratio, 6);
    const half = farBakedGlowAt(baked, glows, edge!.p.map((v, a) => (v + edge!.q[a]!) / 2));
    const sum = (v: readonly number[]): number => v[0]! + v[1]! + v[2]!;
    expect(sum(half)).toBeGreaterThan(0);
    expect(sum(half)).toBeLessThan(sum(full));
    expect(sum(farBakedGlowAt(baked, glows, edge!.q))).toBe(0);
  });

  it('keeps a black or near-black glowing material\'s coarse glow: its strength over the colour floor, as the bake codes it and the shade reads it', () => {
    const palette = testPalette();
    const glow = new Float32Array(FAR_GLOW_MATERIALS * 3);
    glow.set([0.9, 0.5, 0.1], LAMP * 3);
    const strength = Math.fround(0.9) + Math.fround(0.5) + Math.fround(0.1);
    for (const rgb of [[0, 0, 0], [3, 2, 1]]) {
      palette.set([...rgb, 255], LAMP * 4);
      const byte = farGlowShare(palette, glow, LAMP);
      expect(byte).toBeGreaterThan(0);
      // A brick of that material alone: every sample its colour and glow, so the shade's read is exact.
      const baked = new Uint8Array(DISTANCE_BRICK_SAMPLES * FAR_BRICK_BAKED_BYTES);
      for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i++) baked.set([...rgb, 255], i * FAR_BRICK_BAKED_BYTES);
      const glows = new Uint8Array(DISTANCE_BRICK_SAMPLES).fill(byte);
      const drawn = farBakedGlowAt(baked, glows, [4, 4, 4]);
      // The glow's whole strength comes back within the byte's step, where the colour alone would give none.
      const total = drawn[0] + drawn[1] + drawn[2];
      expect(Math.abs(total - strength) / strength).toBeLessThan(0.03);
      // Drawn in a grey lifted to the floor: every channel carries a share of it.
      for (let k = 0; k < 3; k++) expect(drawn[k]).toBeGreaterThan(0);
    }
    // A colour whose sum is at or over the floor is untouched, a saturated one too (its dark channels are not lifted,
    // so its glow keeps its hue): its glow is its colour times the ratio, as before.
    for (const rgb of [[200, 120, 60], [60, 0, 0]]) {
      palette.set([...rgb, 255], LAMP * 4);
      const sum = (rgb[0]! + rgb[1]! + rgb[2]!) / 255;
      expect(sum).toBeGreaterThanOrEqual(FAR_GLOW_COLOUR_FLOOR);
      const byte = farGlowShare(palette, glow, LAMP);
      const want = Math.min(FAR_GLOW_RATIO_MAX, strength / sum);
      expect(Math.abs(farGlowRatio(byte / 255) - want) / want).toBeLessThan(0.03);
      expect(farGlowColour(rgb.map((v) => v / 255))).toEqual(rgb.map((v) => v / 255));
    }
  });

  it('detects empty vs non-empty glow palettes, reports whether a brick wrote glow, and matches aligned 32-bit bakes with unaligned byte bakes', () => {
    const emptyGlow = new Float32Array(FAR_GLOW_MATERIALS * 3);
    expect(hasAnyFarGlow(emptyGlow)).toBe(false);
    const activeGlow = new Float32Array(FAR_GLOW_MATERIALS * 3);
    activeGlow[LAMP * 3 + 1] = 1.5;
    expect(hasAnyFarGlow(activeGlow)).toBe(true);

    const palette = testPalette();
    const s = createWorldStore(grid);
    for (let x = -8; x < 72; x++) for (let z = -8; z < 72; z++) for (let y = 70; y < 80; y++) {
      const lamp = y === 79 && x >= 20 && x < 28;
      s.setVoxel(x, y, z, { material: lamp ? LAMP : ROCK, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: (x + z) & 3 });
    }
    const b0 = farBricksFromFaces(grid, s, [0, 1, 0], 2);
    const bOccluded: FarBricks = { ...b0, occlusion: farBrickOcclusion(b0) };
    let mixed = -1;
    for (let k = 0; k < farBrickCount(b0); k++) {
      if (b0.looks.subarray(k * DISTANCE_BRICK_SAMPLES, (k + 1) * DISTANCE_BRICK_SAMPLES).includes(LAMP)) {
        mixed = k;
        break;
      }
    }
    expect(mixed).toBeGreaterThanOrEqual(0);
    const glowOut = new Uint8Array(DISTANCE_BRICK_SAMPLES);
    glowOut.fill(77);
    expect(bakeFarBrickGlowInto(b0, mixed, palette, emptyGlow, glowOut)).toBe(false);
    expect(glowOut.every((v) => v === 0)).toBe(true);
    expect(bakeFarBrickGlowInto(b0, mixed, palette, activeGlow, glowOut)).toBe(true);
    for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i++) {
      expect(glowOut[i]).toBe(farGlowShare(palette, activeGlow, b0.looks[mixed * DISTANCE_BRICK_SAMPLES + i]!));
    }

    // Aligned Uint32Array fast path matches unaligned byte fallback bit-for-bit, with and without occlusion.
    const unalignedPaletteBuf = new Uint8Array(palette.byteLength + 1);
    unalignedPaletteBuf.set(palette, 1);
    const unalignedPalette = unalignedPaletteBuf.subarray(1);
    const outLen = DISTANCE_BRICK_SAMPLES * FAR_BRICK_BAKED_BYTES;
    const alignedOut = new Uint8Array(outLen);
    const unalignedOut = new Uint8Array(outLen + 1).subarray(1);
    for (const bricks of [b0, bOccluded]) {
      expect([...bakeFarBrick(bricks, mixed, palette, alignedOut)]).toEqual([...bakeFarBrick(bricks, mixed, unalignedPalette, unalignedOut)]);
      expect([...bakeFineFarBrick(bricks, mixed, alignedOut)]).toEqual([...bakeFineFarBrick(bricks, mixed, unalignedOut)]);
    }
  });
});
