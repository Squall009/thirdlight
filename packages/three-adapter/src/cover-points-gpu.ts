/**
 * The point sets of a cover rule (a dressing's species) as the GPU reads them
 * (`cover-gpu.ts` draws them): one float texture per rule holding every
 * chunk's points that the view reaches, in blocks of
 * {@link COVER_POINT_BLOCK}, and the blocks each ring lists per frame.
 *
 * The texture holds what the sets need, not a fixed start: it starts at one
 * block, doubles when a set does not fit (as often as the sets on their way
 * will want too, by what the arrived ones took: a zone's sets are all asked
 * for in one frame), and is packed down to the power of two its sets need once
 * they fill a quarter of it or less (so a species of few plants holds few
 * places, here and in the pools its places size).
 *
 * A chunk's set is asked for when the view's reach first meets the chunk,
 * baked off the main thread, and asked again when its ground changes (the
 * old one drawn until the new one arrives); sets of chunks the view left are
 * let go after a while. A set's points are sorted by threshold, so a ring,
 * which keeps at most the share at its inner edge, lists only the blocks
 * holding that prefix.
 */
import * as THREE from 'three';
import { grownArray, grownCapacity } from '@thirdlight/shared';
import { COVER_POINT_FLOATS, coverPointsBelow, type CoverPointSet } from '@thirdlight/project-model';

import type { CoverRing } from './cover-placement';

/** Points a block holds (a listed block is one entry of a ring's list; a draw's instance is a point of one). */
export const COVER_POINT_BLOCK = 256;
/** Texels a row of the point texture holds. */
export const COVER_POINT_ROW = 1024;
/** Packed down once the blocks held are at most this share of the texture's. */
const BLOCKS_PACK_SHARE = 0.25;
/** Frames a chunk's set is kept after the view's reach last met it. */
const POINTS_KEEP_FRAMES = 300;

/** One chunk's set of one rule. */
export interface PointEntry {
  readonly cx: number;
  readonly cz: number;
  set: CoverPointSet | null;
  /** The blocks its points fill, in order. */
  slots: number[];
  /** Arrived; asked again (an answer on the way is the one wanted). */
  stale: boolean;
  asked: boolean;
  token: number;
  used: number;
}

/**
 * A rule's point sets: the texture its draws read and the chunks it holds. Each block remembers the chunk set it
 * holds and the first of that set's points in it (point-set rows write out only the blocks that hold others than
 * they last wrote: `cover-row-writer.ts`).
 */
export class CoverPointAtlas {
  texture: THREE.DataTexture;
  private blocks: number;
  private readonly free: number[] = [];
  readonly entries = new Map<string, PointEntry>();
  /** Per block: the entry whose points it holds (null: free) and the first of them. */
  owners: (PointEntry | null)[] = [];
  firsts = new Int32Array(0);
  /** Bumped by every change. */
  version = 0;

  constructor() {
    this.blocks = 1;
    this.texture = pointTexture(new Float32Array(COVER_POINT_BLOCK * COVER_POINT_FLOATS));
    this.free.push(0);
    this.sizeOwners(1);
  }

  private sizeOwners(blocks: number): void {
    this.firsts = grownArray(this.firsts, blocks);
    while (this.owners.length < blocks) this.owners.push(null);
  }

  /** Block `slot` holds `e`'s points from `first` (null: freed). */
  private own(slot: number, e: PointEntry | null, first: number): void {
    this.owners[slot] = e;
    this.firsts[slot] = first;
  }

  private freeSlot(slot: number): void {
    this.free.push(slot);
    this.own(slot, null, 0);
  }

  /** Blocks the texture holds (a ring's list is no longer). */
  get capacity(): number {
    return this.blocks;
  }

  /** Blocks holding points. */
  get used(): number {
    return this.blocks - this.free.length;
  }

  /** The first block no point is in or past. */
  get usedEnd(): number {
    let end = this.blocks;
    while (end > 0 && this.owners[end - 1] === null) end--;
    return end;
  }

  /** The blocks the sets that have not come yet will want, `used` by those that have: as many each. */
  private awaited(used: number): number {
    let come = 0;
    let waiting = 0;
    for (const e of this.entries.values()) {
      if (e.stale && e.slots.length === 0) waiting++;
      else come++;
    }
    return come === 0 ? 0 : Math.ceil((used / come) * waiting);
  }

  /**
   * Sets went and the rest, with those on their way, fill a quarter of the texture or less: the sets packed into the
   * smallest power of two of blocks that holds them. True: a new texture.
   */
  private pack(): boolean {
    if (this.blocks <= 1 || this.used > this.blocks * BLOCKS_PACK_SHARE) return false;
    const wanted = this.used + this.awaited(this.used);
    if (wanted > this.blocks * BLOCKS_PACK_SHARE) return false;
    const blocks = grownCapacity(1, wanted);
    const per = COVER_POINT_BLOCK * COVER_POINT_FLOATS;
    const from = this.texture.image.data as Float32Array;
    const data = new Float32Array(blocks * per);
    this.version += 1;
    this.owners = [];
    this.firsts = new Int32Array(0);
    this.sizeOwners(blocks);
    let next = 0;
    for (const e of this.entries.values()) {
      e.slots = e.slots.map((slot, k) => {
        data.set(from.subarray(slot * per, (slot + 1) * per), next * per);
        this.own(next, e, k * COVER_POINT_BLOCK);
        return next++;
      });
    }
    this.free.length = 0;
    for (let b = blocks - 1; b >= next; b--) this.free.push(b);
    for (let b = next; b < blocks; b++) this.own(b, null, 0);
    this.blocks = blocks;
    this.texture.dispose();
    this.texture = pointTexture(data);
    return true;
  }

