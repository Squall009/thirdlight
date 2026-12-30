/** Runs of one buffer handed out and taken back, and what happens to the buffer as it grows. */
import type * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { Runs, SharedStorage } from './shared-storage';

describe('runs of a line of items', () => {
  it('are the lowest free ones that fit, never two at one place, and free ones side by side are one again', () => {
    const r = new Runs(10);
    expect([r.take(4), r.take(4), r.take(4), r.take(2)]).toEqual([0, 4, null, 8]);
    r.give(4, 4);
    expect(r.take(5)).toBeNull();
    r.give(0, 4);
    expect(r.take(8)).toBe(0);
    r.give(8, 2);
    r.give(0, 8);
    expect(r.take(10)).toBe(0);
  });

  it('go on where the line grew, what was free at its end with it', () => {
    const r = new Runs(8);
    r.take(6);
    expect(r.lengthFor(5)).toBe(11);
    r.grow(16);
    expect(r.take(10)).toBe(6);
    expect(r.lengthFor(3)).toBe(19);
  });
});

/** A renderer that has made every buffer it is asked about, and notes what is copied and freed. */
function made(maxStorageBufferBindingSize: number): { renderer: THREE.WebGPURenderer; log: string[] } {
  const log: string[] = [];
  const buffers = new WeakMap<object, { buffer?: { size: number; usage: number } }>();
  const get = (a: object): { buffer?: { size: number; usage: number }; version: number } => {
    let b = buffers.get(a);
    if (b === undefined) buffers.set(a, (b = { buffer: { size: (a as THREE.BufferAttribute).array.byteLength, usage: 0 } }));
    return b as never;
  };
  const renderer = {
    _attributes: { has: () => true, get: () => ({ version: 0 }), update() {}, delete: (a: THREE.BufferAttribute) => void log.push(`free ${a.array.byteLength}`) },
    backend: {
      isWebGPUBackend: true,
      has: () => true,
      get,
      device: {
        limits: { maxStorageBufferBindingSize },
        createBuffer: (d: object) => d,
        createCommandEncoder: () => ({ copyBufferToBuffer: (_f: unknown, _a: number, to: { size: number }, _b: number, bytes: number) => void log.push(`copy ${bytes} to ${to.size}`), finish: () => null }),
        queue: { submit() {} },
      },
    },
  };
  return { renderer: renderer as unknown as THREE.WebGPURenderer, log };
}

describe('storage many owners have parts of', () => {
  it('is one buffer: it grows by a copy on the graphics card, the node its shaders read stays, and who bound it is told', () => {
    const { renderer, log } = made(1 << 20);
    let told = 0;
    const s = new SharedStorage('vec4', 8, 4, 'x', renderer, () => (told += 1));
    const [a, b] = [s.take(3), s.take(6)];
    expect(b.part).toBe(a.part);
    expect([a.at, b.at]).toEqual([0, 3]);
    expect(log).toEqual([`copy ${4 * 32} to ${16 * 32}`, `free ${4 * 32}`]);
    expect([told, s.bytes]).toEqual([1, 16 * 32]);
    expect((a.part.node.value as THREE.BufferAttribute).array.byteLength).toBe(16 * 32);
    s.give(a, 3);
    expect(s.take(2).at).toBe(0);
  });

  it('opens another one where the first would pass what the device binds', () => {
    const { renderer } = made(32 * 10);
    const s = new SharedStorage('vec4', 8, 4, 'x', renderer);
    const [a, b, c] = [s.take(4), s.take(5), s.take(4)];
    expect([b.part === a.part, b.at]).toEqual([true, 4]);
    expect(c.part).not.toBe(a.part);
    expect(s.take(1)).toEqual({ part: a.part, at: 9 });
  });
});
