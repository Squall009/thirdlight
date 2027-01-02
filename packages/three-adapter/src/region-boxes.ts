/**
 * Regions written together: a store's regions (cubes of texels in one texture) that lie side by side are sent as one
 * box. A write costs the page a few microseconds and the browser's graphics process more, however few bytes it holds,
 * and a far node alone is dozens of bricks in three stores.
 */
import type * as THREE from 'three';

/** A box of regions: its lowest one's origin (texels), how many it holds along each axis, and which they are (x fastest, then y, then z). */
export interface RegionBox {
  readonly at: THREE.Vector3;
  readonly across: number;
  readonly down: number;
  readonly deep: number;
  readonly from: number;
}

/**
 * `origins` of regions of `side` texels, in the order they were handed out, as boxes: each holds those from `from` on
 * in their order. Only what follows one another there is joined (a store hands its regions out along x, then y, then z).
 */
export function regionBoxes(origins: readonly THREE.Vector3[], side: number): RegionBox[] {
  const out: RegionBox[] = [];
  const isAt = (i: number, at: THREE.Vector3, x: number, y: number, z: number): boolean => {
    const o = origins[i];
    return o !== undefined && o.x === at.x + x * side && o.y === at.y + y * side && o.z === at.z + z * side;
  };
  for (let from = 0; from < origins.length; ) {
    const at = origins[from]!;
    let across = 1;
    while (isAt(from + across, at, across, 0, 0)) across++;
    const row = (y: number, z: number, first: number): boolean => {
      for (let x = 0; x < across; x++) if (!isAt(first + x, at, x, y, z)) return false;
      return true;
    };
    let down = 1;
    while (row(down, 0, from + down * across)) down++;
    const layer = (z: number): boolean => {
      for (let y = 0; y < down; y++) if (!row(y, z, from + (z * down + y) * across)) return false;
      return true;
    };
    let deep = 1;
    while (layer(deep)) deep++;
    out.push({ at, across, down, deep, from });
    from += across * down * deep;
  }
  return out;
}

/** Bytes kept for the next boxes; a longer one has an array of its own. */
const KEPT_BYTES = 1024 * 1024;
let kept = new ArrayBuffer(0);

function room(bytes: number): Uint8Array {
  if (bytes > KEPT_BYTES) return new Uint8Array(bytes);
  if (kept.byteLength < bytes) kept = new ArrayBuffer(Math.max(bytes, Math.min(KEPT_BYTES, kept.byteLength * 2)));
  return new Uint8Array(kept, 0, bytes);
}

function copyBoxU32(src: Uint32Array, dst: Uint32Array, side: number, row: number, across: number, down: number, deep: number, from: number): void {
  const line = row * across;
  const plane = line * side * down;
  const slice = side * row;
  let s = from * side * slice;
  if (across === 1) {
    for (let rz = 0; rz < deep; rz++) {
      const rzBase = rz * side * plane;
      for (let ry = 0; ry < down; ry++) {
        const ryBase = rzBase + ry * side * line;
        for (let z = 0; z < side; z++) {
          dst.set(src.subarray(s, s + slice), ryBase + z * plane);
          s += slice;
        }
      }
    }
    return;
  }
  for (let rz = 0; rz < deep; rz++) {
    const rzBase = rz * side * plane;
    for (let ry = 0; ry < down; ry++) {
      const ryBase = rzBase + ry * side * line;
      for (let rx = 0; rx < across; rx++) {
        const rxBase = ryBase + rx * row;
        for (let z = 0; z < side; z++) {
          let d = rxBase + z * plane;
          for (let y = 0; y < side; y++, d += line) {
            for (let i = 0; i < row; i++) dst[d + i] = src[s++]!;
          }
        }
      }
    }
  }
}

function copyBoxU16(src: Uint16Array, dst: Uint16Array, side: number, row: number, across: number, down: number, deep: number, from: number): void {
  const line = row * across;
  const plane = line * side * down;
  const slice = side * row;
  let s = from * side * slice;
  if (across === 1) {
    for (let rz = 0; rz < deep; rz++) {
      const rzBase = rz * side * plane;
      for (let ry = 0; ry < down; ry++) {
        const ryBase = rzBase + ry * side * line;
        for (let z = 0; z < side; z++) {
          dst.set(src.subarray(s, s + slice), ryBase + z * plane);
          s += slice;
        }
      }
    }
    return;
  }
  for (let rz = 0; rz < deep; rz++) {
    const rzBase = rz * side * plane;
    for (let ry = 0; ry < down; ry++) {
      const ryBase = rzBase + ry * side * line;
      for (let rx = 0; rx < across; rx++) {
        const rxBase = ryBase + rx * row;
        for (let z = 0; z < side; z++) {
          let d = rxBase + z * plane;
          for (let y = 0; y < side; y++, d += line) {
            for (let i = 0; i < row; i++) dst[d + i] = src[s++]!;
          }
        }
      }
    }
  }
}

function copyBoxU8(src: Uint8Array, dst: Uint8Array, side: number, row: number, across: number, down: number, deep: number, from: number): void {
  const line = row * across;
  const plane = line * side * down;
  const slice = side * row;
  let s = from * side * slice;
  if (across === 1) {
    for (let rz = 0; rz < deep; rz++) {
      const rzBase = rz * side * plane;
      for (let ry = 0; ry < down; ry++) {
        const ryBase = rzBase + ry * side * line;
        for (let z = 0; z < side; z++) {
          dst.set(src.subarray(s, s + slice), ryBase + z * plane);
          s += slice;
        }
      }
    }
    return;
  }
  for (let rz = 0; rz < deep; rz++) {
    const rzBase = rz * side * plane;
    for (let ry = 0; ry < down; ry++) {
      const ryBase = rzBase + ry * side * line;
      for (let rx = 0; rx < across; rx++) {
        const rxBase = ryBase + rx * row;
        for (let z = 0; z < side; z++) {
          let d = rxBase + z * plane;
          for (let y = 0; y < side; y++, d += line) {
            for (let i = 0; i < row; i++) dst[d + i] = src[s++]!;
          }
        }
      }
    }
  }
}

/**
 * The box's texels in its rows' order, from `data` (the regions one after the other, `side`³ texels of `bytes` each):
 * good until the next call.
 */
export function boxTexels(box: RegionBox, data: Uint8Array, side: number, bytes: number): Uint8Array {
  const { across, down, deep, from } = box;
  const region = side ** 3 * bytes;
  const n = across * down * deep;
  // Regions one on the other lie as they are.
  if (across === 1 && down === 1) return data.subarray(from * region, (from + n) * region);
  const out = room(n * region);
  if (bytes === 4 && data.byteOffset % 4 === 0) {
    copyBoxU32(new Uint32Array(data.buffer, data.byteOffset, data.byteLength >> 2), new Uint32Array(out.buffer, 0, out.byteLength >> 2), side, side, across, down, deep, from);
  } else if (bytes === 2 && data.byteOffset % 2 === 0) {
    copyBoxU16(new Uint16Array(data.buffer, data.byteOffset, data.byteLength >> 1), new Uint16Array(out.buffer, 0, out.byteLength >> 1), side, side, across, down, deep, from);
  } else {
    copyBoxU8(data, out, side, side * bytes, across, down, deep, from);
  }
  return out;
}
