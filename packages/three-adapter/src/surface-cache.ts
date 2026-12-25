/**
 * The surface cache: the light of every static surface, kept in an atlas of
 * pages (a dynamic lightmap). This module decides what is
 * resident: the tiles around the view (architecture objects, placed model
 * pieces), each at a resolution level falling with its
 * distance, within the memory budget of the quality level. Tiles come and go
 * with the scene's own streaming (only loaded tiles are offered), the ones
 * the budget has no room for are let go farthest first, and a tile changing
 * level is packed again.
 *
 * The budget is bytes, never a count of surfaces or lights. The terrain ring
 * section the passes and shaders still lay out (`TERRAIN_RINGS_MAX`) is fed
 * nothing: heightfield terrain retired.
 *
 * A texel's light is not computed here (that is the lighting passes'
 * work); `takeChanges` names what became resident or moved, so they know
 * what needs light.
 *
 * Pure (no three.js, no device).
 */
import { textDigest } from '@thirdlight/shared';

import { SURFACE_CHART_BORDER, SURFACE_LEVELS, SURFACE_PAGE_BYTES, SURFACE_TEXEL_BYTES, PageAtlas, areaTexels, packTile, type AtlasBlock, type SurfaceChart, type TilePacking } from './surface-cache-atlas';

/**
 * A tile as a saved bake holds it: what its charts were (`digest`), the
 * level it was lit at, its blocks of the saved pages and its box (absent
 * in files saved before boxes were: where a tile gone since stood).
 */
export interface SavedSurfaceTile {
  readonly digest: string;
  readonly level: number;
  readonly blocks: readonly AtlasBlock[];
  readonly min?: readonly number[];
  readonly max?: readonly number[];
}

/** The saved bakes' tiles by key: the same record each time while what it says stays. */
export interface SavedTiles {
  get(key: string): SavedSurfaceTile | undefined;
}

/** Level 0 (10 cm texels) reaches this far (m); each level after doubles the distance, as the texels double. */
export const SURFACE_LEVEL_METRES = 12;
/** A resident tile keeps its level until its distance is this share past the level's edge, so a still eye does not flip levels. */
export const SURFACE_LEVEL_HYSTERESIS = 0.1;
/** How far (m) the eye moves before residency is decided again (sooner when the tiles changed). */
export const SURFACE_RECHECK_METRES = 1;
/** Tiles that came given a place in one update whether or not there is time for them. */
const PLACED_LEAST = 8;

/** One streaming unit of the cache: a block chunk column, an architecture object, a placed model piece. */
export interface SurfaceTile {
  readonly key: string;
  /** World box. */
  readonly min: readonly number[];
  readonly max: readonly number[];
  /** Changes when its charts do (an edit): a resident tile is packed again. */
  readonly version: number;
  /** Its charts (asked only when the tile is a candidate; may be costly). */
  charts(): readonly SurfaceChart[];
}

/** A texel of the cache, on a page. */
export type SurfaceTexel = { readonly page: number; readonly x: number; readonly y: number; readonly level: number };

/** A point within a chart: metres along an area chart, or a surfel's index. */
export type ChartPoint = { readonly u: number; readonly v: number } | { readonly index: number };

export interface SurfaceCacheDiagnostics {
  readonly budgetBytes: number;
  /** Bytes held: blocks handed out on the pages. */
  readonly usedBytes: number;
  readonly peakUsedBytes: number;
  readonly pageBytes: number;
  readonly pages: number;
  readonly tiles: { readonly offered: number; readonly resident: number; readonly beyond: number };
  /** Resident tiles per level (index: level). */
  readonly levels: readonly number[];
  readonly charts: number;
  /** Totals since the start. */
  readonly evicted: number;
  readonly allocated: number;
  readonly relevelled: number;
  /** The last decision's time (ms). */
  readonly ms: number;
}

