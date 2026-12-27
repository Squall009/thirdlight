/**
 * A page's voxel worlds as their draw batches (chunk-batch.ts) leave them, for draws made later: the picture of a
 * player who joins a split screen is given the worlds the pictures beside it draw, without the simulation deriving,
 * reading or sending any of them again.
 *
 * The batches are folded as they come: a chunk, node, seam or column holds its newest draw, one taken away holds none.
 * Their buffers are kept by reference and never written, here or by any draws made from them. Most are kept by those
 * draws anyway (the far nodes' bricks, the cover's points); what only this keeps, the chunks' and seams' packed
 * surfaces, their shader grids, the walk's blocks and the fine nodes' cells, is counted ({@link DrawnWorlds.bytes}).
 *
 * Once several views look at the worlds, each picture draws its own part of their near field (view-parts.ts): what is
 * held here and in that part ({@link PictureWorlds}). So what comes into the part as its player walks is given from
 * here, and what the pictures beside it draw elsewhere never reaches its memory.
 *
 * What answers one page's questions is not held: the rooms its see-through subjects stand in, and an edit's timings.
 */
import { wallClock } from '@thirdlight/shared';

import type { ChunkDrawBatch, ChunkDrawWire, ChunkReliefWire, SeamDrawWire, ShutOpeningWire, ViewPartWire } from './chunk-batch';
import { VOXEL_SIZE_M } from './coords';
import type { ChunkCoverWire } from './cover-stream';
import type { FarNodeDraw } from './far-field';
import type { FarSeaWire } from './far-sea';
import { GridFrame, type GridPlaceWire } from './grid-place';
import type { SkyColumnWire } from './sky-columns';
import type { NearCoverWire } from './near-cover';
import { inViewPart, type ViewPart } from './view-parts';
import { mipNodeKey } from './voxel-mips';
import { WALK_BLOCK_SHIFT, type WalkBlockWire } from './walk-pages';

/** Chunks and nodes (near), and far nodes, a batch of the worlds given again holds: a batch is shown whole, in one frame. */
const NEAR_IN_BATCH = 16;
const FAR_IN_BATCH = 48;

interface HeldPart {
  /** The same object until the part changes. */
  readonly part: ViewPart;
  readonly nearCover: NearCoverWire | null;
}

interface DrawnWorld {
  readonly edge: number;
  place: GridPlaceWire | null;
  readonly chunks: Map<string, ChunkDrawWire>;
  readonly seams: Map<string, SeamDrawWire>;
  readonly far: Map<string, FarNodeDraw>;
  farSeq: number | null;
  fineFade: readonly [number, number] | null;
  sea: FarSeaWire | null;
  /** The page's blocks, and the feed it asked for them by: another one starts again. */
  readonly walk: Map<string, WalkBlockWire>;
  walkFeed: number;
  readonly sky: Map<string, SkyColumnWire>;
  readonly cover: Map<string, ChunkCoverWire>;
  relief: ChunkReliefWire | null;
  nearCover: NearCoverWire | null;
  /** The views' parts of the near field, each with where it draws (null: not told yet); none until several look: every picture draws it all. */
  parts: readonly HeldPart[];
  shut: readonly ShutOpeningWire[] | null;
}

const sizeOf = (...of: readonly (ArrayBufferView | null | undefined)[]): number => of.reduce((n, a) => n + (a?.byteLength ?? 0), 0);

const chunkBytes = (c: ChunkDrawWire | undefined): number =>
  c === undefined ? 0 : sizeOf(c.ground?.vertices, c.ground?.indices, c.ground?.crease, c.base?.vertices, c.base?.indices, c.base?.crease, c.caster?.ground.vertices, c.caster?.ground.indices, c.caster?.base.vertices, c.caster?.base.indices, c.cells);

const seamBytes = (s: SeamDrawWire | undefined): number => (s?.pieces ?? []).reduce((n, p) => n + sizeOf(p.ground.vertices, p.ground.indices, p.base.vertices, p.base.indices), 0);

