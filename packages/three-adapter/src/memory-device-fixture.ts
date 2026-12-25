/**
 * Test-only: a GPU device whose buffers are byte arrays, written and copied as the queue is told to, in order.
 * NOT part of the public surface — imported only by .test.ts files.
 */
import type { GrowingBufferDevice } from './growing-gpu-buffer';
import type { GpuBuffer, GpuEncoder } from './tracer-gpu';

export interface MemoryDevice {
  readonly device: GrowingBufferDevice;
  /** Buffers made and destroyed, in order. */
  readonly made: GpuBuffer[];
  readonly destroyed: GpuBuffer[];
  /** `writeBuffer` calls, and the bytes they sent. */
  writes: number;
  sentBytes: number;
  /** A buffer's words as they stand. */
  words(b: GpuBuffer): Uint32Array;
}

export function memoryDevice(limits?: GrowingBufferDevice['limits']): MemoryDevice {
  const memory = new Map<GpuBuffer, Uint8Array>();
  const of = (b: GpuBuffer): Uint8Array => {
    const m = memory.get(b);
    if (m === undefined) throw new Error('a buffer of another device');
    if (d.destroyed.includes(b)) throw new Error('a destroyed buffer');
    return m;
  };
  const d: MemoryDevice = {
    made: [],
    destroyed: [],
    writes: 0,
    sentBytes: 0,
    words: (b) => new Uint32Array(of(b).buffer),
    device: {
      ...(limits !== undefined ? { limits } : {}),
      createBuffer: ({ size }) => {
        if (size > (limits?.maxBufferSize ?? Infinity)) throw new Error(`a buffer of ${size} bytes`);
        const b = { size, destroy: () => void d.destroyed.push(b), unmap: () => undefined, mapAsync: () => Promise.reject(new Error('not mapped here')), getMappedRange: () => new ArrayBuffer(0) } as GpuBuffer;
        memory.set(b, new Uint8Array(size));
        d.made.push(b);
        return b;
      },
      createCommandEncoder: () => {
        const run: (() => void)[] = [];
        return {
          copyBufferToBuffer: (src: GpuBuffer, from: number, dst: GpuBuffer, to: number, size: number) => void run.push(() => of(dst).set(of(src).subarray(from, from + size), to)),
          finish: () => run,
        } as unknown as GpuEncoder;
      },
      queue: {
        writeBuffer: (b, offset, data, from = 0, count) => {
          const src = data as Uint32Array;
          const n = count ?? src.length - from;
          if (offset + n * 4 > b.size) throw new Error('a write past the end of a buffer');
          of(b).set(new Uint8Array(src.buffer, src.byteOffset + from * 4, n * 4), offset);
          d.writes++;
          d.sentBytes += n * 4;
        },
        submit: (list) => {
          for (const run of list as (() => void)[][]) for (const f of run) f();
        },
      },
    },
  };
  return d;
}
