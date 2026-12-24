/**
 * GPU time of passes that time themselves: work sent in encoders of its own (the voxel light volume's update) is in none
 * of the passes three counts, so the renderer's GPU time a frame leaves it out. Such a pass adds here what each dispatch
 * costs by its own timestamps, and dynamic resolution counts it into the load of the frame it was sent for.
 *
 * One a page, as the pass hides are (`gpu-pass-hides.ts`).
 */
export class GpuPassTimes {
  private ms = 0;

  /** A dispatch was sent that costs `ms` of GPU time (by what it read last; nothing while that is not known). */
  add(ms: number): void {
    if (ms > 0 && Number.isFinite(ms)) this.ms += ms;
  }

  /** What was added since the last take (ms). */
  take(): number {
    const v = this.ms;
    this.ms = 0;
    return v;
  }
}

/** This page's. */
export const gpuPassTimes = new GpuPassTimes();
