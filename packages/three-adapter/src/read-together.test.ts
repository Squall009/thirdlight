/** Several buffers read back by one list of commands: each asker gets its own bytes. */
import type * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { readTogether } from './read-together';

/** A device whose buffers are arrays. */
function device(refuse = false): { renderer: object; hold(...n: number[]): THREE.BufferAttribute; log: string[]; created: () => number } {
  const log: string[] = [];
  let made = 0;
  const held = new WeakMap<object, { buffer: { size: number; bytes: Uint8Array } }>();
  const renderer = {
    getArrayBufferAsync: async () => new Int32Array([-1]).buffer,
    backend: {
      isWebGPUBackend: true,
      get: (a: object) => held.get(a) ?? {},
      device: {
        createBuffer: ({ size }: { size: number }) => {
          made += 1;
          const bytes = new Uint8Array(size);
          return {
            size,
            bytes,
            mapAsync: async () => (refuse ? Promise.reject(new Error('lost')) : undefined),
            getMappedRange: (offset = 0, len = size - offset) => bytes.buffer.slice(offset, offset + len),
            unmap() {},
            destroy: () => void log.push('freed'),
          };
        },
        createCommandEncoder: () => ({ copyBufferToBuffer: (from: { bytes: Uint8Array }, _a: number, to: { bytes: Uint8Array }, at: number, n: number) => to.bytes.set(from.bytes.subarray(0, n), at), finish: () => null }),
        queue: { submit: () => void log.push('submit') },
      },
    },
  };
  const hold = (...n: number[]): THREE.BufferAttribute => {
    const a = {} as THREE.BufferAttribute;
    held.set(a, { buffer: { size: n.length * 4, bytes: new Uint8Array(new Int32Array(n).buffer) } });
    return a;
  };
  return { renderer, hold, log, created: () => made };
}

describe('buffers read back together', () => {
  it('take one list of commands for all asked for within a task, reusing pooled staging buffers across reads', async () => {
    const { renderer, hold, log, created } = device();
    const [a, b] = await Promise.all([readTogether(renderer, hold(1, 2)), readTogether(renderer, hold(3))]);
    expect([...new Int32Array(a)]).toEqual([1, 2]);
    expect([...new Int32Array(b)]).toEqual([3]);
    expect(log).toEqual(['submit']);
    expect(created()).toBe(1);
    const c = await readTogether(renderer, hold(4));
    expect([...new Int32Array(c)]).toEqual([4]);
    expect(log).toEqual(['submit', 'submit']);
    expect(created()).toBe(1);
    // Larger read exceeds pooled buffer size and allocates a new one.
    const d = await readTogether(renderer, hold(10, 20, 30, 40));
    expect([...new Int32Array(d)]).toEqual([10, 20, 30, 40]);
    expect(created()).toBe(2);
  });

  it('destroy rejected buffers rather than pooling them, and read uncreated ones as three does', async () => {
    const { renderer, hold, log } = device(true);
    const all = await Promise.allSettled([readTogether(renderer, hold(1)), readTogether(renderer, hold(2))]);
    expect(all.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(log).toEqual(['submit', 'freed']);
    expect([...new Int32Array(await readTogether(renderer, {} as THREE.BufferAttribute))]).toEqual([-1]);
  });
});
