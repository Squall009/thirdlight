/**
 * What the light volume reads of the materials' looks, kept in step with them: each kept level-0 brick's colours and
 * glow words written from the chunks' grids (voxel-light-volume-colours.ts), the glow words only where a cell glows
 * (a world without glowing materials uploads none and its update reads none), and a record edit held against what
 * each voxel id gave the volume before: the chunks are looked through in the volume's slice for the ids whose bounce
 * colours or glow changed, and the bricks holding the cells beside them are written again and their reach marked.
 */
import { MATERIAL_BITS } from '@thirdlight/voxel';

import { VolumeColourCache, volumeBrickChunk, volumeBrickColours, volumeBrickGlows, volumeLookKey, volumeMaterialBricks, type VolumeBounceMeans, type VolumeChunkGrid, type VolumeGridSource } from './voxel-light-volume-colours';
import { volumeBrickEmitters } from './voxel-light-volume-emitters';
import { VolumeLiquidGlow } from './voxel-light-volume-liquid';
import { VOLUME_BRICK_VOLUME, volumeBrickKey } from './voxel-light-volume-layout';
import type { VoxelMaterialLook } from './voxel-surface';

/** A kept brick as the looks write it. */
export interface VolumeLookBrick {
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly slot: number;
}

/** Where the words go, 64 a slot: the colours of as many slots as `words` holds, from `slot` on; one slot's glow. */
export interface VolumeLookWriter {
  writeAlbedo(slot: number, words: Uint32Array): void;
  writeGlow(slot: number, words: Uint32Array): void;
}

export class VolumeLookWatch {
  /** The grids the glows and emitters read: the shader grids with glowing liquid's cells written in. */
  readonly liquid: VolumeLiquidGlow;

  /** What each voxel id's look gave the volume when last looked at (null: not yet). */
  private keys: string[] | null = null;
  /** Chunks to look through for the ids a record edit changed (an edit while one waits adds its ids). */
  private readonly pending = new Map<string, Set<number>>();
  /** Slots whose glow words are not all 0. */
  private readonly glowSlots = new Set<number>();
  /** Each glowing brick's emitters (by brick key), and whether they changed since {@link takeEmitters}. */
  private readonly emitters = new Map<number, Float32Array>();
  private emittersChanged = false;
  /** The voxel ids whose material glows (as of the last {@link changed}). */
  glowIds: ReadonlySet<number> = new Set();
  /** Record edits that changed what the volume reads, and the ids the last one changed. */
  edits = 0;
  lastIds = 0;

  /** `cells`: the level-0 chunks' shader grids (by `cx,cy,cz`) the volume keeps. */
  constructor(cells: ReadonlyMap<string, VolumeChunkGrid>) {
    this.liquid = new VolumeLiquidGlow(cells, (m) => this.glowIds.has(m));
  }

  /** Chunks waiting to be looked through. */
  get waiting(): number {
    return this.pending.size;
  }

  /** Some kept cell glows (the update's rays read the glow words only then). */
  get glowing(): boolean {
    return this.glowSlots.size > 0;
  }

  /**
   * The looks as they read now held against those last looked at: the chunks `grids` holds are queued for the ids
   * that changed (none the first time, or after {@link forget}). The ids changed.
   */
  changed(look: (material: number) => VoxelMaterialLook, means: VolumeBounceMeans | null, grids: Iterable<string>): number {
    const ids = 2 ** MATERIAL_BITS;
    const keys = new Array<string>(ids);
    const glowIds = new Set<number>();
    for (let m = 1; m < ids; m++) {
      const l = look(m);
      keys[m] = volumeLookKey(l, means?.get(m) ?? null);
      if (l.glow !== undefined && l.glow[0] + l.glow[1] + l.glow[2] > 0) glowIds.add(m);
    }
    this.glowIds = glowIds;
    const was = this.keys;
    this.keys = keys;
    if (was === null) return 0;
    const changed = new Set<number>();
    for (let m = 1; m < ids; m++) if (keys[m] !== was[m]) changed.add(m);
    if (changed.size === 0) return 0;
    for (const key of grids) {
      const had = this.pending.get(key);
      if (had === undefined) this.pending.set(key, new Set(changed));
      else for (const m of changed) had.add(m);
    }
    this.edits++;
    this.lastIds = changed.size;
    return changed.size;
  }

