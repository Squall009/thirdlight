/**
 * The shadow atlas's plan: which shadowed local lights get a tile of the one
 * shared depth texture, how large, and which tiles are drawn this frame
 * (`shadow-atlas-draw.ts` draws them; the light loop samples a light's tile
 * through the matrix and rectangle in its record). Pure: no GPU.
 *
 * - **A memory budget, not a count.** The atlas is a square of a quality
 *   level's side (`shadowAtlas`); lights are ranked by how large they are on
 *   screen (their reach over their distance from the eye, {@link shadowRank})
 *   and served best first. A light the atlas has no room for draws
 *   unshadowed; no number of lights is a limit.
 * - **Tile sizes** follow the rank, powers of two from
 *   {@link SPOT_TILE_MIN} to {@link SPOT_TILE_MAX} for a spot (its own map
 *   was the ceiling), {@link FACE_TILE_MIN} to {@link FACE_TILE_MAX} a face
 *   for a light seen through several faces (a point light's six, an area
 *   light's five), never past the atlas; a light that does not fit at its
 *   size takes smaller tiles before none. A light's faces are one grant:
 *   all of them or none, all the same size, so it is never half shadowed. Tiles come from a quadtree (buddy)
 *   allocator: a freed tile merges with its free siblings, so the atlas does
 *   not fragment into slivers.
 * - **No thrash.** A light keeps its tile's size until its rank has asked
 *   for another for {@link ATLAS_HOLD_FRAMES} frames; a resized light keeps
 *   sampling its old tile until the new one is drawn. A host drawing on
 *   demand draws those frames (`moving`), so a still view ends with each
 *   light's tile at the size its rank asks for, unless there was no room.
 * - **No pop.** A light gaining a tile fades its shadow in over
 *   {@link ATLAS_FADE_SECONDS} (over frames, however long since the last:
 *   {@link ATLAS_FADE_STEP_MAX}); one losing its tile to a better-ranked light
 *   fades it out over the same time before the tile is given away (it keeps
 *   sampling its own, still valid, depth meanwhile). Shadows also fade out
 *   with distance from the eye (from 3/4 of {@link LOCAL_SHADOW_DISTANCE}).
 * - **Out of view.** A light out of view (or in a room no portal shows) keeps
 *   its tiles until another light asks for their room, so a view that turns
 *   away and back draws none of them again; what changed in them meanwhile is
 *   drawn when it is seen again. The one unseen the longest gives way first,
 *   before a light in view takes a smaller tile or none. One that moved while
 *   unseen has nothing worth keeping.
 * - **Redraws, a view at a time.** A tile is one view of its light, and
 *   drawing it is a pass of its own: what it costs the page does not shrink
 *   with its size, so a frame draws {@link atlasViewsAFrame} of them at most
 *   (and {@link ATLAS_REDRAW_SHARE} of the atlas's texels; one of which all
 *   casters are drawn counts as several). Only the views
 *   that show something which came, left or was built anew are drawn again,
 *   and those in which something moved so far that the tile would show it:
 *   how far is added up from frame to frame, as the light sees it
 *   ({@link AtlasRequest.strayed}), and a view is due at
 *   {@link ATLAS_DUE_TEXELS} of its texels. A banner in the wind and a figure
 *   that breathes come due every few frames, a runner in every one.
 *   New tiles and a resized light's are drawn over several frames too, and are
 *   sampled once all are there. A light that moved is the exception: its views
 *   are drawn together, from one place, and until then it is sampled from where
 *   it was.
 * - **Turns.** There are nearly always more views due than a frame draws. The
 *   ones go first that have been the most wrong on screen for the longest: each
 *   frame a view waits, how far off it is adds to its claim, by its light's
 *   rank. So a view that shows a runner by a near lamp comes round more often
 *   than one with a curtain by a far one, and none waits for ever. The light
 *   largest on screen, when it moves, goes every frame, and leaves at least one
 *   view for the others. A tile left over keeps its last depth until its turn.
 * - **Eviction.** A light without room takes a tile from a holder only when
 *   it outranks it by {@link ATLAS_EVICT_MARGIN}: two lights of about the
 *   same rank would otherwise take the tile from each other in turn.
 */
