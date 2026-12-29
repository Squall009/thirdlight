import { describe, expect, it } from 'vitest';
import { SURFACE_INSIDE, surfaceCrackOf, surfaceOwnerOf, SURFACE_VERTEX_BYTES, unpackSurface, writeSurfaceExtras, type SurfaceBuffer } from './derived-mesh';

/** Vertices with every kind of position, normal, crack and owner, `skip` bytes into their memory. */
function surface(vertexCount: number, skip: number): SurfaceBuffer {
  const vertices = new Uint8Array(new ArrayBuffer(skip + vertexCount * SURFACE_VERTEX_BYTES + 5), skip, vertexCount * SURFACE_VERTEX_BYTES);
  const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
  let n = 7;
  const next = (below: number): number => (n = (n * 48271) % 0x7fffffff) % below;
  for (let v = 0; v < vertexCount; v++) {
    const o = v * SURFACE_VERTEX_BYTES;
    for (let a = 0; a < 3; a++) {
      view.setUint16(o + a * 2, next(65536), true);
      view.setInt8(o + 8 + a, next(256) - 128);
    }
    writeSurfaceExtras(view, v, v % 5 === 0 ? SURFACE_INSIDE : next(100), v % 3 === 0 ? null : [next(15) - 7, next(127) - 63, next(15) - 7]);
  }
  return { vertexCount, vertices, indices: new Uint16Array(0) };
}

describe('a surface unpacked for a renderer', () => {
  it.each([0, 1, 2])('says of every vertex what its bytes say, %i bytes into their memory', (skip) => {
    const b = surface(200, skip);
    const from = 3;
    const n = b.vertexCount + from;
    const out = { positions: new Float32Array(n * 3), normals: new Float32Array(n * 3), cracks: new Float32Array(n), owners: new Int8Array(n * 4) };
    const bounds = [1000, 1000, 1000, -1000, -1000, -1000];
    unpackSurface(b, 0.25, [10, -20, 30], out, from, bounds);
    const view = new DataView(b.vertices.buffer, b.vertices.byteOffset, b.vertices.byteLength);
    for (let v = 0; v < b.vertexCount; v++) {
      const o = v * SURFACE_VERTEX_BYTES;
      const at = from + v;
      expect([...out.positions.subarray(at * 3, at * 3 + 3)]).toEqual([0, 1, 2].map((a) => view.getUint16(o + a * 2, true) * 0.25 + [10, -20, 30][a]!));
      expect([...out.normals.subarray(at * 3, at * 3 + 3)]).toEqual([8, 9, 10].map((a) => Math.fround(Math.max(-1, view.getInt8(o + a) / 127))));
      expect(out.cracks[at]).toBe(Math.fround(surfaceCrackOf(view, o) / 255));
      const owner = surfaceOwnerOf(view, o);
      expect([...out.owners.subarray(at * 4, at * 4 + 4)]).toEqual(owner === null ? [0, 0, 0, 0] : [...owner, 1]);
    }
    const axis = (a: number): number[] => Array.from({ length: b.vertexCount }, (_, v) => out.positions[(from + v) * 3 + a]!);
    expect(bounds).toEqual([0, 1, 2].map((a) => Math.min(...axis(a))).concat([0, 1, 2].map((a) => Math.max(...axis(a)))));
    // What lies before is left as it was.
    expect([...out.positions.subarray(0, from * 3)].every((v) => v === 0)).toBe(true);
  });
});
