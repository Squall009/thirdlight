/**
 * A chunk's surface of which one section's part is put anew: it draws what a geometry made of the same surfaces at once
 * would, whether the new part fits its place or not, and says which of its numbers were written.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { joinSurfaces, SECTION_COUNTS, SURFACE_VERTEX_BYTES, VOXEL_SIZE_M, writeSurfaceExtras, type SectionSurface, type SurfaceBuffer } from '@thirdlight/voxel';

import { CopyGeometryPools } from './copy-geometry-pool';
import { SectionedSurface, voxelSurfaceGeometry } from './voxel-surface-geometry';

const EDGE = 32;
const SECTION = 16;
const SECTIONS = 8;
/** Position steps a cell. */
const STEPS = 1024;

/** `n` triangles of a surface with a vertex each of its own, the k-th in cell row `at` + k; every other vertex names an owner. */
function strip(n: number, at: number, crack = 0): SurfaceBuffer {
  const vertices = new Uint8Array(n * 3 * SURFACE_VERTEX_BYTES);
  const view = new DataView(vertices.buffer);
  for (let v = 0; v < n * 3; v++) {
    const o = v * SURFACE_VERTEX_BYTES;
    const cell = 1 + ((at + Math.floor(v / 3)) % SECTION);
    [cell, 2 + (v % 3), cell + (v % 2)].forEach((c, a) => view.setUint16(o + a * 2, c * STEPS, true));
    view.setInt8(o + 9, 127);
    writeSurfaceExtras(view, v, crack, v % 2 === 0 ? [1, 0, -1] : null);
  }
  return { vertexCount: n * 3, vertices, indices: Uint16Array.from({ length: n * 3 }, (_, i) => i) };
}

type Sections = Array<{ ground: SurfaceBuffer; base: SurfaceBuffer }>;
const EMPTY: SurfaceBuffer = { vertexCount: 0, vertices: new Uint8Array(0), indices: new Uint16Array(0) };

const joined = (s: Sections, kind: 'ground' | 'base'): SurfaceBuffer => joinSurfaces(EDGE, SECTION, s.map((x) => x[kind]));
const whole = (s: Sections): THREE.BufferGeometry => voxelSurfaceGeometry([joined(s, 'ground'), joined(s, 'base')])!;
const counts = (s: Sections): Uint32Array => Uint32Array.from(s.flatMap((x) => [x.ground.vertexCount, x.ground.indices.length, x.base.vertexCount, x.base.indices.length]));
/** What a section's surfaces are in their chunk: positions from its corner. */
const inChunk = (id: number, kind: 'ground' | 'base', b: SurfaceBuffer): SectionSurface => ({ id, [kind]: joinSurfaces(EDGE, SECTION, Array.from({ length: SECTIONS }, (_, k) => (k === id ? b : null))) });

/** What a geometry draws: each triangle with an area as its corners' numbers, sorted. */
function drawn(g: THREE.BufferGeometry, from = 0, count = g.index!.count, base = 0): string[] {
  const names = Object.keys(g.attributes).sort();
  const corner = (i: number): string => names.map((n) => { const a = g.attributes[n] as THREE.BufferAttribute; return Array.from(a.array.slice(i * a.itemSize, (i + 1) * a.itemSize)).join(); }).join(' ');
  const out: string[] = [];
  for (let t = from; t < from + count; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => g.index!.getX(t + k) + base) as [number, number, number];
    if (a !== b || b !== c) out.push([a, b, c].map(corner).join('|'));
  }
  return out.sort();
}

function chunk(): Sections {
  return Array.from({ length: SECTIONS }, (_, id) => ({ ground: id % 2 === 0 ? strip(10 + id, id) : EMPTY, base: id === 3 ? strip(40, 2, 9) : EMPTY }));
}

