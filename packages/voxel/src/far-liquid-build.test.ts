/**
 * The far liquid channel's rules on made cases (the real worlds are tools/voxel-bench/far-liquid-channel.test.ts):
 * a 2 m column is water where any of its cell columns is topped by liquid, at the highest such surface; gas over the
 * water and an opening are seen through, a roof over it or ground over a cave's pool is not; a full top cell on a node's
 * top face reads its highest step; a coarser level takes the highest of the 2 × 2 columns under it across both child
 * rows; rectangles cover each liquid column once; a far brick job hands back its node's rectangles from the stored
 * channel; the bank strips go a column further only where the node's ground beside lies under the surface at the
 * column's middle and stands at or above it at the column's outer edge.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid } from './coords';
import { createDenseChunk } from './dense-chunk';
import { decodeFarLiquidChannel, encodeFarLiquidChannel, type FarLiquidChannel } from './far-liquid';
import { FAR_LIQUID_RECT_FIELDS, farLiquidBankRects, farLiquidDepthBand, farLiquidLevels, farLiquidParent, farLiquidRectDepths, farLiquidRects, FarLiquidTops } from './far-liquid-build';
import { localIndex } from './coords';
import { farBricksInside } from './far-bricks';
import { farBricksFromFaces } from './far-bricks-faces';
import { FAR_LIQUID_DEPTH_MAX, FAR_LIQUID_DEPTH_NONE, FAR_LIQUID_HEIGHT_STEPS } from './far-liquid';
import { createWorldStore } from './palette-store';
import { ROLE_SHIFT, SHAPE_FULL, SHAPE_SHIFT, VOXEL_ROLE } from './record';
import { streamJobHandlers } from './stream-handlers';

const grid = chunkGrid(32);

/** A chunk's cells with `put(x, y, z)` giving each cell's [role, shape, material] (local cells), the rest air. */
function chunk(put: (x: number, y: number, z: number) => readonly [number, number, number] | null): ReturnType<typeof createDenseChunk> {
  const c = createDenseChunk(grid);
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 32; y++) {
    const v = put(x, y, z);
    if (v === null) continue;
    const i = localIndex(grid, x, y, z);
    c.role[i] = v[0];
    c.shape[i] = v[1];
    c.material[i] = v[2];
  }
  return c;
}

const ROCK = 3;
const WATER = 5;
const MIST = 9;

