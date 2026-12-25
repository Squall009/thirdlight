/**
 * A storage buffer grown by a copy on the GPU: three's own attribute component and WebGPU attribute utils, over a
 * device that keeps the bytes.
 */
import { StorageBufferAttribute, WebGPURenderer } from 'three/webgpu';
import { beforeEach, describe, expect, it } from 'vitest';

import { installAttributeRelease, releaseStorage } from './dispose';
import { growStorageByCopy, sendStorage } from './storage-growth';

const STORAGE = 3;

class FakeBuffer {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly usage: number;
  destroyed = false;
  constructor(d: { size: number; usage: number }) {
    this.bytes = new Uint8Array(d.size);
    this.usage = d.usage;
  }
  get size(): number {
    return this.bytes.length;
  }
  getMappedRange(): ArrayBuffer {
    return this.bytes.buffer;
  }
  unmap(): void {}
  destroy(): void {
    this.destroyed = true;
  }
}

describe('a storage buffer that grows by a copy on the GPU', () => {
  let renderer: WebGPURenderer;
  /** Bytes sent from the page: whole buffers made filled, and writes. */
  let sent: number;
  /** The device is lost: it makes no buffer any more. */
  let lost: boolean;
  let attributes: { update(a: object, type: number): void; get(a: object): object };
  const bufferOf = (a: StorageBufferAttribute): FakeBuffer => (renderer as unknown as { backend: { get(a: object): { buffer: FakeBuffer } } }).backend.get(a).buffer;
  const words = (a: StorageBufferAttribute): number[] => [...new Uint32Array(bufferOf(a).bytes.buffer)];

  beforeEach(async () => {
    sent = 0;
    lost = false;
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage ??= { STORAGE: 128, VERTEX: 32, COPY_SRC: 4, COPY_DST: 8 };
    const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
    renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
    const device = {
      createBuffer: (d: { size: number; usage: number; mappedAtCreation?: boolean }) => {
        if (lost) throw new Error('the device is lost');
        if (d.mappedAtCreation === true) sent += d.size;
        return new FakeBuffer(d);
      },
      createCommandEncoder: () => {
        const work: (() => void)[] = [];
        return { copyBufferToBuffer: (a: FakeBuffer, at: number, b: FakeBuffer, to: number, n: number) => void work.push(() => b.bytes.set(a.bytes.subarray(at, at + n), to)), finish: () => work };
      },
      queue: {
        submit: (lists: (() => void)[][]) => lists.forEach((l) => l.forEach((w) => w())),
        writeBuffer: (b: FakeBuffer, at: number, data: Uint32Array, from: number, n = data.length - from) => {
          sent += n * 4;
          b.bytes.set(new Uint8Array(data.buffer, data.byteOffset + from * 4, n * 4), at);
        },
      },
    };
    Object.assign(renderer.backend, { init: async () => undefined, renderer, hasFeature: () => false, hasCompatibility: () => true, device });
    await renderer.init();
    attributes = (renderer as unknown as { _attributes: typeof attributes })._attributes;
  });

  const pool = (values: readonly number[], size = values.length): StorageBufferAttribute => {
    const a = new Uint32Array(size);
    a.set(values);
    return new StorageBufferAttribute(a, 1);
  };

  it('keeps what the GPU wrote and sends nothing again; a write after it reaches the larger buffer', () => {
    const old = pool([1, 2, 3, 4]);
    attributes.update(old, STORAGE);
    // The GPU's own write.
    new Uint32Array(bufferOf(old).bytes.buffer)[3] = 99;
    sent = 0;
    const larger = pool([1, 2, 3, 4], 8);
    expect(growStorageByCopy(renderer, [[old, larger]])).toBe(true);
    releaseStorage(renderer, [old]);
    attributes.update(larger, STORAGE);
    expect(words(larger)).toEqual([1, 2, 3, 99, 0, 0, 0, 0]);
    expect(sent).toBe(0);
    (larger.array as Uint32Array)[5] = 7;
    larger.addUpdateRange(5, 1);
    larger.needsUpdate = true;
    attributes.update(larger, STORAGE);
    expect(words(larger)).toEqual([1, 2, 3, 99, 0, 7, 0, 0]);
    expect(sent).toBe(4);
  });

  it('sends a write of the old one that was still waiting', () => {
    const old = pool([1, 2, 3, 4]);
    attributes.update(old, STORAGE);
    (old.array as Uint32Array)[1] = 20;
    old.addUpdateRange(1, 1);
    old.needsUpdate = true;
    const larger = pool([1, 20, 3, 4], 6);
    expect(growStorageByCopy(renderer, [[old, larger]])).toBe(true);
    attributes.update(larger, STORAGE);
    expect(words(larger)).toEqual([1, 20, 3, 4, 0, 0]);
  });

  it('sends what was written without a draw asking, and leaves a buffer never made to its first draw', () => {
    const lists = pool([1, 2, 3, 4]);
    sendStorage(renderer, lists);
    expect(bufferOf(lists)).toBeUndefined();
    attributes.update(lists, STORAGE);
    sent = 0;
    (lists.array as Uint32Array)[0] = 9;
    lists.addUpdateRange(0, 1);
    lists.needsUpdate = true;
    sendStorage(renderer, lists);
    expect(words(lists)).toEqual([9, 2, 3, 4]);
    // Once: the draws after it find nothing to send.
    attributes.update(lists, STORAGE);
    expect(sent).toBe(4);
  });

  it('frees the buffers beside one a lost device never made', () => {
    expect(installAttributeRelease(renderer)).toBe(true);
    const [first, never, last] = [pool([1]), pool([2]), pool([3])];
    attributes.update(first, STORAGE);
    attributes.update(last, STORAGE);
    lost = true;
    expect(() => attributes.update(never, STORAGE)).toThrow('lost');
    const made = [bufferOf(first), bufferOf(last)];
    releaseStorage(renderer, [first, never, last]);
    expect(made.map((b) => b.destroyed)).toEqual([true, true]);
  });

  it('leaves it to three where there is nothing to copy or all of it waits to be sent', () => {
    const never = pool([1, 2]);
    const larger = pool([1, 2], 4);
    expect(growStorageByCopy(renderer, [[never, larger]])).toBe(false);
    attributes.update(never, STORAGE);
    (never.array as Uint32Array)[0] = 5;
    never.needsUpdate = true;
    const next = pool([5, 2], 4);
    expect(growStorageByCopy(renderer, [[never, next]])).toBe(false);
    attributes.update(next, STORAGE);
    expect(words(next)).toEqual([5, 2, 0, 0]);
  });
});
