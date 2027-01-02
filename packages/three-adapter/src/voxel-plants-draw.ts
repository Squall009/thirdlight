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
 * camera draw, as before the mask.
 *
 * **Model, impostor, far voxels.** Past the detail ring a plant keeps its
 * model's levels by screen size, its last level kept where its own cull level
 * would have left it (the impostor, where the species asks for one:
 * `impostorSize`), out to its end by size (its model's largest extent over the tier's
 * far error, `objectDrawEndM`) or the band's end, the last share of either
 * dithered out by distance in the copies' selection; past that the far
 * voxels draw it. **A swap at a node edge fades in time**: a plant whose chunk
 * changes level so that its cells take over (or give way) stays in, or comes
 * into, the copies with a presence word, and the selection thins it out (or
 * in) by the shared dither over the copies' fade time; its cells, opaque,
 * are drawn under it at once. The swap is decided here on the CPU, a plant at
 * a time: the copies' selection pass has no binding to the mask (it serves
 * every set of copies, the mask is a world's).
 *
 * Only the copies drawn are handed to the
 * path, a tile's cell at a time, so a forest of a large world holds rows only
 * round the camera, and a tile whose drawn plants did not change is not
 * touched. The path writes the plants that came, went or fade into the sets it
 * draws: walking makes no set again.
 *
 * **Every kind a world grows is made ready when its plants are read**, near or not: a copy of no size of each species
 * is handed over in a cell of its own ({@link KINDS_CELL}) and stays, so the species' model, its set, its programs and
 * its impostor are made while the world loads. Made as the first plant of a kind came near, a player who fell towards
 * a forest had all of them made in the few seconds of the fall.
 *
 * **A tile's rows are replaced when its list changes**: the Scene view reads
 * the tiles a change's feed names again and hands them here
 * ({@link VoxelPlants.setTiles}); Play reads a world's tiles within the reach
 * of where it is seen from ({@link VoxelPlants.watch}, `@thirdlight/voxel`
 * plant-tiles.ts) and the tiles the feed names again, an export its catalog's
 * world row whole.
 */
import { copyRotation, dressingSpeciesRule, INSTANCE_FLOATS, objectDrawEndBand, PLANT_TILE_M, plantTileKey, plantTileOf, type ResolvedVoxelDraw, type ScatterCell, type ScatterRule, type ShippedPlant, type VoxelCoverTable } from '@thirdlight/project-model';
import { plantTileDistance } from '@thirdlight/voxel';
import type { CopyBandEnd } from './copies-gpu';
import { copyPresenceAt, copyPresenceWord } from './copy-rows-rule';
import { modelDrawnAt, type VoxelDrawnLevels } from './stamped-draw-cut';
import type { BandCopies, ScatterBand } from './stored-scatter';
import { EYE } from './view-cull';
import { KeptEyes, nearestAcross, type EyeList } from './view-eyes';

/** The prefix of the stored scatter's sources voxel worlds' plants are (no object id starts with it). */
export const VOXEL_PLANTS_SOURCE = 'voxel-plants|';

/** The cell the copies of no size are in that keep every kind of plant of a world ready. */
export const KINDS_CELL = 'kinds';