interface Resident {
  min: readonly number[];
  max: readonly number[];
  version: number;
  level: number;
  packing: TilePacking;
  charts: readonly SurfaceChart[];
  blocks: AtlasBlock[];
  /** The bake's record it stands by (null: it is lit live). */
  saved: SavedSurfaceTile | null;
}

/** A tile and what is kept of it. */
interface Row {
  tile: SurfaceTile;
  /** Its charts as it is now, what they pack to at each level, and their digest (null: not asked for yet). */
  charts: readonly SurfaceChart[] | null;
  byLevel: (TilePacking | undefined)[];
  digest: string | null;
  /** Where it is held (null: it is not). */
  held: Resident | null;
  /** Of the last decision: how far it is (m), the level it is to be held at (-1: none), and whether it was held at another. */
  d: number;
  want: number;
  moves: boolean;
}

function boxDistance(t: SurfaceTile, p: readonly number[]): number {
  let s = 0;
  for (let a = 0; a < 3; a += 1) {
    const d = Math.max(t.min[a]! - p[a]!, 0, p[a]! - t.max[a]!);
    s += d * d;
  }
  return Math.sqrt(s);
}

/** The level for distance `d` (m), level 0 reaching `metres` (the lighting tier's reach × `SURFACE_LEVEL_METRES`). */
export function surfaceLevelFor(d: number, metres = SURFACE_LEVEL_METRES): number {
  if (d <= metres) return 0;
  return Math.min(SURFACE_LEVELS - 1, Math.ceil(Math.log2(d / metres) - 1e-9));
}

export class SurfaceCache {
  private atlas: PageAtlas;
  private readonly rows = new Map<string, Row>();
  /** The rows of the tiles offered, in their order; nearest first (sorted only where the pages do not hold them all). */
  private listed: readonly SurfaceTile[] = [];
  private offered: Row[] = [];
  private nearest: Row[] = [];
  private residents = 0;
  /** Tiles to be placed as the last decision has them, nearest first. */
  private due: Row[] = [];
  /** Tiles were offered that no decision was made on yet. */
  private undecided = false;
  private at: number[] | null = null;
  private allocated: string[] = [];
  private freed: string[] = [];
  private stats = { offered: 0, beyond: 0, evicted: 0, allocated: 0, relevelled: 0, ms: 0, peak: 0 };
  /** A bake's run: every tile at this level whatever its distance, coarser only where the budget has no room (null: by distance). */
  private bakeLevel: number | null = null;
  /** Saved bakes drawn (no live light): the tiles they hold stand where they put them, nothing else is resident (null: live residency). */
  private saved: SavedTiles | null = null;
  private savedPages = 0;
  /** How far level 0 reaches (m): the lighting tier's reach × `SURFACE_LEVEL_METRES`. */
  private levelMetres = SURFACE_LEVEL_METRES;
  private rays = 1;

  constructor(private budget: number) {
    this.atlas = new PageAtlas(0);
  }

  /** The budget changed (the quality level): everything is decided again, from empty. */
  setBudget(bytes: number): void {
    if (bytes === this.budget) return;
    this.budget = bytes;
    this.evictAll();
    this.atlas = new PageAtlas(0);
    this.at = null;
  }

  get budgetBytes(): number {
    return this.budget;
  }

  /** The lighting tier's multiple of every light's rays a texel casts (1: the engine's counts). */
  get rayScale(): number {
    return this.rays;
  }

  /**
   * The lighting tier's detail: its multiple of the rays a texel casts, and
   * of how far each level reaches (every tile takes its level again on the
   * next update).
   */
  setDetail(rays: number, reach: number): void {
    this.rays = rays;
    const metres = SURFACE_LEVEL_METRES * reach;
    if (metres === this.levelMetres) return;
    this.levelMetres = metres;
    this.at = null;
  }