describe('the far liquid channel from cells', () => {
  it('a 2 m column is water where any cell column is topped by it, at the highest surface; gas and openings seen through; roofs and ground not', () => {
    const tops = new FarLiquidTops(grid, 0, 0, 128);
    // Chunk (0, 0, 0): ground to row 3; water rows 4–5 over x < 16 (row 5 half full at x 1, full elsewhere); mist over
    // the water at x 2–3; an opening cell over it at x 4; a roof slab at row 20 over x 8–11 (the water under it hidden);
    // a cave's pool at x 20–23 under ground rows 10–12.
    tops.add(0, 0, 0, chunk((x, y) => {
      if (y <= 3) return [VOXEL_ROLE.terrain, SHAPE_FULL, ROCK];
      if (x < 16 && y === 4) return [VOXEL_ROLE.liquid, SHAPE_FULL, WATER];
      if (x < 16 && y === 5) return [VOXEL_ROLE.liquid, x === 1 ? 7 : SHAPE_FULL, WATER];
      if (x >= 2 && x <= 3 && y === 6) return [VOXEL_ROLE.gas, 8, MIST];
      if (x === 4 && y === 6) return [VOXEL_ROLE.opening, SHAPE_FULL, ROCK];
      if (x >= 8 && x <= 11 && y === 20) return [VOXEL_ROLE.roof, SHAPE_FULL, ROCK];
      if (x >= 20 && x <= 23 && y === 4) return [VOXEL_ROLE.liquid, SHAPE_FULL, WATER];
      if (x >= 20 && x <= 23 && y >= 10 && y <= 12) return [VOXEL_ROLE.terrain, SHAPE_FULL, ROCK];
      return null;
    }));
    // Ground to row 3: the bed's top face is row 4, the water 2 rows (1 m, 4 steps) deep.
    expect(tops.surfaceAt(0, 0)).toEqual({ height: 6, material: WATER, depth: 4 });
    expect(tops.surfaceAt(1, 0)).toEqual({ height: 5 + 7 / SHAPE_FULL, material: WATER, depth: Math.round(((1 + 7 / SHAPE_FULL) * 0.5) / 0.25) });
    expect(tops.surfaceAt(2, 0), 'mist over water').toEqual({ height: 6, material: WATER, depth: 4 });
    expect(tops.surfaceAt(8, 0), 'under a roof').toBeNull();
    expect(tops.surfaceAt(20, 0), "a cave's pool").toBeNull();
    const [c] = tops.channels(2);
    expect(c!.node).toEqual({ level: 2, nx: 0, ny: 0, nz: 0 });
    // Column 0 (cells 0–3): its highest surface (6 rows: 1.5 of its 4-cell cells, 12 eighths), though x 1 is lower.
    expect([c!.channel.height[0], c!.channel.material[0]]).toEqual([12, WATER]);
    expect(c!.channel.material[2], 'under the roof').toBe(0);
    expect(c!.channel.material[5], "the cave's pool").toBe(0);
    expect(c!.channel.material.filter((m) => m !== 0).length, 'columns 0, 1 and 3 by 8 rows of 32').toBe(3 * 8);
  });

  it("a full top cell on a node's top face reads the node's highest step; a coarser level takes the highest of the columns under it", () => {
    const tops = new FarLiquidTops(grid, 0, 0, 128);
    // Water whose top cell is row 127, the last of node row 0 at level 2 (128 cells), over x 0–3; a lower pond at
    // row 10 over x 4–7.
    tops.add(0, 3, 0, chunk((x, y) => (x < 4 && y === 31 ? [VOXEL_ROLE.liquid, SHAPE_FULL, WATER] : null)));
    tops.add(0, 0, 0, chunk((x, y) => (x >= 4 && x < 8 && y === 10 ? [VOXEL_ROLE.liquid, SHAPE_FULL, WATER] : null)));
    const [c] = tops.channels(2);
    expect(c!.node.ny).toBe(0);
    expect(c!.channel.height[0]).toBe(255);
    expect(c!.channel.height[1]).toBe(Math.round((11 / 4) * 8));
    const parent = farLiquidParent({ level: 3, nx: 0, ny: 0, nz: 0 }, 32, (n) => (n.nx === 0 && n.ny === 0 && n.nz === 0 ? c!.channel : null));
    // Its column 0 holds the child's columns 0 and 1: the higher, in its own eighths (half the child's).
    expect([parent!.height[0], parent!.material[0]]).toEqual([128, WATER]);
    const levels = farLiquidLevels([c!], 32, 2, 4);
    expect(levels.map((l) => l.node.level)).toEqual([2, 3, 4]);
    expect(levels[2]!.channel.height[0]).toBe(64);
  });

  it('reads on down to the bed in any chunk order: a 2 m shelf and a 20 m basin, the parent their mean', () => {
    // Water to row 59 (surface 60). Over x < 16 a shelf: ground to row 55 (bed face 56, 4 rows: 2 m). Over x >= 16 a
    // basin: ground to row 19 (bed face 20, 40 rows: 20 m). Chunk row -1 is all rock (a uniform chunk).
    const ground = (x: number): number => (x < 16 ? 55 : 19);
    const rows = (cy: number) =>
      chunk((x, y) => {
        const wy = cy * 32 + y;
        if (wy <= ground(x)) return [VOXEL_ROLE.terrain, SHAPE_FULL, ROCK];
        return wy <= 59 ? [VOXEL_ROLE.liquid, SHAPE_FULL, WATER] : null;
      });
    const rock = ((ROCK | (VOXEL_ROLE.terrain << ROLE_SHIFT) | (SHAPE_FULL << SHAPE_SHIFT)) >>> 0) as never;
    const orders = [[1, 0, -1], [-1, 0, 1], [0, -1, 1]];
    const results = orders.map((order) => {
      const tops = new FarLiquidTops(grid, 0, 0, 32);
      for (const cy of order) {
        tops.add(0, cy, 0, cy === -1 ? rock : rows(cy));
        if (cy === 1 && order[0] === 1) expect(tops.complete(), 'the basin has no bed yet').toBe(false);
      }
      expect(tops.complete()).toBe(true);
      expect(tops.surfaceAt(3, 3)).toEqual({ height: 60, material: WATER, depth: 8 });
      expect(tops.surfaceAt(20, 3)).toEqual({ height: 60, material: WATER, depth: 80 });
      return tops.channels(0)[0]!.channel;
    });
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    const ch = results[0]!;
    expect([ch.depth[0], ch.depth[20]]).toEqual([8, 80]);
    // One level up: column 7 holds child columns 14, 15 (shelf, 8) and nothing else of row 0's half; column 8 the
    // basin's 16, 17. A column over the shelf's edge (child columns 15 and 16 do not share a parent) stays exact.
    const parent = farLiquidParent({ level: 1, nx: 0, ny: 0, nz: 0 }, 32, (n) => (n.nx === 0 && n.ny === 1 && n.nz === 0 ? ch : null));
    expect([parent!.depth[7], parent!.depth[8]]).toEqual([8, 80]);
    // A parent column over a shelf and a basin column takes their mean; one with no bed is left out unless all are.
    const mixed: FarLiquidChannel = { edge: 32, height: new Uint8Array(1024).fill(16), material: new Uint16Array(1024), depth: new Uint8Array(1024).fill(FAR_LIQUID_DEPTH_NONE) };
    mixed.material.fill(WATER, 0, 6);
    mixed.depth.set([8, 80, 8, FAR_LIQUID_DEPTH_NONE, FAR_LIQUID_DEPTH_NONE, FAR_LIQUID_DEPTH_NONE]);
    mixed.material[32] = 6;
    mixed.depth[32] = 200;
    const up = farLiquidParent({ level: 1, nx: 0, ny: 0, nz: 0 }, 32, (n) => (n.nx === 0 && n.ny === 0 && n.nz === 0 ? mixed : null))!;
    expect([up.material[0], up.depth[0]], 'another liquid under it left out').toEqual([WATER, 44]);
    expect(up.depth[1], 'no bed left out').toBe(8);
    expect(up.depth[2], 'none has a bed').toBe(FAR_LIQUID_DEPTH_NONE);
    expect(FAR_LIQUID_DEPTH_MAX).toBe(254);
  });

  it('rectangles merge within a depth band and carry their corners, interpolated across a sloping bed', () => {
    // A row of 8 water columns: depths 4 … 7 steps (1 … 1.75 m, band 1), then 16 … 19 (4 … 4.75 m, band 3).
    const ch: FarLiquidChannel = { edge: 32, height: new Uint8Array(1024).fill(20), material: new Uint16Array(1024), depth: new Uint8Array(1024).fill(FAR_LIQUID_DEPTH_NONE) };
    for (let z = 0; z < 2; z++) for (let x = 0; x < 8; x++) {
      ch.material[z * 32 + x] = WATER;
      ch.depth[z * 32 + x] = x < 4 ? 4 + x : 12 + x;
    }
    expect([farLiquidDepthBand(3), farLiquidDepthBand(4), farLiquidDepthBand(7), farLiquidDepthBand(8), farLiquidDepthBand(254), farLiquidDepthBand(FAR_LIQUID_DEPTH_NONE)]).toEqual([0, 1, 1, 2, 6, 7]);
    const r = farLiquidRects(ch);
    expect(r.length / FAR_LIQUID_RECT_FIELDS, 'one rectangle a band').toBe(2);
    expect(Array.from(r.subarray(0, 4))).toEqual([0, 0, 4, 2]);
    // Corner (0, 0) touches column 0 (4); corner (4, 0) columns 3 and 4 (7 and 16: 11.5, rounded 12); likewise at z 2.
    expect(farLiquidRectDepths(r, 0)).toEqual([4, 12, 4, 12]);
    expect(farLiquidRectDepths(r, FAR_LIQUID_RECT_FIELDS)).toEqual([12, 19, 12, 19]);
  });

  it('rectangles cover each liquid column once, by height and liquid', () => {
    const ch: FarLiquidChannel = { edge: 32, height: new Uint8Array(1024), material: new Uint16Array(1024), depth: new Uint8Array(1024).fill(FAR_LIQUID_DEPTH_NONE) };
    for (let z = 2; z < 9; z++) for (let x = 3; x < 20; x++) {
      ch.material[z * 32 + x] = x < 10 ? WATER : 6;
      ch.height[z * 32 + x] = z < 5 ? 40 : 41;
    }
    const r = farLiquidRects(ch);
    const seen = new Uint8Array(1024);
    for (let i = 0; i < r.length; i += FAR_LIQUID_RECT_FIELDS) {
      for (let z = r[i + 1]!; z < r[i + 3]!; z++) for (let x = r[i]!; x < r[i + 2]!; x++) {
        seen[z * 32 + x]!++;
        expect([ch.height[z * 32 + x], ch.material[z * 32 + x]]).toEqual([r[i + 4], r[i + 5]]);
      }
    }
    expect([...seen].every((n, i) => n === (ch.material[i] !== 0 ? 1 : 0))).toBe(true);
    expect(r.length / FAR_LIQUID_RECT_FIELDS).toBe(4);
  });

  it("a far brick job hands back its node's rectangles from the stored channel", async () => {
    const ch: FarLiquidChannel = { edge: 32, height: new Uint8Array(1024).fill(9), material: new Uint16Array(1024).fill(WATER), depth: new Uint8Array(1024).fill(12) };
    const stored = encodeFarLiquidChannel(ch);
    const handlers = streamJobHandlers({ decompress: (b) => b });
    const out = await handlers['far-bricks']!({ edge: 32, level: 2, node: [0, 0, 0], cells: [], rules: null, baked: null, liquid: { stored, raw: true } } as never);
    const liquid = (out.output as { liquid?: Uint16Array }).liquid;
    expect(liquid).toEqual(farLiquidRects(decodeFarLiquidChannel(stored, 32)));
    expect(Array.from(liquid!), 'one rectangle, its four corners 3 m deep').toEqual([0, 0, 32, 32, 9, WATER, 12 | (12 << 8), 12 | (12 << 8)]);
    expect(out.transfer).toContain(liquid!.buffer);
  });

  it("banks a rectangle a column further only where the ground beside lies under its surface at the column's middle and over it at its outer edge", () => {
    // Node (0, 0, 0) at level 0 (a column is a cell): a pool's surface at row 10 over x, z 8–15. The ground beside it
    // (the drawn ground a node's bricks give, as heights): west a bank sloping up through the column beside (under the
    // surface at its middle, over it at its outer edge); north flat a hair over the surface (a pond sunk a little under
    // the grass); south a wall straight up at the pool's edge; east a drop (a perched pool's rim over a fall).
    const SURFACE = 10;
    const heightAt = (x: number, z: number): number => {
      if (x >= 16) return 3;
      if (z < 8) return SURFACE + 0.1;
      if (z >= 16) return 12;
      if (x < 8) return SURFACE - 0.6 + (8 - x);
      return 6;
    };
    const ch: FarLiquidChannel = { edge: 32, height: new Uint8Array(1024), material: new Uint16Array(1024), depth: new Uint8Array(1024).fill(FAR_LIQUID_DEPTH_NONE) };
    for (let x = 8; x < 16; x++) for (let z = 8; z < 16; z++) {
      ch.height[z * 32 + x] = SURFACE * FAR_LIQUID_HEIGHT_STEPS;
      ch.material[z * 32 + x] = WATER;
    }
    const plain = farLiquidRects(ch);
    const banked = farLiquidBankRects(plain, ch, (x, y, z) => y < heightAt(x, z));
    expect(Array.from(banked.subarray(0, plain.length)), 'the channel rectangles first, unchanged').toEqual(Array.from(plain));
    const strips: number[][] = [];
    for (let i = plain.length; i < banked.length; i += FAR_LIQUID_RECT_FIELDS) strips.push(Array.from(banked.subarray(i, i + 4)));
    // Only the west strip: north's flat ground stands over the surface already at the column's middle (a strip there
    // is a plate of water a hair under the grass), south's wall too, east drops; the corners' columns are north's,
    // south's or east's ground.
    expect(strips).toEqual([[7, 8, 8, 16]]);
    // A rectangle on the node's box face is not carried past it (the node holds no ground there).
    const edgeCh: FarLiquidChannel = { edge: 32, height: new Uint8Array(1024), material: new Uint16Array(1024), depth: new Uint8Array(1024).fill(FAR_LIQUID_DEPTH_NONE) };
    for (let z = 0; z < 32; z++) {
      edgeCh.height[(z * 32) + 31] = SURFACE * FAR_LIQUID_HEIGHT_STEPS;
      edgeCh.material[(z * 32) + 31] = WATER;
    }
    const edgeRects = farLiquidRects(edgeCh);
    const slopeWest = (x: number): number => SURFACE - 0.6 + (31 - x);
    const edgeBanked = farLiquidBankRects(edgeRects, edgeCh, (x, y) => y < slopeWest(x));
    for (let i = 0; i < edgeBanked.length; i += FAR_LIQUID_RECT_FIELDS) for (let f = 0; f < 4; f++) expect(edgeBanked[i + f]!).toBeLessThanOrEqual(32);
    expect(Array.from(edgeBanked.subarray(edgeRects.length)), 'a strip west of the column, inside the node, none east of it').toEqual([30, 0, 31, 32, SURFACE * FAR_LIQUID_HEIGHT_STEPS, WATER, 0 | (FAR_LIQUID_DEPTH_NONE << 8), 0 | (FAR_LIQUID_DEPTH_NONE << 8)]);
  });

  it("carries no strip beside a pool walled by the node's own bricks: their ground stands over the surface at the column's middle", () => {
    // The walls stand straight up at the pool's edge, so its drawn waterline is the rectangle's own; and east a drop.
    const SURFACE = 10;
    const topOf = (x: number, z: number): number => (x >= 16 ? 3 : x >= 8 && z >= 8 && z < 16 ? 6 : 12);
    const s = createWorldStore(grid);
    for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < topOf(x, z); y++) s.setVoxel(x, y, z, { material: ROCK, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
    const bricks = farBricksFromFaces(grid, s, [0, 0, 0], 1);
    const ch: FarLiquidChannel = { edge: 32, height: new Uint8Array(1024), material: new Uint16Array(1024), depth: new Uint8Array(1024).fill(FAR_LIQUID_DEPTH_NONE) };
    for (let x = 8; x < 16; x++) for (let z = 8; z < 16; z++) {
      ch.height[z * 32 + x] = SURFACE * FAR_LIQUID_HEIGHT_STEPS;
      ch.material[z * 32 + x] = WATER;
    }
    const plain = farLiquidRects(ch);
    expect(Array.from(farLiquidBankRects(plain, ch, (x, y, z) => farBricksInside(bricks, [x, y, z])))).toEqual(Array.from(plain));
  });
});
