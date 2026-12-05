/**
 * The light volume's update spread over a workgroup (the cells holding light
 * listed, a face's rays dealt round four lanes of each, summed in the
 * workgroup) against the layout it replaced (one thread a cell and face casting its rays in turn), on the
 * town's real derived bricks: the CPU twin of each layout casts the face's
 * rays as the GPU casts them (the cell's jitter, the brick's sequence) through
 * the update's CPU model of a ray, and the two estimates are the same face
 * for face; the WGSL carries the layout the twin models.
 */
import { describe, expect, it } from 'vitest';

import { volumeCellHolds } from '../../packages/three-adapter/src/voxel-light-volume-layout';
import { VOLUME_RAY_LANES, VOLUME_RAY_STEP, VOLUME_WORKGROUP, volumeHeldCells, volumeLaneOf, volumeLaneRays, volumeRayUv, volumeSerialRaySum, volumeWorkgroupSums } from '../../packages/three-adapter/src/voxel-light-volume-lanes';
import { volumeFaceDirection, volumeRayRadiance, type VolumeHeldLight, type VolumeLightWorld } from '../../packages/three-adapter/src/voxel-light-volume-reference';
import { volumeUpdateWgsl } from '../../packages/three-adapter/src/voxel-light-volume-wgsl';
import { walkWorld } from './walk-world';
import { townWorld } from './worlds';

const fract = (x: number): number => x - Math.floor(x);