const walkBytes = (w: WalkBlockWire | undefined): number => sizeOf(w?.packed?.page, w?.packed?.cover);

const fineBytes = (n: FarNodeDraw | undefined): number => sizeOf(n?.fine?.cells, n?.fine?.words);

/** `c`'s draw after a change of a part of it. */
function changed(c: ChunkDrawWire, by: ChunkDrawWire): ChunkDrawWire {
  const { level, cx, cy, cz, ground, base, caster, instances } = c;
  const shader = by.kind === 'shader' ? by : c;
  const liquid = (by.kind === 'liquid' ? by : c).liquid;
  const gas = (by.kind === 'gas' ? by : c).gas;
  const materials = shader.materials ?? c.materials;
  return {
    ...(level !== undefined ? { level } : {}),
    cx,
    cy,
    cz,
    kind: 'draw',
    ...(ground !== undefined ? { ground } : {}),
    ...(base !== undefined ? { base } : {}),
    ...(caster !== undefined ? { caster } : {}),
    ...(instances !== undefined ? { instances } : {}),
    ...(shader.solid !== undefined ? { solid: shader.solid } : {}),
    ...(shader.cells !== undefined ? { cells: shader.cells } : {}),
    ...(materials !== undefined ? { materials } : {}),
    ...(liquid !== undefined ? { liquid } : {}),
    ...(gas !== undefined ? { gas } : {}),
  };
}

const slices = <T>(of: readonly T[], n: number): T[][] => Array.from({ length: Math.ceil(of.length / n) }, (_, i) => of.slice(i * n, (i + 1) * n));

export class DrawnWorlds {
  private readonly held = new Map<string, DrawnWorld>();
  /** Bytes only this keeps. */
  bytes = 0;

  /** The worlds (and structure grids, by draw name) drawn now. */
  worlds(): string[] {
    return [...this.held.keys()];
  }

  /** The page's draws went, and what they show is sent again from the start. */
  clear(): void {
    this.held.clear();
    this.bytes = 0;
  }

  take(b: ChunkDrawBatch): void {
    if (b.closed === true) return this.drop(b.world);
    let w = this.held.get(b.world);
    if (w === undefined) this.held.set(b.world, (w = { edge: b.edge, place: null, chunks: new Map(), seams: new Map(), far: new Map(), farSeq: null, fineFade: null, sea: null, walk: new Map(), walkFeed: 0, sky: new Map(), cover: new Map(), relief: null, nearCover: null, parts: [], shut: null }));
    if (b.place !== undefined) w.place = b.place;
    for (const c of b.chunks) {
      const key = CHUNKS.key(c);
      const was = w.chunks.get(key);
      // (A part's change finds no draw where the chunk's holds nothing: the draws leave it out too.)
      const now = c.kind === 'remove' ? null : c.kind === 'draw' ? c : was === undefined ? null : changed(was, c);
      this.put(w.chunks, key, now, chunkBytes);
    }
    for (const s of b.seams ?? []) this.put(w.seams, SEAMS.key(s), SEAMS.goes(s) ? null : s, seamBytes);
    if (b.far !== undefined) {
      const { removed, added, seq, fineFade, sea } = b.far;
      for (const n of removed) this.put(w.far, mipNodeKey(n), null, fineBytes);
      for (const n of added) this.put(w.far, mipNodeKey(n), n, fineBytes);
      if (seq !== undefined) w.farSeq = seq;
      if (fineFade !== undefined) w.fineFade = fineFade;
      if (sea !== undefined) w.sea = sea;
    }
    if (b.walkFeed !== undefined && b.walkFeed !== w.walkFeed) {
      w.walkFeed = b.walkFeed;
      for (const key of [...w.walk.keys()]) this.put(w.walk, key, null, walkBytes);
    }
    for (const k of b.walk ?? []) this.put(w.walk, WALK.key(k), WALK.goes(k) ? null : k, walkBytes);
    for (const k of b.sky ?? []) this.put(w.sky, `${k.cx},${k.cz}`, k.heights === undefined ? null : k, () => 0);
    for (const k of b.cover ?? []) this.put(w.cover, COVER.key(k), COVER.goes(k) ? null : k, () => 0);
    if (b.relief !== undefined) w.relief = b.relief;
    if (b.nearCover !== undefined) w.nearCover = b.nearCover;
    if (b.parts !== undefined) w.parts = b.parts.map((p) => heldPart(p, w.parts));
    if (b.shut !== undefined) w.shut = b.shut;
  }