import { frameArbiter, smoothstep } from '@thirdlight/shared';

/** Metres from the eye at which a local light's shadow has faded out (from 3/4 of it on). */
export const LOCAL_SHADOW_DISTANCE = 40;
/** A spot light's tile: the smallest and the largest side (texels; the largest was its own shadow map's). */
export const SPOT_TILE_MIN = 128;
export const SPOT_TILE_MAX = 1024;
/** A face of a light seen through several (a point light's six): the smallest and the largest side (the largest was a point light's own map's). */
export const FACE_TILE_MIN = 64;
export const FACE_TILE_MAX = 512;
/** Frames a light's rank must ask for another tile size before it gets it. */
export const ATLAS_HOLD_FRAMES = 30;
/** Seconds a shadow takes to fade in on a new tile, and out when the tile is given away. */
export const ATLAS_FADE_SECONDS = 0.25;
/**
 * The most a frame advances a fade by (s). A host drawing on demand draws again only while something moves, so
 * the first frame after an idle spell or a skipped precompile has a long time step: taken whole, it ends a fade
 * at once (the shadow pops in) and no later frame comes to show the atlas settled.
 */
export const ATLAS_FADE_STEP_MAX = 1 / 30;
/**
 * The share of the atlas's texels drawn a frame at most. Depth alone fills fast: this binds on a small atlas of large
 * tiles only, elsewhere the views do.
 */
export const ATLAS_REDRAW_SHARE = 0.5;
/** The longest frame interval the views a frame are cut for (ms): a faster display's frames are shorter, and there are more of them. */
const WHOLE_VIEWS_INTERVAL_MS = 1000 / 60;
/**
 * Views drawn a frame at most into an atlas of `side`: two, and one more for each 4,096 texels of its side; on a
 * display faster than 60 Hz as many a second (two a frame at least).
 */
export function atlasViewsAFrame(side: number, intervalMs: number | null = null): number {
  const views = 2 + Math.floor(side / 4096);
  return intervalMs === null ? views : Math.max(2, Math.round(views * Math.min(1, intervalMs / WHOLE_VIEWS_INTERVAL_MS)));
}
/** A view is drawn again once what moved in it can be this many of its tile's texels from where it shows it. */
export const ATLAS_DUE_TEXELS = 1;
/** How far off a view is that lacks something, shows something that is gone, or was never drawn: as if all of it had moved this far (metres a metre from the light). */
const ATLAS_CHANGED_BY = 0.1;
/** A view all of whose casters are drawn counts as this many of those a frame draws: the others copy what stands from a layer, and draw what moves. */
const ATLAS_ANEW_VIEWS = 3;
/** The share of the largest claim another view of a light drawn in the same frame has to have to go before it. */
const ATLAS_SAME_LIGHT_SHARE = 0.5;
/** The rank a light's claim to a turn counts with, at least and at most: the far ones wait a few times as long as the near ones, not for ever. */
const CLAIM_RANK_MIN = 0.1;
const CLAIM_RANK_MAX = 1;
/** How many times a holder's rank a light must have to take its tile when the atlas is full. */
export const ATLAS_EVICT_MARGIN = 1.25;
/** The reach a light without a range is ranked with (m). */
export const UNBOUNDED_SHADOW_REACH = 20;

/**
 * A shadowed light's rank for the view: its reach over its distance from the
 * eye (how large its light is on screen), 0 when it is not seen or its
 * shadow has faded out with distance; and that fade (1 near, 0 at
 * {@link LOCAL_SHADOW_DISTANCE}).
 */
export function shadowRank(reach: number, distance: number, seen: boolean): { rank: number; fade: number } {
  const fade = 1 - smoothstep(LOCAL_SHADOW_DISTANCE * 0.75, LOCAL_SHADOW_DISTANCE, distance);
  return { rank: seen && fade > 0 ? reach / Math.max(distance, 1) : 0, fade };
}