  /** The entry of chunk (cx, cz), made when first asked for. */
  entry(cx: number, cz: number, frame: number): PointEntry {
    const key = `${cx},${cz}`;
    let e = this.entries.get(key);
    if (e === undefined) this.entries.set(key, (e = { cx, cz, set: null, slots: [], stale: true, asked: false, token: 0, used: frame }));
    e.used = frame;
    return e;
  }

  /** A set arrived: its points put in blocks (the old ones freed). True: the texture grew (draws read the new one). */
  store(e: PointEntry, set: CoverPointSet | null): boolean {
    this.version += 1;
    // Last first: a set made again takes the blocks it had, each the same part of it.
    for (let k = e.slots.length - 1; k >= 0; k--) this.freeSlot(e.slots[k]!);
    e.slots = [];
    e.set = set;
    e.stale = false;
    e.asked = false;
    if (set === null || set.count === 0) return false;
    const need = Math.ceil(set.count / COVER_POINT_BLOCK);
    let grew = false;
    if (this.free.length < need) {
      const used = this.used + need;
      const blocks = grownCapacity(this.blocks, used + this.awaited(used));
      const data = grownArray(this.texture.image.data as Float32Array<ArrayBuffer>, blocks * COVER_POINT_BLOCK * COVER_POINT_FLOATS);
      this.texture.dispose();
      this.texture = pointTexture(data);
      for (let b = blocks - 1; b >= this.blocks; b--) this.free.push(b);
      this.blocks = blocks;
      this.sizeOwners(blocks);
      grew = true;
    }
    const data = this.texture.image.data as Float32Array;
    const per = COVER_POINT_BLOCK * COVER_POINT_FLOATS;
    for (let k = 0; k < need; k++) {
      const slot = this.free.pop()!;
      e.slots.push(slot);
      this.own(slot, e, k * COVER_POINT_BLOCK);
      data.set(set.data.subarray(k * per, Math.min(set.data.length, (k + 1) * per)), slot * per);
    }
    this.texture.needsUpdate = true;
    return grew;
  }

  /** The chunk's set is made again (its ground changed): its old one stays drawn until the new one arrives. */
  invalidate(e: PointEntry): void {
    e.stale = true;
    e.asked = false;
    e.token += 1;
  }

  /** Chunk (cx, cz)'s set is let go now (its blocks freed, the texture packed down when it emptied enough); false: none was held. */
  drop(cx: number, cz: number): boolean {
    const key = `${cx},${cz}`;
    const e = this.entries.get(key);
    if (e === undefined) return false;
    this.version += 1;
    for (const s of e.slots) this.freeSlot(s);
    // An answer on its way is for an entry that is gone.
    e.token += 1;
    this.entries.delete(key);
    this.pack();
    return true;
  }

  /** Let go of the sets of chunks the view's reach has not met for a while (the texture packed down when it emptied enough). */
  forget(frame: number): void {
    for (const [key, e] of this.entries) {
      if (frame - e.used <= POINTS_KEEP_FRAMES) continue;
      this.version += 1;
      for (const s of e.slots) this.freeSlot(s);
      this.entries.delete(key);
    }
    this.pack();
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** A texture of whole blocks: rows of {@link COVER_POINT_ROW} points, one shorter row while fewer blocks than a row fill it (the draws read point `i` at (i mod row, i div row), the same there). */
function pointTexture(data: Float32Array): THREE.DataTexture {
  const points = data.length / COVER_POINT_FLOATS;
  const width = Math.min(COVER_POINT_ROW, points);
  const tex = new THREE.DataTexture(data, width, points / width, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Write the blocks ring `ring` draws of chunk entry `e` into `out` from
 * entry `n` (4 floats each: block, points in it, chunk x and z); returns the
 * entries written so far. Only the points whose threshold is under the
 * ring's most kept share are listed.
 */
export function listCoverPointBlocks(ring: CoverRing, e: { readonly cx: number; readonly cz: number; readonly set: CoverPointSet | null; readonly slots: readonly number[] }, out: Float32Array, n: number): number {
  if (e.set === null) return n;
  const points = coverPointsBelow(e.set, ring.gridShare);
  for (let k = 0; k * COVER_POINT_BLOCK < points && n * 4 < out.length; k++, n++) {
    out[n * 4] = e.slots[k]!;
    out[n * 4 + 1] = Math.min(COVER_POINT_BLOCK, points - k * COVER_POINT_BLOCK);
    out[n * 4 + 2] = e.cx;
    out[n * 4 + 3] = e.cz;
  }
  return n;
}