  /** The picture of the view of this name: what of the worlds it draws. */
  picture(view: string): PictureWorlds {
    return new PictureWorlds(this.held, view);
  }

  private put<T>(into: Map<string, T>, key: string, now: T | null, size: (of: T | undefined) => number): void {
    this.bytes -= size(into.get(key));
    if (now === null) into.delete(key);
    else {
      into.set(key, now);
      this.bytes += size(now);
    }
  }

  private drop(world: string): void {
    const w = this.held.get(world);
    if (w === undefined) return;
    const all = <T>(of: Map<string, T>, size: (of: T | undefined) => number): number => [...of.values()].reduce((n, x) => n + size(x), 0);
    this.bytes -= all(w.chunks, chunkBytes) + all(w.seams, seamBytes) + all(w.far, fineBytes) + all(w.walk, walkBytes);
    this.held.delete(world);
  }
}

/** A part a batch told, as held: what was held of it where that did not change. */
function heldPart({ view, at, reach, nearCover }: ViewPartWire, held: readonly HeldPart[]): HeldPart {
  const was = held.find((h) => h.part.view === view);
  const same = was !== undefined && was.part.reach === reach && was.part.at[0] === at[0] && was.part.at[1] === at[1];
  return { part: same ? was.part : { view, at, reach }, nearCover: nearCover ?? was?.nearCover ?? null };
}

/** The ground a draw stands on: its low corner and its side (cells). */
type Square = readonly [x: number, z: number, side: number];
type InPart = (at: Square) => boolean;

/** How the near field's draws of a kind are held, where one stands (the edge: the world's chunks'), and what takes one away. */
interface NearKind<T> {
  readonly held: (w: DrawnWorld) => ReadonlyMap<string, T>;
  readonly key: (of: T) => string;
  readonly at: (of: T, edge: number) => Square;
  readonly goes: (of: T) => boolean;
  readonly gone: (of: T) => T;
}

const square = (x: number, z: number, side: number): Square => [x * side, z * side, side];

const CHUNKS: NearKind<ChunkDrawWire> = {
  held: (w) => w.chunks,
  key: (c) => `${c.level ?? 0},${c.cx},${c.cy},${c.cz}`,
  at: (c, edge) => square(c.cx, c.cz, edge * 2 ** (c.level ?? 0)),
  goes: (c) => c.kind === 'remove',
  gone: ({ level, cx, cy, cz }) => ({ ...(level !== undefined ? { level } : {}), cx, cy, cz, kind: 'remove' }),
};
/** (A seam is its coarser node's.) */
const SEAMS: NearKind<SeamDrawWire> = {
  held: (w) => w.seams,
  key: (s) => `${s.level},${s.nx},${s.ny},${s.nz},${s.face}`,
  at: (s, edge) => square(s.nx, s.nz, edge * 2 ** s.level),
  goes: (s) => s.kind === 'remove',
  gone: ({ level, nx, ny, nz, face }) => ({ level, nx, ny, nz, face, kind: 'remove' }),
};
const WALK: NearKind<WalkBlockWire> = {
  held: (w) => w.walk,
  key: (k) => `${k.level},${k.bx},${k.by},${k.bz}`,
  at: (k) => square(k.bx, k.bz, 2 ** (WALK_BLOCK_SHIFT + k.level)),
  goes: (k) => k.packed === undefined,
  gone: ({ level, bx, by, bz }) => ({ level, bx, by, bz }),
};
const COVER: NearKind<ChunkCoverWire> = {
  held: (w) => w.cover,
  key: (k) => `${k.cx},${k.cz}`,
  at: (k, edge) => square(k.cx, k.cz, edge),
  goes: (k) => (k.sets?.length ?? 0) === 0,
  gone: ({ cx, cz }) => ({ cx, cz }),
};