/** What the plants use of the stored copies' path (`StoredScatter`). */
export interface PlantCellSink {
  setCells(id: string, rules: readonly ScatterRule[], cellSize: number, cells: Iterable<readonly [string, ScatterCell | null]>, band?: ScatterBand | null, comesAndGoes?: boolean): void;
  remove(id: string): void;
  /** A source's draws left out (a GPU measurement reading the plants' own time) or back. */
  setHidden(id: string, hidden: boolean): void;
}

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
 * (10 floats: place, quaternion, scale), its address its place in the tile's list, and, where some are on their way in
 * or out (`presence`: a plant's place → its presence word, `copyPresenceWord`), each copy's word. A plant of a species
 * the rules lack (its dressing gone, its species no longer large) is not drawn.
 */
export function plantTileCopies(plants: readonly ShippedPlant[], drawn: ReadonlySet<number> | null, rules: ReadonlyMap<string, ScatterRule>, presence: ReadonlyMap<number, number> | null = null): ScatterCell {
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
    let words: Float32Array | null = null;
    list.forEach((i, k) => {
      const p = plants[i]!;
      const q = copyRotation(0, 1, 0, 0, p.yaw);
      copies.set([p.at[0], p.at[1], p.at[2], q[0], q[1], q[2], q[3], p.scale, p.scale, p.scale], k * INSTANCE_FLOATS);
      cells[k * 2] = i;
      const w = presence?.get(i) ?? 0;
      if (w !== 0) (words ??= new Float32Array(list.length))[k] = w;
    });
    const entry: BandCopies = { copies, cells, added: new Int32Array(0), erased: new Int32Array(0), ...(words !== null ? { presence: words } : {}) };
    cell.set(id, entry);
  }
  return cell;
}

/** The plants drawn and cut at the last update (every world summed): what a test counts. */
export interface VoxelPlantsCounts {
  readonly worlds: number;
  readonly plants: number;
  /** Drawn as models (their cells left open), and cut (their cells drawn, or past the band). */
  readonly drawn: number;
  readonly cut: number;
  /** Of those cut, the plants still in the copies on their way out (their cells took over within the fade time). */
  readonly leaving: number;
  /** Of those drawn, the plants on their way in (their cells gave way within the fade time). */
  readonly coming: number;
  /** Tiles handed to the path since the start (made or replaced): a tile whose drawn plants stay the same is not. */
  readonly tilesSent: number;
  readonly impostors?: unknown;
}

/** One copy of no size for each species of `tiles` the rules know, where the first plant of it stands. */
function kindsOf(tiles: Iterable<PlantTile>, rules: ReadonlyMap<string, ScatterRule>): ScatterCell {
  const cell: ScatterCell = new Map();
  for (const t of tiles) {
    for (const p of t.plants) {
      const id = plantRuleId(p.dressing, p.species);
      if (cell.has(id) || !rules.has(id)) continue;
      const entry: BandCopies = { copies: Float32Array.of(p.at[0], p.at[1], p.at[2], 0, 0, 0, 1, 0, 0, 0), cells: Int32Array.of(0, 0), added: new Int32Array(0), erased: new Int32Array(0) };
      cell.set(id, entry);
    }
  }
  return cell;
}

interface PlantTile {
  readonly tile: readonly [number, number];
  plants: readonly ShippedPlant[];
  /** The drawn plants as last handed over (their places in the list, joined; null: nothing handed over). */
  sent: string | null;
  /**
   * The plants drawn as models at the last update under its world's mask (null: the tile was not looked at under one,
   * so nothing flips into a fade: what a world's first mask finds is drawn as it is, not faded in from the cut by
   * distance before it).
   */
  models: Set<number> | null;
  /** Plants on their way in or out: place → presence word (`copyPresenceWord`). */
  readonly fades: Map<number, number>;
  drawn: number;
  leaving: number;
  coming: number;
}

interface PlantWorld {
  readonly tiles: Map<string, PlantTile>;
  /** The reach, the outer reach and the levels' mask version of the last update (-1: none); null: to be worked out again. */
  at: readonly [number, number, number] | null;
  /** Where the eyes were then. */
  readonly from: KeptEyes;
  /** The kinds handed over to be kept ready, joined, and whether to look again (its tiles or the rules changed). */
  kinds: string;
  kindsStale: boolean;
  /** When the next fade is done (seconds): a plant on its way out leaves the copies then. */
  expires: number;
}

