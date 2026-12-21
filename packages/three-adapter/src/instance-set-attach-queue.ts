/**
 * FIFO queue that spreads post-startup instance-set attachments across frames
 * within the frame arbiter's remaining budget.
 */
export class InstanceSetAttachQueue {
  private readonly pending = new Set<string>();
  private deferredFrames = 0;

  enqueue(entityId: string): void {
    this.pending.add(entityId);
  }

  remove(entityId: string): void {
    this.pending.delete(entityId);
  }

  clear(): void {
    this.pending.clear();
    this.deferredFrames = 0;
  }

  get size(): number {
    return this.pending.size;
  }

  has(entityId: string): boolean {
    return this.pending.has(entityId);
  }

  /**
   * Attach queued sets until `budgetMs` elapses. When a frame has zero budget
   * left, skip up to `maxDeferFrames` frames before forcing one set so queued
   * arrivals still make forward progress.
   */
  drain(budgetMs: number, now: () => number, attach: (entityId: string) => boolean, maxDeferFrames = 2): number {
    if (this.pending.size === 0) {
      this.deferredFrames = 0;
      return 0;
    }
    if (budgetMs <= 0 && this.deferredFrames < maxDeferFrames) {
      this.deferredFrames += 1;
      return 0;
    }
    this.deferredFrames = 0;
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