/** One kind's changes for a picture that drew what is in `was` and draws what is in `now` from here on (the same rule: its part did not change). */
function changesOf<T>(kind: NearKind<T>, changes: readonly T[], w: DrawnWorld, was: InPart, now: InPart): T[] {
  const out = changes.filter((c) => was(kind.at(c, w.edge)) && (was === now || kind.goes(c) || now(kind.at(c, w.edge))));
  if (was === now) return out;
  for (const c of kind.held(w).values()) {
    const at = kind.at(c, w.edge);
    const drawn = was(at);
    if (drawn !== now(at)) out.push(drawn ? kind.gone(c) : c);
  }
  return out;
}

const inPart = (part: ViewPart | null | undefined): InPart => (part === undefined ? () => false : ([x, z, side]) => inViewPart(part, x, z, side));

/**
 * What one picture draws of the worlds: all of them, and once several views look at one, of its near field the view's
 * part. A picture made with the page is asked for each batch in turn, once the worlds took it; one made later is given
 * the worlds as they are first ({@link whole}).
 */
export class PictureWorlds {
  /** The part of each world drawn up to now (null: everything, undefined: nothing near). */
  private readonly drawn = new WeakMap<DrawnWorld, ViewPart | null | undefined>();

  constructor(
    private readonly held: ReadonlyMap<string, DrawnWorld>,
    /** Its view's name ({@link ViewPart.view}). */
    private readonly view: string,
  ) {}

  /** A batch as this picture draws it: the changes in its part, with what came into the part and what left it. */
  of(b: ChunkDrawBatch): ChunkDrawBatch {
    const w = this.held.get(b.world);
    if (w === undefined) return b;
    const now = this.partOf(w)?.part;
    const was = this.drawn.has(w) ? this.drawn.get(w) : now === null ? null : undefined;
    this.drawn.set(w, now);
    if (now === null && was === null) return b;
    const before = inPart(was);
    const after = now === was ? before : inPart(now);
    const { seams: _seams, walk: _walk, walkFeed: _feed, cover: _cover, parts, nearCover: _all, ...rest } = b;
    const seams = changesOf(SEAMS, b.seams ?? [], w, before, after);
    const walk = changesOf(WALK, b.walk ?? [], w, before, after);
    const cover = changesOf(COVER, b.cover ?? [], w, before, after);
    const nearCover = parts?.find((p) => p.view === this.view)?.nearCover;
    return {
      ...rest,
      chunks: changesOf(CHUNKS, b.chunks, w, before, after),
      ...(seams.length > 0 ? { seams } : {}),
      ...(walk.length > 0 ? { walk, walkFeed: w.walkFeed } : {}),
      ...(cover.length > 0 ? { cover } : {}),
      ...(nearCover !== undefined ? { nearCover } : {}),
    };
  }