  /** Nothing held (every brick is written again anyway): the next {@link changed} only takes the looks as they are. */
  forget(): void {
    this.keys = null;
    this.pending.clear();
  }

  /**
   * Chunks looked through while `more()` says so (one at least): for each, the level-0 bricks (world bricks lo … hi)
   * holding the cells beside a changed material are handed to `found`.
   */
  drain(more: () => boolean, found: (lo: readonly number[], hi: readonly number[]) => void): void {
    let n = 0;
    for (const [key, ids] of this.pending) {
      if (n > 0 && !more()) return;
      n++;
      this.pending.delete(key);
      const grid = this.liquid.get(key);
      if (grid === undefined) continue;
      const box = volumeMaterialBricks(grid, key.split(',').map(Number), ids);
      if (box !== null) found(box[0], box[1]);
    }
  }

  /** A brick left: its emitters go. */
  dropped(b: VolumeLookBrick): void {
    if (this.emitters.delete(volumeBrickKey(b.bx, b.by, b.bz, 0))) this.emittersChanged = true;
  }

  /** Every glowing brick's emitters, concatenated (`VOLUME_LAMP_FLOATS` words each), as of the last {@link takeEmitters}. */
  emitterTable = new Float32Array(0);

  /** Whether the emitters changed since the last call ({@link emitterTable} made again then). */
  takeEmitters(): boolean {
    if (!this.emittersChanged) return false;
    this.emittersChanged = false;
    let n = 0;
    for (const e of this.emitters.values()) n += e.length;
    const out = new Float32Array(n);
    let o = 0;
    for (const e of this.emitters.values()) {
      out.set(e, o);
      o += e.length;
    }
    this.emitterTable = out;
    return true;
  }

  /**
   * The bricks' colours (from `grids`) and glows (from those grids with glowing liquid written in, {@link liquid}) made and
   * written (a brick that glows nowhere writes no glow unless its slot held one), and their emitters made (`reach`: an
   * emitter's, metres).
   */
  write(bricks: Iterable<VolumeLookBrick>, grids: VolumeGridSource, look: (material: number) => VoxelMaterialLook, means: VolumeBounceMeans | null, gpu: VolumeLookWriter, reach: number): void {
    const colours = new VolumeColourCache(look, means);
    const glow = new Uint32Array(VOLUME_BRICK_VOLUME);
    // In the order of their slots: what lies side by side is written as one.
    const list = [...bricks].filter((b) => b.slot >= 0).sort((a, b) => a.slot - b.slot);
    const words = new Uint32Array(list.length * VOLUME_BRICK_VOLUME);
    for (let i = 0; i < list.length; i++) {
      const b = list[i]!;
      const chunk = volumeBrickChunk(b.bx, b.by, b.bz);
      const grid = grids.get(chunk);
      const lit = this.liquid.get(chunk);
      const beside = volumeBrickColours(b.bx, b.by, b.bz, grid, colours, words, i * VOLUME_BRICK_VOLUME);
      const key = volumeBrickKey(b.bx, b.by, b.bz, 0);
      if ((beside || lit !== grid) && volumeBrickGlows(b.bx, b.by, b.bz, lit, colours, glow)) {
        gpu.writeGlow(b.slot, glow);
        this.glowSlots.add(b.slot);
        const e = volumeBrickEmitters(b.bx, b.by, b.bz, this.liquid, colours, reach);
        const had = this.emitters.get(key);
        if (had === undefined || had.length !== e.length || had.some((v, k) => v !== e[k])) {
          this.emitters.set(key, e);
          this.emittersChanged = true;
        }
      } else {
        if (this.glowSlots.delete(b.slot)) gpu.writeGlow(b.slot, glow.fill(0));
        if (this.emitters.delete(key)) this.emittersChanged = true;
      }
    }
    for (let from = 0, to = 1; from < list.length; from = to++) {
      while (to < list.length && list[to]!.slot === list[to - 1]!.slot + 1) to++;
      gpu.writeAlbedo(list[from]!.slot, words.subarray(from * VOLUME_BRICK_VOLUME, to * VOLUME_BRICK_VOLUME));
    }
  }
}