/** The tile side a rank asks for: the largest at a reach half the distance or nearer, halving as the light shrinks on screen. */
export function tileSizeFor(rank: number, side: number, min = SPOT_TILE_MIN, max = SPOT_TILE_MAX): number {
  const top = Math.min(max, side);
  const want = top * Math.min(1, 2 * rank);
  let s = top;
  while (s > min && s / 2 >= want) s /= 2;
  return Math.max(Math.min(min, side), s);
}

/** A square tile of the atlas (texels from the top left). */
export interface AtlasTile {
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

/**
 * Power-of-two square tiles of a square atlas: a quadtree's free blocks per
 * level, split on demand and merged back when all four children are free.
 */
export class QuadAllocator {
  /** Free blocks per level (level 0: the whole atlas), by their index in that level's grid. */
  private readonly free: Set<number>[] = [];
  private readonly levels: number;

  constructor(
    readonly side: number,
    readonly min: number,
  ) {
    this.levels = Math.max(1, Math.round(Math.log2(side / Math.min(min, side))) + 1);
    for (let l = 0; l < this.levels; l += 1) this.free.push(new Set());
    this.free[0]!.add(0);
  }

  /** A free tile of `size` (a power of two, `min` to `side`), or null. */
  alloc(size: number): AtlasTile | null {
    const level = this.levelOf(size);
    if (level < 0) return null;
    let l = level;
    while (l >= 0 && this.free[l]!.size === 0) l -= 1;
    if (l < 0) return null;
    // The lowest index first (tiles pack towards the top left).
    let index = Math.min(...this.free[l]!);
    this.free[l]!.delete(index);
    // Split down: keep the first child, free the other three.
    while (l < level) {
      const n = 1 << l;
      const x = index % n;
      const y = Math.floor(index / n);
      l += 1;
      const m = 1 << l;
      const c = 2 * x + 2 * y * m;
      this.free[l]!.add(c + 1);
      this.free[l]!.add(c + m);
      this.free[l]!.add(c + m + 1);
      index = c;
    }
    const n = 1 << level;
    return { x: (index % n) * size, y: Math.floor(index / n) * size, size };
  }

  /** Give a tile back (merging free siblings up the tree). */
  release(t: AtlasTile): void {
    let l = this.levelOf(t.size);
    if (l < 0) return;
    let n = 1 << l;
    let index = t.x / t.size + (t.y / t.size) * n;
    while (l > 0) {
      const x = index % n;
      const y = Math.floor(index / n);
      const bx = x - (x % 2);
      const by = y - (y % 2);
      const siblings = [bx + by * n, bx + 1 + by * n, bx + (by + 1) * n, bx + 1 + (by + 1) * n].filter((s) => s !== index);
      if (!siblings.every((s) => this.free[l]!.has(s))) break;
      for (const s of siblings) this.free[l]!.delete(s);
      l -= 1;
      n = 1 << l;
      index = bx / 2 + (by / 2) * n;
    }
    this.free[l]!.add(index);
  }

  /** Texels in free blocks. */
  freeTexels(): number {
    let t = 0;
    for (let l = 0; l < this.levels; l += 1) t += this.free[l]!.size * (this.side >> l) ** 2;
    return t;
  }