describe('a chunk’s surface by its sections', () => {
  it('draws one section’s new surface with the others’ as they are, in place while it fits', () => {
    const s = chunk();
    const geometry = whole(s);
    const at = new SectionedSurface(geometry, counts(s));
    const [box, sphere] = [geometry.boundingBox, geometry.boundingSphere];
    // Fewer triangles than before, one fewer, as many; the ground, then the base, then both of two sections at once.
    for (const [id, kind, b] of [[2, 'ground', strip(4, 9)], [2, 'ground', strip(11, 5, 3)], [2, 'ground', strip(12, 1)], [3, 'base', strip(1, 7)], [3, 'base', EMPTY], [3, 'base', strip(39, 3)]] as const) {
      s[id]![kind] = b;
      const parts = at.put([inChunk(id, kind, b)]);
      expect(parts).toHaveLength(1);
      expect(at.geometry).toBe(geometry);
      expect(drawn(geometry), `${kind} ${b.indices.length / 3}`).toEqual(drawn(whole(s)));
    }
    s[0]!.ground = strip(3, 3);
    s[4]!.ground = strip(5, 4);
    expect(at.put([inChunk(0, 'ground', s[0]!.ground), inChunk(4, 'ground', s[4]!.ground)])).toHaveLength(2);
    expect(drawn(geometry)).toEqual(drawn(whole(s)));
    // It stayed within what it was: whoever kept what it made of its bounds may keep that.
    expect([geometry.boundingBox, geometry.boundingSphere]).toEqual([box, sphere]);
    expect(geometry.boundingBox).toBe(box);
  });

  it('takes a surface that outgrew its place to a geometry with room for the next ones', () => {
    const s = chunk();
    const first = whole(s);
    const at = new SectionedSurface(first, counts(s));
    const put = (id: number, kind: 'ground' | 'base', b: SurfaceBuffer): unknown => {
      s[id]![kind] = b;
      return at.put([inChunk(id, kind, b)]);
    };
    // A section that had none.
    expect(put(5, 'base', strip(30, 4))).toBeNull();
    const grown = at.geometry;
    expect(grown).not.toBe(first);
    expect(drawn(grown)).toEqual(drawn(whole(s)));
    // What comes there next fits, and so do the others' in the places they had.
    expect(put(5, 'base', strip(60, 4))).toHaveLength(1);
    expect(put(6, 'ground', strip(2, 4))).toHaveLength(1);
    expect(put(5, 'base', EMPTY)).toHaveLength(1);
    expect(at.geometry).toBe(grown);
    expect(drawn(grown)).toEqual(drawn(whole(s)));
    // Past what a short index reaches, and back to few: the indices are wider from then on.
    expect(put(1, 'ground', strip(22000, 0))).toBeNull();
    expect(at.geometry.index!.array).toBeInstanceOf(Uint32Array);
    expect(at.geometry.index!.count % 3).toBe(0);
    expect(put(1, 'ground', strip(2, 0))).toHaveLength(1);
    expect(drawn(at.geometry)).toEqual(drawn(whole(s)));
  });

  it('holds what reaches past its bounds, by a box and a sphere of its own', () => {
    const s = chunk();
    s[3]!.base = EMPTY;
    const geometry = whole(s);
    const at = new SectionedSurface(geometry, counts(s));
    const { boundingBox: box, boundingSphere: sphere } = geometry;
    const was = [box!.clone(), sphere!.clone()];
    // A section in the chunk's far upper corner; all others keep to its lower part.
    const high = { ...strip(4, 12) };
    s[7]!.base = high;
    at.put([inChunk(7, 'base', high)]);
    const now = at.geometry;
    expect([box, sphere]).toEqual(was);
    expect(now.boundingBox).not.toBe(box);
    const exact = whole(s).boundingBox!;
    expect(now.boundingBox).toEqual(exact);
    const positions = now.getAttribute('position');
    const p = new THREE.Vector3();
    for (let i = 0; i < now.index!.count; i++) expect(now.boundingSphere!.distanceToPoint(p.fromBufferAttribute(positions, now.index!.getX(i)))).toBeLessThan(1e-5);
    expect(now.boundingSphere!.radius).toBeLessThan(EDGE * VOXEL_SIZE_M);
  });

  it('says what was written: the buffers it is drawn from and those it was copied to have it, and nothing else is sent', () => {
    const s = chunk();
    const geometry = whole(s);
    const pools = new CopyGeometryPools({ chunkVertices: 1024, chunkIndices: 4096 });
    pools.acquire(whole(chunk()));
    const lease = pools.acquire(geometry);
    const shared = lease.chunk.geometry;
    const buffers = (g: THREE.BufferGeometry): THREE.BufferAttribute[] => [...Object.values(g.attributes), g.index!] as THREE.BufferAttribute[];
    for (const a of buffers(shared)) a.clearUpdateRanges();
    const at = new SectionedSurface(geometry, counts(s));
    s[4]!.ground = strip(6, 8, 2);
    const parts = at.put([inChunk(4, 'ground', s[4]!.ground)])!;
    pools.rewrite(lease, parts);
    expect(drawn(shared, lease.firstIndex, lease.indexCount, lease.baseVertex)).toEqual(drawn(whole(s)));
    // (Fourteen triangles were there.)
    expect(parts).toEqual([{ vertex: (10 + 12) * 3, vertices: 18, index: (10 + 12) * 3, indices: 14 * 3 }]);
    for (const [g, vertex, index] of [[geometry, 0, 0], [shared, lease.vertexOffset, lease.indexOffset]] as const)
      for (const a of buffers(g)) {
        const [from, n] = a === g.index ? [index + parts[0]!.index, parts[0]!.indices] : [(vertex + parts[0]!.vertex) * a.itemSize, parts[0]!.vertices * a.itemSize];
        expect(a.updateRanges).toEqual([{ start: from, count: n }]);
      }
    // What is never drawn from its own buffers keeps no list of all that was written there: all of it is to be sent then.
    for (let k = 0; k < 100; k++) at.put([inChunk(4, 'ground', strip(1 + (k % 14), k))]);
    for (const a of buffers(geometry)) {
      expect(a.updateRanges.length).toBeLessThan(40);
      expect(a.updateRanges[0]).toEqual({ start: 0, count: a.array.length });
    }
    pools.dispose();
  });

  it('knows a buffer without a triangle brought nothing', () => {
    const s = chunk();
    const idle = { ...strip(3, 1), indices: new Uint16Array(0) };
    for (const x of s) x.base = idle;
    const at = new SectionedSurface(whole(s), counts(s));
    s[1]!.ground = strip(2, 6);
    at.put([inChunk(1, 'ground', s[1]!.ground)]);
    s[2]!.ground = strip(3, 6);
    at.put([inChunk(2, 'ground', s[2]!.ground)]);
    expect(drawn(at.geometry)).toEqual(drawn(whole(s)));
    expect(counts(s)).toHaveLength(SECTIONS * SECTION_COUNTS);
  });
});
