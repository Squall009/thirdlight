/**
 * A batch of a world's draws (`@thirdlight/voxel` chunk-batch.ts) made over
 * as many frames as it needs and shown in one.
 *
 * A batch is everything one streamer task changed: an edit's swap, a change
 * of the levels drawn with its seams, a node's new result. What it changes
 * must change between the same two frames (no frame shows half an edit, a
 * level half swapped or a seam beside the draw it no longer matches). Making
 * a draw is what costs: unpacking its surfaces into float geometry, placing
 * its kit pieces, uploading its shader grid. Showing it is adding a group
 * and writing the piece draws. So a stage makes the batch's draws hidden,
 * entry by entry, for as long as its caller's budget allows
 * ({@link VoxelBatchStage.prepare}), and shows them all in one task once
 * every one is made ({@link VoxelBatchStage.commit}): removals, shader-only
 * liquid-only and gas-only changes, sections' surfaces (written into the draw that shows the rest of
 * the chunk), the draws, then the seams and the far field's change, in the
 * batch's order. Until then the view draws what it drew before, so a big
 * swap is late by a few frames instead of one frame being long.
 */
import { FRAME_RATE_CAPS } from '@thirdlight/project-model';
import { frameArbiter, frameSliceMs, type FrameSliceId } from '@thirdlight/shared';
import type { ChunkDrawBatch } from '@thirdlight/voxel';
import type { VoxelBatchApplied, VoxelChunkView, VoxelPreparedDraw } from './voxel-chunk-view';

/** The longest frame interval a slice is taken from: the slowest frame-rate cap's (a hidden page's frames come seconds apart). */
const SLOWEST_FRAME_MS = 1000 / Math.min(...FRAME_RATE_CAPS);
const sliceInterval = (intervalMs: number | null): number => (intervalMs === null || !(intervalMs > 0) ? SLOWEST_FRAME_MS : Math.min(intervalMs, SLOWEST_FRAME_MS));

/**
 * Milliseconds a frame may spend making staged draws at a frame interval (unknown: the slowest cap's): the frame
 * arbiter's `voxelBatch` share of it, so the page's own render, the simulation's messages and the far field's
 * feedback keep the rest (a whole swap at the town took 80–131 ms in one task).
 */
export function voxelBatchFrameMs(intervalMs: number | null): number {
  return frameSliceMs('voxelBatch', sliceInterval(intervalMs));
}

/** Milliseconds a page slice has in this frame at a frame interval (unknown, or slower than the slowest cap: the slowest cap's). */
export function pageGrantMs(id: FrameSliceId, intervalMs: number | null): number {
  return frameArbiter.grant(id, sliceInterval(intervalMs));
}

export class VoxelBatchStage {
  /** Entries made so far (the batch's chunk entries, in order). */
  private next = 0;
  private readonly made: Array<VoxelPreparedDraw | undefined> = [];
  private settled = false;
  /** Whether the far change's brick nodes are uploaded (none: nothing to upload). */
  private farReady: boolean;
  /** Times {@link prepare} was called (the frames the batch took, when called once a frame). */
  steps = 0;

  constructor(
    readonly view: VoxelChunkView,
    readonly batch: ChunkDrawBatch,
  ) {
    this.farReady = batch.far === undefined;
  }

  /** Whether every entry's draw and the far change's brick nodes are made. */
  get ready(): boolean {
    return this.next >= this.batch.chunks.length && this.farReady;
  }

  /** Entries made, and in the batch. */
  get progress(): { readonly made: number; readonly of: number } {
    return { made: this.next, of: this.batch.chunks.length };
  }