  private levelOf(size: number): number {
    if (size > this.side || size < this.min) return -1;
    const l = Math.round(Math.log2(this.side / size));
    return l < this.levels && this.side >> l === size ? l : -1;
  }
}

/** One shadowed light's wish this frame. Its views are told by bits, from its first. */
export interface AtlasRequest {
  /** The light (any object that stays the same for it). */
  readonly key: object;
  /** {@link shadowRank}'s rank and fade (rank 0: not seen now). */
  readonly rank: number;
  readonly fade: number;
  /** The views its shadow takes (absent: 1, a spot's; a point light's 6), each a tile of {@link FACE_TILE_MIN}–{@link FACE_TILE_MAX}. */
  readonly faces?: number;
  /** Views that show something else than at the last frame: something came or left there, or a static caster changed. */
  readonly dirty?: number;
  /** How far what moves in each view went since the last frame, as the light sees it (metres a metre from it; absent: nothing did). */
  readonly strayed?: ArrayLike<number>;
  /** Views in which all casters are drawn when they are drawn next, not only those that move. */
  readonly anew?: number;
  /** Views that something able to move is in now, whether it moved or not: drawn once more when it has left. */
  readonly moving?: number;
  /** It moved or turned since the last frame. */
  readonly moved?: boolean;
}

/** What a light has of the atlas this frame. */
export interface AtlasGrant {
  /** The tiles it samples, one a view (null: unshadowed). */
  readonly tiles: readonly AtlasTile[] | null;
  /** Its shadow's strength (0–1: the fades). */
  readonly intensity: number;
  /** The tiles it draws into this frame (its sampled ones, or those it is moving to; null: none), and the views drawn. */
  readonly draw: readonly AtlasTile[] | null;
  readonly views: number;
  /** Its sampled tiles show it where it is now (false: it moved, and they show it where it was until it has its turn). */
  readonly inPlace: boolean;
}

interface Held {
  /** Its tiles, one a view, all one size. */
  tile: AtlasTile[] | null;
  /** Tiles it moves to once all are drawn (a resize). */
  next: AtlasTile[] | null;
  /** The views it takes, and their bits. */
  readonly faces: number;
  readonly all: number;
  /** Its sampled tiles hold its depth. */
  drawn: boolean;
  /** Views still to draw before the tiles it was given last can be sampled. */
  missing: number;
  /** Views whose depth is old, those whose depth shows something able to move, and those such a thing is in now. */
  stale: number;
  shows: number;
  moving: number;
  /** How far off each view can be since it was drawn ({@link AtlasRequest.strayed}, added up), and its claim to the next turn. */
  readonly off: Float64Array;
  readonly claim: Float64Array;
  /** Those that take long to draw ({@link AtlasRequest.anew}). */
  anew: number;
  /** It moved since its tiles were drawn. */
  moved: boolean;
  /** Frames its rank has asked for another size, the size it asks for, and one it found no room for (0: none). */
  asking: number;
  wants: number;
  denied: number;
  /** The fade in (0–1) and whether it is giving its tile away. */
  shown: number;
  leaving: boolean;
  rank: number;
  /** Frames it has needed a redraw and not had one (0 once drawn). */
  waited: number;
  /** The frame it was asked for last, and the frames since it was in view (0: it is). */
  asked: number;
  unseen: number;
  /** The tiles it draws into this frame (null: none) and its views drawn, and its grant (kept, rewritten each frame). */
  draw: AtlasTile[] | null;
  views: number;
  readonly grant: { tiles: readonly AtlasTile[] | null; intensity: number; draw: readonly AtlasTile[] | null; views: number; inPlace: boolean };
}

export interface ShadowAtlasDiagnostics {
  /** The atlas's side (texels). */
  readonly side: number;
  /** Shadowed lights handed in, those seen with a tile, those seen but without one, those out of view whose tiles are kept. */
  readonly lights: number;
  readonly tiled: number;
  readonly waiting: number;
  readonly unseen: number;
  /** Tiles and texels drawn this frame, and the share of the atlas in tiles. */
  readonly drawn: number;
  readonly drawnTexels: number;
  readonly used: number;
  /** Frames the longest-waiting light waited for its redraw (drawn this frame, or still waiting): a starved one shows here. */
  readonly longestWait: number;
}

/** The allocator's smallest block: the smallest tile of either kind. */
const SMALLEST_TILE = Math.min(SPOT_TILE_MIN, FACE_TILE_MIN);

const byRank = (a: AtlasRequest, b: AtlasRequest): number => b.rank - a.rank;

/** Views of a light that could be drawn this frame, one or all of them, how many they count as, and their claim. */
interface Turn {
  readonly h: Held;
  readonly views: number;
  readonly counts: number;
  readonly claim: number;
}
const byClaim = (a: Turn, b: Turn): number => (a.claim === b.claim ? 0 : b.claim - a.claim);

function texelsOf(tiles: readonly AtlasTile[] | null): number {
  return tiles === null ? 0 : tiles.length * tiles[0]!.size ** 2;
}

/** The bits set in `views`. */
function countOf(views: number): number {
  let n = 0;
  for (let v = views; v !== 0; v &= v - 1) n += 1;
  return n;
}

/** The views a light has to draw: those its new tiles still lack, all of them when it moved, else the stale ones. */
function dueViews(h: Held): number {
  if (h.next !== null || !h.drawn) return h.missing;
  return h.moved ? h.all : h.stale;
}

/** Whether a light's tiles are being made: those it was given last are not all drawn yet. */
function making(h: Held): boolean {
  return h.next !== null || !h.drawn;
}

export class ShadowAtlasPlan {
  private alloc: QuadAllocator;
  private readonly held = new Map<object, Held>();
  private readonly grants = new Map<object, AtlasGrant>();
  /** Scratch reused every frame: the requests with a rank, best first, and the lights waiting for a redraw. */
  private readonly wanted = new Map<object, AtlasRequest>();
  private readonly ranked: AtlasRequest[] = [];
  private readonly queue: Held[] = [];
  private readonly turns: Turn[] = [];
  private frame = 0;
  /** The last schedule's views and texels drawn, and its longest wait. */
  private drawn = 0;
  private spent = 0;
  private longest = 0;
  private last: ShadowAtlasDiagnostics;
  /** A tile was given away this frame: the light waiting for it takes it next frame. */
  private freed = false;

