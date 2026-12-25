/**
 * A bake's saved light as the live light's starting state: a WebGPU page on
 * the medium or high tier starts from the light its scenes were baked with
 * and updates only what changed since, instead of lighting everything from
 * nothing.
 *
 * - **Cache.** A tile made resident while the light is live, at the level
 *   the bake lit it at, on the charts it was lit with (its digest), takes
 *   the saved texels into its new blocks (`take`: the light runtime copies
 *   them in place of clearing the blocks) and its units are settled. What
 *   the saved texels lack is then marked stale on them: the direct light of
 *   `mixed` and `realtime` lights (a bake saves only `baked` lights' direct
 *   light) and of `baked` lights added, changed or gone since the bake.
 *   A tile whose charts or place changed since the bake, one listed now
 *   that the bake did not save (an object added since) and one the bake
 *   saved that is no longer listed (an object gone, where its saved box
 *   was) are geometry changes, marked round them once as any edit is: what
 *   they shadow or bounce onto was saved without them (or with them). A
 *   tile seeded later is marked too where one of them reaches it, so its
 *   saved light never settles over a change.
 * - **Probes.** Probes placed and never updated take their saved light
 *   (`LiveProbes.seedSteps`); those `realtime` lights reach, and those of
 *   lights or geometry changed since the bake, are stale again.
 *
 * A bake's thousands of tiles and probes take their light over frames.
 *
 * Nothing is seeded while a bake runs: a bake lights from what the scene
 * is, not from the last bake.
 *
 * Pure (no three.js).
 */
import type { Steps } from './steps';
import type { AtlasBlock } from './surface-cache-atlas';
import type { SavedSurfaceTile, SurfaceCache, SurfaceTile } from './surface-cache';
import { MARKED_BOXES, joinBoxes, type CacheLight, type ChangedBox, type SurfaceChanges } from './surface-changes';
import type { LiveProbes, SavedProbeGrid } from './surface-probes';
import type { SurfaceRelight } from './surface-relight';

/** The saved light the live light starts from (the loaded scenes' bakes together). */
export interface SurfaceSeed {
  /** The saved tiles by key, their blocks on `texels`' pages. */
  readonly tiles: ReadonlyMap<string, SavedSurfaceTile>;
  /** The saved pages (`SURFACE_PAGE_TEXELS`² RGBA half floats each). */
  readonly texels: Uint16Array;
  /** The saved probe grids by tile key (null: none saved under it). */
  probes(key: string): SavedProbeGrid | null;
  /** The bakes' lights as they were (baked and mixed; null: not known). */
  readonly lights: readonly CacheLight[] | null;
}

/** A saved block copied into a tile's new block. */
export interface SeedCopy {
  readonly to: AtlasBlock;
  readonly from: AtlasBlock;
  readonly texels: Uint16Array;
}

export interface SurfaceSeedingDeps {
  readonly cache: SurfaceCache;
  readonly relight: SurfaceRelight;
  readonly changes: SurfaceChanges;
  readonly probes: LiveProbes;
  /** A ready tile by key. */
  tile(key: string): SurfaceTile | undefined;
  /** The tiles listed now, once every surface of the loaded scenes is made (null until then). */
  listed(): readonly SurfaceTile[] | null;
  /** A resident tile's unit keys. */
  unitsOf(key: string): readonly string[];
}

/** Resident tiles looked up in the seed in one frame whether or not there is time for them. */
const LOOKED_UP_LEAST = 8;

export class SurfaceSeeding {
  private seed: SurfaceSeed | null = null;
  private held = false;
  private copies: SeedCopy[] = [];
  private cleared: AtlasBlock[] = [];
  /** The resident tiles wait for the seed (it came, or the light went live), and those of them yet to be looked up in it. */
  private residentDue = false;
  private due: string[] = [];
  /** The probes' layout the seed was given to, and the giving under way. */
  private probeLayout = -1;
  private probeJob: { readonly layout: number; readonly steps: Steps<void> } | null = null;
  /** Where the scenes differ from the seed (geometry changes since the bake; null: not compared yet). */
  private changedBoxes: ChangedBox[] | null = null;
  /** Tiles changed since the bake, found as they are looked up, with where they are and were. */
  private readonly redrawn = new Map<string, readonly ChangedBox[]>();
  /** Of all those, the ones not marked yet; and all of them as few boxes that hold them (null: to be made). */
  private unmarked: ChangedBox[] = [];
  private joined: readonly ChangedBox[] | null = null;
  /** Units that took saved light since the changes were last marked. */
  private lit: string[] = [];
  /** Probes that took saved light (for the checks). */
  seededProbes = 0;
  /** Tiles that took saved light (for the checks). */
  seededTiles = 0;

  constructor(private readonly d: SurfaceSeedingDeps) {}

  /** The saved light to start from (null: none). */
  set(seed: SurfaceSeed | null): void {
    if (seed === this.seed) return;
    this.seed = seed;
    this.startOver();
    this.changedBoxes = null;
    this.redrawn.clear();
    this.unmarked = [];
    this.joined = null;
  }

  /** Every tile and probe is to be given the seed. */
  private startOver(): void {
    this.residentDue = true;
    this.probeLayout = -1;
    this.probeJob = null;
  }

  /** Whether a bake runs. */
  get holds(): boolean {
    return this.held;
  }

  /** While a bake runs nothing is seeded. */
  hold(on: boolean): void {
    this.held = on;
    if (!on) this.startOver();
  }

  /** The light went live: the tiles resident by then take the seed. */
  wentLive(): void {
    this.residentDue = true;
  }

