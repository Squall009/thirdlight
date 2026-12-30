import { describe, expect, it } from 'vitest';

import { installUniformPages, uniformPageCounts } from './uniform-pages';

/** three's own block of numbers, which notes the ranges that changed. */
interface UniformsGroup extends Block {
  readonly updateRanges: readonly unknown[];
  addUniform(uniform: object): void;
  update(): boolean;
}
const three = <T>(files: Record<string, unknown>): T => Object.values(files)[0] as T;
const Group = three<new (name: string) => UniformsGroup>(import.meta.glob('../../../node_modules/three/src/renderers/common/UniformsGroup.js', { eager: true, import: 'default' }));
const NumberUniform = three<new (name: string, value: number) => { value: number }>(import.meta.glob('../../../node_modules/three/src/renderers/common/Uniform.js', { eager: true, import: 'NumberUniform' }));

const UNIT = 256;

interface Block {
  readonly byteLength: number;
  buffer: Float32Array | Uint32Array;
}

/** A graphics card that keeps what is written to its buffers, and a backend that works as three's does with it. */
function card() {
  class GpuBuffer {
    readonly bytes: Uint8Array;
    destroyed = false;
    constructor(readonly size: number) {
      this.bytes = new Uint8Array(size);
    }
    destroy(): void {
      this.destroyed = true;
    }
  }
  type Resource = { buffer: GpuBuffer; offset?: number; size?: number };
  const log: string[] = [];
  const queue = {
    writeBuffer(to: GpuBuffer, at: number, data: Float32Array | Uint32Array, from = 0, count = data.length - from): void {
      log.push('write');
      to.bytes.set(new Uint8Array(data.buffer, data.byteOffset + from * 4, count * 4), at);
    },
    submit(_work: unknown): void {
      log.push('submit');
    },
  };
  const made: GpuBuffer[] = [];
  const device = {
    queue,
    limits: { minUniformBufferOffsetAlignment: UNIT },
    createBuffer: ({ size }: { size: number }) => (made.push(new GpuBuffer(size)), made.at(-1)!),
    createBindGroup: ({ entries }: { entries: { resource: Resource }[] }) => entries.map((e) => e.resource),
  };
  const data = new WeakMap<object, { buffer?: GpuBuffer }>();
  const backend = {
    isWebGPUBackend: true,
    device,
    get: (o: object) => data.get(o) ?? (data.set(o, {}), data.get(o)!),
    createUniformBuffer(b: Block): void {
      this.get(b).buffer ??= device.createBuffer({ size: b.byteLength });
    },
    destroyUniformBuffer(b: Block): void {
      this.get(b).buffer!.destroy();
      data.delete(b);
    },
    updateBinding(b: Block): void {
      queue.writeBuffer(this.get(b).buffer!, 0, b.buffer);
    },
  };
  const bind = (...blocks: Block[]): Resource[] => device.createBindGroup({ entries: blocks.map((b) => ({ resource: { buffer: backend.get(b).buffer! } })) });
  /** What a program reads of a bound block. */
  const read = ({ buffer, offset = 0, size = buffer.size }: Resource): number[] => [...new Float32Array(buffer.bytes.slice(offset, offset + size).buffer)];
  return { backend, queue, made, log, bind, read };
}

const block = (floats: number, value = 0): Block => ({ byteLength: floats * 4, buffer: new Float32Array(floats).fill(value) });