  constructor(side: number) {
    this.alloc = new QuadAllocator(side, Math.min(SMALLEST_TILE, side));
    this.last = { side, lights: 0, tiled: 0, waiting: 0, unseen: 0, drawn: 0, drawnTexels: 0, used: 0, longestWait: 0 };
  }

  get side(): number {
    return this.alloc.side;
  }

  /** Every tile given up (a new atlas texture, of `side`: each is drawn again). */
  reset(side: number): void {
    this.alloc = new QuadAllocator(side, Math.min(SMALLEST_TILE, side));
    this.held.clear();
  }

  /** Whether a light holds tiles, in view or not: what changes in them has to be told. */
  holds(key: object): boolean {
    return this.held.has(key);
  }

  /** The frame's plan for `requests` (`dt`: seconds since the last one). The map and its grants are reused next frame. */
  update(requests: readonly AtlasRequest[], dt: number): ReadonlyMap<object, AtlasGrant> {
    const side = this.alloc.side;
    const step = Math.min(Math.max(0, dt), ATLAS_FADE_STEP_MAX) / ATLAS_FADE_SECONDS;
    this.freed = false;
    this.frame += 1;
    const wanted = this.wanted;
    wanted.clear();
    for (const r of requests) {
      if (r.rank > 0) wanted.set(r.key, r);
      const h = this.held.get(r.key);
      if (h === undefined) continue;
      h.asked = this.frame;
      this.note(h, r);
      if (r.rank > 0) h.unseen = 0;
      else this.outOfView(r.key, h);
    }
    for (const [key, h] of this.held) if (h.asked !== this.frame) this.drop(key, h);
    const ranked = this.ranked;
    ranked.length = 0;
    for (const r of wanted.values()) ranked.push(r);
    ranked.sort(byRank);
    for (const r of ranked) this.tilesFor(r, side);
    this.scheduleRedraws(ranked, atlasViewsAFrame(side, frameArbiter.intervalMs), side * side * ATLAS_REDRAW_SHARE);
    this.grants.clear();
    let tiled = 0;
    let waiting = 0;
    for (const r of ranked) {
      const h = this.held.get(r.key)!;
      if (h.draw !== null) this.drew(h);
      if (h.tile === null) waiting += 1;
      else tiled += 1;
      // Fades: in while it holds a drawn tile, out while it gives the tile away (then the tile goes).
      if (h.leaving) h.shown = Math.max(0, h.shown - step);
      else if (h.tile !== null && h.drawn) h.shown = Math.min(1, h.shown + step);
      const shown = h.tile !== null && h.drawn ? h.shown : 0;
      const g = h.grant;
      g.tiles = shown > 0 ? h.tile : null;
      g.intensity = shown * r.fade;
      g.draw = h.draw;
      g.views = h.views;
      g.inPlace = h.drawn && !h.moved;
      this.grants.set(r.key, g);
      if (h.leaving && h.shown <= 0) {
        this.drop(r.key, h, false);
        this.freed = true;
      }
    }
    let used = 0;
    let unseen = 0;
    for (const h of this.held.values()) {
      used += texelsOf(h.tile) + texelsOf(h.next);
      if (h.unseen > 0) unseen += 1;
    }
    this.last = { side, lights: requests.length, tiled, waiting, unseen, drawn: this.drawn, drawnTexels: this.spent, used: used / (side * side), longestWait: this.longest };
    return this.grants;
  }