describe("the light volume update's wide layout", () => {
  it('deals every ray of a holding cell to exactly one lane, every invocation to one cell and lane, and the WGSL does the same', () => {
    expect(VOLUME_WORKGROUP).toBe(64 * VOLUME_RAY_LANES);
    const seen = new Set<string>();
    for (let lid = 0; lid < VOLUME_WORKGROUP; lid++) {
      const { slot, lane } = volumeLaneOf(lid);
      expect(slot).toBeLessThan(64);
      expect(lane).toBeLessThan(VOLUME_RAY_LANES);
      seen.add(`${slot},${lane}`);
    }
    expect(seen.size).toBe(VOLUME_WORKGROUP);
    for (let rays = 1; rays <= 13; rays++) {
      const cast = Array.from({ length: VOLUME_RAY_LANES }, (_, lane) => volumeLaneRays(lane, rays)).flat().sort((a, b) => a - b);
      expect(cast).toEqual(Array.from({ length: rays }, (_, r) => r));
    }
    // The list of holding cells: in cell order, each cell's place its count of holding cells before it.
    const holds = Array.from({ length: 64 }, (_, i) => i % 3 === 0 || i === 7);
    const { cells, rank } = volumeHeldCells(holds);
    expect(cells).toEqual(holds.flatMap((h, i) => (h ? [i] : [])));
    for (const [k, cell] of cells.entries()) expect(rank[cell]).toBe(k);
    for (const [areas, glow] of [[false, false], [true, true]] as const) {
      const w = volumeUpdateWgsl(areas, glow);
      expect(w).toContain(`var<workgroup> lane_sums: array<vec3<f32>, ${VOLUME_WORKGROUP}>;`);
      expect(w).toContain(`@compute @workgroup_size(${VOLUME_WORKGROUP})\nfn main(`);
      // The list: a cell's place is the count of holding cells before it; the holding cells in cell order.
      expect(w).toContain('for (var k = 0u; k < lid; k++) { rank = rank + cell_holds[k]; }');
      expect(w).toContain('if (cell_holds[lid] != 0u) { held_cells[rank] = lid; }');
      expect(w).toContain('if (lid == 63u) { held_count = rank + cell_holds[lid]; }');
      expect(w).toContain(`let slot = lid / ${VOLUME_RAY_LANES}u;\n  let lane = lid % ${VOLUME_RAY_LANES}u;`);
      expect(w).toContain('if (slot < held_count) {\n    let c = brick_cell(b.xyz, held_cells[slot]);');
      expect(w).toContain(`for (var r = lane; r < rays; r += ${VOLUME_RAY_LANES}u) {`);
      expect(w).toContain('let k = f32(u32(info.y) * rays + r);');
      expect(w).toContain(`let u = fract(j + k * vec2<f32>(${VOLUME_RAY_STEP[0]}, ${VOLUME_RAY_STEP[1]}));`);
      expect(w).toContain('lane_sums[lid] = part;\n  workgroupBarrier();');
      expect(w).toContain(`let first = cell_rank[cell] * ${VOLUME_RAY_LANES}u;\n  var sum = lane_sums[first];\n  for (var k = 1u; k < ${VOLUME_RAY_LANES}u; k++) { sum = sum + lane_sums[first + k]; }`);
      // The jitter's hash as the twin's (volumeRayHash).
      expect(w).toContain('var h = (bitcast<u32>(c.x) * 0x9e3779b1u) ^ (bitcast<u32>(c.y) * 0x85ebca77u) ^ (bitcast<u32>(c.z) * 0xc2b2ae3du) ^ (f * 0x27d4eb2fu);');
      // A workgroup that returns before the last barrier does so as a whole (its brick past the list); five barriers
      // (the cells, the sun's candidates, a pick's round, the picks counted, the lanes).
      const main = w.slice(w.indexOf('fn main('));
      const before = main.slice(0, main.lastIndexOf('workgroupBarrier'));
      expect(before.match(/return;/g)).toHaveLength(1);
      expect(main.match(/workgroupBarrier\(\);/g)).toHaveLength(5);
    }
  });

  it("gives each face of the town's bricks the same estimate as one thread a face did, from the same rays", () => {
    const world = townWorld({ footprint: 512 });
    const w = walkWorld(world, [-1, -1, -1], [1, 1, 1], [8, 0, 8]);
    const src = w.source();
    const sun = [-0.36, 0.89, 0.27];
    const l = Math.hypot(sun[0]!, sun[1]!, sun[2]!);
    const lw: VolumeLightWorld = {
      src,
      // A brighter sky above than below (its constant and y terms), a sun at noon.
      sky: [2, 2, 2.4, 0.8, 0.8, 1.2, 0, 0, 0, 0, 0, 0],
      sun: [sun[0]! / l, sun[1]! / l, sun[2]! / l, 1, 1.2, 1.2, 1.2],
      lamps: new Float32Array(0),
      lampCount: 0,
      albedo: (air, face) => [0.3 + 0.05 * face, 0.4, 0.2 + 0.1 * ((air[0]! + air[2]!) & 3)],
    };
    // The volume's own light at a hit (bounces read it): a field that differs cell to cell and face to face.
    const held: VolumeHeldLight = (air, face) => [0.05 * (1 + ((air[0]! * 7 + air[1]! * 3 + air[2]!) & 7)), 0.04 * (1 + face), 0.1];
    // Level-0 bricks of the box holding light (the town's houses, rooms and street), every fourth one.
    const bricks: number[][] = [];
    let n = 0;
    for (let bx = -8; bx < 16; bx++) for (let bz = -8; bz < 16; bz++) for (let by = 0; by < 12; by++) {
      let any = false;
      for (let i = 0; i < 64 && !any; i++) any = volumeCellHolds(src, bx * 4 + (i & 3), by * 4 + ((i >> 2) & 3), bz * 4 + (i >> 4));
      if (any && n++ % 4 === 0) bricks.push([bx, by, bz]);
    }
    expect(bricks.length).toBeGreaterThan(40);
    const picked = bricks.filter((_, i) => i % Math.ceil(bricks.length / 24) === 0);
    let faces = 0;
    let lit = 0;
    let holding = 0;
    for (const rays of [4, 6]) {
      for (const [k, b] of picked.entries()) {
        // The brick's count of updates so far (its place in the sequence): a different one a brick.
        const samples = 3 + k * 5;
        const cs = Array.from({ length: 64 }, (_, cell) => [b[0]! * 4 + (cell & 3), b[1]! * 4 + ((cell >> 2) & 3), b[2]! * 4 + (cell >> 4)]);
        const holds = cs.map((c) => volumeCellHolds(src, c[0]!, c[1]!, c[2]!));
        holding += holds.filter((h) => h).length;
        for (let face = 0; face < 6; face++) {
          const cast: string[] = [];
          const memo = new Map<string, readonly number[]>();
          // Ray r of a cell as the GPU casts it: its (u, v) from the cell's jitter and the brick's sequence, its area-light point.
          const radiance = (cell: number, r: number): readonly number[] => {
            const key = `${cell}:${r}`;
            cast.push(key);
            const had = memo.get(key);
            if (had !== undefined) return had;
            const c = cs[cell]!;
            const [u, v] = volumeRayUv(c, face, 0, samples, rays, r);
            const got = volumeRayRadiance(lw, c.map((x) => (x + 0.5) * 0.5), volumeFaceDirection(face, u, v), 24, held, [fract(v + 0.3819660113), fract(u + 0.6180339887)], 48);
            memo.set(key, got);
            return got;
          };
          const serial = holds.map((h, cell) => (h ? volumeSerialRaySum(rays, (r) => radiance(cell, r)) : null));
          const castSerial = cast.splice(0).sort();
          const wide = volumeWorkgroupSums(holds, rays, radiance);
          // The same rays, each once, and none for a cell holding no light.
          expect(cast.sort()).toEqual(castSerial);
          expect(castSerial).toHaveLength(holds.filter((h) => h).length * rays);
          for (let cell = 0; cell < 64; cell++) {
            const s0 = serial[cell];
            const w0 = wide[cell];
            if (s0 === null || s0 === undefined) {
              expect(w0).toBeNull();
              continue;
            }
            for (let ch = 0; ch < 3; ch++) expect(Math.abs(w0![ch]! - s0[ch]!), `brick ${b} cell ${cell} face ${face}`).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(s0[ch]!)));
            faces++;
            if (s0[0] > 0) lit++;
          }
        }
      }
    }
    console.log(`[light lanes] ${picked.length} bricks of ${bricks.length}, ${faces} faces compared, ${lit} lit, ${((100 * holding) / (2 * 64 * picked.length)).toFixed(1)} % of their cells hold light`);
    expect(faces).toBeGreaterThan(1000);
    expect(lit).toBeGreaterThan(faces / 2);
  });
});
