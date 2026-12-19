/**
 * Which instance sets are loaded now: a set whose copies the page can place on the ground before reading them (its
 * `bounds`), that ends somewhere (its scene's voxel world gives it a draw distance) and that nothing moves by itself
 * (neither it nor an entity above it carries a self-moving component) is loaded by tile; every other set loads whole,
 * with its scene, as before.
 *
 * A tiled set covers the ground tiles ({@link PLANT_TILE_M} squares) its copies' box lies on, through its holder's
 * world matrix. It is held by the one tile hold rule ({@link tileHeld}) at its end: read once a tile of it comes
 * within the end and a margin of the eye or of the point the eye will be at a moment later (its motion, as the voxel
 * streamer reads ahead), let go only past the end and twice the margin from both. A set's end is its model's size
 * (the import box's largest extent) times its largest copy scale on its world's band; a model whose row has no box
 * ends at the band's end. A set the camera never comes near is never read, and one it left is freed.
 *
 * A script that moves a tiled set's holder is seen at the next focus (its world matrix compared): its tiles follow.
 *
 * Pure bookkeeping: what holding and letting go do (reading the model and buffer, attaching, freeing) is the host's.
 */
import { objectDrawEndOfBand, type InstanceBounds } from '@thirdlight/project-model';
import { FocusMotion, PLANT_TILE_M, plantTileOf, STREAM_PREFETCH_SECONDS, tileHoldReach } from '@thirdlight/voxel';

import type { CopyBandEnd } from './copies-gpu';

/** What the residency asks of the realization. */
export interface InstanceResidencyHost {
  /** The set's bounds (undefined: none; it loads whole). */
  boundsOf(id: string): InstanceBounds | undefined;
  /** Where the set's copies end by their size (its scene's voxel world's band; null: no end, it loads whole). */
  endOf(id: string): CopyBandEnd | null;
  /** Changes whenever `endOf` or `modelSizeOf` may answer otherwise (NaN or absent: recompute every focus). */
  readonly endVersion?: () => number;
  /** True when the host reports every holder move via {@link InstanceSetResidency.moved}. */
  readonly tracksMoves?: boolean;
  /** Whether the set or an entity above it is moved by a component of its own. */
  movesByItself(id: string): boolean;
  /** The set's holder's world matrix (16 numbers, column-major; null: no holder); `fresh`: worked out now, else as last drawn. */
  worldOf(id: string, fresh: boolean): ArrayLike<number> | null;
  /** The size (m) of the set's model, its import box's largest extent (null: not known). */
  modelSizeOf(id: string): number | null;
  /** Read and attach the set (its model and buffer). */
  hold(id: string): void;
  /** Detach the set and let go of what it read. */
  release(id: string): void;
}

/** The sets by how they load (diagnostics). */
export interface InstanceResidencyCounters {
  readonly total: number;
  /** Loaded by tile. */
  readonly tiled: number;
  /** Of the tiled, held now. */
  readonly held: number;
  /** Loaded whole (no bounds, no end, or moved by something). */
  readonly whole: number;
  /** Tiled sets that arrived when the eye was already inside their end (a set appearing in view). */
  readonly late: number;
}

interface TiledSet {
  /** The holder's world matrix the tiles were worked out with. */
  readonly world: Float64Array;
  tiles: Array<[number, number]>;
  keys: number[];
  /** Cached draw end distance (metres; null: no end, promotes to whole). */
  end: number | null;
  /** The copies' positions across the ground (world x0, z0, x1, z1). */
  rect: [number, number, number, number];
}

/** A step of the eye longer than this (m) is a jump, not motion: the lead point resets. */
const JUMP_M = PLANT_TILE_M;

const TILE_KEY_BIAS = 1 << 20;
const TILE_KEY_STRIDE = 1 << 21;

function tileKeyInt(tx: number, tz: number): number {
  return (tx + TILE_KEY_BIAS) * TILE_KEY_STRIDE + (tz + TILE_KEY_BIAS);
}

function tilesWithinDistanceSq(tiles: readonly (readonly [number, number])[], x: number, z: number, reach: number, wasHeld: boolean): boolean {
  const within = tileHoldReach(reach, wasHeld);
  if (within === null) return false;
  const limitSq = within * within;
  for (let i = 0; i < tiles.length; i += 1) {
    const t = tiles[i]!;
    const x0 = t[0] * PLANT_TILE_M;
    const z0 = t[1] * PLANT_TILE_M;
    const dx = x0 > x ? x0 - x : x > x0 + PLANT_TILE_M ? x - (x0 + PLANT_TILE_M) : 0;
    const dz = z0 > z ? z0 - z : z > z0 + PLANT_TILE_M ? z - (z0 + PLANT_TILE_M) : 0;
    if (dx * dx + dz * dz <= limitSq) return true;
  }
  return false;
}

