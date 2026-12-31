/**
 * The ranges of a buffer written since its last upload, handed to three as the attribute's update ranges: one write to
 * the GPU a range, so a table of which a few entries change uploads those alone.
 */
import type * as THREE from 'three';

/** Values apart that two writes of a frame may lie and still be uploaded as one range. */
const SPAN_JOIN = 16;
/** Ranges waiting for an upload at most (more: one range over them all). */
const SPANS_MAX = 64;

/** Writes close together join one range. */
export class WrittenSpans {
  private readonly spans: number[] = [];
  /** Values written since counted. */
  count = 0;

  /** `join`: how far apart two writes may lie in one range (uploading what lies between costs less than another write). */
  constructor(private readonly join: number = SPAN_JOIN) {}

  mark(at: number, n = 1): void {
    this.count += n;
    const k = this.spans.length;
    if (k > 0 && at >= this.spans[k - 2]! && at <= this.spans[k - 1]! + this.join) {
      this.spans[k - 1] = Math.max(this.spans[k - 1]!, at + n);
      return;
    }
    this.spans.push(at, at + n);
  }

  /**
   * The ranges handed to `attr` for its next upload, beside those of a frame that drew nothing of it; false: nothing
   * was written.
   */
  flush(attr: THREE.BufferAttribute): boolean {
    const s = this.spans;
    if (s.length === 0) return false;
    if (s.length > 2) {
      for (let i = 2; i < s.length; i += 2) {
        const start = s[i]!;
        const end = s[i + 1]!;
        let j = i - 2;
        while (j >= 0 && s[j]! > start) {
          s[j + 2] = s[j]!;
          s[j + 3] = s[j + 1]!;
          j -= 2;
        }
        s[j + 2] = start;
        s[j + 3] = end;
      }
      let out = 0;
      for (let i = 2; i < s.length; i += 2) {
        const start = s[i]!;
        const end = s[i + 1]!;
        if (start <= s[out + 1]! + this.join) {
          if (end > s[out + 1]!) s[out + 1] = end;
        } else {
          out += 2;
          s[out] = start;
          s[out + 1] = end;
        }
      }
      s.length = out + 2;
    }
    const waiting = attr.updateRanges;
    if (waiting.length + s.length / 2 > SPANS_MAX) {
      let lo = Number.POSITIVE_INFINITY;
      let hi = 0;
      for (const { start, count } of waiting) {
        lo = Math.min(lo, start);
        hi = Math.max(hi, start + count);
      }
      for (let i = 0; i < s.length; i += 2) {
        lo = Math.min(lo, s[i]!);
        hi = Math.max(hi, s[i + 1]!);
      }
      attr.clearUpdateRanges();
      attr.addUpdateRange(lo, hi - lo);
    } else for (let i = 0; i < s.length; i += 2) attr.addUpdateRange(s[i]!, s[i + 1]! - s[i]!);
    attr.needsUpdate = true;
    s.length = 0;
    return true;
  }

  clear(): void {
    this.spans.length = 0;
  }
}
