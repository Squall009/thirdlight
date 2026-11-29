/**
 * A voxel world's large plants, where they are drawn: each species a set of
 * stored copies of its model in the stored scatter's path (stored-scatter.ts,
 * copies-gpu.ts), whose sets are rows of the scene's culled-instance table
 * on WebGPU: each copy's level by the shared screen-size rule with the
 * model's own LOD levels, frustum and depth culled in compute. A plant is no
 * scene object here either: its rows are made from the lists (the generated
 * lists with the overrides applied, `ShippedPlant` by tile), never from
 * entities.
 *
 * **Drawn within the world's detail reach, cut there** as a stamped object's
 * model is (stamped-draw-cut.ts: its reach, `stampedDrawReach`, and its cut,
 * `cutBeyondReach`, one rule): a plant is also cells of the world's prop
 * overlay, which the near mesher draws no face for, so inside the reach its
 * model is what shows; past it the world's coarser levels draw its cells
 * (the mesh rings, then the bricks), a pop with no fade until the rings
 * phase. Only the copies within the reach are handed to the path, a tile's
 * cell at a time, so a forest of a large world holds rows only round the
 * camera, and a tile whose drawn plants did not change is not touched.
 *
 * **A tile's rows are replaced when its list changes**: the Scene view reads
 * the tiles a change's feed names again and hands them here
 * ({@link VoxelPlants.setTiles}); Play reads a world's tiles within the reach
 * of where it is seen from ({@link VoxelPlants.watch}, `@thirdlight/voxel`
 * plant-tiles.ts) and the tiles the feed names again, an export its catalog's
 * world row whole.
 */
import { copyRotation, dressingSpeciesRule, INSTANCE_FLOATS, PLANT_TILE_M, plantTileKey, plantTileOf, type ScatterCell, type ScatterRule, type ShippedPlant, type VoxelCoverTable } from '@thirdlight/project-model';
import { plantTileDistance } from '@thirdlight/voxel';
import { cutBeyondReach } from './stamped-draw-cut';

/** The prefix of the stored scatter's sources voxel worlds' plants are (no object id starts with it). */
export const VOXEL_PLANTS_SOURCE = 'voxel-plants|';

/** What the plants use of the stored copies' path (`StoredScatter`). */
export interface PlantCellSink {
  setCells(id: string, rules: readonly ScatterRule[], cellSize: number, cells: Iterable<readonly [string, ScatterCell | null]>): void;
  remove(id: string): void;
}

/** The rule a species' copies are drawn by, by its dressing's id and its place in the list. */
export const plantRuleId = (dressing: string, species: number): string => `${dressing}~${species}`;

/**
 * The rules a table's large species are drawn by: each species' model as stored copies (its dressing's drawing
 * fields, never ground cover's thinning), named by {@link plantRuleId}.
 */
export function plantSpeciesRules(table: VoxelCoverTable | null): Map<string, ScatterRule> {
  const out = new Map<string, ScatterRule>();
  for (const d of table?.dressings ?? []) {
    d.species.forEach((s, i) => {
      if (s.class !== 'large') return;
      const { cover: _cover, ...rule } = dressingSpeciesRule(s, i);
      void _cover;
      out.set(plantRuleId(d.dressingId, i), { ...rule, id: plantRuleId(d.dressingId, i) });
    });
  }
  return out;
}

/**
 * A tile's drawn plants as stored copies, by rule: each copy its plant's foot, its turn about up and its uniform size
 * (10 floats: place, quaternion, scale), its address its place in the tile's list. A plant of a species the rules lack
 * (its dressing gone, its species no longer large) is not drawn.
 */