export class InstanceSetResidency {
  private readonly tiled = new Map<string, TiledSet>();
  private readonly whole = new Set<string>();
  /** Packed tile key → the tiled sets on it. */
  private readonly index = new Map<number, Set<string>>();
  private readonly held = new Set<string>();
  private readonly movedIds = new Set<string>();
  private readonly visitSet = new Set<string>();
  private readonly releaseList: string[] = [];
  private readonly holdList: string[] = [];
  private readonly eyeBufA = { x: 0, y: 0, z: 0 };
  private readonly eyeBufB = { x: 0, y: 0, z: 0 };
  private eyeParity = false;
  private readonly motion = new FocusMotion(JUMP_M);
  private eye: { x: number; y: number; z: number } | null = null;
  private maxReach = 0;
  private reachDirty = false;
  private lastEndVersion = Number.NaN;
  private late = 0;

  constructor(private readonly host: InstanceResidencyHost) {}

  /** A set realized: whether it is tiled (then nothing is read until a focus holds it) or loads whole. */
  add(id: string): boolean {
    this.remove(id);
    const bounds = this.host.boundsOf(id);
    const end = bounds === undefined || this.host.movesByItself(id) ? null : this.endM(id);
    const world = bounds === undefined || end === null ? null : this.host.worldOf(id, true);
    if (bounds === undefined || end === null || world === null) {
      this.whole.add(id);
      return false;
    }
    const rec: TiledSet = { world: Float64Array.from(world as ArrayLike<number>), tiles: [], keys: [], end, rect: [0, 0, 0, 0] };
    this.tiled.set(id, rec);
    if (end > this.maxReach) this.maxReach = end;
    this.place(id, rec, bounds);
    return true;
  }

  /** Record that a realized entity's holder moved (used when `host.tracksMoves` is true). */
  moved(id: string): void {
    if (this.tiled.has(id)) this.movedIds.add(id);
  }

  /** A set gone (the host has already let go of what it held). */
  remove(id: string): void {
    this.whole.delete(id);
    this.held.delete(id);
    this.movedIds.delete(id);
    const rec = this.tiled.get(id);
    if (rec === undefined) return;
    if (rec.end === this.maxReach) this.reachDirty = true;
    this.unindex(id, rec);
    this.tiled.delete(id);
  }

  isTiled(id: string): boolean {
    return this.tiled.has(id);
  }

  /** Whether a set is to be loaded now (a whole set always; a tiled set while held). */
  wants(id: string): boolean {
    return this.whole.has(id) || this.held.has(id);
  }

  /** The tiled sets held now. */
  heldSets(): ReadonlySet<string> {
    return this.held;
  }

  /** Where the set's copies end now (m; null: no end). */
  endM(id: string): number | null {
    const band = this.host.endOf(id);
    if (band === null) return null;
    const size = this.host.modelSizeOf(id);
    const scale = this.host.boundsOf(id)?.scale ?? 1;
    return size === null ? band.max : objectDrawEndOfBand(size * scale, band);
  }

  /**
   * The eye this frame (world metres) at `now` (ms): sets whose holder moved are placed again, sets that came within
   * their hold reach of the eye or its lead point are held, sets past it from both let go.
   */
  focus(x: number, y: number, z: number, now: number): void {
    this.eyeParity = !this.eyeParity;
    const eye = this.eyeParity ? this.eyeBufA : this.eyeBufB;
    eye.x = x;
    eye.y = y;
    eye.z = z;
    this.eye = eye;
    this.motion.move(eye, now);
    const lead = this.motion.lead(eye, now, STREAM_PREFETCH_SECONDS, PLANT_TILE_M);

    const endVer = this.host.endVersion?.() ?? Number.NaN;
    const refreshEnds = this.reachDirty || Number.isNaN(endVer) || endVer !== this.lastEndVersion;
    if (refreshEnds) {
      let reach = 0;
      for (const [id, rec] of [...this.tiled]) {
        const end = this.endM(id);
        if (end === null) {
          this.toWhole(id, rec);
          continue;
        }
        rec.end = end;
        if (end > reach) reach = end;
      }
      this.maxReach = reach;
      this.reachDirty = false;
      this.lastEndVersion = endVer;
    }

    if (this.host.tracksMoves === true) {
      if (this.movedIds.size > 0) {
        for (const id of this.movedIds) {
          const rec = this.tiled.get(id);
          if (rec === undefined) continue;
          const w = this.host.worldOf(id, false);
          if (w !== null && !sameMatrix(rec.world, w)) {
            rec.world.set(w as ArrayLike<number>);
            const bounds = this.host.boundsOf(id);
            if (bounds !== undefined) this.place(id, rec, bounds);
          }
        }
        this.movedIds.clear();
      }
    } else {
      for (const [id, rec] of this.tiled) {
        const w = this.host.worldOf(id, false);
        if (w !== null && !sameMatrix(rec.world, w)) {
          rec.world.set(w as ArrayLike<number>);
          const bounds = this.host.boundsOf(id);
          if (bounds !== undefined) this.place(id, rec, bounds);
        }
      }
    }

    const visit = this.visitSet;
    visit.clear();
    for (const id of this.held) visit.add(id);
    const within = tileHoldReach(this.maxReach, false) ?? 0;
    if (within >= 0 && this.index.size > 0) {
      this.collectPoint(eye.x, eye.z, within, visit);
      if (lead !== eye) this.collectPoint(lead.x, lead.z, within, visit);
    }

    const release = this.releaseList;
    const hold = this.holdList;
    release.length = 0;
    hold.length = 0;
    for (const id of visit) {
      const rec = this.tiled.get(id);
      if (rec === undefined || rec.end === null) continue;
      const was = this.held.has(id);
      const keep = tilesWithinDistanceSq(rec.tiles, eye.x, eye.z, rec.end, was) || (lead !== eye && tilesWithinDistanceSq(rec.tiles, lead.x, lead.z, rec.end, was));
      if (keep && !was) hold.push(id);
      else if (!keep && was) release.push(id);
    }
    for (let i = 0; i < release.length; i += 1) {
      const id = release[i]!;
      this.held.delete(id);
      this.host.release(id);
    }
    for (let i = 0; i < hold.length; i += 1) {
      const id = hold[i]!;
      this.held.add(id);
      this.host.hold(id);
    }
    release.length = 0;
    hold.length = 0;
    visit.clear();
  }