  /** What changed for a light since the last frame. */
  private note(h: Held, r: AtlasRequest): void {
    h.moving = (r.moving ?? 0) & h.all;
    // A view that something has left still shows it.
    const changed = ((r.dirty ?? 0) | (h.shows & ~h.moving)) & h.all;
    h.stale |= changed;
    h.anew = r.anew ?? 0;
    // A tile of `size` texels is two metres across a metre from the light (a face's 90°).
    const due = h.tile === null ? Number.POSITIVE_INFINITY : (2 * ATLAS_DUE_TEXELS) / h.tile[0]!.size;
    for (let v = 0; v < h.faces; v += 1) {
      if ((changed & (1 << v)) !== 0) h.off[v] = Math.max(h.off[v]!, ATLAS_CHANGED_BY);
      const strayed = r.strayed?.[v] ?? 0;
      if (strayed === 0) continue;
      h.off[v]! += strayed;
      if (h.off[v]! >= due) h.stale |= 1 << v;
    }
    if (r.moved !== true) return;
    h.moved = true;
    // Views drawn from where it was do not go with those drawn from here.
    if (h.next !== null || !h.drawn) h.missing = h.all;
  }

  /** A light not seen now: its drawn tiles stay until their room is asked for. */
  private outOfView(key: object, h: Held): void {
    if (h.tile === null || !h.drawn || h.leaving || h.moved) {
      this.drop(key, h);
      return;
    }
    if (h.next !== null) this.dropNext(h);
    h.unseen += 1;
    h.asking = 0;
    h.waited = 0;
  }

  /** The tiles of a light in view: its first ones, or another size once its rank has asked for it long enough. */
  private tilesFor(r: AtlasRequest, side: number): void {
    let h = this.held.get(r.key);
    const faces = Math.max(1, r.faces ?? 1);
    if (h !== undefined && h.faces !== faces) {
      // Another kind of light under the same key: its tiles go, it asks again.
      this.drop(r.key, h);
      h = undefined;
    }
    if (h === undefined) this.held.set(r.key, (h = newHeld(faces, this.frame, (r.moving ?? 0) & ((1 << faces) - 1))));
    h.rank = r.rank;
    const size = faces > 1 ? tileSizeFor(r.rank, side, FACE_TILE_MIN, FACE_TILE_MAX) : tileSizeFor(r.rank, side);
    if (h.tile === null) {
      h.tile = this.take(size, faces);
      h.drawn = false;
      h.missing = h.all;
      h.asking = 0;
      if (h.tile === null) this.makeRoom(r.rank);
      return;
    }
    if (h.leaving || h.next !== null || !h.drawn) return;
    const held = h.tile[0]!.size;
    h.wants = size;
    h.asking = size !== held ? h.asking + 1 : 0;
    if (size === held) h.denied = 0;
    if (h.asking < ATLAS_HOLD_FRAMES) return;
    h.asking = 0;
    // Its new size if there is room (smaller, if that is all there is, but never smaller than asked when shrinking).
    h.next = size < held ? this.take(size, faces, size) : this.take(size, faces, held * 2);
    if (h.next === null) h.denied = size;
    else h.missing = h.all;
  }