  /**
   * A bake's run (`level`: every tile at it; null: back to levels by
   * distance). Everything is decided again on the next update.
   */
  setBakeLevel(level: number | null): void {
    if (level === this.bakeLevel) return;
    this.bakeLevel = level;
    this.evictAll();
    this.at = null;
  }

  /**
   * Draw saved bakes (their `tiles`, on `pages` pages; null: live residency
   * again). A tile is resident where its bake put it while its charts are
   * the ones it was lit with. Where bakes were drawn before, the tiles
   * whose record is still the same stay resident: a bake that comes or goes
   * changes nothing of the others'.
   */
  setSaved(tiles: SavedTiles | null, pages = 0): void {
    if (tiles === null && this.saved === null) return;
    if (tiles === null || this.saved === null) {
      this.evictAll();
      this.atlas = new PageAtlas(0);
    } else for (const [key, r] of this.rows) if (r.held !== null && r.held.saved !== tiles.get(key)) this.evict(r);
    this.saved = tiles;
    this.savedPages = pages;
    this.at = null;
    // The next update has something to place.
    this.undecided = tiles === null || this.offered.some((r) => r.held === null && tiles.get(r.tile.key) !== undefined);
  }

  /** The atlas's pages: the budget's, or the saved bakes'. */
  get pageCount(): number {
    return this.saved !== null ? this.savedPages : this.atlas.pages;
  }

  /** Whether saved bakes are drawn. */
  get drawsSaved(): boolean {
    return this.saved !== null;
  }

  /** The finest level at which every one of `tiles` fits `bytes` of pages (null: none fits even at the coarsest). */
  fitLevel(tiles: readonly SurfaceTile[], bytes: number): number | null {
    for (let l = 0; l < SURFACE_LEVELS; l += 1) if (this.bytesAt(tiles, l) <= bytes) return l;
    return null;
  }

  /** The bytes of pages `tiles` take at `level`. */
  bytesAt(tiles: readonly SurfaceTile[], level: number): number {
    let sum = 0;
    for (const t of tiles) sum += this.packed(this.rowOf(t), level).bytes;
    return sum;
  }

  /** A tile's charts and box as one digest: a saved tile is drawn only on the charts it was lit with. */
  digestOf(t: SurfaceTile): string {
    return this.digest(this.rowOf(t));
  }

  private digest(r: Row): string {
    return (r.digest ??= textDigest(JSON.stringify([this.chartsOf(r), r.tile.min.map((v) => Math.round(v * 1000)), r.tile.max.map((v) => Math.round(v * 1000))])));
  }

  /** A tile's row, as the tile is now. */
  private rowOf(tile: SurfaceTile): Row {
    let r = this.rows.get(tile.key);
    if (r === undefined) this.rows.set(tile.key, (r = { tile, charts: null, byLevel: [], digest: null, held: null, d: 0, want: -1, moves: false }));
    else if (r.tile !== tile) {
      if (r.tile.version !== tile.version) {
        r.charts = null;
        r.byLevel = [];
      }
      r.digest = null;
      r.tile = tile;
    }
    return r;
  }

  private chartsOf(r: Row): readonly SurfaceChart[] {
    return (r.charts ??= r.tile.charts());
  }

  private packed(r: Row, level: number): TilePacking {
    return (r.byLevel[level] ??= packTile(this.chartsOf(r), level));
  }

  private evict(r: Row): void {
    if (r.held === null) return;
    if (this.saved === null) for (const b of r.held.blocks) this.atlas.release(b);
    r.held = null;
    this.residents -= 1;
    this.freed.push(r.tile.key);
  }

  private evictAll(): void {
    for (const r of this.rows.values()) this.evict(r);
    this.due = [];
  }

  /** Whether any tile is resident. */
  get holdsAny(): boolean {
    return this.residents > 0;
  }

  /** Tiles that have no place yet, as far as is decided (at least one until it is): the next updates give them one. */
  get waiting(): number {
    return this.due.length + (this.undecided ? 1 : 0);
  }

