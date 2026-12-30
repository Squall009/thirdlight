/**
 * What the graphics card wrote into several small buffers, read back in one go.
 *
 * three reads one buffer at a time: a buffer of its own to read from, a list of commands with one copy in it, and a
 * wait. Sixty effects that count their particles were sixty of those in one frame, each handed over by itself.
 * Those asked for within one task go together here: one buffer, one list.
 */
import type * as THREE from 'three/webgpu';

/** WebGPU's `GPUBufferUsage` and `GPUMapMode`. */
const [MAP_READ, COPY_DST, READ] = [1, 8, 1];

interface Buffer {
  readonly size: number;
  mapAsync(mode: number): Promise<unknown>;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}
interface Parts {
  getArrayBufferAsync(attribute: THREE.BufferAttribute): Promise<ArrayBuffer>;
  readonly backend?: {
    readonly isWebGPUBackend?: boolean;
    readonly device?: {
      createBuffer(d: { label: string; size: number; usage: number }): Buffer;
      createCommandEncoder(): { copyBufferToBuffer(from: Buffer, fromAt: number, to: Buffer, toAt: number, bytes: number): void; finish(): unknown };
      readonly queue: { submit(work: unknown[]): void };
    };
    get(attribute: object): { readonly buffer?: Buffer };
  };
}

interface Asked {
  readonly from: Buffer;
  give(bytes: ArrayBuffer): void;
  fail(why: unknown): void;
}

const waiting = new WeakMap<object, Asked[]>();

/** What `attribute` holds on the graphics card once this task is over. */
export function readTogether(renderer: object, attribute: THREE.BufferAttribute): Promise<ArrayBuffer> {
  const r = renderer as Parts;
  const { backend } = r;
  const from = backend?.isWebGPUBackend === true && backend.device !== undefined ? backend.get(attribute).buffer : undefined;
  // (Not made yet, or no such device: three's own way.)
  if (from === undefined) return r.getArrayBufferAsync(attribute);
  let asked = waiting.get(renderer);
  if (asked === undefined) {
    waiting.set(renderer, (asked = []));
    queueMicrotask(() => {
      const all = waiting.get(renderer)!;
      waiting.delete(renderer);
      read(backend!.device!, all).catch((why: unknown) => all.forEach((a) => a.fail(why)));
    });
  }
  const list = asked;
  return new Promise((give, fail) => void list.push({ from, give, fail }));
}

async function read(device: NonNullable<NonNullable<Parts['backend']>['device']>, asked: readonly Asked[]): Promise<void> {
  const size = asked.reduce((n, a) => n + a.from.size, 0);
  const to = device.createBuffer({ label: 'tl-read-together', size, usage: COPY_DST | MAP_READ });
  try {
    const encoder = device.createCommandEncoder();
    let at = 0;
    for (const { from } of asked) {
      encoder.copyBufferToBuffer(from, 0, to, at, from.size);
      at += from.size;
    }
    device.queue.submit([encoder.finish()]);
    await to.mapAsync(READ);
    const bytes = to.getMappedRange();
    at = 0;
    for (const { from, give } of asked) {
      give(bytes.slice(at, at + from.size));
      at += from.size;
    }
    to.unmap();
  } finally {
    to.destroy();
  }
}
