/** What of a kept array is sent to the graphics card (`dirty-ranges.ts`): all that was written, little else, in few parts. */
import { mulberry32 } from '@thirdlight/shared';
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { DirtyRanges } from './dirty-ranges';

const attrOf = (n: number): THREE.BufferAttribute => new THREE.BufferAttribute(new Float32Array(n), 4);
const sent = (a: THREE.BufferAttribute): [number, number][] => a.updateRanges.map((r) => [r.start, r.start + r.count]);

describe('what was written of a kept array', () => {
  it('goes by parts: those that touch or overlap as one, in order, however they came', () => {
    const attr = attrOf(400);
    const written = new DirtyRanges();
    for (const [s, e] of [[80, 96], [8, 16], [16, 24], [90, 100], [200, 204], [84, 88]] as const) written.add(s, e);
    // (Nothing was written there.)
    written.add(300, 300);
    const { version } = attr;
    written.flush(attr);
    expect(sent(attr)).toEqual([[8, 24], [80, 100], [200, 204]]);
    expect(attr.version).toBe(version + 1);
    // Said once: the next frame has nothing to send.
    attr.clearUpdateRanges();
    written.flush(attr);
    expect(sent(attr)).toEqual([]);
    expect(attr.version).toBe(version + 1);
  });

  it('parts a little apart go as one where that is asked for, those further apart by themselves', () => {
    const attr = attrOf(400);
    const written = new DirtyRanges(16);
    for (const [s, e] of [[0, 4], [20, 24], [41, 44]] as const) written.add(s, e);
    written.flush(attr);
    expect(sent(attr)).toEqual([[0, 24], [41, 44]]);
  });

  it('what still waits to be sent is taken in: nothing may draw with it for many frames', () => {
    const attr = attrOf(400);
    const written = new DirtyRanges();
    for (let frame = 0; frame < 50; frame += 1) {
      written.add((frame % 5) * 8, (frame % 5) * 8 + 8);
      written.flush(attr);
      expect(attr.updateRanges.length).toBeLessThanOrEqual(1);
    }
    expect(sent(attr)).toEqual([[0, 40]]);
  });

  it('forgets what it was told once the whole array goes', () => {
    const attr = attrOf(400);
    const written = new DirtyRanges();
    written.add(0, 8);
    written.clear();
    written.flush(attr);
    expect(sent(attr)).toEqual([]);
  });

  it('a copy that takes only what is sent holds what the array holds', () => {
    const r = mulberry32(3);
    for (const apart of [0, 7]) {
      const attr = attrOf(4000);
      const array = attr.array as Float32Array;
      const card = Float32Array.from(array);
      const written = new DirtyRanges(apart);
      for (let frame = 0; frame < 200; frame += 1) {
        for (let k = Math.floor(r() * 6); k > 0; k -= 1) {
          const from = Math.floor(r() * 3960);
          const to = from + 1 + Math.floor(r() * 40);
          for (let i = from; i < to; i += 1) array[i] = r();
          written.add(from, to);
        }
        written.flush(attr);
        // (A frame may draw nothing with it.)
        if (r() < 0.3) continue;
        for (const { start, count } of attr.updateRanges) card.set(array.subarray(start, start + count), start);
        attr.clearUpdateRanges();
        expect(card.findIndex((v, i) => v !== array[i]), `${frame}: the first that differs`).toBe(-1);
      }
    }
  });
});