  /**
   * Which views are drawn this frame (each holder's `draw` and `views`), at most `views` of them and `texels` large (one
   * at least; one drawn anew counts as {@link ATLAS_ANEW_VIEWS}): those with the largest claims. A light that moved
   * needs all of its at once: the best-ranked one has them every frame, another once the frames it waited had room for
   * them, before the rest.
   */
  private scheduleRedraws(ranked: readonly AtlasRequest[], views: number, texels: number): void {
    this.drawn = 0;
    this.spent = 0;
    this.longest = 0;
    const { queue, turns } = this;
    queue.length = turns.length = 0;
    let left = views;
    for (const r of ranked) {
      const h = this.held.get(r.key)!;
      h.draw = null;
      h.views = 0;
      const due = h.tile === null ? 0 : dueViews(h);
      if (due === 0) {
        h.waited = 0;
        continue;
      }
      queue.push(h);
      if (h.moved) {
        if (queue.length === 1) {
          this.turnFor(h, h.all);
          left = Math.max(1, views - this.drawn);
        } else if ((h.waited + 1) * left >= h.faces) turns.push({ h, views: h.all, counts: h.faces, claim: Number.POSITIVE_INFINITY });
        continue;
      }
      const rank = Math.min(Math.max(h.rank, CLAIM_RANK_MIN), CLAIM_RANK_MAX);
      for (let v = 0; v < h.faces; v += 1) {
        if ((due & (1 << v)) === 0) continue;
        h.claim[v]! += rank * (making(h) ? ATLAS_CHANGED_BY : h.off[v]!);
        turns.push({ h, views: 1 << v, counts: making(h) || (h.anew & (1 << v)) !== 0 ? ATLAS_ANEW_VIEWS : 1, claim: h.claim[v]! });
      }
    }
    turns.sort(byClaim);
    let counted = 0;
    while (turns.length > 0) {
      const t = turns.splice(this.nextTurn(turns), 1)[0]!;
      const tile = (t.h.next ?? t.h.tile!)[0]!.size ** 2;
      if (counted > 0 && (counted + t.counts > left || this.spent + countOf(t.views) * tile > texels)) continue;
      counted += t.counts;
      this.turnFor(t.h, t.views);
      if (counted >= left) break;
    }
    for (const h of queue) {
      // A light passed over counts a frame of waiting, and so does one whose new tiles are not complete.
      const wait = h.waited + (h.views === 0 ? 1 : 0);
      this.longest = Math.max(this.longest, wait);
      h.waited = h.views === 0 || (making(h) && (dueViews(h) & ~h.views) !== 0) ? h.waited + 1 : 0;
    }
  }

  /**
   * Which of `turns` (the largest claim first) is next. Of those that claim about as much ({@link ATLAS_SAME_LIGHT_SHARE})
   * a light without its shadow yet goes first, then another view of a light drawn this frame already: what is near a
   * light is looked up once for all of its views. A view passed over claims more each frame, so it is soon before those.
   */
  private nextTurn(turns: readonly Turn[]): number {
    const least = turns[0]!.claim * ATLAS_SAME_LIGHT_SHARE;
    let next = 0;
    for (let i = 0; i < turns.length && turns[i]!.claim >= least; i += 1) {
      const { h } = turns[i]!;
      if (making(h)) return i;
      if (next === 0 && h.views !== 0) next = i;
    }
    return next;
  }

  /** `views` of a light are drawn this frame. */
  private turnFor(h: Held, views: number): void {
    h.draw = h.next ?? h.tile!;
    h.views |= views;
    const n = countOf(views);
    this.drawn += n;
    this.spent += n * h.draw[0]!.size ** 2;
  }

  /** A light's `views` were drawn: they show what is in them now, and new tiles are sampled once none is missing. */
  private drew(h: Held): void {
    const views = h.views;
    h.stale &= ~views;
    for (let v = 0; v < h.faces; v += 1) if ((views & (1 << v)) !== 0) h.off[v] = h.claim[v] = 0;
    h.shows = (h.shows & ~views) | (h.moving & views);
    if (views === h.all) h.moved = false;
    if (!making(h)) return;
    h.missing &= ~views;
    if (h.missing !== 0) return;
    if (h.next !== null) {
      for (const t of h.tile!) this.alloc.release(t);
      h.tile = h.next;
      h.next = null;
    }
    h.drawn = true;
  }