  /** Whether {@link update} has something to do. */
  isDue(eye: readonly number[], changed: boolean): boolean {
    return changed || this.waiting > 0 || this.moved(eye);
  }

  /** The eye is far enough from where residency was decided last. */
  private moved(eye: readonly number[]): boolean {
    return this.at === null || Math.hypot(eye[0]! - this.at[0]!, eye[1]! - this.at[1]!, eye[2]! - this.at[2]!) >= SURFACE_RECHECK_METRES;
  }

  /**
   * Decides what is resident around `eye`: the offered tiles (the loaded
   * ones). Runs when the eye moved `SURFACE_RECHECK_METRES` or
   * `changed` says the offered tiles changed. Tiles that came are placed
   * while there is time (`more`); the rest wait for the next updates. An
   * update with no time left once the tiles are taken leaves deciding on
   * them to the next, which does: they may change in every one.
   */
  update(eye: readonly number[], tiles: readonly SurfaceTile[], changed: boolean, more: () => boolean = () => true): void {
    if (!this.isDue(eye, changed)) return;
    const t0 = performance.now();
    if (changed || tiles !== this.listed) {
      const putOff = this.undecided;
      this.offer(tiles);
      this.undecided = true;
      if (!putOff && !more()) return;
    }
    if (this.saved !== null) this.decideSaved(this.saved, eye);
    else if (this.undecided || this.moved(eye)) this.decide(eye);
    this.undecided = false;
    this.at ??= [eye[0]!, eye[1]!, eye[2]!];
    this.place(more);
    this.stats.ms = performance.now() - t0;
    this.stats.peak = Math.max(this.stats.peak, this.usedBytes());
  }

  /** The tiles there are now; one no longer among them is let go, and so is the light of one with other charts. */
  private offer(tiles: readonly SurfaceTile[]): void {
    this.listed = tiles;
    this.offered = tiles.map((t) => this.rowOf(t));
    this.nearest = [];
    // Those to be placed are decided on again.
    this.due = [];
    this.stats.offered = tiles.length;
    for (const r of this.offered) {
      if (r.held === null || r.held.version === r.tile.version) continue;
      this.evict(r);
      this.stats.relevelled += 1;
    }
    if (this.rows.size === tiles.length) return;
    const kept = new Set(this.offered);
    for (const [key, r] of this.rows) {
      if (kept.has(r)) continue;
      if (r.held !== null) this.stats.evicted += 1;
      this.evict(r);
      this.rows.delete(key);
    }
  }

  /** Each tile's level from here, and which are to be placed. */
  private decide(eye: readonly number[]): void {
    this.at = [eye[0]!, eye[1]!, eye[2]!];
    const pages = Math.max(0, Math.floor(this.budget / SURFACE_PAGE_BYTES));
    if (pages !== this.atlas.pages) {
      // The page count only changes with the budget; pack everything again.
      this.evictAll();
      this.atlas = new PageAtlas(pages);
    }
    const capacity = pages * SURFACE_PAGE_BYTES;
    let bytes = 0;
    for (const r of this.offered) {
      r.d = boxDistance(r.tile, eye);
      r.want = this.levelFrom(r);
      bytes += this.packed(r, r.want).bytes;
    }
    this.stats.beyond = 0;
    if (bytes > capacity) this.fit(capacity);
    this.due = [];
    for (const r of this.offered) {
      r.moves = r.held !== null && r.want >= 0 && r.held.level !== r.want;
      if (r.held !== null && r.want < 0) this.stats.evicted += 1;
      if (r.moves) this.stats.relevelled += 1;
      // What is not wanted, or wanted at another level, is let go before anything takes new blocks.
      if (r.moves || r.want < 0) this.evict(r);
      if (r.held === null && r.want >= 0) this.due.push(r);
    }
    this.due.sort((a, b) => a.d - b.d);
  }

