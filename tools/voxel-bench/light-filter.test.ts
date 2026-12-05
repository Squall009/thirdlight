/**
 * The light volume update's same-face filter on the town's real derived bricks: the CPU twin of the workgroup's tile
 * (voxel-light-volume-filter.ts: the brick's cells and the ring round it across the face's axis, each with its
 * backing and cover, read by each holding cell for its four neighbours) counts, for every face of level-0 and coarse
 * bricks, exactly the neighbours the update's Node model counts cell by cell (holding light, a solid behind their face
 * where the cell has one, on its side of the cover). The WGSL carries each step the twin models.
 */
import { describe, expect, it } from 'vitest';

import { VOLUME_FILTER_RING, VOLUME_FILTER_TILE, VOLUME_FILTER_WGSL, volumeFaceBack, volumeFilterAxes, volumeFilterRingCell, volumeFilterTakes, volumeFilterTileIndex, volumeWorkgroupFilterTakes, type VolumeFilterSide } from '../../packages/three-adapter/src/voxel-light-volume-filter';
import { volumeCoarseSolid, volumeLevelCellHolds } from '../../packages/three-adapter/src/voxel-light-volume-layout';
import { VolumeUpdateModel, volumeSunWorldOf, type VolumeLightWorld } from '../../packages/three-adapter/src/voxel-light-volume-reference';
import { volumeSunCovered } from '../../packages/three-adapter/src/voxel-light-volume-sun';
import { volumeUpdateWgsl } from '../../packages/three-adapter/src/voxel-light-volume-wgsl';
import { walkWorld } from './walk-world';
import { townWorld } from './worlds';

const REACH = 24;