/** The levels a page draws its worlds at, as the plants' cut reads them, with each world's resolved draw distances. */
export interface PlantLevelMask {
  readonly levels: VoxelDrawnLevels;
  /** A world's prop cells' level, the band's end and what an end by size reads (null: no scene draws it). */
  draw(world: string): Pick<ResolvedVoxelDraw, 'propCellsLevel' | 'bandEndM' | 'detailM' | 'pixelsPerRadian' | 'farErrorPixels' | 'fadeBandShare' | 'fadeS'> | null;
}

/** Told where a world is seen from (x, z, of each eye) and its reach there (null: no scene draws it). */
export type PlantsWatcher = (world: string, seenFrom: readonly (readonly [number, number])[], reach: number | null) => void;

/** A move of an eye across the ground (m) that may change which plants are within the reach. */
const RECHECK_M = 0.25;

/** Whether some of a tile is within `reach` metres of any of the eyes, across the ground. */
function tileWithin(tile: readonly [number, number], { eyes, count }: EyeList, reach: number): boolean {
  for (let i = 0; i < count * EYE; i += EYE) if (plantTileDistance(tile, eyes[i]!, eyes[i + 2]!) <= reach) return true;
  return false;
}

/** The band a world's plants draw with (their end by size, the band's end, the dither's share). */
function bandOf(draw: ReturnType<PlantLevelMask['draw']>): ScatterBand | null {
  return draw === null ? null : { end: drawEndBand(draw) };
}

/** Where a world's large plants and instance sets end by their size (`objectDrawEndM`), the last share dithered out. */
export function drawEndBand(draw: Pick<ResolvedVoxelDraw, 'bandEndM' | 'detailM' | 'pixelsPerRadian' | 'farErrorPixels' | 'fadeBandShare' | 'fadeS'>): CopyBandEnd {
  return { ...objectDrawEndBand(draw), share: draw.fadeBandShare, fadeS: draw.fadeS };
}

export class VoxelPlants {
  private readonly worlds = new Map<string, PlantWorld>();
  private rules = new Map<string, ScatterRule>();
  private ruleList: ScatterRule[] = [];
  private counts: VoxelPlantsCounts = { worlds: 0, plants: 0, drawn: 0, cut: 0, leaving: 0, coming: 0, tilesSent: 0 };
  private sent = 0;
  /** Told where each world is seen from and its reach whenever that is worked out again (a tile reader follows it). */
  private watcher: PlantsWatcher | null = null;
  private hidden = false;

  /** Plants cut at the detail reach round the camera whatever the levels drawn (the page's `?propCells=level0`). */
  private readonly levelZeroCut: boolean;

  /** `impostors`: their store's figures; `levelZeroCut`: the cut as before the levels' mask (a bench switch). */
  constructor(
    private readonly sink: PlantCellSink,
    private readonly opts: { readonly impostors?: () => unknown; readonly levelZeroCut?: boolean } = {},
  ) {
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
    this.ruleList = [...rules.values()];
    // Every tile drawn is handed over again with the new rules.
    for (const w of this.worlds.values()) {
      w.at = null;
      w.kindsStale = true;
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
      w.kindsStale = true;
      if (had !== undefined) {
        had.plants = t.plants;
        had.sent = had.sent === null ? null : '\u0000';
        // A new list's places name other plants: nothing of the old one fades.
        had.models = null;
        had.fades.clear();
      } else w.tiles.set(k, { tile: [t.tile[0], t.tile[1]], plants: t.plants, sent: null, models: null, fades: new Map(), drawn: 0, leaving: 0, coming: 0 });
    }
    w.at = null;
  }

  /**
   * Where each world is seen from and its reach there, told whenever an update works it out again (an eye moved, the
   * reach or the world's tiles changed): what reads the tiles in reach listens.
   */
  watch(fn: PlantsWatcher | null): void {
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
    if (w === undefined) this.worlds.set(name, (w = { tiles: new Map(), at: null, from: new KeptEyes(), kinds: '', kindsStale: true, expires: Infinity }));
    return w;
  }

