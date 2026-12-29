/**
 * A city layer's files made from its maps (city-source.ts): for each region
 * column the city covers, a column grid of its ground (`c.<x>.<z>.vxc`,
 * `CITY_GRID`: each column's surface and material) and region files of its
 * buildings' cells (`r.*`), which the fold puts on that ground.
 *
 * The buildings are laid out whole (city-building.ts, a facade's windows run
 * its whole length) and written a chunk at a time: only the plans of the
 * buildings a region column meets are held, and one chunk's cells. A
 * building's floor row is its level ground rounded to a whole row; the ground
 * under it is set to that row, so a part of a cell never comes up through its
 * floor, and its foundation reaches below the lowest ground beside it.
 */
import { chunksPerRegionSide, cityBuildingColumn, CITY_GRID, columnGridFileName, createDenseChunk, encodeColumnGrid, encodeDenseChunk, HEIGHTMAP_NO_LEVEL, HEIGHTMAP_STEP_M, packRegionChunk, planCityBuilding, regionFileName, valueMaterial, valueRole, valueShape, valueWetness, VOXEL_SIZE_M, WORLD_CELL_MAX_XZ, WORLD_CELL_MAX_Y, WORLD_CELL_MIN_XZ, WORLD_CELL_MIN_Y, WORLD_GRID_ID, writeRegion, type CellBox, type CityBuildingBox, type CityBuildingPlan, type CityMaps, type PlacedColumnTile, type RegionEntry } from '@thirdlight/voxel';
import type { CitySource } from './city-source';
import { heightmapBox, type HeightmapGrid } from './heightmap-write';
import { refuse, type CityReport, type VoxelWorldError } from './voxel-world-answers';
import { zstdCompress } from './voxel-world-files';

/** What a city's write made. */
export interface CityWritten {
  /** The layer's files, by name. */
  readonly names: readonly string[];
  readonly box: CellBox;
  readonly report: CityReport;
}

/** The city's cells in the world: its columns, and from under its lowest ground up to its highest roof. */
function cityBox(c: CitySource, m: CityMaps, metres: (v: number) => number, edge: number): { ok: true; box: CellBox } | { ok: false; error: VoxelWorldError } {
  const { originX, originZ } = c.table;
  let [lo, hi] = [Infinity, -Infinity];
  for (const v of c.ground) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  const box = heightmapBox({ minX: originX, maxX: originX + c.width - 1, minZ: originZ, maxZ: originZ + c.height - 1 }, { min: metres(lo), max: metres(hi) }, edge);
  let maxY = box.maxY;
  for (let k = 0; k < c.ids.length; k++) if (c.ids[k] !== 0) maxY = Math.max(maxY, m.floors[c.ids[k]!]! + c.roofs[k]! - 1);
  if (box.minX < WORLD_CELL_MIN_XZ || box.minZ < WORLD_CELL_MIN_XZ || box.maxX > WORLD_CELL_MAX_XZ || box.maxZ > WORLD_CELL_MAX_XZ || box.minY < WORLD_CELL_MIN_Y || maxY > WORLD_CELL_MAX_Y) {
    return refuse('city_invalid', 'validation', `the city's ${c.width * VOXEL_SIZE_M} × ${c.height * VOXEL_SIZE_M} m from [${originX * VOXEL_SIZE_M}, ${originZ * VOXEL_SIZE_M}], ${box.minY * VOXEL_SIZE_M} … ${(maxY + 1) * VOXEL_SIZE_M} m high, leaves the world's cells`, '/args/folder');
  }
  return { ok: true, box: { ...box, maxY } };
}

/** Each building's columns' box, by number, and the lowest ground beside it. */
function footprints(c: CitySource, metres: (v: number) => number): { boxes: Map<number, CityBuildingBox>; lowest: Map<number, number> } {
  const boxes = new Map<number, CityBuildingBox>();
  const lowest = new Map<number, number>();
  const { width: w, height: h, ids, ground } = c;
  for (let z = 0; z < h; z++) {
    for (let x = 0; x < w; x++) {
      const k = z * w + x;
      const id = ids[k]!;
      if (id === 0) continue;
      const b = boxes.get(id);
      if (b === undefined || x < b.x0 || x > b.x1 || z > b.z1) boxes.set(id, b === undefined ? { x0: x, z0: z, x1: x, z1: z } : { x0: Math.min(b.x0, x), z0: b.z0, x1: Math.max(b.x1, x), z1: z });
      for (const [n, there] of [[k - 1, x > 0], [k + 1, x < w - 1], [k - w, z > 0], [k + w, z < h - 1]] as const) {
        if (there && ids[n] !== id) lowest.set(id, Math.min(lowest.get(id) ?? Infinity, metres(ground[n]!)));
      }
    }
  }
  return { boxes, lowest };
}