describe("the light volume update's filter", () => {
  it('the WGSL fills the tile from the brick and its ring, filters every level and reads the tile for each neighbour', () => {
    for (const [areas, glow] of [[false, false], [true, true]] as const) {
      const w = volumeUpdateWgsl(areas, glow);
      expect(w).toContain(VOLUME_FILTER_WGSL);
      expect(w).toContain(`var<workgroup> filter_tile: array<u32, ${VOLUME_FILTER_TILE}>;`);
      // The share from the list (none at a brick's first update), the face's back.
      expect(w).toContain('let filtering = bitcast<f32>(info.w) > 0.0;');
      expect(w).toContain("back[axis] = select(-1, 1, (face & 1u) == 1u);");
      // The brick's cells: cover where they aim or filter, their entry (backing, cover) at their place.
      expect(w).toContain('let stops = params.levels.w != 0u;');
      expect(w).toContain('if (holds && (aim || (filtering && stops))) { cover = select(0u, 1u, sun_covered(level, c)); }');
      expect(w).toContain('if (holds && filtering) { entry = select(1u, filter_entry(volume_level_solid(level, c + back), cover == 1u), stops); }');
      expect(w).toContain('filter_tile[filter_tile_index(c - b.xyz * 4, axis)] = entry;');
      // The ring's cells by the threads after them, only where they hold light at this face.
      expect(w).toContain(`} else if (lid < ${64 + VOLUME_FILTER_RING}u) {\n    let l = filter_ring_cell(lid - 64u, axis);`);
      expect(w).toContain('if (filtering && volume_level_word(level, c, face) != 0u) {\n      entry = 1u;\n      if (stops) { entry = filter_entry(volume_level_solid(level, c + back), sun_covered(level, c)); }');
      // Every level filtered; a neighbour counts where its entry is the cell's own and it holds a word.
      expect(w).not.toContain('if (level == 0u && share > 0.0) {');
      expect(w).toContain('if (share > 0.0) {\n    let l = c - b.xyz * 4;\n    let mine = filter_tile[filter_tile_index(l, axis)];');
      expect(w).toContain('if (filter_tile[filter_tile_index(l + d, axis)] != mine) { continue; }\n      let w = volume_level_word(level, c + d, face);');
      expect(w).toContain('v = max(v + share * (nsum - nn * was) / (1.0 + share * nn), vec3<f32>(0.0));');
      // The barriers stay five and in uniform control (the tile is filled before the first).
      const main = w.slice(w.indexOf('fn main('));
      expect(main.slice(0, main.lastIndexOf('workgroupBarrier')).match(/return;/g)).toHaveLength(1);
      expect(main.match(/workgroupBarrier\(\);/g)).toHaveLength(5);
      expect(main.indexOf('filter_tile[filter_tile_index(l, axis)] = entry;')).toBeLessThan(main.indexOf('workgroupBarrier();'));
    }
    // Each coarse level's words read through its own window's index rows.
    expect(VOLUME_FILTER_WGSL).toContain('if (level == 0u) { return volume_word(c, f); }');
    expect(VOLUME_FILTER_WGSL.match(/o = params\.coarse\[\d\]\.xyz;/g)).toHaveLength(3);
    // The ring's 64 cells fill every place a brick cell's neighbour can be, each once; the tile's places are distinct.
    for (let face = 0; face < 6; face++) {
      const [t1, t2] = volumeFilterAxes(face);
      const ring = new Set(Array.from({ length: VOLUME_FILTER_RING }, (_, k) => volumeFilterTileIndex(volumeFilterRingCell(k, face), face)));
      expect(ring.size).toBe(VOLUME_FILTER_RING);
      const needed = new Set<number>();
      for (let cell = 0; cell < 64; cell++) {
        const l = [cell & 3, (cell >> 2) & 3, cell >> 4];
        for (const [t, s] of [[t1, 1], [t1, -1], [t2, 1], [t2, -1]] as const) {
          const n = [...l];
          n[t]! += s;
          if (n[t]! < 0 || n[t]! > 3) needed.add(volumeFilterTileIndex(n, face));
        }
      }
      expect([...needed].sort((a, b) => a - b)).toEqual([...ring].sort((a, b) => a - b));
      for (const i of ring) expect(i).toBeLessThan(VOLUME_FILTER_TILE);
    }
  });

  it("counts for each face of the town's bricks, at level 0 and the coarse levels, the neighbours the model counts cell by cell", () => {
    const world = townWorld({ footprint: 512 });
    const w = walkWorld(world, [-1, -1, -1], [1, 1, 1], [8, 0, 8]);
    const src = w.source();
    const lw: VolumeLightWorld = { src, sky: [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0], sun: [0, 1, 0, 0, 0, 0, 0], lamps: new Float32Array(0), lampCount: 0, albedo: () => [0.5, 0.5, 0.5] };
    const sw = volumeSunWorldOf(lw);
    // The model's own rule at level 0 (its cells' backing and cover), the same rule at a coarse level's cells.
    const model = new VolumeUpdateModel(lw, [0, 0, 0], [0, 0, 0], { rays: 4, reach: REACH, sunReach: 48, filter: true });
    const sideAt = (level: number, c: readonly number[], face: number): VolumeFilterSide => {
      if (level === 0) return model.filterSide(c, face);
      const b = volumeFaceBack(c, face);
      return { backed: volumeCoarseSolid(src, level, b[0], b[1], b[2]), covered: volumeSunCovered(sw, c, REACH, level) };
    };
    const holdsAt = (level: number, c: readonly number[]): boolean => volumeLevelCellHolds(src, level, c[0]!, c[1]!, c[2]!);
    let faces = 0;
    let taken = 0;
    const refused = { backing: 0, cover: 0 };
    for (const [level, range, every] of [[0, [-8, 16, 0, 12], 9], [1, [-4, 8, 0, 6], 5], [2, [-2, 4, 0, 3], 2]] as const) {
      const bricks: number[][] = [];
      let n = 0;
      for (let bx = range[0]; bx < range[1]; bx++) for (let bz = range[0]; bz < range[1]; bz++) for (let by = range[2]; by < range[3]; by++) {
        let any = false;
        let solid = false;
        for (let i = 0; i < 64; i++) {
          const c = [bx * 4 + (i & 3), by * 4 + ((i >> 2) & 3), bz * 4 + (i >> 4)];
          if (holdsAt(level, c)) any = true;
          else solid = true;
        }
        // Bricks that hold light beside something solid: where the stops can matter.
        if (any && solid && n++ % every === 0) bricks.push([bx, by, bz]);
      }
      expect(bricks.length, `level ${level}`).toBeGreaterThan(8);
      for (const b of bricks.slice(0, 16)) for (let face = 0; face < 6; face++) {
        const at = (l: readonly number[]): number[] => l.map((v, k) => b[k]! * 4 + v);
        const holds = Array.from({ length: 64 }, (_, cell) => holdsAt(level, at([cell & 3, (cell >> 2) & 3, cell >> 4])));
        // The ring's cells hold a word where they hold light (every brick round updated).
        const wide = volumeWorkgroupFilterTakes(face, holds, (l) => sideAt(level, at(l), face), (l) => (holdsAt(level, at(l)) ? sideAt(level, at(l), face) : null));
        const [t1, t2] = volumeFilterAxes(face);
        for (let cell = 0; cell < 64; cell++) {
          if (!holds[cell]) {
            expect(wide[cell]).toBeNull();
            continue;
          }
          const l = [cell & 3, (cell >> 2) & 3, cell >> 4];
          const mine = sideAt(level, at(l), face);
          const direct: number[][] = [];
          for (let k = 0; k < 4; k++) {
            const nl = [...l];
            nl[k >= 2 ? t2 : t1]! += (k & 1) === 1 ? -1 : 1;
            if (!holdsAt(level, at(nl))) continue;
            const theirs = sideAt(level, at(nl), face);
            if (volumeFilterTakes(mine, theirs)) direct.push(nl);
            else if (theirs.backed !== mine.backed) refused.backing++;
            else refused.cover++;
          }
          expect(wide[cell], `level ${level} brick ${b} cell ${cell} face ${face}`).toEqual(direct);
          faces++;
          taken += direct.length;
        }
      }
    }
    console.log(`[light filter] ${faces} faces compared, ${taken} neighbours counted, refused ${refused.backing} by backing and ${refused.cover} by cover`);
    expect(faces).toBeGreaterThan(2000);
    expect(taken).toBeGreaterThan(faces);
    expect(refused.backing).toBeGreaterThan(100);
    expect(refused.cover).toBeGreaterThan(10);
  });
});
