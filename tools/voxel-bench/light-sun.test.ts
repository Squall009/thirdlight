/**
 * The light volume's update with the sun's first bounce aimed at its source, on the town's real derived bricks: the
 * CPU twin's sun records and picks (voxel-light-volume-sun.ts) feed both a face's estimate as one thread would make
 * it (its rays in turn taking no sun on a picked face, under cover one ray more aimed at the picks) and as the
 * workgroup makes it (the rays dealt round the lanes, the aimed one on the lane after the last ray's); the two are the
 * same face for face. The WGSL carries each step the twin models.
 */
import { describe, expect, it } from 'vitest';

import { volumeCellHolds } from '../../packages/three-adapter/src/voxel-light-volume-layout';
import { volumeAimLane, volumeRayUv, volumeWorkgroupEstimates } from '../../packages/three-adapter/src/voxel-light-volume-lanes';
import { volumeFaceDirection, volumeRayRadiance, volumeSunWorldOf, type VolumeHeldLight, type VolumeLightWorld } from '../../packages/three-adapter/src/voxel-light-volume-reference';
import { VOLUME_SUN_CANDIDATES, VOLUME_SUN_PICKS, VOLUME_SUN_REACH_BRICKS, VOLUME_SUN_RECORDS, volumeSunAimed, volumeSunCovered, volumeSunPicked, volumeSunAimNumbers, volumeSunPicks, volumeSunRecord, type VolumeSunPick } from '../../packages/three-adapter/src/voxel-light-volume-sun';
import { VOLUME_SUN_WGSL } from '../../packages/three-adapter/src/voxel-light-volume-sun-wgsl';
import { volumeUpdateWgsl } from '../../packages/three-adapter/src/voxel-light-volume-wgsl';
import { walkWorld } from './walk-world';
import { townWorld } from './worlds';

const fract = (x: number): number => x - Math.floor(x);
const f32 = Math.fround;

