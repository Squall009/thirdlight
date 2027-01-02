/** The ranges a buffer's writes are uploaded as. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { WrittenSpans } from './written-spans';

const attribute = (): THREE.BufferAttribute => new THREE.BufferAttribute(new Float32Array(100_000), 4);
const rangesOf = (a: THREE.BufferAttribute): number[][] => a.updateRanges.map((r) => [r.start, r.start + r.count]);

describe('the spans written of a buffer', () => {
  it('join when they lie close together, and stay apart when not', () => {
    const a = attribute();
    const s = new WrittenSpans();
    s.mark(100, 4);
    s.mark(110, 4);
    s.mark(400, 8);
    // A write inside the one before it adds nothing.
    s.mark(402, 2);
    expect(s.flush(a)).toBe(true);
    expect(rangesOf(a)).toEqual([[100, 114], [400, 408]]);
    expect(a.version).toBe(1);
    // Nothing written: nothing to upload.
    expect(s.flush(a)).toBe(false);
    expect(a.version).toBe(1);
    const wide = new WrittenSpans(1000);
    const b = attribute();
    wide.mark(0, 16);
    wide.mark(900, 16);
    wide.mark(5000, 16);
    wide.flush(b);
    expect(rangesOf(b)).toEqual([[0, 916], [5000, 5016]]);
  });

  it('add to those no draw has uploaded yet, and become one range once there are many', () => {
    const a = attribute();
    const s = new WrittenSpans();
    for (let frame = 0; frame < 3; frame += 1) {
      s.mark(frame * 1000, 4);
      s.flush(a);
    }
    expect(rangesOf(a)).toEqual([[0, 4], [1000, 1004], [2000, 2004]]);
    // Written every frame and drawn by none (out of view for a while): the list of ranges does not grow with the frames.
    for (let frame = 0; frame < 500; frame += 1) {
      s.mark(50_000, 4);
      s.mark(60_000 + frame, 4);
      s.flush(a);
    }
    expect(a.updateRanges.length).toBeLessThanOrEqual(64);
    const covered = rangesOf(a);
    for (const at of [0, 1000, 2000, 50_000, 60_000, 60_499]) expect(covered.some(([from, to]) => from! <= at && to! >= at + 4)).toBe(true);
  });

  it('sorts and coalesces out-of-order and alternating-half marks', () => {
    const a = attribute();
    const s = new WrittenSpans(32);
    s.mark(5000, 16);
    s.mark(100, 16);
    s.mark(5024, 16);
    s.mark(120, 16);
    s.mark(9000, 8);
    s.mark(88, 20);
    expect(s.flush(a)).toBe(true);
    expect(rangesOf(a)).toEqual([[88, 136], [5000, 5040], [9000, 9008]]);
  });

  it('sorts and merges out-of-order and interleaved two-half writes before flushing', () => {
    const a = attribute();
    const s = new WrittenSpans(100);
    // Simulate double-buffered palette writes interleaved across half 0 (0..) and half 1 (50000..).
    for (let i = 0; i < 6; i += 1) {
      s.mark(50_000 + i * 200, 150);
      s.mark(i * 200, 150);
    }
    // Overlapping and reverse-order writes inside half 0.
    s.mark(450, 80);
    s.mark(100, 120);
    expect(s.flush(a)).toBe(true);
    expect(rangesOf(a)).toEqual([[0, 1150], [50_000, 51_150]]);

  });
});
