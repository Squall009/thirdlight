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
 * **Drawn where its cells are not**, as a stamped object's model is
 * (stamped-draw-cut.ts `modelDrawnAt`, one rule): a plant is also cells of
 * the world's prop overlay, which level 0 and every level below the world's
 * resolved `propCellsLevel` leave open, so the model draws where the chunk
 * its foot stands in is drawn at such a level (the one mask of the levels
 * drawn), out to the band's end; the levels from `propCellsLevel` up and the
 * far field draw its cells. Where the page knows no mask for the world (or
 * under `?propCells=level0`), the plants within the detail reach round the
 * camera draw, as before the mask. Only the copies drawn are handed to the
 * path, a tile's cell at a time, so a forest of a large world holds rows only
 * round the camera, and a tile whose drawn plants did not change is not
 * touched.
 *
 * **A tile's rows are replaced when its list changes**: the Scene view reads
 * the tiles a change's feed names again and hands them here
 * ({@link VoxelPlants.setTiles}); Play reads a world's tiles within the reach
 * of where it is seen from ({@link VoxelPlants.watch}, `@thirdlight/voxel`
 * plant-tiles.ts) and the tiles the feed names again, an export its catalog's
 * world row whole.
 */
import { copyRotation, dressingSpeciesRule, INSTANCE_FLOATS, PLANT_TILE_M, plantTileKey, plantTileOf, type ResolvedVoxelDraw, type ScatterCell, type ScatterRule, type ShippedPlant, type VoxelCoverTable } from '@thirdlight/project-model';
import { plantTileDistance } from '@thirdlight/voxel';
import { modelDrawnAt, type VoxelDrawnLevels } from './stamped-draw-cut';
import { FARTHEST_LEVEL_RULE_SUFFIX } from './stored-scatter';

/** The prefix of the stored scatter's sources voxel worlds' plants are (no object id starts with it). */
export const VOXEL_PLANTS_SOURCE = 'voxel-plants|';

/** What the plants use of the stored copies' path (`StoredScatter`). */
export interface PlantCellSink {
  setCells(id: string, rules: readonly ScatterRule[], cellSize: number, cells: Iterable<readonly [string, ScatterCell | null]>): void;
  remove(id: string): void;
  /** A source's draws left out (a GPU measurement reading the plants' own time) or back. */
  setHidden(id: string, hidden: boolean): void;
}

/**
 * The page query that also draws plants past the detail ring, out to the end of the mesh rings, as their models' last
 * level (`?plantsFar=models`) or as their impostors (`?plantsFar=impostors`): a comparison switch for choosing how
 * plants draw past the detail ring, beside today's cells there. Never a setting and never stored; absent, nothing
 * changes. The coarser levels still draw the plants' cells under them.
 */
export const PLANTS_FAR_URL_PARAM = 'plantsFar';

/** How plants past the detail ring are drawn under {@link PLANTS_FAR_URL_PARAM}. */
export type PlantsFar = 'models' | 'impostors';

/** The comparison a page's query asks for (null: none, plants stop at the detail ring). */
export function plantsFarFromUrl(search: string): PlantsFar | null {
  const v = new URLSearchParams(search).get(PLANTS_FAR_URL_PARAM);
  return v === 'models' || v === 'impostors' ? v : null;
}

/**
 * The screen size the impostor comparison's rule names: every copy of its set draws the impostor whatever this is
 * (the set draws its last level), so it only has to be one the impostor path takes.
 */
const PLANTS_FAR_IMPOSTOR_SIZE = 0.03;

/** The rule a species' copies past the detail ring are drawn by under the comparison switch. */
const farRuleId = (id: string): string => `${id}${FARTHEST_LEVEL_RULE_SUFFIX}`;

/** The rule a species' copies are drawn by, by its dressing's id and its place in the list. */
export const plantRuleId = (dressing: string, species: number): string => `${dressing}~${species}`;

/**
 * The rules a table's large species are drawn by: each species' model as stored copies with its own drawing fields
 * (shadows, blob shadows, impostor size, bend; never ground cover's thinning), named by {@link plantRuleId}.
 */
export function plantSpeciesRules(table: VoxelCoverTable | null): Map<string, ScatterRule> {
  const out = new Map<string, ScatterRule>();
  for (const d of table?.dressings ?? []) {
    d.species.forEach((s, i) => {
      if (s.class !== 'large') return;
      out.set(plantRuleId(d.dressingId, i), { ...dressingSpeciesRule(s, i), id: plantRuleId(d.dressingId, i) });
    });
  }
  return out;
}