export function plantTileCopies(plants: readonly ShippedPlant[], drawn: ReadonlySet<number> | null, rules: ReadonlyMap<string, ScatterRule>): ScatterCell {
  const by = new Map<string, number[]>();
  plants.forEach((p, i) => {
    if (drawn !== null && !drawn.has(i)) return;
    const id = plantRuleId(p.dressing, p.species);
    if (!rules.has(id)) return;
    (by.get(id) ?? by.set(id, []).get(id)!).push(i);
  });
  const cell: ScatterCell = new Map();
  for (const [id, list] of by) {
    const copies = new Float32Array(list.length * INSTANCE_FLOATS);
    const cells = new Int32Array(list.length * 2);
    list.forEach((i, k) => {
      const p = plants[i]!;
      const q = copyRotation(0, 1, 0, 0, p.yaw);
      copies.set([p.at[0], p.at[1], p.at[2], q[0], q[1], q[2], q[3], p.scale, p.scale, p.scale], k * INSTANCE_FLOATS);
      cells[k * 2] = i;
    });
    cell.set(id, { copies, cells, added: new Int32Array(0), erased: new Int32Array(0) });
  }
  return cell;
}

/** The plants drawn and cut at the last update (every world summed): what a test counts. */
export interface VoxelPlantsCounts {
  readonly worlds: number;
  readonly plants: number;
  readonly drawn: number;
  readonly cut: number;
  /** Tiles handed to the path since the start (made or replaced): a tile whose drawn plants stay the same is not. */
  readonly tilesSent: number;
}

interface PlantTile {
  readonly tile: readonly [number, number];
  plants: readonly ShippedPlant[];
  /** The drawn plants as last handed over (their places in the list, joined; null: nothing handed over). */
  sent: string | null;
}

interface PlantWorld {
  readonly tiles: Map<string, PlantTile>;
  /** Where the camera stood at the last update (x, z) and the reach then; null: to be worked out again. */
  at: readonly [number, number, number] | null;
}

/** A move of the camera across the ground (m) that may change which plants are within the reach. */
const RECHECK_M = 0.25;

export class VoxelPlants {
  private readonly worlds = new Map<string, PlantWorld>();
  private rules = new Map<string, ScatterRule>();
  private ruleList: ScatterRule[] = [];
  private counts: VoxelPlantsCounts = { worlds: 0, plants: 0, drawn: 0, cut: 0, tilesSent: 0 };
  private sent = 0;
  /** Told where each world is seen from and its reach whenever that is worked out again (a tile reader follows it). */
  private watcher: ((world: string, x: number, z: number, reach: number | null) => void) | null = null;

  constructor(private readonly sink: PlantCellSink) {}

  /** Whether a stored scatter source is a voxel world's plants. */
  static owns(id: string): boolean {
    return id.startsWith(VOXEL_PLANTS_SOURCE);
  }

  /** What the worlds' materials grow (the build's or the project's dressings): which model each species draws. */
  setTable(table: VoxelCoverTable | null): void {
    const rules = plantSpeciesRules(table);
    const key = JSON.stringify([...rules]);
    if (key === JSON.stringify([...this.rules])) return;
    this.rules = rules;
    this.ruleList = [...rules.values()];
    // Every tile drawn is handed over again with the new rules.
    for (const w of this.worlds.values()) {
      w.at = null;
      for (const t of w.tiles.values()) t.sent = null;
    }
  }

  /** A world's plants, all of them (an export's row, Play's read when the world opens): its tiles replaced. */
  setWorld(world: string, plants: readonly ShippedPlant[]): void {
    const by = new Map<string, { tile: readonly [number, number]; plants: ShippedPlant[] }>();
    for (const p of plants) {
      const tile = plantTileOf(p.at[0], p.at[2]);
      const k = plantTileKey(tile);
      (by.get(k) ?? by.set(k, { tile, plants: [] }).get(k)!).plants.push(p);
    }
    const w = this.world(world);
    for (const k of w.tiles.keys()) if (!by.has(k)) by.set(k, { tile: w.tiles.get(k)!.tile, plants: [] });
    this.setTiles(world, [...by.values()]);
  }