  /**
   * The worlds as they are, as batches for draws that hold nothing of them: the far field first, then the near one from
   * `eye` outwards (world metres), and with the last of it where it draws, so that until then the far field shows there.
   * `walkFeed`: the feed those draws asked for the walk's blocks by (0: none).
   */
  whole(eye: readonly number[], walkFeed: number): ChunkDrawBatch[] {
    const out: ChunkDrawBatch[] = [];
    for (const [world, w] of this.held) {
      const own = this.partOf(w);
      this.drawn.set(w, own?.part);
      const send = (more: Partial<ChunkDrawBatch>): void => void out.push(batchOf(world, w, more));
      send({ ...(w.relief !== null ? { relief: w.relief } : {}), ...(w.shut !== null ? { shut: w.shut } : {}), ...(w.sky.size > 0 ? { sky: [...w.sky.values()] } : {}), ...this.walkOf(w, walkFeed) });
      slices([...w.far.values()], FAR_IN_BATCH).forEach((added) => send({ far: { added, removed: [] } }));
      if (w.farSeq !== null || w.sea !== null) send({ far: { added: [], removed: [], ...(w.farSeq !== null ? { seq: w.farSeq } : {}), ...(w.fineFade !== null ? { fineFade: w.fineFade } : {}), sea: w.sea } });
      slices(nearFirst(w, this.heldOf(CHUNKS, w), eye), NEAR_IN_BATCH).forEach((chunks) => send({ chunks }));
      const nearCover = own?.nearCover ?? null;
      const cover = this.heldOf(COVER, w);
      send({ seams: this.heldOf(SEAMS, w), ...(nearCover !== null ? { nearCover } : {}), ...(cover.length > 0 ? { cover } : {}) });
    }
    return out;
  }

  /** The walk's blocks alone, for draws that ask for them (again) by `walkFeed`. */
  walks(walkFeed: number): ChunkDrawBatch[] {
    return [...this.held].map(([world, w]) => batchOf(world, w, this.walkOf(w, walkFeed))).filter((b) => b.walk !== undefined);
  }

  /** The worlds whose near field came whole: where this picture draws it was told with the last of it. */
  covered(): string[] {
    return [...this.held].filter(([, w]) => (this.partOf(w)?.nearCover ?? null) !== null).map(([world]) => world);
  }

  /** The part it is to draw (null: everything) and where that draws; undefined: the parts told have none for its view. */
  private partOf(w: DrawnWorld): { readonly part: ViewPart | null; readonly nearCover: NearCoverWire | null } | undefined {
    return w.parts.length === 0 ? { part: null, nearCover: w.nearCover } : w.parts.find((p) => p.part.view === this.view);
  }

  private heldOf<T>(kind: NearKind<T>, w: DrawnWorld): T[] {
    const drawn = inPart(this.drawn.get(w));
    return [...kind.held(w).values()].filter((c) => drawn(kind.at(c, w.edge)));
  }

  private walkOf(w: DrawnWorld, walkFeed: number): Pick<ChunkDrawBatch, 'walk' | 'walkFeed'> {
    const walk = walkFeed === 0 ? [] : this.heldOf(WALK, w);
    return walk.length === 0 ? {} : { walk, walkFeed };
  }
}

const batchOf = (world: string, w: DrawnWorld, more: Partial<ChunkDrawBatch>): ChunkDrawBatch => ({ world, edge: w.edge, ...(w.place !== null ? { place: w.place } : {}), chunks: [], swaps: [], ...more, sentAt: wallClock(), joinMs: 0 });

/** Chunks and nodes of a world, the nearest to `eye` first. */
function nearFirst(w: DrawnWorld, chunks: readonly ChunkDrawWire[], eye: readonly number[]): ChunkDrawWire[] {
  const { place } = w;
  // The eye in the cells the chunks count in (a structure grid's its own).
  const own = place === null ? eye : new GridFrame({ gridId: place.grid, position: place.position, yawRad: place.yawRad }).toGrid(eye[0]!, eye[1]!, eye[2]!);
  const at = own.map((v) => v / VOXEL_SIZE_M);
  const far = (c: ChunkDrawWire): number => {
    const side = w.edge * 2 ** (c.level ?? 0);
    return [c.cx, c.cy, c.cz].reduce((n, k, a) => n + ((k + 0.5) * side - at[a]!) ** 2, 0);
  };
  return chunks.map((c) => ({ c, d: far(c) })).sort((a, b) => a.d - b.d).map((e) => e.c);
}
