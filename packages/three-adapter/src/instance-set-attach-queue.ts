/**
 * FIFO queue that spreads post-startup instance-set attachments across frames
 * within the frame arbiter's slice.
 */
export class InstanceSetAttachQueue {
  private readonly pending = new Set<string>();

  enqueue(entityId: string): void {
    this.pending.add(entityId);
  }

  remove(entityId: string): void {
    this.pending.delete(entityId);
  }

  clear(): void {
    this.pending.clear();
  }

  get size(): number {
    return this.pending.size;
  }

  has(entityId: string): boolean {
    return this.pending.has(entityId);
  }

  /** Attach queued sets until `budgetMs` elapses: at least one, or none where the frame has nothing for it. */
  drain(budgetMs: number, now: () => number, attach: (entityId: string) => boolean): number {
    if (this.pending.size === 0 || budgetMs <= 0) return 0;
    const start = now();
    let attached = 0;
    while (this.pending.size > 0) {
      if (attached > 0 && now() - start >= budgetMs) break;
      const next = this.pending.values().next().value;
      if (next === undefined) break;
      this.pending.delete(next);
      if (attach(next)) attached += 1;
    }
    return attached;
  }
}
