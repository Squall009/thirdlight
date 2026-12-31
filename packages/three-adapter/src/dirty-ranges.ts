/**
 * What of a kept array was written since the graphics card last had it: only that is sent, each part by itself. Parts
 * that touch go as one, and so do parts that lie a little apart where `apart` says that a few more bytes cost less than
 * another write.
 */
import type * as THREE from 'three/webgpu';

export class DirtyRanges {
  private readonly ranges: [number, number][] = [];

  /** `apart`: the most array elements between two parts that are sent as one, those between them too. */
  constructor(private readonly apart = 0) {}

  /** The elements [`start`, `end`) were written. */
  add(start: number, end: number): void {
    if (end > start) this.ranges.push([start, end]);
  }

  /** None of it is to be sent (all of it is). */
  clear(): void {
    this.ranges.length = 0;
  }

  /** Have what was written sent, and what `attr` still waits to send: nothing may have drawn with it for many frames. */
  flush(attr: THREE.BufferAttribute): void {
    const { ranges, apart } = this;
    if (ranges.length === 0) return;
    for (const { start, count } of attr.updateRanges) ranges.push([start, start + count]);
    attr.clearUpdateRanges();
    ranges.sort((a, b) => a[0] - b[0]);
    let [s, e] = ranges[0]!;
    for (let i = 1; i < ranges.length; i += 1) {
      const r = ranges[i]!;
      if (r[0] <= e + apart) e = Math.max(e, r[1]);
      else {
        attr.addUpdateRange(s, e - s);
        [s, e] = r;
      }
    }
    attr.addUpdateRange(s, e - s);
    attr.needsUpdate = true;
    ranges.length = 0;
  }
}
