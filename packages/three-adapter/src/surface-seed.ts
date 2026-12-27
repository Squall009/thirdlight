/**
 * A bake's saved light as the live light's starting state: a WebGPU page on
 * the medium or high tier starts from the light its scenes were baked with
 * and updates only what changed since, instead of lighting everything from
 * nothing.
 *
 * - **Cache.** A tile made resident while the light is live, at the level
 *   the bake lit it at, on the charts it was lit with (its digest), takes
 *   the saved texels into its blocks (`take`: the light runtime writes them)
 *   and is settled. What the saved texels lack is then marked stale on it:
 *   the direct light of `mixed` and `realtime` lights (a bake saves only
 *   `baked` lights' direct light) and of `baked` lights added, changed or
 *   gone since the bake.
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
 * A bake's thousands of tiles and probes take their light over frames, the
 * tiles nearest an eye first: a page of texels a frame, a tile of several
 * pages over as many frames. A tile that waits for its turn is lit as any
 * other is; one that has part of its saved light is not, until it has all of
 * it (the bake's would go over what was lit).
 *
 * Nothing is seeded while a bake runs: a bake lights from what the scene
 * is, not from the last bake.
 *
 * Pure (no three.js).
 */
import type { Steps } from './steps';
import { SURFACE_PAGE_BYTES, SURFACE_PAGE_TEXELS, SURFACE_TEXEL_BYTES, type AtlasBlock } from './surface-cache-atlas';
import type { SavedSurfaceTile, SurfaceCache, SurfaceTile } from './surface-cache';
import { MARKED_BOXES, joinBoxes, type CacheLight, type ChangedBox, type SurfaceChanges } from './surface-changes';
import type { LiveProbes, SavedProbeGrid } from './surface-probes';
import { boxDistance, type EyePlaces } from './eye-places';
import type { SurfaceRelight } from './surface-relight';

/** A bake's surfaces, as the live light starts from them (one object for as long as the bake is loaded: it tells it from others). */
export interface SeedPart {
  /** The saved tiles by key, their blocks on `texels`' pages. */
  readonly tiles: ReadonlyMap<string, SavedSurfaceTile>;
  /** The saved pages (`SURFACE_PAGE_TEXELS`² RGBA half floats each). */
  readonly texels: Uint16Array;
}

/** The saved light the live light starts from (the loaded scenes' bakes together). */
export interface SurfaceSeed {
  /** Each bake's surfaces: of two tiles of one key the later one's is taken. */
  readonly parts: readonly SeedPart[];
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

/** A tile that takes its saved light, block after block. */
interface Giving {
  readonly key: string;
  /** Its blocks as they were when it was looked up (others once it was let go or packed again). */
  readonly to: readonly AtlasBlock[];
  readonly from: readonly AtlasBlock[];
  readonly texels: Uint16Array;
  /** The block to copy next. */
  next: number;
}

/** A saved block's texels row by row: a whole page as it lies there, another block's rows put together in `into`. */
export function savedBlock({ from: { page, x, y, side }, texels }: SeedCopy, into: Uint16Array): Uint16Array {
  const stride = SURFACE_PAGE_TEXELS * 4;
  const row = side * 4;
  const first = (page * SURFACE_PAGE_TEXELS + y) * stride + x * 4;
  if (row === stride) return texels.subarray(first, first + side * row);
  for (let k = 0; k < side; k += 1) into.set(texels.subarray(first + k * stride, first + k * stride + row), k * row);
  return into.subarray(0, side * row);
}

/** The bake that `seed` has tile `key` from, and the tile as it saved it (null: none did). */
function savedIn(seed: SurfaceSeed | null, key: string): { readonly part: SeedPart; readonly tile: SavedSurfaceTile } | null {
  const parts = seed?.parts ?? [];
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const tile = parts[i]!.tiles.get(key);
    if (tile !== undefined) return { part: parts[i]!, tile };
  }
  return null;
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
  /** Where the frame is seen from. */
  readonly eyes: EyePlaces;
}

/** Resident tiles looked up in the seed in one frame whether or not there is time for them. */
const LOOKED_UP_LEAST = 8;
/** Saved light copied in one frame while frames are shown (bytes; a block at least): about a millisecond of the page. */
export const SEEDED_BYTES = SURFACE_PAGE_BYTES;
/** What writing a block takes whatever its size, as so many bytes more. */
const BLOCK_CALL_BYTES = 2048;

