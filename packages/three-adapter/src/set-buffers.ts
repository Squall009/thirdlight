/**
 * The binary buffers instance sets and painted models read, by digest: decoded once, dropped when nothing uses them.
 *
 * A city holds hundreds of sets, each with a buffer of its own, so asking of every buffer whether any set still reads
 * it costs their product. What is used is gathered once instead ({@link SetBuffers.dropUnused}).
 */
import { instancePaintDigests } from './vertex-paint-models';

type InstancePaint = Parameters<typeof instancePaintDigests>[0];

export interface SetBufferUses<Ref extends { readonly buffer: string }> {
  /** The instance sets known, by entity. */
  readonly sets: ReadonlyMap<string, Ref>;
  /** Whether a set is wanted now (a tiled one only near the camera). */
  readonly wants: (entityId: string) => boolean;
  readonly paintOf: (ref: Ref) => InstancePaint;
  /** The painted models' records, by entity. */
  readonly modelPaint: ReadonlyMap<string, readonly { readonly paint: string }[]>;
  /** Buffers held ahead of their entities. */
  readonly holds: ReadonlySet<{ readonly buffers: ReadonlySet<string> }>;
}

export class SetBuffers<Ref extends { readonly buffer: string }> extends Map<string, Float32Array> {
  constructor(private readonly uses: SetBufferUses<Ref>) {
    super();
  }

  /** Whether a set, its paint, a painted model or a hold reads `digest`. */
  inUse(digest: string): boolean {
    const u = this.uses;
    for (const [id, r] of u.sets) if (u.wants(id) && (r.buffer === digest || instancePaintDigests(u.paintOf(r)).includes(digest))) return true;
    for (const records of u.modelPaint.values()) if (records.some((r) => r.paint === digest)) return true;
    for (const h of u.holds) if (h.buffers.has(digest)) return true;
    return false;
  }

  /** Drops every buffer nothing reads, in one walk of the sets. */
  dropUnused(): void {
    if (this.size === 0) return;
    const u = this.uses;
    const used = new Set<string>();
    for (const [id, r] of u.sets) {
      if (!u.wants(id)) continue;
      used.add(r.buffer);
      for (const d of instancePaintDigests(u.paintOf(r))) used.add(d);
    }
    for (const records of u.modelPaint.values()) for (const r of records) used.add(r.paint);
    for (const h of u.holds) for (const d of h.buffers) used.add(d);
    for (const digest of [...this.keys()]) if (!used.has(digest)) this.delete(digest);
  }
}