  /** The level a tile's distance asks; the one it is held at while that is near enough. */
  private levelFrom(r: Row): number {
    if (this.bakeLevel !== null) return this.bakeLevel;
    const { held, d } = r;
    if (held !== null) {
      const near = surfaceLevelFor(d * (1 - SURFACE_LEVEL_HYSTERESIS), this.levelMetres);
      const far = surfaceLevelFor(d * (1 + SURFACE_LEVEL_HYSTERESIS), this.levelMetres);
      if (held.level >= near && held.level <= far) return held.level;
    }
    return surfaceLevelFor(d, this.levelMetres);
  }

  /** More than the pages hold: nearest first at the level its distance asks, else coarser, while they last. */
  private fit(capacity: number): void {
    // Kept from the last time: nearly in order still, which a sort is quick with.
    if (this.nearest.length !== this.offered.length) this.nearest = [...this.offered];
    this.nearest.sort((a, b) => a.d - b.d);
    let used = 0;
    let full = false;
    for (const r of this.nearest) {
      let got = -1;
      for (let l = r.want; !full && l < SURFACE_LEVELS; l += 1) {
        const { bytes } = this.packed(r, l);
        if (used + bytes > capacity) continue;
        used += bytes;
        got = l;
        break;
      }
      r.want = got;
      if (got >= 0) continue;
      full = true;
      this.stats.beyond += 1;
    }
  }

  /** The offered tiles the saved bakes hold, on their blocks (a tile whose charts changed since is not drawn from one), nearest first. */
  private decideSaved(saved: SavedTiles, eye: readonly number[]): void {
    if (!this.undecided && this.at !== null) return;
    this.stats.beyond = 0;
    this.due = this.offered.filter((r) => r.held === null && saved.get(r.tile.key) !== undefined);
    for (const r of this.due) {
      r.d = boxDistance(r.tile, eye);
      r.moves = false;
    }
    this.due.sort((a, b) => a.d - b.d);
  }

  /** Those waiting for a place get it, nearest first: a few that came whatever the time, and every one held at another level before (its light would go out). */
  private place(more: () => boolean): void {
    const later: Row[] = [];
    let came = 0;
    for (const r of this.due) {
      if (!r.moves) {
        if (later.length > 0 || (came >= PLACED_LEAST && !more())) {
          later.push(r);
          continue;
        }
        came += 1;
      }
      r.moves = false;
      if (this.saved !== null) this.takeSaved(r, this.saved.get(r.tile.key)!);
      else if (!this.take(r)) this.stats.beyond += 1;
    }
    this.due = later;
  }

  /** A saved tile's blocks, where its charts are those it was lit with. */
  private takeSaved(r: Row, s: SavedSurfaceTile): void {
    const packing = this.packed(r, s.level);
    if (packing.blocks.length !== s.blocks.length || packing.blocks.some((side, i) => side !== s.blocks[i]!.side || s.blocks[i]!.page >= this.savedPages) || this.digest(r) !== s.digest) return;
    this.hold(r, s.level, packing, [...s.blocks], s);
  }

  private hold(r: Row, level: number, packing: TilePacking, blocks: AtlasBlock[], saved: SavedSurfaceTile | null = null): void {
    const { min, max, version, key } = r.tile;
    r.held = { min, max, version, level, packing, charts: this.chartsOf(r), blocks, saved };
    this.residents += 1;
    this.allocated.push(key);
  }

  /** Blocks for a tile at the level it is wanted at, else at a coarser one (false: none fit, the pages are too cut up). */
  private take(r: Row): boolean {
    for (let l = r.want; l < SURFACE_LEVELS; l += 1) {
      const packing = this.packed(r, l);
      const blocks: AtlasBlock[] = [];
      for (const side of packing.blocks) {
        const b = this.atlas.alloc(side);
        if (b === null) break;
        blocks.push(b);
      }
      if (blocks.length === packing.blocks.length) {
        this.hold(r, l, packing, blocks);
        this.stats.allocated += 1;
        return true;
      }
      for (const b of blocks) this.atlas.release(b);
    }
    return false;
  }

