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
 * What answers one page's questions is not held: the rooms its see-through subjects stand in, and an edit's timings.
 */
import { wallClock } from '@thirdlight/shared';

import type { ChunkDrawBatch, ChunkDrawWire, ChunkReliefWire, NearCoverWire, SeamDrawWire, ShutOpeningWire } from './chunk-batch';
import { VOXEL_SIZE_M } from './coords';
import type { ChunkCoverWire } from './cover-stream';
import type { FarNodeDraw } from './far-field';
import type { FarSeaWire } from './far-sea';
import { GridFrame, type GridPlaceWire } from './grid-place';
import type { SkyColumnWire } from './sky-columns';
import { mipNodeKey } from './voxel-mips';
import type { WalkBlockWire } from './walk-pages';

/** Chunks and nodes (near), and far nodes, a batch of the worlds given again holds: a batch is shown whole, in one frame. */
const NEAR_IN_BATCH = 16;
const FAR_IN_BATCH = 48;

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

  /** Of them, those whose near field came whole: where it draws was told with the last of it. */
  covered(): string[] {
    return [...this.held].filter(([, w]) => w.nearCover !== null).map(([world]) => world);
  }

  /** The page's draws went, and what they show is sent again from the start. */
  clear(): void {
    this.held.clear();
    this.bytes = 0;
  }

  take(b: ChunkDrawBatch): void {
    if (b.closed === true) return this.drop(b.world);
    let w = this.held.get(b.world);
    if (w === undefined) this.held.set(b.world, (w = { edge: b.edge, place: null, chunks: new Map(), seams: new Map(), far: new Map(), farSeq: null, fineFade: null, sea: null, walk: new Map(), walkFeed: 0, sky: new Map(), cover: new Map(), relief: null, nearCover: null, shut: null }));
    if (b.place !== undefined) w.place = b.place;
    for (const c of b.chunks) {
      const key = `${c.level ?? 0},${c.cx},${c.cy},${c.cz}`;
      const was = w.chunks.get(key);
      // (A part's change finds no draw where the chunk's holds nothing: the draws leave it out too.)
      const now = c.kind === 'remove' ? null : c.kind === 'draw' ? c : was === undefined ? null : changed(was, c);
      this.put(w.chunks, key, now, chunkBytes);
    }
    for (const s of b.seams ?? []) this.put(w.seams, `${s.level},${s.nx},${s.ny},${s.nz},${s.face}`, s.kind === 'draw' ? s : null, seamBytes);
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
    for (const k of b.walk ?? []) this.put(w.walk, `${k.level},${k.bx},${k.by},${k.bz}`, k.packed === undefined ? null : k, walkBytes);
    for (const k of b.sky ?? []) this.put(w.sky, `${k.cx},${k.cz}`, k.heights === undefined ? null : k, () => 0);
    for (const k of b.cover ?? []) this.put(w.cover, `${k.cx},${k.cz}`, (k.sets?.length ?? 0) === 0 ? null : k, () => 0);
    if (b.relief !== undefined) w.relief = b.relief;
    if (b.nearCover !== undefined) w.nearCover = b.nearCover;
    if (b.shut !== undefined) w.shut = b.shut;
  }

  /**
   * The worlds as they are, as batches for draws that hold nothing of them: the far field first, then the near one from
   * `eye` outwards (world metres), and with the last of it where it draws, so that until then the far field shows there.
   * `walkFeed`: the feed those draws asked for the walk's blocks by (0: none).
   */
  batches(eye: readonly number[], walkFeed: number): ChunkDrawBatch[] {
    const out: ChunkDrawBatch[] = [];
    for (const [world, w] of this.held) {
      const send = (more: Partial<ChunkDrawBatch>): void => void out.push(batchOf(world, w, more));
      send({ ...(w.relief !== null ? { relief: w.relief } : {}), ...(w.shut !== null ? { shut: w.shut } : {}), ...(w.sky.size > 0 ? { sky: [...w.sky.values()] } : {}), ...walkOf(w, walkFeed) });
      slices([...w.far.values()], FAR_IN_BATCH).forEach((added) => send({ far: { added, removed: [] } }));
      if (w.farSeq !== null || w.sea !== null) send({ far: { added: [], removed: [], ...(w.farSeq !== null ? { seq: w.farSeq } : {}), ...(w.fineFade !== null ? { fineFade: w.fineFade } : {}), sea: w.sea } });
      slices(nearFirst(w, eye), NEAR_IN_BATCH).forEach((chunks) => send({ chunks }));
      send({ seams: [...w.seams.values()], ...(w.nearCover !== null ? { nearCover: w.nearCover } : {}), ...(w.cover.size > 0 ? { cover: [...w.cover.values()] } : {}) });
    }
    return out;
  }

  /** The walk's blocks alone, for draws that ask for them (again) by `walkFeed`. */
  walks(walkFeed: number): ChunkDrawBatch[] {
    return [...this.held].filter(([, w]) => w.walk.size > 0).map(([world, w]) => batchOf(world, w, walkOf(w, walkFeed)));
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

const batchOf = (world: string, w: DrawnWorld, more: Partial<ChunkDrawBatch>): ChunkDrawBatch => ({ world, edge: w.edge, ...(w.place !== null ? { place: w.place } : {}), chunks: [], swaps: [], ...more, sentAt: wallClock(), joinMs: 0 });

const walkOf = (w: DrawnWorld, walkFeed: number): Pick<ChunkDrawBatch, 'walk' | 'walkFeed'> => (walkFeed === 0 || w.walk.size === 0 ? {} : { walk: [...w.walk.values()], walkFeed });

/** The near field's chunks and nodes, the nearest to `eye` first. */
function nearFirst(w: DrawnWorld, eye: readonly number[]): ChunkDrawWire[] {
  const { place } = w;
  // The eye in the cells the chunks count in (a structure grid's its own).
  const own = place === null ? eye : new GridFrame({ gridId: place.grid, position: place.position, yawRad: place.yawRad }).toGrid(eye[0]!, eye[1]!, eye[2]!);
  const at = own.map((v) => v / VOXEL_SIZE_M);
  const far = (c: ChunkDrawWire): number => {
    const side = w.edge * 2 ** (c.level ?? 0);
    return [c.cx, c.cy, c.cz].reduce((n, k, a) => n + ((k + 0.5) * side - at[a]!) ** 2, 0);
  };
  return [...w.chunks.values()].map((c) => ({ c, d: far(c) })).sort((a, b) => a.d - b.d).map((e) => e.c);
}
