/**
 * A storage buffer grown by a copy on the GPU: three's own attribute component and WebGPU attribute utils, over a
 * device that keeps the bytes.
 */
import * as THREE from 'three';
import { StorageBufferAttribute, WebGPURenderer } from 'three/webgpu';
import { beforeEach, describe, expect, it } from 'vitest';

import { installAttributeRelease, releaseStorage } from './dispose';
import { growStorageByCopy, makeRoomEmpty, sendStorage } from './storage-growth';

const VERTEX = 1;
const INDEX = 2;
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
    (globalThis as { GPUBufferUsage?: unknown }).GPUBufferUsage ??= { STORAGE: 128, VERTEX: 32, INDEX: 16, COPY_SRC: 4, COPY_DST: 8 };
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
        writeBuffer: (b: FakeBuffer, at: number, data: Uint32Array | Uint16Array, from: number, n = data.length - from) => {
          const unit = data.BYTES_PER_ELEMENT;
          sent += n * unit;
          b.bytes.set(new Uint8Array(data.buffer, data.byteOffset + from * unit, n * unit), at);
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

  describe('and a shared vertex or index buffer that begins nearly empty', () => {
    /** Room for `count` vertices and indices, with what `at` on holds written into it. */
    const room = (count: number, at: number, colours: THREE.BufferAttribute = new THREE.BufferAttribute(new Uint8Array(count * 4), 4, true)): THREE.BufferGeometry => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      g.setAttribute('color', colours);
      g.setIndex(new THREE.BufferAttribute(new Uint16Array(count), 1));
      for (const a of [g.attributes.position as THREE.BufferAttribute, colours, g.index!]) {
        for (let i = at * a.itemSize; i < (at + 4) * a.itemSize; i += 1) a.array[i] = i + 1;
        a.addUpdateRange(at * a.itemSize, 4 * a.itemSize);
        a.needsUpdate = true;
      }
      return g;
    };
    const draw = (g: THREE.BufferGeometry): void => {
      for (const a of Object.values(g.attributes)) attributes.update(a, VERTEX);
      attributes.update(g.index!, INDEX);
    };
    const held = (a: THREE.BufferAttribute): number[] => {
      const { bytes } = bufferOf(a as StorageBufferAttribute);
      const Kind = a.array.constructor as new (b: ArrayBuffer, at: number, n: number) => ArrayLike<number>;
      return Array.from(new Kind(bytes.buffer, 0, a.array.length));
    };
    const all = (g: THREE.BufferGeometry): THREE.BufferAttribute[] => [...(Object.values(g.attributes) as THREE.BufferAttribute[]), g.index!];
    /** The buffer `a` has before three was asked for it. */
    const madeFor = (a: THREE.BufferAttribute): unknown => (renderer as unknown as { backend: { get(a: object): { buffer?: unknown } } }).backend.get(a).buffer;

    it('sends what was written into it and not its room', () => {
      const g = room(4000, 100);
      makeRoomEmpty(renderer, g);
      expect(sent).toBe(0);
      draw(g);
      // Four vertices of three numbers and four bytes, and four small indices.
      expect(sent).toBe(4 * (12 + 4 + 2));
      for (const a of all(g)) expect(held(a)).toEqual(Array.from(a.array));
      // As three makes them: what binds one binds the other.
      const other = room(8, 0);
      draw(other);
      expect(all(g).map((a) => bufferOf(a as StorageBufferAttribute).usage)).toEqual(all(other).map((a) => bufferOf(a as StorageBufferAttribute).usage));
      // Once: the next draw finds nothing to send.
      sent = 0;
      draw(g);
      expect(sent).toBe(0);
    });

    it('leaves to three what it has made, what it sends otherwise and what no part of is named', () => {
      const drawn = room(8, 2);
      draw(drawn);
      const before = all(drawn).map((a) => bufferOf(a as StorageBufferAttribute));
      sent = 0;
      makeRoomEmpty(renderer, drawn);
      draw(drawn);
      expect([sent, all(drawn).map((a) => bufferOf(a as StorageBufferAttribute))]).toEqual([0, before]);
      // Whole numbers of a byte are widened, three bytes are padded: their buffers are no copies of the arrays.
      for (const odd of [new THREE.BufferAttribute(new Uint8Array(64), 4, false), new THREE.BufferAttribute(new Uint8Array(48), 3, true)]) {
        const g = room(16, 4, odd);
        makeRoomEmpty(renderer, g);
        expect(madeFor(odd)).toBeUndefined();
        draw(g);
        expect(bufferOf(odd as StorageBufferAttribute).size).toBe(odd.array.length === 64 ? 256 : 64);
      }
      const whole = room(16, 0);
      const { position } = whole.attributes;
      (position as THREE.BufferAttribute).clearUpdateRanges();
      (position as THREE.BufferAttribute).array.fill(3);
      makeRoomEmpty(renderer, whole);
      expect(madeFor(position as THREE.BufferAttribute)).toBeUndefined();
      draw(whole);
      expect(held(position as THREE.BufferAttribute)).toEqual(Array.from({ length: 48 }, () => 3));
    });
  });
});