export class SurfaceSeeding {
  private seed: SurfaceSeed | null = null;
  private held = false;
  private copies: SeedCopy[] = [];
  private cleared: AtlasBlock[] = [];
  /** The resident tiles wait for the seed (the light went live), or those of bakes that came do. */
  private residentDue = false;
  private came: SeedPart[] = [];
  /** The tiles to be looked up in the seed, in order; and the one that has part of its saved light. */
  private readonly due = new Set<string>();
  private giving: Giving | null = null;
  /** The probes' layout the seed was given to, and the giving under way. */
  private probeLayout = -1;
  private probeJob: { readonly layout: number; readonly steps: Steps<void> } | null = null;
  /** Where the scenes differ from the seed, by the tile that does (geometry changes since the bake); not compared yet with the seed as it is now. */
  private differs: ReadonlyMap<string, ChangedBox> = new Map();
  private uncompared = true;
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

  /**
   * The saved light to start from (null: none). A bake that was in the last
   * one too has given its tiles their light, or is about to: only those of
   * bakes that came are given theirs, else what was lit since (a realtime
   * lamp's light, which no bake saves) would go out where nothing changed.
   */
  set(seed: SurfaceSeed | null): void {
    if (seed === this.seed) return;
    const was = this.seed;
    this.seed = seed;
    const had = new Set(was?.parts);
    this.came = (seed?.parts ?? []).filter((p) => !had.has(p) || this.came.includes(p));
    this.probeLayout = -1;
    this.probeJob = null;
    this.uncompared = true;
    for (const key of this.redrawn.keys()) if (savedIn(seed, key)?.tile !== savedIn(was, key)?.tile) this.redrawn.delete(key);
    if (seed === null) {
      this.stopGiving();
      this.differs = new Map();
      this.unmarked = [];
    }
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
    if (on) this.stopGiving();
    else this.startOver();
  }

  /** No tile is given saved light any more: one that has part of it is lit instead. */
  private stopGiving(): void {
    this.due.clear();
    if (this.giving !== null) this.d.relight.markUnit(this.giving.key);
    this.giving = null;
  }

  /** The scene's tiles came, went or changed: where they differ from the seed is told anew. */
  sceneChanged(): void {
    this.uncompared = true;
  }

  /** The light went live: the tiles resident by then take the seed. */
  wentLive(): void {
    this.residentDue = true;
  }

  /** Atlas blocks just handed to a tile on the live light: to be cleared, and given the saved light where a bake holds it. */
  handOut(key: string, blocks: readonly AtlasBlock[]): void {
    for (const b of blocks) this.cleared.push(b);
    if (!this.held && savedIn(this.seed, key) !== null) this.due.add(key);
  }

  /** Since the last call: the blocks to clear (they hold another tile's light), then the saved blocks to copy in. */
  take(): { clear: AtlasBlock[]; copies: SeedCopy[] } {
    const out = { clear: this.cleared, copies: this.copies };
    this.cleared = [];
    this.copies = [];
    return out;
  }

  /** A resident tile as it takes the saved light (null: it has none, or not for how the tile is now). */
  private lookUp(key: string): Giving | null {
    const saved = savedIn(this.seed, key);
    if (saved === null) return null;
    const { tile: s, part } = saved;
    const t = this.d.tile(key);
    const r = this.d.cache.residentOf(key);
    if (t === undefined || r === null) return null;
    if (this.d.cache.digestOf(t) !== s.digest) {
      // Changed since the bake: an edit's marks round it (made in `frame`); its own light starts over.
      if (!this.redrawn.has(key)) {
        const boxes = [{ min: t.min, max: t.max }, ...(s.min !== undefined && s.max !== undefined ? [{ min: s.min, max: s.max }] : [])];
        this.redrawn.set(key, boxes);
        this.found(boxes);
      }
      return null;
    }
    if (s.level !== r.level || s.blocks.length !== r.blocks.length || s.blocks.some((b, i) => b.side !== r.blocks[i]!.side)) return null;
    return { key, to: r.blocks, from: s.blocks, texels: part.texels, next: 0 };
  }