  /**
   * Makes the next entries' draws, hidden, at least one, then more while
   * `more()` is true; true once every one is made. Shader-only changes,
   * sections' surfaces and removals change what is drawn, so they wait for the commit. The far
   * change's brick nodes are uploaded after the chunks, by the same rule
   * (hidden too: the commit swaps them in).
   */
  prepare(more: () => boolean): boolean {
    if (this.settled) throw new Error('voxel batch stage: already committed or discarded');
    this.steps++;
    const chunks = this.batch.chunks;
    const from = this.next;
    while (this.next < chunks.length) {
      const c = chunks[this.next]!;
      if (c.kind === 'draw') {
        if (c.cells !== undefined) this.view.cells.set(c.cells);
        this.made[this.next] = this.view.prepare(c.cx, c.cy, c.cz, { ground: c.ground!, base: c.base!, ...(c.sections !== undefined ? { sections: c.sections } : {}), ...(c.relief !== undefined ? { relief: c.relief } : {}), ...(c.liquid !== undefined ? { liquid: c.liquid } : {}), ...(c.gas !== undefined ? { gas: c.gas } : {}), instances: c.instances!, solid: c.solid ?? 0, ...(c.materials !== undefined ? { materials: c.materials } : {}), ...(c.boxes !== undefined ? { boxes: c.boxes } : {}) }, c.level ?? 0);
      }
      this.next++;
      if (!more()) break;
    }
    if (this.next >= chunks.length && !this.farReady && (this.next === from || more())) this.farReady = this.view.far.staged.prepare(this.batch.far, more);
    return this.ready;
  }

  /** Shows the whole batch in this task (making whatever is left first). */
  commit(): VoxelBatchApplied {
    if (!this.ready) this.prepare(() => true);
    this.settled = true;
    const view = this.view;
    const b = this.batch;
    return view.inBatch(() => {
      const chunkBytes: number[] = [];
      let replaced = 0;
      b.chunks.forEach((c, i) => {
        const level = c.level ?? 0;
        replaced++;
        if (c.kind === 'remove') {
          // (Where each view has a part of its own, nothing fades: a chunk leaves the one and stays in the other.)
          if (level > 0 || b.parts !== undefined || !view.shown.leave([c.cx, c.cy, c.cz], b.nearCover)) view.remove(c.cx, c.cy, c.cz, level);
          return;
        }
        let n: number;
        if (c.kind === 'shader') {
          if (c.cells !== undefined) view.cells.set(c.cells);
          n = view.setShader(c.cx, c.cy, c.cz, c.solid ?? 0, level, c.materials, c.boxes);
        } else if (c.kind === 'surface') {
          if (c.cells !== undefined) view.cells.set(c.cells);
          n = view.setSurfaces(c.cx, c.cy, c.cz, c.surfaces ?? [], c.solid === undefined ? undefined : { solid: c.solid, materials: c.materials, boxes: c.boxes }, c.within);
        } else if (c.kind === 'liquid') n = view.liquids.set(c.cx, c.cy, c.cz, c.liquid);
        else if (c.kind === 'gas') n = view.gases.set(c.cx, c.cy, c.cz, c.gas);
        else n = view.commit(this.made[i]!, c.within);
        if (level === 0) chunkBytes.push(c.cx, c.cy, c.cz, n);
      });
      this.made.length = 0;
      let seams = 0;
      for (const s of b.seams ?? []) {
        seams++;
        if (s.kind === 'remove') view.removeSeam(s.level, s.nx, s.ny, s.nz, s.face);
        else view.setSeam(s.level, s.nx, s.ny, s.nz, s.face, s.pieces ?? null);
      }
      view.shown.tell(b.nearCover, b.parts);
      view.far.apply(b.far);
      return { chunkBytes, coarseBytes: view.coarseBytes(), replaced, seams, farBytes: view.far.bytes };
    });
  }

  /** Lets go of the draws made and not shown (the world closed before the batch was). */
  discard(): void {
    if (this.settled) return;
    this.settled = true;
    for (const p of this.made) if (p !== undefined) this.view.discard(p);
    this.made.length = 0;
    this.view.far.staged.discard(this.batch.far);
  }
}

/**
 * Applies one batch of a world's draws to its view, all in this task: the
 * chunks' and nodes' draws, shader data and removals, then the seams. A
 * change of the levels drawn arrives whole in one batch, so the old level
 * stays drawn until the frame after the new one is complete.
 */
export function applyChunkDrawBatch(view: VoxelChunkView, b: ChunkDrawBatch): VoxelBatchApplied {
  return new VoxelBatchStage(view, b).commit();
}