  /** Some tiles of a world, each with its plants now (an empty list: none there): their rows replaced at the next update. */
  setTiles(world: string, tiles: Iterable<{ readonly tile: readonly [number, number]; readonly plants: readonly ShippedPlant[] }>): void {
    const w = this.world(world);
    for (const t of tiles) {
      const k = plantTileKey(t.tile);
      const had = w.tiles.get(k);
      if (had !== undefined && JSON.stringify(had.plants) === JSON.stringify(t.plants)) continue;
      if (had !== undefined) {
        had.plants = t.plants;
        had.sent = had.sent === null ? null : '\u0000';
      } else w.tiles.set(k, { tile: [t.tile[0], t.tile[1]], plants: t.plants, sent: null });
    }
    w.at = null;
  }

  /**
   * Where each world is seen from (x, z) and its reach there (null: no scene draws it), told whenever an update works
   * it out again (the camera moved, the reach or the world's tiles changed): what reads the tiles in reach listens.
   */
  watch(fn: ((world: string, x: number, z: number, reach: number | null) => void) | null): void {
    this.watcher = fn;
    for (const w of this.worlds.values()) w.at = null;
  }

  /** A world's plants go (its draws closed). */
  close(world: string): void {
    if (!this.worlds.delete(world)) return;
    this.sink.remove(`${VOXEL_PLANTS_SOURCE}${world}`);
  }

  private world(name: string): PlantWorld {
    let w = this.worlds.get(name);
    if (w === undefined) this.worlds.set(name, (w = { tiles: new Map(), at: null }));
    return w;
  }

  /**
   * Once a frame: each world's plants within its detail reach (`reachOf`: the world's reach in metres at the quality
   * level drawn, null: no scene draws the world, nothing drawn) of the camera at (x, z), across the ground; the tiles
   * whose drawn plants changed go to the path.
   */
  update(camX: number, camZ: number, reachOf: (world: string) => number | null): void {
    let plants = 0;
    let drawn = 0;
    for (const [name, w] of this.worlds) {
      const reach = reachOf(name) ?? -1;
      let n = 0;
      for (const t of w.tiles.values()) n += t.plants.length;
      plants += n;
      const at = w.at;
      if (at !== null && at[2] === reach && Math.hypot(at[0] - camX, at[1] - camZ) < RECHECK_M) {
        drawn += this.drawnOf(w);
        continue;
      }
      w.at = [camX, camZ, reach];
      this.watcher?.(name, camX, camZ, reach >= 0 ? reach : null);
      const changes: Array<readonly [string, ScatterCell | null]> = [];
      for (const [k, t] of w.tiles) {
        const inReach = reach >= 0 && plantTileDistance(t.tile, camX, camZ) <= reach;
        let keep: Set<number> | null = null;
        if (inReach) {
          const cut = cutBeyondReach(
            t.plants.map((p, i) => [String(i), p.at[0], p.at[2], reach] as const),
            camX,
            camZ,
          );
          keep = new Set<number>();
          for (let i = 0; i < t.plants.length; i++) if (!cut.has(String(i))) keep.add(i);
        }
        const mark = keep === null || keep.size === 0 ? null : [...keep].join(',');
        if (mark === t.sent) continue;
        t.sent = mark;
        changes.push([k, mark === null ? null : plantTileCopies(t.plants, keep, this.rules)]);
        if (t.plants.length === 0 && mark === null) w.tiles.delete(k);
      }
      if (changes.length > 0) {
        this.sent += changes.length;
        this.sink.setCells(`${VOXEL_PLANTS_SOURCE}${name}`, this.ruleList, PLANT_TILE_M, changes);
      }
      drawn += this.drawnOf(w);
    }
    this.counts = { worlds: this.worlds.size, plants, drawn, cut: plants - drawn, tilesSent: this.sent };
  }

  private drawnOf(w: PlantWorld): number {
    let n = 0;
    for (const t of w.tiles.values()) if (t.sent !== null) n += t.sent.split(',').length;
    return n;
  }

  /** The plants held, drawn and cut at the last update. */
  stats(): VoxelPlantsCounts {
    return this.counts;
  }

  dispose(): void {
    for (const name of [...this.worlds.keys()]) this.close(name);
  }
}