describe('the uniforms of all draws in pages', () => {
  it('are bound each at its own place of one buffer, and read there what they were given before the work that follows', () => {
    const c = card();
    installUniformPages(c);
    const blocks = [block(4, 1), block(88, 2), block(64, 3)];
    for (const b of blocks) c.backend.createUniformBuffer(b);
    const bound = c.bind(...blocks);
    expect(new Set(bound.map((r) => r.buffer)).size).toBe(1);
    for (const r of bound) expect(r.offset! % UNIT).toBe(0);
    expect(bound.map((r) => r.size)).toEqual([16, 352, 256]);
    for (const b of blocks) c.backend.updateBinding(b);
    expect(c.log).toEqual([]);
    c.queue.submit([]);
    // One call for the three, before the work.
    expect(c.log).toEqual(['write', 'submit']);
    expect(bound.map(c.read)).toEqual(blocks.map((b) => [...b.buffer]));
    expect(uniformPageCounts(c)).toEqual({ pages: 1, blocks: 3, written: 3, sent: 1, groups: null });
    // Nothing changed: nothing is sent. A block of whole numbers is written as it is.
    c.queue.submit([]);
    blocks[1]!.buffer = new Uint32Array(88).fill(7);
    c.backend.updateBinding(blocks[1]!);
    c.queue.submit([]);
    expect(c.log.slice(2)).toEqual(['submit', 'write', 'submit']);
    expect([...new Uint32Array(new Float32Array(c.read(bound[1]!)).buffer)]).toEqual([...blocks[1]!.buffer]);
    expect(c.read(bound[0]!)).toEqual([1, 1, 1, 1]);
  });

  it('go up in pieces where what changed lies far apart, and leave alone what lies between', () => {
    const c = card();
    installUniformPages(c);
    const blocks = Array.from({ length: 200 }, (_, i) => block(16, i));
    for (const b of blocks) {
      c.backend.createUniformBuffer(b);
      c.backend.updateBinding(b);
    }
    const bound = c.bind(...blocks);
    c.queue.submit([]);
    c.log.length = 0;
    for (const i of [0, 3, 199]) {
      blocks[i]!.buffer.fill(1000 + i);
      c.backend.updateBinding(blocks[i]!);
    }
    c.queue.submit([]);
    expect(c.log).toEqual(['write', 'write', 'submit']);
    expect(bound.map(c.read)).toEqual(blocks.map((b) => [...b.buffer]));
  });

  it('give a place that was let go to another only after the work that may still read it, empty as a new buffer is', () => {
    const c = card();
    installUniformPages(c);
    const [old, early, late] = [block(4, 5), block(4), block(4)];
    c.backend.createUniformBuffer(old);
    c.backend.updateBinding(old);
    const [was] = c.bind(old);
    c.backend.destroyUniformBuffer(old);
    c.backend.createUniformBuffer(early);
    expect(c.bind(early)[0]!.offset).not.toBe(was!.offset);
    c.queue.submit([]);
    expect(c.read(was!)).toEqual([5, 5, 5, 5]);
    c.backend.createUniformBuffer(late);
    const [now] = c.bind(late);
    expect(now!.offset).toBe(was!.offset);
    c.queue.submit([]);
    expect(c.read(now!)).toEqual([0, 0, 0, 0]);
    expect(c.made.some((b) => b.destroyed)).toBe(false);
  });

  it('take another page when one is full, and let it go once nothing is in it', () => {
    const c = card();
    installUniformPages(c);
    const blocks = Array.from({ length: 100 }, () => block(4096, 1));
    for (const b of blocks) c.backend.createUniformBuffer(b);
    expect(uniformPageCounts(c)!.pages).toBe(7);
    for (const b of blocks) c.backend.destroyUniformBuffer(b);
    c.queue.submit([]);
    expect(uniformPageCounts(c)).toMatchObject({ pages: 1, blocks: 0 });
    expect(c.made.filter((b) => !b.destroyed)).toHaveLength(1);
  });

  it('are not noted one by one where they are written whole, and are where a block has a buffer of its own', () => {
    const c = card();
    const own = new Group('own');
    const paged = new Group('paged');
    const numbers = [own, paged].map((g) => {
      const [, last] = [1, 2].map((value, i) => {
        const n = Object.assign(new NumberUniform(`n${i}`, value), { offset: i, index: i, getType: () => 'float' });
        g.addUniform(n);
        return n;
      });
      return last!;
    });
    c.backend.createUniformBuffer(own);
    installUniformPages(c);
    c.backend.createUniformBuffer(paged);
    for (const m of numbers) m.value = 5;
    expect([own.update(), paged.update()]).toEqual([true, true]);
    expect([own.updateRanges.length > 0, paged.updateRanges.length]).toEqual([true, 0]);
    c.backend.updateBinding(paged);
    c.queue.submit([]);
    const [r] = c.bind(paged);
    expect(c.read(r!).slice(0, 2)).toEqual([1, 5]);
  });

  it('leave a large block its own buffer', () => {
    const c = card();
    installUniformPages(c);
    const large = block(16384, 2);
    c.backend.createUniformBuffer(large);
    c.backend.updateBinding(large);
    expect(c.log).toEqual(['write']);
    const [r] = c.bind(large);
    expect(r).toEqual({ buffer: c.made[0] });
    expect(c.read(r!)[16383]).toBe(2);
  });
});
