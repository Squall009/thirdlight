/**
 * The light volume's update spread over a workgroup (a face's rays dealt round
 * four lanes of each cell, summed in the workgroup) against the layout it
 * replaced (one thread a cell and face casting its rays in turn), on the
 * town's real derived bricks: the CPU twin of each layout casts the face's
 * rays as the GPU casts them (the cell's jitter, the brick's sequence) through
 * the update's CPU model of a ray, and the two estimates are the same face
 * for face; the WGSL carries the layout the twin models.
 */
import { describe, expect, it } from 'vitest';

import { volumeCellHolds } from '../../packages/three-adapter/src/voxel-light-volume-layout';
import { VOLUME_RAY_LANES, VOLUME_RAY_STEP, VOLUME_WORKGROUP, volumeLaneOf, volumeLaneRays, volumeRayUv, volumeSerialRaySum, volumeWideRaySum } from '../../packages/three-adapter/src/voxel-light-volume-lanes';
import { volumeFaceDirection, volumeRayRadiance, type VolumeHeldLight, type VolumeLightWorld } from '../../packages/three-adapter/src/voxel-light-volume-reference';
import { volumeUpdateWgsl } from '../../packages/three-adapter/src/voxel-light-volume-wgsl';
import { walkWorld } from './walk-world';
import { townWorld } from './worlds';

const fract = (x: number): number => x - Math.floor(x);

describe("the light volume update's wide layout", () => {
  it('deals every ray of a face to exactly one lane, every invocation to one cell and lane, and the WGSL does the same', () => {
    expect(VOLUME_WORKGROUP).toBe(64 * VOLUME_RAY_LANES);
    const seen = new Set<string>();
    for (let lid = 0; lid < VOLUME_WORKGROUP; lid++) {
      const { cell, lane } = volumeLaneOf(lid);
      expect(cell).toBeLessThan(64);
      expect(lane).toBeLessThan(VOLUME_RAY_LANES);
      seen.add(`${cell},${lane}`);
    }
    expect(seen.size).toBe(VOLUME_WORKGROUP);
    for (let rays = 1; rays <= 13; rays++) {
      const cast = Array.from({ length: VOLUME_RAY_LANES }, (_, lane) => volumeLaneRays(lane, rays)).flat().sort((a, b) => a - b);
      expect(cast).toEqual(Array.from({ length: rays }, (_, r) => r));
    }
    for (const [areas, glow] of [[false, false], [true, true]] as const) {
      const w = volumeUpdateWgsl(areas, glow);
      expect(w).toContain(`var<workgroup> lane_sums: array<vec3<f32>, ${VOLUME_WORKGROUP}>;`);
      expect(w).toContain(`@compute @workgroup_size(${VOLUME_WORKGROUP})\nfn main(`);
      expect(w).toContain('let cell = lid % 64u;');
      expect(w).toContain('let lane = lid / 64u;');
      expect(w).toContain(`for (var r = lane; r < rays; r += ${VOLUME_RAY_LANES}u) {`);
      expect(w).toContain('let k = f32(u32(info.y) * rays + r);');
      expect(w).toContain(`let u = fract(j + k * vec2<f32>(${VOLUME_RAY_STEP[0]}, ${VOLUME_RAY_STEP[1]}));`);
      expect(w).toContain('lane_sums[lid] = part;\n  workgroupBarrier();\n  if (lane != 0u) { return; }');
      expect(w).toContain(`var sum = lane_sums[cell];\n  for (var k = 1u; k < ${VOLUME_RAY_LANES}u; k++) { sum = sum + lane_sums[cell + k * 64u]; }`);
      // The jitter's hash as the twin's (volumeRayHash).
      expect(w).toContain('var h = (bitcast<u32>(c.x) * 0x9e3779b1u) ^ (bitcast<u32>(c.y) * 0x85ebca77u) ^ (bitcast<u32>(c.z) * 0xc2b2ae3du) ^ (f * 0x27d4eb2fu);');
      // A workgroup that returns before the barrier does so as a whole (its brick past the list).
      const main = w.slice(w.indexOf('fn main('));
      expect(main.slice(0, main.indexOf('workgroupBarrier')).match(/return;/g)).toHaveLength(1);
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
    for (const rays of [4, 6]) {
      for (const [k, b] of picked.entries()) {
        // The brick's count of updates so far (its place in the sequence): a different one a brick.
        const samples = 3 + k * 5;
        for (let cell = 0; cell < 64; cell++) {
          const c = [b[0]! * 4 + (cell & 3), b[1]! * 4 + ((cell >> 2) & 3), b[2]! * 4 + (cell >> 4)];
          if (!volumeCellHolds(src, c[0]!, c[1]!, c[2]!)) continue;
          const p = c.map((v) => (v + 0.5) * 0.5);
          for (let face = 0; face < 6; face++) {
            const cast: number[] = [];
            const memo = new Map<number, readonly number[]>();
            // Ray r as the GPU casts it: its (u, v) from the cell's jitter and the brick's sequence, its area-light point.
            const radiance = (r: number): readonly number[] => {
              cast.push(r);
              const had = memo.get(r);
              if (had !== undefined) return had;
              const [u, v] = volumeRayUv(c, face, 0, samples, rays, r);
              const got = volumeRayRadiance(lw, p, volumeFaceDirection(face, u, v), 24, held, [fract(v + 0.3819660113), fract(u + 0.6180339887)], 48);
              memo.set(r, got);
              return got;
            };
            const serial = volumeSerialRaySum(rays, radiance);
            const castSerial = cast.splice(0).sort((a, b2) => a - b2);
            const wide = volumeWideRaySum(rays, radiance);
            expect(cast.sort((a, b2) => a - b2)).toEqual(castSerial);
            for (let ch = 0; ch < 3; ch++) expect(Math.abs(wide[ch]! - serial[ch]!), `brick ${b} cell ${c} face ${face}`).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(serial[ch]!)));
            faces++;
            if (serial[0] > 0) lit++;
            if (memo.size !== rays) throw new Error('every ray cast');
          }
        }
      }
    }
    console.log(`[light lanes] ${picked.length} bricks of ${bricks.length}, ${faces} faces compared, ${lit} lit`);
    expect(faces).toBeGreaterThan(1000);
    expect(lit).toBeGreaterThan(faces / 2);
  });
});