/** Writes a checked city into the files of layer `layerId`, each handed to `put`. */
export function writeCity(g: HeightmapGrid, layerId: number, c: CitySource, put: (name: string, bytes: Uint8Array) => void): { ok: true; written: CityWritten } | { ok: false; error: VoxelWorldError } {
  const { table, width, height, ids } = c;
  const { originX, originZ } = table;
  const metres = (v: number): number => Math.round((v * table.ground.metresPerUnit + table.ground.offset) / HEIGHTMAP_STEP_M) * HEIGHTMAP_STEP_M;
  const { boxes, lowest } = footprints(c, metres);
  const floors = new Int32Array(c.under.length);
  const foundations = new Int32Array(c.under.length);
  for (const id of boxes.keys()) {
    const ground = metres(c.under[id]!);
    floors[id] = Math.round(ground / VOXEL_SIZE_M);
    foundations[id] = Math.min(floors[id]!, Math.floor(Math.min(ground, lowest.get(id) ?? Infinity) / VOXEL_SIZE_M)) - 1;
  }
  const maps: CityMaps = { width, height, ids, roofs: c.roofs, floors, foundations, road: (k) => table.roads.has(c.surface[k]!) };
  const at = cityBox(c, maps, metres, g.grid.edge);
  if (!at.ok) return at;
  const { box } = at;

  const E = g.grid.edge;
  const { shift } = g.grid;
  const side = chunksPerRegionSide(g.grid, g.footprint);
  const F = g.footprint;
  const names: string[] = [];
  const write = (name: string, bytes: Uint8Array): void => {
    put(name, bytes);
    names.push(name);
  };
  const plans = new Map<number, CityBuildingPlan>();
  const seen = new Set<number>();
  const counts = { open: 0, doors: 0, stairs: 0, withoutDoor: [] as number[], withoutStairs: [] as number[] };
  let cells = 0;
  const planOf = (id: number): CityBuildingPlan => {
    let p = plans.get(id);
    if (p !== undefined) return p;
    const b = table.buildings.get(id)!;
    plans.set(id, (p = planCityBuilding(maps, { id, style: table.styles.get(b.style)!, open: b.open, door: b.door }, boxes.get(id)!)));
    if (!b.open || seen.has(id)) return p;
    seen.add(id);
    counts.open++;
    if (p.door.length > 0) counts.doors++;
    else counts.withoutDoor.push(id);
    if (!p.stairs) counts.withoutStairs.push(id);
    else if (p.steps.size > 0) counts.stairs++;
    return p;
  };
  const values = new Uint32Array(g.grid.cellsPerChunk);
  const dense = createDenseChunk(g.grid);
  for (let rz = Math.floor(box.minZ / F); rz <= Math.floor(box.maxZ / F); rz++) {
    for (let rx = Math.floor(box.minX / F); rx <= Math.floor(box.maxX / F); rx++) {
      // The plans of buildings this region column's neighbours along x share are kept; the rest go.
      for (const id of plans.keys()) if (boxes.get(id)!.x1 + originX < rx * F) plans.delete(id);
      const tiles: PlacedColumnTile[] = [];
      const entries = new Map<number, RegionEntry[]>();
      for (let tz = 0; tz < side; tz++) {
        for (let tx = 0; tx < side; tx++) {
          const [cx, cz] = [rx * side + tx, rz * side + tz];
          const x0 = cx * E - originX;
          const z0 = cz * E - originZ;
          if (x0 + E <= 0 || z0 + E <= 0 || x0 >= width || z0 >= height) continue;
          const level = new Int32Array(E * E).fill(HEIGHTMAP_NO_LEVEL);
          const material = new Uint16Array(E * E);
          let [low, high] = [Infinity, -Infinity];
          for (let z = Math.max(0, z0); z < Math.min(height, z0 + E); z++) {
            for (let x = Math.max(0, x0); x < Math.min(width, x0 + E); x++) {
              const k = z * width + x;
              const id = ids[k]!;
              const i = (z - z0) * E + x - x0;
              level[i] = Math.round((id === 0 ? metres(c.ground[k]!) : floors[id]! * VOXEL_SIZE_M) / HEIGHTMAP_STEP_M);
              material[i] = table.surfaces.get(c.surface[k]!)!;
              if (id === 0) continue;
              low = Math.min(low, foundations[id]!);
              high = Math.max(high, floors[id]! + c.roofs[k]! - 1);
            }
          }
          tiles.push({ tx, tz, tile: { kind: 'samples', channels: [level, material] } });
          for (let cy = Math.floor(low / E); cy <= Math.floor(high / E); cy++) {
            values.fill(0);
            let held = 0;
            for (let z = Math.max(0, z0); z < Math.min(height, z0 + E); z++) {
              for (let x = Math.max(0, x0); x < Math.min(width, x0 + E); x++) {
                const id = ids[z * width + x]!;
                if (id !== 0) held += cityBuildingColumn(maps, planOf(id), x, z, cy * E, E, values, (((x - x0) << shift) | (z - z0)) << shift);
              }
            }
            if (held === 0) continue;
            cells += held;
            for (let i = 0; i < values.length; i++) {
              const v = values[i]!;
              dense.material[i] = valueMaterial(v);
              dense.role[i] = valueRole(v);
              dense.shape[i] = valueShape(v);
              dense.wetness[i] = valueWetness(v);
            }
            const ry = g.layout === 'stacked' ? Math.floor(cy / side) : 0;
            const list = entries.get(ry) ?? [];
            entries.set(ry, list);
            list.push(packRegionChunk(g.grid, cx, cy, cz, encodeDenseChunk(g.grid, dense)!, 'zstd', zstdCompress));
          }
        }
      }
      const grid = encodeColumnGrid({ worldId: g.worldId, layerId, rx, rz, edge: E, footprint: F, form: CITY_GRID }, tiles, zstdCompress);
      if (grid !== null) write(columnGridFileName('c', rx, rz), grid);
      for (const [ry, list] of entries) write(regionFileName(g.layout, rx, ry, rz), writeRegion({ worldId: g.worldId, gridId: WORLD_GRID_ID, layout: g.layout, grid: g.grid, footprint: F, rx, ry, rz, compressor: 'zstd' }, list));
    }
    plans.clear();
  }
  return { ok: true, written: { names: names.sort(), box, report: { width, height, buildings: boxes.size, ...counts, cells } } };
}