describe("the light volume update's aimed sun ray", () => {
  it('the WGSL carries the records, the picks, the aimed ray and the rays leaving a pick its sun', () => {
    for (const [areas, glow] of [[false, false], [true, true]] as const) {
      const w = volumeUpdateWgsl(areas, glow);
      expect(w).toContain(VOLUME_SUN_WGSL);
      expect(w).toContain('@group(0) @binding(11) var<storage, read_write> sun_records: array<vec4<u32>>;');
      // Each level-0 brick under the sun aims (unless the comparison flag says not); its face toward the sun writes the
      // axis's record of the faces under cover.
      expect(w).toContain('let aim = level == 0u && params.sun_dir.w > 0.5 && params.levels.z != 0u;');
      expect(w).toContain('let writes = level == 0u && (face & 1u) == select(0u, 1u, params.sun_dir[axis] < 0.0);');
      expect(w).toContain('if (holds && (aim || (filtering && stops))) { cover = select(0u, 1u, sun_covered(level, c)); }');
      expect(w).toContain('if (writes && holds) { part = sun_face(c, face, cover == 1u); }');
      expect(VOLUME_SUN_WGSL).toContain('if (!covered || params.sun_dir.w <= 0.5 || !(ns > 0.0) || !volume_solid(back)) {');
      expect(w).toContain('if (best < 4u) { rec = vec4<u32>(mask[best] | (best << 16u) | ((face & 1u) << 18u), bitcast<vec3<u32>>(power[best])); }');
      expect(w).toContain('sun_records[u32(b.w) * SUN_RECORDS + axis] = rec;');
      // Two candidates a thread, weighed for this face, the picks a round at a time.
      expect(w).toContain('let i = lid + j * 256u;');
      expect(w).toContain('mine[j] = sun_pack(sun_weight(rec, nb, u32(o.w), b.xyz, face), i);');
      expect(w).toContain('if (top != 0u) { atomicMax(&sun_best[k], top); }\n    workgroupBarrier();');
      // Under cover one ray more, aimed, on the lane after the last ray's with its own sequence; the rays leave a pick's
      // faces their sun.
      expect(w).toContain('let aims = cell_cover[held_cells[slot]] == 1u && sun_pick_count > 0u;');
      expect(w).toContain('if (lane == rays % 4u) {');
      expect(w).toContain('let ha = hash3(c, face + 40u);');
      expect(w).toContain('let ua = fract(ja + f32(u32(info.y)) * vec2<f32>(0.7548776662, 0.569840291));');
      expect(w).toContain('shot = sun_aimed(origin, face_n, ua.x, fract(ua.yx + vec2<f32>(0.3819660113, 0.6180339887)));');
      expect(w).toContain('part = part + ray_radiance(origin, normalize(d), xi, own, aims);');
      expect(w).toContain('let e = direct_light(hp, n, air, xi, !(aims && sun_picked(air, face))) + volume_light(air, face);');
      expect(w).toContain('if (with_sun && params.sun_dir.w > 0.5 && ns > 0.0) {');
      // The estimate: π × the mean of the rays, plus the aimed ray's light.
      expect(w).toContain('var est = sum * (PI / f32(max(rays, 1u))) + aimed[cell_rank[cell]].xyz;');
      // Every barrier in uniform control: one return before the last (the brick past the list); five (the cells, the
      // candidates, a pick's round, the picks counted, the lanes).
      const main = w.slice(w.indexOf('fn main('));
      expect(main.slice(0, main.lastIndexOf('workgroupBarrier')).match(/return;/g)).toHaveLength(1);
      expect(main.match(/workgroupBarrier\(\);/g)).toHaveLength(5);
      expect(main).toContain('for (var k = 0u; k < SUN_PICKS; k++) {\n    let top = max(mine[0], mine[1]);');
      expect(w.match(/fn glow_form_factor\(/g)).toHaveLength(1);
    }
    // The candidates fit two a thread; their numbers fit the packed word; a slot keeps a record an axis.
    expect(VOLUME_SUN_RECORDS).toBe(3);
    expect(VOLUME_SUN_CANDIDATES).toBeLessThanOrEqual(2 * 256);
    expect(VOLUME_SUN_WGSL).toContain(`const SUN_PICKS: u32 = ${VOLUME_SUN_PICKS}u;`);
    expect(VOLUME_SUN_WGSL).toContain(`const SUN_REACH: i32 = ${VOLUME_SUN_REACH_BRICKS};`);
  });

  it("gives each face of the town's bricks the same estimate from its lanes as one thread casting its rays in turn, with the aimed ray", () => {
    const world = townWorld({ footprint: 512 });
    const w = walkWorld(world, [-1, -1, -1], [1, 1, 1], [8, 0, 8]);
    const src = w.source();
    // A low sun (the window patches and the lit fronts are many) and a sky; colours by cell, as the GPU's are.
    const sun = [-0.62, 0.55, 0.33];
    const l = Math.hypot(sun[0]!, sun[1]!, sun[2]!);
    const lw: VolumeLightWorld = {
      src,
      sky: [2, 2, 2.4, 0.8, 0.8, 1.2, 0, 0, 0, 0, 0, 0],
      sun: [sun[0]! / l, sun[1]! / l, sun[2]! / l, 1, 3, 3, 2.8],
      lamps: new Float32Array(0),
      lampCount: 0,
      albedo: (air) => [0.3 + 0.1 * (air[1]! & 3), 0.4, 0.2 + 0.1 * ((air[0]! + air[2]!) & 3)],
    };
    const sw = volumeSunWorldOf(lw);
    const held: VolumeHeldLight = (air, face) => [0.05 * (1 + ((air[0]! * 7 + air[1]! * 3 + air[2]!) & 7)), 0.04 * (1 + face), 0.1];
    // Bricks of a block of the town holding light (houses, rooms, the street), every third one.
    const holdsIn = (b: readonly number[]): boolean[] => Array.from({ length: 64 }, (_, i) => volumeCellHolds(src, b[0]! * 4 + (i & 3), b[1]! * 4 + ((i >> 2) & 3), b[2]! * 4 + (i >> 4)));
    const bricks: number[][] = [];
    let n = 0;
    for (let bx = 0; bx < 8; bx++) for (let bz = 0; bz < 8; bz++) for (let by = 0; by < 6; by++) if (holdsIn([bx, by, bz]).some((h) => h) && n++ % 3 === 0) bricks.push([bx, by, bz]);
    expect(bricks.length).toBeGreaterThan(12);
    const picked = bricks.filter((_, i) => i % Math.ceil(bricks.length / 12) === 0);
    // Every record the picked bricks' boxes read (each brick with a slot: all kept here), built once.
    const records = new Map<string, Float32Array>();
    const recordOf = (b: readonly number[], axis: number): Float32Array => {
      const k = `${b.join(',')},${axis}`;
      let got = records.get(k);
      if (got === undefined) records.set(k, (got = volumeSunRecord(sw, b, axis * 2 + (lw.sun[axis]! < 0 ? 1 : 0), lw.sun, 48, 24)));
      return got;
    };
    const rays = 4;
    expect(volumeAimLane(rays)).toBe(0);
    let faces = 0;
    let aimedFaces = 0;
    let dropped = 0;
    let pickedRecords = 0;
    for (const [k, b] of picked.entries()) {
      const samples = 2 + k * 7;
      const cs = Array.from({ length: 64 }, (_, cell) => [b[0]! * 4 + (cell & 3), b[1]! * 4 + ((cell >> 2) & 3), b[2]! * 4 + (cell >> 4)]);
      const holds = holdsIn(b);
      const cover = cs.map((c, i) => (holds[i] ? volumeSunCovered(sw, c, 24) : false));
      for (let face = 0; face < 6; face++) {
        const picks = volumeSunPicks(b, face, lw.sun, recordOf);
        pickedRecords += picks.length;
        const n0 = [0, 0, 0];
        n0[face >> 1] = (face & 1) === 1 ? -1 : 1;
        const numbers = (cell: number, r: number): { u: number; v: number; xi: [number, number] } => {
          const [u, v] = volumeRayUv(cs[cell]!, face, 0, samples, rays, r);
          return { u, v, xi: [fract(f32(v + 0.3819660113)), fract(f32(u + 0.6180339887))] };
        };
        // A cell under cover aims at the picks; one open to the sky casts its rays as before.
        const picksOf = (cell: number): VolumeSunPick[] => (cover[cell] ? picks : []);
        const radiance = (cell: number, r: number): readonly number[] => {
          const { u, v, xi } = numbers(cell, r);
          const p = cs[cell]!.map((x) => (x + 0.5) * 0.5);
          const own = picksOf(cell);
          const aimedAt = own.length > 0 ? (air: readonly number[], f: number): boolean => {
            const hit = volumeSunPicked(own, air, f);
            if (hit) dropped++;
            return hit;
          } : undefined;
          return volumeRayRadiance(lw, p, volumeFaceDirection(face, u, v), 24, held, xi, 48, undefined, aimedAt);
        };
        const aimed = (cell: number): readonly number[] | null => {
          const own = picksOf(cell);
          if (own.length === 0) return null;
          const { pick, xi } = volumeSunAimNumbers(cs[cell]!, face, samples);
          return volumeSunAimed(cs[cell]!.map((x) => (x + 0.5) * 0.5), n0, own, pick, xi, sw.pass);
        };
        // One thread a face: the rays in turn, then the aimed ray.
        const serial = holds.map((h, cell) => {
          if (!h) return null;
          let sum = [0, 0, 0];
          for (let r = 0; r < rays; r++) {
            const got = radiance(cell, r);
            sum = sum.map((s, ch) => f32(s + got[ch]!));
          }
          const shot = aimed(cell);
          const scale = f32(Math.PI / rays);
          return sum.map((s, ch) => f32(f32(s * scale) + (shot?.[ch] ?? 0)));
        });
        const wide = volumeWorkgroupEstimates(holds, rays, radiance, aimed);
        for (let cell = 0; cell < 64; cell++) {
          const s0 = serial[cell];
          const w0 = wide[cell];
          if (s0 === null || s0 === undefined) {
            expect(w0).toBeNull();
            continue;
          }
          for (let ch = 0; ch < 3; ch++) expect(Math.abs(w0![ch]! - s0[ch]!), `brick ${b} cell ${cell} face ${face}`).toBeLessThanOrEqual(1e-5 * Math.max(1, Math.abs(s0[ch]!)));
          faces++;
          if (aimed(cell) !== null) aimedFaces++;
        }
      }
    }
    console.log(`[light sun] ${picked.length} bricks, ${faces} faces compared, ${aimedFaces} with the aimed ray, ${pickedRecords} picks, ${dropped} hits leaving their sun to it, ${records.size} records built`);
    expect(faces).toBeGreaterThan(1000);
    expect(aimedFaces).toBeGreaterThan(faces / 10);
    expect(dropped).toBeGreaterThan(0);
  }, 120_000);
});
