/**
 * Growing a storage buffer the renderer owns without sending it again, and sending what was written to one in the
 * frame it was written in.
 *
 * three makes the GPU buffer of a new attribute by copying the attribute's whole array into it, so a pool that grows
 * by a larger attribute uploads everything it held: tens of megabytes in the frame a world's copies outgrow it. Here
 * the larger buffer is made empty and the GPU copies the old one's contents into it; what only the GPU wrote is kept
 * too. Nothing is read from the new array: the caller keeps it equal to what the old one held (zeros past it).
 *
 * The same for a shared vertex or index buffer that begins with one mesh in it and room for hundreds
 * ({@link makeRoomEmpty}): only that mesh is sent.
 */
import type * as THREE from 'three';

import { GPU_BUFFER_USAGE } from './tracer-gpu';

/** three's `AttributeType`s. */
const VERTEX = 1;
const INDEX = 2;
const STORAGE = 3;
/** What three makes a geometry's own buffers for. */
const VERTEX_USAGE = GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_SRC | GPU_BUFFER_USAGE.COPY_DST;
const INDEX_USAGE = GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_SRC | GPU_BUFFER_USAGE.COPY_DST;

interface GpuBufferLike {
  readonly size: number;
  readonly usage: number;
}

interface GrowingRenderer {
  readonly _attributes?: { has(a: object): boolean; get(a: object): { version?: number }; update(a: object, type: number): void } | null;
  readonly backend?: {
    readonly isWebGPUBackend?: boolean;
    readonly device?: {
      createBuffer(d: { label?: string; size: number; usage: number }): GpuBufferLike;
      createCommandEncoder(): { copyBufferToBuffer(from: unknown, fromAt: number, to: unknown, toAt: number, bytes: number): void; finish(): unknown };
      readonly queue: { submit(work: unknown[]): void };
    } | null;
    has(a: object): boolean;
    get(a: object): { buffer?: GpuBufferLike };
  } | null;
}

/**
 * Send what was written into a storage buffer now (its ranges, or whole). three sends it only while it refreshes some
 * draw that reads it, and a view of plain, still objects refreshes none: a buffer written every frame would keep its
 * first contents there. One the renderer has not made yet is left to its first draw, which sends all of it: the ranges
 * written before that are let go, or they would pile up where that draw never comes.
 */
export function sendStorage(renderer: unknown, attribute: THREE.BufferAttribute): void {
  const attributes = (renderer as GrowingRenderer | null | undefined)?._attributes;
  if (attributes == null || typeof attributes.update !== 'function') return;
  if (attributes.has(attribute)) attributes.update(attribute, STORAGE);
  else attribute.clearUpdateRanges();
}

/**
 * Make the GPU buffers of each pair's larger attribute (`[old, larger]`) from the old one's, copied on the GPU; writes
 * of the old one still to be sent are left for the larger one to send. The old ones are not freed. False: nothing was
 * done (no WebGPU device, a buffer never made yet, or one waiting to be sent whole): three makes and fills them.
 */
export function growStorageByCopy(renderer: unknown, pairs: readonly (readonly [THREE.BufferAttribute, THREE.BufferAttribute])[]): boolean {
  const r = renderer as GrowingRenderer | null | undefined;
  const { _attributes: attributes, backend } = r ?? {};
  const device = backend?.device;
  if (attributes == null || typeof attributes.update !== 'function' || backend?.isWebGPUBackend !== true || device == null) return false;
  for (const [old] of pairs) {
    if (!attributes.has(old) || !backend.has(old) || backend.get(old).buffer === undefined) return false;
    if (attributes.get(old).version !== old.version && old.updateRanges.length === 0) return false;
  }
  const encoder = device.createCommandEncoder();
  for (const [old, larger] of pairs) {
    const from = backend.get(old).buffer!;
    const to = device.createBuffer({ label: larger.name, size: larger.array.byteLength, usage: from.usage });
    encoder.copyBufferToBuffer(from, 0, to, 0, Math.min(from.size, larger.array.byteLength));
    // Found there, three takes it as the attribute's and fills nothing.
    backend.get(larger).buffer = to;
    attributes.update(larger, STORAGE);
    if (old.updateRanges.length === 0) continue;
    for (const u of old.updateRanges) larger.addUpdateRange(u.start, u.count);
    larger.needsUpdate = true;
  }
  device.queue.submit([encoder.finish()]);
  return true;
}

/** Whether three sends `a`'s array as it is: small integers it widens, and vertices that fill no whole words it pads. */
function sentAsItIs(a: THREE.BufferAttribute, index: boolean): boolean {
  const { array, itemSize, normalized } = a;
  if (array.BYTES_PER_ELEMENT >= 4) return true;
  if (index) return array instanceof Uint16Array;
  return normalized && (itemSize * array.BYTES_PER_ELEMENT) % 4 === 0;
}

/**
 * Make the buffers of a geometry nothing drew yet, whose arrays are zeros but for what their update ranges name: the GPU
 * clears them, and the geometry's next draw sends those ranges alone. three would send each array whole, tens of
 * megabytes in one frame where the arrays are the room of a large pool. What is left (no WebGPU device, a buffer made
 * already, an array three sends otherwise than it is) three makes and fills as ever.
 */
export function makeRoomEmpty(renderer: unknown, geometry: THREE.BufferGeometry): void {
  const r = renderer as GrowingRenderer | null | undefined;
  const { _attributes: attributes, backend } = r ?? {};
  const device = backend?.device;
  if (attributes == null || typeof attributes.update !== 'function' || backend?.isWebGPUBackend !== true || device == null) return;
  const make = (a: THREE.BufferAttribute, index: boolean): void => {
    if (attributes.has(a) || backend.get(a).buffer !== undefined || a.updateRanges.length === 0 || !sentAsItIs(a, index)) return;
    const size = Math.ceil(a.array.byteLength / 4) * 4;
    // Found there, three takes it as the attribute's and fills nothing.
    backend.get(a).buffer = device.createBuffer({ label: a.name, size, usage: index ? INDEX_USAGE : VERTEX_USAGE });
    attributes.update(a, index ? INDEX : VERTEX);
    a.needsUpdate = true;
  };
  for (const a of new Set(Object.values(geometry.attributes))) if ((a as THREE.BufferAttribute).isBufferAttribute === true) make(a as THREE.BufferAttribute, false);
  if (geometry.index !== null) make(geometry.index, true);
}