  /**
   * Once a frame: each world's plants drawn as models where the levels drawn leave their cells open (`mask`: the page's
   * one mask of the levels and each world's draw distances; a world it knows no level for, or under the bench switch,
   * within its detail reach, `reachOf`: metres at the quality level drawn, null: no scene draws the world, nothing
   * drawn) of the eye nearest to it, out to the band's end; a plant whose cells take over or give way fades out or in
   * over the copies' fade time (`nowS`: the page's clock, seconds, as the copies' selection reads it). The tiles whose
   * drawn plants changed go to the path.
   */
  update(eyes: EyeList, reachOf: (world: string) => number | null, mask: PlantLevelMask | null = null, nowS = performance.now() / 1000): void {
    let plants = 0;
    let drawn = 0;
    let leaving = 0;
    let coming = 0;
    for (const [name, w] of this.worlds) {
      const reach = reachOf(name) ?? -1;
      // The levels drawn decide, where the page knows them for the world (and the bench switch does not keep the old cut).
      const version = this.levelZeroCut || mask === null ? undefined : mask.levels.version(name);
      const draw = version === undefined || reach < 0 ? null : mask!.draw(name);
      const outer = draw === null ? reach : Math.max(reach, draw.bandEndM);
      let n = 0;
      for (const t of w.tiles.values()) n += t.plants.length;
      plants += n;
      const at = w.at;
      if (at !== null && at[0] === reach && at[1] === outer && at[2] === (version ?? -1) && w.from.hold(eyes, RECHECK_M) && nowS < w.expires) {
        for (const t of w.tiles.values()) {
          drawn += t.drawn;
          leaving += t.leaving;
          coming += t.coming;
        }
        continue;
      }
      w.at = [reach, outer, version ?? -1];
      w.from.keep(eyes);
      w.expires = Infinity;
      // What reads the tiles reads as far as anything is drawn.
      this.watcher?.(name, Array.from({ length: eyes.count }, (_, i): [number, number] => [eyes.eyes[i * EYE]!, eyes.eyes[i * EYE + 2]!]), outer >= 0 ? outer : null);
      const changes: Array<readonly [string, ScatterCell | null]> = [];
      for (const [k, t] of w.tiles) {
        const inReach = outer >= 0 && tileWithin(t.tile, eyes, outer);
        const asModel = (i: number): boolean => {
          const p = t.plants[i]!.at;
          const dist = nearestAcross(eyes, p[0], p[2]);
          return draw === null ? dist <= reach : modelDrawnAt(mask!.levels.at(name, p[0], p[1], p[2]) ?? null, dist, draw.bandEndM, draw.propCellsLevel);
        };
        // Most of a world's tiles are out of reach with nothing of them drawn, and of those in reach most show what they showed.
        if (this.stands(t, inReach, asModel)) {
          drawn += t.drawn;
          continue;
        }
        const keep = new Set<number>();
        if (inReach) for (let i = 0; i < t.plants.length; i++) if (asModel(i)) keep.add(i);
        // Without the mask (the cut by distance round the eyes) a plant comes and goes whole, as before it.
        const out = this.flip(t, inReach ? keep : null, nowS, draw?.fadeS ?? null);
        if (out.expires < w.expires) w.expires = out.expires;
        t.drawn = keep.size;
        t.leaving = out.leaving.size;
        t.coming = out.coming;
        drawn += t.drawn;
        leaving += t.leaving;
        coming += t.coming;
        const all = out.leaving.size === 0 ? keep : new Set([...keep, ...out.leaving]);
        const mark = all.size === 0 ? null : `${[...keep].join(',')}|${[...out.leaving].join(',')}`;
        if (mark === t.sent) continue;
        t.sent = mark;
        changes.push([k, mark === null ? null : plantTileCopies(t.plants, all, this.rules, t.fades)]);
        if (t.plants.length === 0 && mark === null) w.tiles.delete(k);
      }
      this.sent += changes.length;
      if (w.kindsStale && outer >= 0) {
        w.kindsStale = false;
        const kinds = kindsOf(w.tiles.values(), this.rules);
        const names = [...kinds.keys()].join();
        if (names !== w.kinds) changes.push([KINDS_CELL, kinds.size === 0 ? null : kinds]);
        w.kinds = names;
      }
      if (changes.length > 0) {
        const id = `${VOXEL_PLANTS_SOURCE}${name}`;
        // (Drawn round whoever walks: they come and go in their sets.)
        this.sink.setCells(id, this.ruleList, PLANT_TILE_M, changes, bandOf(draw), true);
        // A source made while the plants are hidden starts hidden.
        if (this.hidden) this.sink.setHidden(id, true);
      }
    }
    this.counts = { worlds: this.worlds.size, plants, drawn, cut: plants - drawn, leaving, coming, tilesSent: this.sent };
  }