/**
 * A tile's drawn plants as stored copies, by rule: each copy its plant's foot, its turn about up and its uniform size
 * (10 floats: place, quaternion, scale), its address its place in the tile's list. A plant of a species the rules lack
 * (its dressing gone, its species no longer large) is not drawn.
 */
export function plantTileCopies(plants: readonly ShippedPlant[], drawn: ReadonlySet<number> | null, rules: ReadonlyMap<string, ScatterRule>, far: ReadonlySet<number> | null = null): ScatterCell {
  const by = new Map<string, number[]>();
  plants.forEach((p, i) => {
    const isFar = far?.has(i) === true;
    if (drawn !== null && !drawn.has(i) && !isFar) return;
    const id = plantRuleId(p.dressing, p.species);
    if (!rules.has(id)) return;
    const as = isFar ? farRuleId(id) : id;
    (by.get(as) ?? by.set(as, []).get(as)!).push(i);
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
  /** Of those cut, the plants drawn past the detail reach under the comparison switch (0 without it). */
  readonly far: number;
  /** Tiles handed to the path since the start (made or replaced): a tile whose drawn plants stay the same is not. */
  readonly tilesSent: number;
  /** The comparison drawn past the detail reach (absent: none), and the impostors' store with it. */
  readonly farWay?: PlantsFar;
  readonly impostors?: unknown;
}

interface PlantTile {
  readonly tile: readonly [number, number];
  plants: readonly ShippedPlant[];
  /** The drawn plants as last handed over (their places in the list, joined; null: nothing handed over). */
  sent: string | null;
  /** How many of them are drawn within the reach and how many past it (the comparison switch's). */
  drawn: number;
  far: number;
}

interface PlantWorld {
  readonly tiles: Map<string, PlantTile>;
  /** Where the camera stood at the last update (x, z), the reach, the outer reach and the levels' mask version then (-1: none); null: to be worked out again. */
  at: readonly [number, number, number, number, number] | null;
}

/** The levels a page draws its worlds at, as the plants' cut reads them, with each world's resolved draw distances. */
export interface PlantLevelMask {
  readonly levels: VoxelDrawnLevels;
  /** A world's prop cells' level and the band's end (null: no scene draws it). */
  draw(world: string): Pick<ResolvedVoxelDraw, 'propCellsLevel' | 'bandEndM'> | null;
}

/** A move of the camera across the ground (m) that may change which plants are within the reach. */
const RECHECK_M = 0.25;

export class VoxelPlants {
  private readonly worlds = new Map<string, PlantWorld>();
  private rules = new Map<string, ScatterRule>();
  private ruleList: ScatterRule[] = [];
  private counts: VoxelPlantsCounts = { worlds: 0, plants: 0, drawn: 0, cut: 0, far: 0, tilesSent: 0 };
  private sent = 0;
  /** Told where each world is seen from and its reach whenever that is worked out again (a tile reader follows it). */
  private watcher: ((world: string, x: number, z: number, reach: number | null) => void) | null = null;
  private hidden = false;
  private readonly far: PlantsFar | null;

  /** Plants cut at the detail reach round the camera whatever the levels drawn (the page's `?propCells=level0`). */
  private readonly levelZeroCut: boolean;

  /**
   * `far`: the comparison switch's way past the detail reach (absent or null: none); `impostors`: their store's figures;
   * `levelZeroCut`: the cut as before the levels' mask (a bench switch).
   */
  constructor(
    private readonly sink: PlantCellSink,
    private readonly opts: { readonly far?: PlantsFar | null; readonly impostors?: () => unknown; readonly levelZeroCut?: boolean } = {},
  ) {
    this.far = opts.far ?? null;
    this.levelZeroCut = opts.levelZeroCut === true;
  }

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
    // The comparison's twin draws its way whatever the species asks: the models' last level never turns impostor.
    const twin = (r: ScatterRule): ScatterRule => {
      const { impostorSize: _own, ...rest } = r;
      void _own;
      return { ...rest, ...(this.far === 'impostors' ? { impostorSize: PLANTS_FAR_IMPOSTOR_SIZE } : {}), id: farRuleId(r.id) };
    };
    this.ruleList = [...rules.values(), ...(this.far === null ? [] : [...rules.values()].map(twin))];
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
      } else w.tiles.set(k, { tile: [t.tile[0], t.tile[1]], plants: t.plants, sent: null, drawn: 0, far: 0 });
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

  /** Every world's plants left out of the draws (a GPU measurement reading their own time) or back; what is held stays. */
  hide(hidden: boolean): void {
    this.hidden = hidden;
    for (const name of this.worlds.keys()) this.sink.setHidden(`${VOXEL_PLANTS_SOURCE}${name}`, hidden);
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
   * Once a frame: each world's plants drawn as models where the levels drawn leave their cells open (`mask`: the page's
   * one mask of the levels and each world's prop cells' level and band's end; a world it knows no level for, or
   * under the bench switch, within its detail reach, `reachOf`: metres at the quality level drawn, null: no scene draws
   * the world, nothing drawn) of the camera at (x, z); the tiles whose drawn plants changed go to the path. Under the
   * comparison switch the plants not drawn so and within `farReachOf` (the end of the world's mesh rings) are drawn too,
   * by their species' farthest-level rule.
   */
  update(camX: number, camZ: number, reachOf: (world: string) => number | null, farReachOf?: (world: string) => number | null, mask: PlantLevelMask | null = null): void {
    let plants = 0;
    let drawn = 0;
    let far = 0;
    for (const [name, w] of this.worlds) {
      const reach = reachOf(name) ?? -1;
      // The levels drawn decide, where the page knows them for the world (and the bench switch does not keep the old cut).
      const version = this.levelZeroCut || mask === null ? undefined : mask.levels.version(name);
      const draw = version === undefined || reach < 0 ? null : mask!.draw(name);
      const band = draw === null ? reach : Math.max(reach, draw.bandEndM);
      const outer = this.far === null || reach < 0 ? band : Math.max(band, farReachOf?.(name) ?? band);
      let n = 0;
      for (const t of w.tiles.values()) n += t.plants.length;
      plants += n;
      const at = w.at;
      if (at !== null && at[2] === reach && at[3] === outer && at[4] === (version ?? -1) && Math.hypot(at[0] - camX, at[1] - camZ) < RECHECK_M) {
        for (const t of w.tiles.values()) {
          drawn += t.drawn;
          far += t.far;
        }
        continue;
      }
      w.at = [camX, camZ, reach, outer, version ?? -1];
      // What reads the tiles reads as far as anything is drawn.
      this.watcher?.(name, camX, camZ, outer >= 0 ? outer : null);
      const changes: Array<readonly [string, ScatterCell | null]> = [];
      for (const [k, t] of w.tiles) {
        let keep: Set<number> | null = null;
        let past: Set<number> | null = null;
        if (outer >= 0 && plantTileDistance(t.tile, camX, camZ) <= outer) {
          keep = new Set<number>();
          past = new Set<number>();
          for (let i = 0; i < t.plants.length; i++) {
            const p = t.plants[i]!.at;
            const dist = Math.hypot(p[0] - camX, p[2] - camZ);
            const model = draw === null ? dist <= reach : modelDrawnAt(mask!.levels.at(name, p[0], p[1], p[2]) ?? null, dist, draw.bandEndM, draw.propCellsLevel);
            if (model) keep.add(i);
            else if (this.far !== null && dist <= outer) past.add(i);
          }
        }
        const none = (keep?.size ?? 0) + (past?.size ?? 0) === 0;
        const mark = none ? null : `${[...keep!].join(',')}|${[...past!].join(',')}`;
        t.drawn = none ? 0 : keep!.size;
        t.far = none ? 0 : past!.size;
        drawn += t.drawn;
        far += t.far;
        if (mark === t.sent) continue;
        t.sent = mark;
        changes.push([k, mark === null ? null : plantTileCopies(t.plants, keep, this.rules, past)]);
        if (t.plants.length === 0 && mark === null) w.tiles.delete(k);
      }
      if (changes.length > 0) {
        this.sent += changes.length;
        const id = `${VOXEL_PLANTS_SOURCE}${name}`;
        this.sink.setCells(id, this.ruleList, PLANT_TILE_M, changes);
        // A source made while the plants are hidden starts hidden.
        if (this.hidden) this.sink.setHidden(id, true);
      }
    }
    this.counts = { worlds: this.worlds.size, plants, drawn, cut: plants - drawn, far, tilesSent: this.sent };
  }

  /** The plants held, drawn and cut at the last update (with the comparison drawn past the reach, and its impostors). */
  stats(): VoxelPlantsCounts {
    const impostors = this.opts.impostors !== undefined ? { impostors: this.opts.impostors() } : {};
    return this.far === null ? { ...this.counts, ...impostors } : { ...this.counts, farWay: this.far, ...impostors };
  }

  dispose(): void {
    for (const name of [...this.worlds.keys()]) this.close(name);
  }
}