  diagnostics(): ShadowAtlasDiagnostics {
    return this.last;
  }

  /**
   * Whether a later frame changes what this one drew: a shadow fading, a tile waiting to be drawn or given away, a
   * light asking for another size (unless the last try found no room: then it tries again only on frames drawn for
   * something else, and a still view stops drawing).
   */
  moving(): boolean {
    if (this.freed) return true;
    for (const h of this.held.values()) {
      if (h.unseen > 0) continue;
      if (h.leaving || (h.tile !== null && (h.shown < 1 || dueViews(h) !== 0)) || (h.asking > 0 && h.wants !== h.denied)) return true;
    }
    return false;
  }

  /**
   * `faces` tiles of `size`, else of the largest smaller size there is room for (down to the smallest; `floor`: no
   * smaller than that). Lights out of view give theirs up first.
   */
  private take(size: number, faces: number, floor = 0): AtlasTile[] | null {
    const min = Math.max(floor, Math.min(faces > 1 ? FACE_TILE_MIN : SPOT_TILE_MIN, this.alloc.side));
    for (let s = size; s >= min; s /= 2) {
      for (;;) {
        const got = this.tilesOf(s, faces);
        if (got !== null) return got;
        if (!this.unseenGivesWay()) break;
      }
    }
    return null;
  }

  /** `faces` free tiles of `size`, or null. */
  private tilesOf(size: number, faces: number): AtlasTile[] | null {
    const got: AtlasTile[] = [];
    for (let f = 0; f < faces; f += 1) {
      const t = this.alloc.alloc(size);
      if (t === null) {
        for (const g of got) this.alloc.release(g);
        return null;
      }
      got.push(t);
    }
    return got;
  }

  /** The light out of view the longest gives its tiles up; false when every holder is in view. */
  private unseenGivesWay(): boolean {
    let oldest: [object, Held] | null = null;
    for (const e of this.held) if (e[1].unseen > (oldest?.[1].unseen ?? 0)) oldest = e;
    if (oldest === null) return false;
    this.drop(oldest[0], oldest[1]);
    return true;
  }

  /** A light of `rank` found no room: the lowest-ranked light it outranks by the margin, holding a tile, starts giving it away. */
  private makeRoom(rank: number): void {
    let worst: Held | null = null;
    for (const h of this.held.values()) {
      if (h.leaving) return;
      if (h.tile !== null && h.rank * ATLAS_EVICT_MARGIN < rank && (worst === null || h.rank < worst.rank)) worst = h;
    }
    if (worst !== null) worst.leaving = true;
  }

  /** The tiles a light was moving to go; the ones it has were not drawn meanwhile. */
  private dropNext(h: Held): void {
    for (const t of h.next ?? []) this.alloc.release(t);
    h.next = null;
    h.missing = 0;
    h.stale = h.all;
    for (let v = 0; v < h.faces; v += 1) h.off[v] = Math.max(h.off[v]!, ATLAS_CHANGED_BY);
  }

  private drop(key: object, h: Held, forget = true): void {
    for (const t of h.tile ?? []) this.alloc.release(t);
    for (const t of h.next ?? []) this.alloc.release(t);
    if (forget) this.held.delete(key);
    else {
      h.tile = null;
      h.next = null;
      h.drawn = false;
      h.moved = false;
      h.leaving = false;
      h.shown = 0;
      h.waited = 0;
    }
  }
}

/** A light that holds nothing yet (`moving`: its views something able to move is in). */
function newHeld(faces: number, asked: number, moving: number): Held {
  return {
    tile: null,
    next: null,
    faces,
    all: (1 << faces) - 1,
    drawn: false,
    missing: 0,
    stale: 0,
    shows: 0,
    moving,
    off: new Float64Array(faces),
    claim: new Float64Array(faces),
    anew: 0,
    moved: false,
    asking: 0,
    wants: 0,
    denied: 0,
    shown: 0,
    leaving: false,
    rank: 0,
    waited: 0,
    asked,
    unseen: 0,
    draw: null,
    views: 0,
    grant: { tiles: null, intensity: 0, draw: null, views: 0, inPlace: false },
  };
}