  /** Whether a tile shows just what it showed after the last update, with nothing on its way in or out (`asModel`: whether a plant of it is drawn as a model now). */
  private stands(t: PlantTile, inReach: boolean, asModel: (i: number) => boolean): boolean {
    if (t.fades.size > 0) return false;
    if (!inReach) {
      if (t.sent !== null) return false;
      t.models = null;
      t.drawn = t.leaving = t.coming = 0;
      return true;
    }
    const was = t.models;
    if (was === null || (t.sent === null) !== (was.size === 0)) return false;
    let n = 0;
    for (let i = 0; i < t.plants.length; i++) {
      if (!asModel(i)) continue;
      if (!was.has(i)) return false;
      n += 1;
    }
    return n === was.size;
  }

  /**
   * A tile's fades after this update (`keep`: the plants drawn as models now; null: the tile is out of reach, nothing
   * of it drawn or fading; `fadeS`: the world's fade time, null: no fades, every plant comes and goes whole): a plant that was drawn and is not starts out, one that was not and is starts in, each from
   * where a fade it was in had come (no jump); finished fades are forgotten. Returns the plants still on their way out
   * (drawn too, as they go), how many are on their way in, and when the first fade is done (the world is looked at again
   * then: one out leaves the copies, one in is counted whole).
   */
  private flip(t: PlantTile, keep: Set<number> | null, now: number, fadeS: number | null): { leaving: Set<number>; coming: number; expires: number } {
    const was = t.models;
    t.models = fadeS === null ? null : keep;
    if (keep === null || fadeS === null) {
      t.fades.clear();
      return { leaving: new Set(), coming: 0, expires: Infinity };
    }
    if (was !== null) {
      for (const i of keep) {
        if (was.has(i)) continue;
        const f = t.fades.get(i);
        const present = f === undefined ? 0 : copyPresenceAt(f, now, fadeS).present;
        t.fades.set(i, copyPresenceWord(now - present * fadeS, true));
      }
      for (const i of was) {
        if (keep.has(i)) continue;
        const f = t.fades.get(i);
        const present = f === undefined ? 1 : copyPresenceAt(f, now, fadeS).present;
        t.fades.set(i, copyPresenceWord(now - (1 - present) * fadeS, false));
      }
    }
    const leaving = new Set<number>();
    let coming = 0;
    let expires = Infinity;
    for (const [i, f] of t.fades) {
      if (copyPresenceAt(f, now, fadeS).done) {
        t.fades.delete(i);
        continue;
      }
      expires = Math.min(expires, Math.abs(f) - 1 + fadeS);
      if (f < 0) leaving.add(i);
      else coming += 1;
    }
    return { leaving, coming, expires };
  }

  /** The plants held, drawn and cut at the last update, those on their way in and out, and the impostors' store. */
  stats(): VoxelPlantsCounts {
    const impostors = this.opts.impostors !== undefined ? { impostors: this.opts.impostors() } : {};
    return { ...this.counts, ...impostors };
  }

  dispose(): void {
    for (const name of [...this.worlds.keys()]) this.close(name);
  }
}