  private collectPoint(px: number, pz: number, within: number, out: Set<string>): void {
    const withinSq = within * within;
    const ax = Math.floor((px - within) / PLANT_TILE_M);
    const az = Math.floor((pz - within) / PLANT_TILE_M);
    const bx = Math.floor((px + within) / PLANT_TILE_M);
    const bz = Math.floor((pz + within) / PLANT_TILE_M);
    for (let tz = az; tz <= bz; tz += 1) {
      const z0 = tz * PLANT_TILE_M;
      const dz = z0 > pz ? z0 - pz : pz > z0 + PLANT_TILE_M ? pz - (z0 + PLANT_TILE_M) : 0;
      const dzSq = dz * dz;
      for (let tx = ax; tx <= bx; tx += 1) {
        const x0 = tx * PLANT_TILE_M;
        const dx = x0 > px ? x0 - px : px > x0 + PLANT_TILE_M ? px - (x0 + PLANT_TILE_M) : 0;
        if (dx * dx + dzSq > withinSq) continue;
        const bucket = this.index.get(tileKeyInt(tx, tz));
        if (bucket === undefined) continue;
        for (const id of bucket) out.add(id);
      }
    }
  }

  /** A tiled set was attached: counted late when the eye is already inside its end. */
  attached(id: string): void {
    const rec = this.tiled.get(id);
    const eye = this.eye;
    if (rec === undefined || eye === null) return;
    const end = rec.end;
    const [x0, z0, x1, z1] = rec.rect;
    const dx = Math.max(x0 - eye.x, 0, eye.x - x1);
    const dz = Math.max(z0 - eye.z, 0, eye.z - z1);
    if (end !== null && dx * dx + dz * dz <= end * end) this.late += 1;
  }

  counters(): InstanceResidencyCounters {
    return { total: this.tiled.size + this.whole.size, tiled: this.tiled.size, held: this.held.size, whole: this.whole.size, late: this.late };
  }

  private toWhole(id: string, rec: TiledSet): void {
    this.unindex(id, rec);
    this.tiled.delete(id);
    this.movedIds.delete(id);
    const was = this.held.delete(id);
    this.whole.add(id);
    if (!was) this.host.hold(id);
  }

  /** The set's tiles from its bounds through its holder's matrix, indexed. */
  private place(id: string, rec: TiledSet, b: InstanceBounds): void {
    this.unindex(id, rec);
    const m = rec.world;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let c = 0; c < 8; c++) {
      const px = c & 1 ? b.max[0] : b.min[0];
      const py = c & 2 ? b.max[1] : b.min[1];
      const pz = c & 4 ? b.max[2] : b.min[2];
      const wx = m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!;
      const wz = m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!;
      x0 = Math.min(x0, wx);
      x1 = Math.max(x1, wx);
      z0 = Math.min(z0, wz);
      z1 = Math.max(z1, wz);
    }
    rec.rect = [x0, z0, x1, z1];
    const [ax, az] = plantTileOf(x0, z0);
    const [bx, bz] = plantTileOf(x1, z1);
    rec.tiles = [];
    const keys: number[] = [];
    for (let tz = az; tz <= bz; tz++) {
      for (let tx = ax; tx <= bx; tx++) {
        rec.tiles.push([tx, tz]);
        const k = tileKeyInt(tx, tz);
        keys.push(k);
        let s = this.index.get(k);
        if (s === undefined) this.index.set(k, (s = new Set()));
        s.add(id);
      }
    }
    rec.keys = keys;
  }

  private unindex(id: string, rec: TiledSet): void {
    for (const k of rec.keys) {
      const s = this.index.get(k);
      s?.delete(id);
      if (s?.size === 0) this.index.delete(k);
    }
    rec.keys = [];
  }
}

function sameMatrix(a: Float64Array, b: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
  return true;
}
