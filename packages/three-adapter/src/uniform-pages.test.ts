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

  it('upload only the dirty 256-byte unit for a multi-unit UniformsGroup when one uniform changes', () => {
    const c = card();
    installUniformPages(c);
    const group = new Group('multi');
    const uniforms: Array<{ value: number; offset: number; index: number; itemSize: number; boundary: number; getType: () => string }> = [];
    for (let i = 0; i < 2048; i += 1) {
      const u = Object.assign(new NumberUniform(`n${i}`, 3), { offset: i, index: i, itemSize: 1, boundary: 4, getType: () => 'float' });
      group.addUniform(u);
      uniforms.push(u);
    }
    const writes: Array<{ at: number; count: number }> = [];
    const origWrite = c.queue.writeBuffer;
    c.queue.writeBuffer = (to, at, data, from = 0, count = data.length - from) => {
      writes.push({ at, count });
      origWrite(to, at, data, from, count);
    };
    c.backend.createUniformBuffer(group);
    expect(group.update()).toBe(true);
    expect(group.updateRanges.length).toBe(0);
    c.backend.updateBinding(group);
    c.queue.submit([]);
    writes.length = 0;

    // Change only the final uniform in unit 31 (offset 2047).
    uniforms[2047]!.value = 99;
    expect(group.update()).toBe(true);
    expect(group.updateRanges.length).toBe(0);
    c.backend.updateBinding(group);
    c.queue.submit([]);
    expect(writes).toEqual([{ at: 31 * UNIT, count: UNIT / 4 }]);
    const [r] = c.bind(group);
    const vals = c.read(r!);
    expect(vals[0]).toBe(3);
    expect(vals[2046]).toBe(3);
    expect(vals[2047]).toBe(99);
  });

  it('upload both units when a dirty uniform spans a 256-byte boundary, and fall back to whole upload without ranges', () => {
    const c = card();
    installUniformPages(c);
    const group = new Group('spanning');
    for (let i = 0; i < 128; i += 1) {
      group.addUniform(Object.assign(new NumberUniform(`s${i}`, 5), { offset: i, index: i, itemSize: 1, boundary: 4, getType: () => 'float' }));
    }
    const writes: Array<{ at: number; count: number }> = [];
    const origWrite = c.queue.writeBuffer;
    c.queue.writeBuffer = (to, at, data, from = 0, count = data.length - from) => {
      writes.push({ at, count });
      origWrite(to, at, data, from, count);
    };
    c.backend.createUniformBuffer(group);
    // Initial write seeds the whole 2-unit block (512 bytes).
    group.buffer.fill(5);
    c.backend.updateBinding(group);
    c.queue.submit([]);
    writes.length = 0;

    // Mutate across the unit 0 / unit 1 boundary (offset 62, itemSize 4 -> units 0 and 1).
    const span = { offset: 62, itemSize: 4 };
    group.buffer[62] = 11;
    group.buffer[65] = 22;
    (group as unknown as { addUniformUpdateRange(u: { offset: number; itemSize: number }): void }).addUniformUpdateRange(span);
    c.backend.updateBinding(group);
    c.queue.submit([]);
    expect(writes).toEqual([{ at: 0, count: (2 * UNIT) / 4 }]);
    const [r] = c.bind(group);
    const vals = c.read(r!);
    expect([vals[62], vals[65]]).toEqual([11, 22]);

    // Mutate buffer directly without reporting ranges -> falls back to whole upload.
    writes.length = 0;
    group.buffer[127] = 77;
    c.backend.updateBinding(group);
    c.queue.submit([]);
    expect(writes).toEqual([{ at: 0, count: (2 * UNIT) / 4 }]);
    expect(c.read(r!)[127]).toBe(77);
  });

  it('skip unchanged re-writes and upload only the dirty 256-byte unit for a multi-unit non-UniformsGroup block', () => {
    const c = card();
    installUniformPages(c);
    const b = block(2048, 3);
    const writes: Array<{ at: number; count: number }> = [];
    const origWrite = c.queue.writeBuffer;
    c.queue.writeBuffer = (to, at, data, from = 0, count = data.length - from) => {
      writes.push({ at, count });
      origWrite(to, at, data, from, count);
    };
    c.backend.createUniformBuffer(b);
    c.backend.updateBinding(b);
    c.queue.submit([]);
    expect(uniformPageCounts(c)).toMatchObject({ written: 1, sent: 1 });
    c.log.length = 0;
    writes.length = 0;

    // Identical re-write on a non-UniformsGroup multi-unit block sends nothing.
    c.backend.updateBinding(b);
    c.queue.submit([]);
    expect(c.log).toEqual(['submit']);
    expect(writes).toEqual([]);
    expect(uniformPageCounts(c)).toMatchObject({ written: 1, sent: 1 });

    // Changing one float in the 32nd (last) unit uploads only unit 31.
    (b.buffer as Float32Array)[2047] = 99;
    c.backend.updateBinding(b);
    c.queue.submit([]);
    expect(writes).toEqual([{ at: 31 * UNIT, count: UNIT / 4 }]);
    const [r] = c.bind(b);
    const vals = c.read(r!);
    expect(vals[0]).toBe(3);
    expect(vals[2046]).toBe(3);
    expect(vals[2047]).toBe(99);
  });
});
