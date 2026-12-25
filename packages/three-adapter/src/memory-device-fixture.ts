/**
 * Test-only: a GPU device whose buffers and one-byte textures are byte arrays, written and copied as the queue is told
 * to, in order. A texture's view is the texture. NOT part of the public surface — imported only by .test.ts files.
 */
import type { GrowingBufferDevice } from './growing-gpu-buffer';
import type { BrickAtlasDevice } from './tracer-brick-atlas';
import type { GpuBuffer, GpuEncoder, GpuTexture } from './tracer-gpu';

/** A texture's bytes, x first, then y, then z. */
export interface MemoryTexels {
  readonly data: Uint8Array;
  readonly size: readonly [number, number, number];
}

export interface MemoryDevice {
  readonly device: GrowingBufferDevice & BrickAtlasDevice;
  /** Buffers made and destroyed, in order. */
  readonly made: GpuBuffer[];
  readonly destroyed: GpuBuffer[];
  /** `writeBuffer` calls, and the bytes they sent. */
  writes: number;
  sentBytes: number;
  /** A buffer's words as they stand. */
  words(b: GpuBuffer): Uint32Array;
  /** Textures made and destroyed, in order, and the texels copied from one to another. */
  readonly textures: GpuTexture[];
  readonly destroyedTextures: GpuTexture[];
  copiedTexels: number;
  /** A texture's texels as they stand. */
  texels(t: unknown): MemoryTexels;
}

export function memoryDevice(limits?: GrowingBufferDevice['limits']): MemoryDevice {
  const memory = new Map<GpuBuffer, Uint8Array>();
  const of = (b: GpuBuffer): Uint8Array => {
    const m = memory.get(b);
    if (m === undefined) throw new Error('a buffer of another device');
    if (d.destroyed.includes(b)) throw new Error('a destroyed buffer');
    return m;
  };
  const texels = new Map<unknown, MemoryTexels>();
  const texelsOf = (t: unknown): MemoryTexels => {
    const m = texels.get(t);
    if (m === undefined) throw new Error('a texture of another device');
    if (d.destroyedTextures.includes(t as GpuTexture)) throw new Error('a destroyed texture');
    return m;
  };
  /** A box of texels, row by row: where each row starts. */
  const rows = (t: MemoryTexels, [x, y, z]: readonly number[], [w, h, l]: readonly number[], row: (at: number, y: number, z: number) => void): void => {
    if ([x! + w!, y! + h!, z! + l!].some((v, k) => v > t.size[k]!)) throw new Error('past the end of a texture');
    for (let k = 0; k < l!; k += 1) for (let j = 0; j < h!; j += 1) row(((z! + k) * t.size[1] + y! + j) * t.size[0] + x!, j, k);
  };
  const d: MemoryDevice = {
    textures: [],
    destroyedTextures: [],
    copiedTexels: 0,
    texels: texelsOf,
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
      createTexture: ({ size }) => {
        const [w, h, l] = size as [number, number, number];
        const t: GpuTexture = { createView: () => t, destroy: () => void d.destroyedTextures.push(t) };
        texels.set(t, { data: new Uint8Array(w * h * l), size: [w, h, l] });
        d.textures.push(t);
        return t;
      },
      createCommandEncoder: () => {
        const run: (() => void)[] = [];
        return {
          copyTextureToTexture: (src: { texture: GpuTexture; origin: readonly number[] }, dst: { texture: GpuTexture; origin: readonly number[] }, size: readonly number[]) =>
            void run.push(() => {
              const [from, to] = [texelsOf(src.texture), texelsOf(dst.texture)];
              const starts: number[] = [];
              rows(from, src.origin, size, (at) => void starts.push(at));
              let i = 0;
              rows(to, dst.origin, size, (at) => to.data.set(from.data.subarray(starts[i]!, starts[i++]! + size[0]!), at));
              d.copiedTexels += size[0]! * size[1]! * size[2]!;
            }),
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
        writeTexture: ({ texture, origin = [0, 0, 0] }, data, { bytesPerRow, rowsPerImage }, size) => {
          const to = texelsOf(texture);
          rows(to, origin, size, (at, y, z) => to.data.set((data as Uint8Array).subarray((z * rowsPerImage + y) * bytesPerRow, (z * rowsPerImage + y) * bytesPerRow + size[0]!), at));
        },
        submit: (list) => {
          for (const run of list as (() => void)[][]) for (const f of run) f();
        },
      },
    },
  };
  return d;
}