  /** Atlas blocks just handed to a tile on the live light: given the saved light when it holds them, else cleared. */
  handOut(key: string, blocks: readonly AtlasBlock[]): void {
    if (!this.tile(key)) for (const b of blocks) this.cleared.push(b);
  }

  /** The blocks handed out since the last call: those to clear (they hold another tile's light) and the saved blocks to copy in. */
  take(): { clear: AtlasBlock[]; copies: SeedCopy[] } {
    const out = { clear: this.cleared, copies: this.copies };
    this.cleared = [];
    this.copies = [];
    return out;
  }

  /** A resident tile takes the saved light: true when it did. */
  private tile(key: string): boolean {
    const seed = this.seed;
    const s = seed?.tiles.get(key);
    if (seed === null || s === undefined || this.held) return false;
    const t = this.d.tile(key);
    const r = this.d.cache.residentOf(key);
    if (t === undefined || r === null) return false;
    if (this.d.cache.digestOf(t) !== s.digest) {
      // Changed since the bake: an edit's marks round it (made in `frame`); its own light starts over.
      if (!this.redrawn.has(key)) {
        const boxes = [{ min: t.min, max: t.max }, ...(s.min !== undefined && s.max !== undefined ? [{ min: s.min, max: s.max }] : [])];
        this.redrawn.set(key, boxes);
        this.found(boxes);
      }
      return false;
    }
    if (s.level !== r.level || s.blocks.length !== r.blocks.length || s.blocks.some((b, i) => b.side !== r.blocks[i]!.side)) return false;
    r.blocks.forEach((to, i) => this.copies.push({ to, from: s.blocks[i]!, texels: seed.texels }));
    for (const u of this.d.unitsOf(key)) {
      this.d.relight.settle(u);
      this.lit.push(u);
    }
    this.seededTiles += 1;
    return true;
  }

  /** Geometry changed in these boxes since the bake. */
  private found(boxes: readonly ChangedBox[]): void {
    for (const b of boxes) this.unmarked.push(b);
    this.joined = null;
  }

  /**
   * Once a frame after the cache's units are synced: resident tiles waiting
   * for the seed, and probes placed since, while there is time (`more`).
   */
  frame(live: boolean, more: () => boolean = () => true): void {
    const { seed } = this;
    if (seed === null || this.held) return;
    if (this.changedBoxes === null) {
      this.changedBoxes = this.compare(seed);
      if (this.changedBoxes !== null) this.found(this.changedBoxes);
    }
    if (live && this.residentDue) {
      this.residentDue = false;
      this.due = [];
      this.d.cache.forEachResident((key) => this.due.push(key));
    }
    for (let n = 0; this.due.length > 0 && (n < LOOKED_UP_LEAST || more()); n += 1) this.tile(this.due.pop()!);
    this.stepProbes(seed, more);
    this.mark(seed);
  }

  /** Tiles or probes that do not have the seed's light yet. */
  get waiting(): boolean {
    return this.due.length > 0 || this.probeJob !== null;
  }

  /** The probes placed and never lit take the seed's light, a few bricks a step. */
  private stepProbes(seed: SurfaceSeed, more: () => boolean): void {
    const { probes } = this.d;
    // Placed again meanwhile: what they took went with them, and the new ones are to be given theirs.
    if (this.probeJob !== null && this.probeJob.layout !== probes.layout) this.probeJob = null;
    if (this.probeJob === null) {
      if (probes.count === 0 || probes.layout === this.probeLayout) return;
      this.probeJob = { layout: probes.layout, steps: probes.seedSteps((key) => seed.probes(key)) };
    }
    const { steps } = this.probeJob;
    while (steps.next().done !== true) if (!more()) return;
    this.probeJob = null;
    // After the seed: probes that took saved light are laid out again (their records go to the GPU).
    this.probeLayout = probes.layout;
  }

  /** What took saved light is stale where that is not what is there now, and so is all that a change since the bake reaches (once). */
  private mark(seed: SurfaceSeed): void {
    const { changes, relight, probes } = this.d;
    const took = probes.takeSeeded();
    this.seededProbes += took;
    if (this.lit.length === 0 && took === 0 && this.unmarked.length === 0) return;
    this.joined ??= joinBoxes([...(this.changedBoxes ?? []), ...[...this.redrawn.values()].flat()], MARKED_BOXES);
    const changed = changes.reachedFrom(this.joined);
    if (this.lit.length > 0) {
      relight.markAmong(this.lit, changes.sinceBake(seed.lights));
      relight.markAmong(this.lit, changed);
      this.lit = [];
    }
    if (took > 0) {
      probes.markBoxes(changes.probesSinceBake(seed.lights));
      probes.markBoxes(changed);
    }
    if (this.unmarked.length === 0) return;
    changes.geometriesChanged(this.unmarked);
    this.unmarked = [];
  }

  /**
   * The bake's tiles against those listed now: a box round each tile listed
   * that the bake did not save, and round each saved tile no longer listed
   * (a file saved without boxes: everywhere). Null until every surface is made.
   */
  private compare(seed: SurfaceSeed): ChangedBox[] | null {
    const listed = this.d.listed();
    if (listed === null) return null;
    const out: ChangedBox[] = [];
    const keys = new Set<string>();
    for (const t of listed) {
      keys.add(t.key);
      if (!seed.tiles.has(t.key)) out.push({ min: t.min, max: t.max });
    }
    for (const [key, t] of seed.tiles) {
      if (keys.has(key)) continue;
      if (t.min !== undefined && t.max !== undefined) out.push({ min: t.min, max: t.max });
      else {
        // Where it stood is not known: every surface lit so far.
        const b = this.d.relight.bounds();
        if (b !== null) out.push(b);
      }
    }
    return out;
  }
}