  /** The tiles due take their saved light while there is time (`more`), `most` bytes of it at most. */
  private give(more: () => boolean, most: number): void {
    // Let go meanwhile, or packed again: its blocks may be another tile's.
    if (this.giving !== null && this.d.cache.residentOf(this.giving.key)?.blocks !== this.giving.to) this.giving = null;
    let bytes = this.copyOn(0, most);
    let n = 0;
    for (const key of this.due) {
      if (this.giving !== null || (n >= LOOKED_UP_LEAST && !more())) return;
      n += 1;
      this.due.delete(key);
      this.giving = this.lookUp(key);
      bytes = this.copyOn(bytes, most);
    }
  }

  /** The next blocks of the tile that is given its light are copied beside `bytes` of others', as far as the frame takes them; returns the bytes with them. */
  private copyOn(bytes: number, most: number): number {
    const g = this.giving;
    if (g === null) return bytes;
    for (; g.next < g.to.length; g.next += 1) {
      const to = g.to[g.next]!;
      const size = to.side * to.side * SURFACE_TEXEL_BYTES + BLOCK_CALL_BYTES;
      if (bytes > 0 && bytes + size > most) return bytes;
      bytes += size;
      this.copies.push({ to, from: g.from[g.next]!, texels: g.texels });
    }
    this.giving = null;
    this.d.relight.settle(g.key);
    this.lit.push(g.key);
    this.seededTiles += 1;
    return bytes;
  }

  /** Geometry changed in these boxes since the bake. */
  private found(boxes: readonly ChangedBox[]): void {
    for (const b of boxes) this.unmarked.push(b);
    this.joined = null;
  }

  /**
   * Once a frame after the cache's units are synced, before its texels are
   * planned: tiles waiting for the seed, and probes placed since, while there
   * is time (`more`) and for `most` bytes of saved light.
   */
  frame(live: boolean, more: () => boolean = () => true, most = Infinity): void {
    const { seed } = this;
    if (seed === null || this.held) return;
    if (this.uncompared) this.compare(seed);
    if (live) this.residentsDue();
    this.give(more, most);
    this.stepProbes(seed, more);
    this.mark(seed);
    // Not lit until it has all of its saved light; what that lacks is marked then.
    if (this.giving !== null) this.d.relight.settle(this.giving.key);
  }

  /** The resident tiles that are to be looked up in the seed: all of them, or those that a bake that came has the light of. */
  private residentsDue(): void {
    if (!this.residentDue && this.came.length === 0) return;
    const { cache, eyes } = this.d;
    const keys: { readonly key: string; readonly d: number }[] = [];
    const add = (key: string): void => {
      const { min, max } = cache.residentOf(key)!;
      keys.push({ key, d: boxDistance(min, max, eyes) });
    };
    if (this.residentDue) {
      this.due.clear();
      this.giving = null;
      cache.forEachResident(add);
    } else for (const part of this.came) for (const key of part.tiles.keys()) if (savedIn(this.seed, key)?.part === part && cache.residentOf(key) !== null) add(key);
    this.residentDue = false;
    this.came = [];
    for (const { key } of keys.sort((a, b) => a.d - b.d)) this.due.add(key);
  }

  /** Tiles or probes that do not have the seed's light yet. */
  get waiting(): boolean {
    return this.due.size > 0 || this.giving !== null || this.probeJob !== null;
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
    this.joined ??= joinBoxes([...this.differs.values(), ...[...this.redrawn.values()].flat()], MARKED_BOXES);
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
   * The bakes' tiles against those listed now: a box round each tile listed
   * that no bake saved, and round each saved tile no longer listed (a file
   * saved without boxes: everywhere). Those that differed before are marked
   * already. Nothing until every surface is made.
   */
  private compare(seed: SurfaceSeed): void {
    const listed = this.d.listed();
    if (listed === null) return;
    const out = new Map<string, ChangedBox>();
    const keys = new Set<string>();
    for (const t of listed) {
      keys.add(t.key);
      if (!seed.parts.some(({ tiles }) => tiles.has(t.key))) out.set(t.key, { min: t.min, max: t.max });
    }
    for (const { tiles } of seed.parts) {
      for (const [key, t] of tiles) {
        if (keys.has(key)) continue;
        // Where it stood is not known: every surface lit so far.
        const box = t.min !== undefined && t.max !== undefined ? { min: t.min, max: t.max } : this.d.relight.bounds();
        if (box !== null) out.set(key, box);
      }
    }
    this.found([...out].filter(([key]) => !this.differs.has(key)).map(([, box]) => box));
    this.differs = out;
    this.uncompared = false;
  }
}