  usedBytes(): number {
    if (this.saved !== null) {
      let texels = 0;
      for (const r of this.rows.values()) for (const b of r.held?.blocks ?? []) texels += b.side * b.side;
      return texels * SURFACE_TEXEL_BYTES;
    }
    return this.atlas.usedTexels * SURFACE_TEXEL_BYTES;
  }

  /** A resident tile's level (null: not resident). */
  levelOf(key: string): number | null {
    return this.rows.get(key)?.held?.level ?? null;
  }

  /** A resident tile's world box and the texels its charts hold (null: not resident). */
  residentUnit(key: string): { min: readonly number[]; max: readonly number[]; texels: number } | null {
    const r = this.residentOf(key);
    if (r === null) return null;
    let texels = 0;
    for (const p of r.packing.places) texels += p.w * p.h;
    return { min: r.min, max: r.max, texels };
  }

  /** A resident tile's level, blocks, packing and charts (null: not resident). */
  residentOf(key: string): Readonly<Resident> | null {
    return this.rows.get(key)?.held ?? null;
  }

  /** The texel of a point in chart `chart` of tile `key` (null: the tile is not resident). */
  texelOf(key: string, chart: number, point: ChartPoint): SurfaceTexel | null {
    const r = this.residentOf(key);
    if (r === null) return null;
    const place = r.packing.places[chart];
    const c = r.charts[chart];
    if (place === undefined || c === undefined) return null;
    const b = r.blocks[place.block]!;
    if ('index' in point) {
      if (c.kind !== 'surfels' || point.index < 0 || point.index >= place.w * place.h) return null;
      return { page: b.page, x: b.x + place.x + (point.index % place.w), y: b.y + place.y + Math.floor(point.index / place.w), level: r.level };
    }
    if (c.kind !== 'area') return null;
    const iw = areaTexels(c.w, r.level);
    const ih = areaTexels(c.h, r.level);
    const tx = Math.min(iw - 1, Math.max(0, Math.floor((point.u / c.w) * iw)));
    const ty = Math.min(ih - 1, Math.max(0, Math.floor((point.v / c.h) * ih)));
    return { page: b.page, x: b.x + place.x + SURFACE_CHART_BORDER + tx, y: b.y + place.y + SURFACE_CHART_BORDER + ty, level: r.level };
  }

  /** Each resident tile's blocks (for the passes that write light, and the checks). */
  forEachResident(cb: (key: string, level: number, blocks: readonly AtlasBlock[], packing: TilePacking, charts: readonly SurfaceChart[]) => void): void {
    for (const [key, { held }] of this.rows) if (held !== null) cb(key, held.level, held.blocks, held.packing, held.charts);
  }

  /** What became resident (or was packed again) and what was let go since the last call. */
  takeChanges(): { allocated: string[]; freed: string[] } {
    const out = { allocated: this.allocated, freed: this.freed };
    this.allocated = [];
    this.freed = [];
    return out;
  }

  diagnostics(): SurfaceCacheDiagnostics {
    const levels = new Array<number>(SURFACE_LEVELS).fill(0);
    let charts = 0;
    this.forEachResident((_key, level, _blocks, _packing, of) => {
      levels[level]! += 1;
      charts += of.length;
    });
    return {
      budgetBytes: this.budget,
      usedBytes: this.usedBytes(),
      peakUsedBytes: this.stats.peak,
      pageBytes: this.pageCount * SURFACE_PAGE_BYTES,
      pages: this.pageCount,
      tiles: { offered: this.stats.offered, resident: this.residents, beyond: this.stats.beyond },
      levels,
      charts,
      evicted: this.stats.evicted,
      allocated: this.stats.allocated,
      relevelled: this.stats.relevelled,
      ms: this.stats.ms,
    };
  }
}

