import { describe, expect, it } from 'vitest';
import { createNeighbourhood } from './assembly';
import { POSITION_STEPS_PER_CELL, SURFACE_VERTEX_BYTES, type SurfaceBuffer } from './derived-mesh';
import { DENSITY_FULL, recordValue, SHAPE_FULL, valueDensity, VOXEL_ROLE } from './record';
import { terrainSurface } from './terrain-mesher';
import { SOFT_REACH } from './terrain-soft';
import { TERRAIN_MESHER_REACH } from './terrain-mesher';

const EDGE = 16;
const PAD = Math.max(TERRAIN_MESHER_REACH, SOFT_REACH + 1);
const STEPS = POSITION_STEPS_PER_CELL;

const TERRAIN = (shape = SHAPE_FULL): number => recordValue(1, VOXEL_ROLE.terrain, shape, 0);
const FOUNDATION = recordValue(2, VOXEL_ROLE.foundation, SHAPE_FULL, 0);
const WALL = recordValue(3, VOXEL_ROLE.wall, SHAPE_FULL, 0);
const OPENING = recordValue(4, VOXEL_ROLE.opening, 0, 0);

interface Vtx {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  qx: number;
  qy: number;
  qz: number;
  snx: number;
  sny: number;
  snz: number;
}

interface Tri {
  a: Vtx;
  b: Vtx;
  c: Vtx;
}

function buildNeighbourhood(
  fn: (wx: number, wy: number, wz: number) => number,
  origin: readonly [number, number, number] = [-8, -8, -8],
  edge = EDGE,
  pad = PAD,
  level = 0,
): ReturnType<typeof createNeighbourhood> {
  const n = createNeighbourhood(edge, pad);
  n.level = level;
  const s = n.side;
  const [ox, oy, oz] = origin;
  for (let lx = 0; lx < s; lx++) {
    const wx = ox + lx - pad;
    for (let lz = 0; lz < s; lz++) {
      const wz = oz + lz - pad;
      for (let ly = 0; ly < s; ly++) {
        const wy = oy + ly - pad;
        const v = fn(wx, wy, wz);
        const i = (lx * s + lz) * s + ly;
        n.values[i] = v;
        n.shapes[i] = v === 0 ? 0 : valueDensity(v);
      }
    }
  }
  return n;
}

function unpack(surf: SurfaceBuffer, origin: readonly [number, number, number]): { verts: Vtx[]; tris: Tri[] } {
  const view = new DataView(surf.vertices.buffer, surf.vertices.byteOffset, surf.vertices.byteLength);
  const [ox, oy, oz] = origin;
  const verts: Vtx[] = [];
  for (let i = 0; i < surf.vertexCount; i++) {
    const o = i * SURFACE_VERTEX_BYTES;
    const qx = view.getUint16(o, true);
    const qy = view.getUint16(o + 2, true);
    const qz = view.getUint16(o + 4, true);
    const snx = view.getInt8(o + 8);
    const sny = view.getInt8(o + 9);
    const snz = view.getInt8(o + 10);
    // Surface coordinates are offset by +1 cell from the chunk origin.
    verts.push({
      x: ox + qx / STEPS - 1,
      y: oy + qy / STEPS - 1,
      z: oz + qz / STEPS - 1,
      nx: snx / 127,
      ny: sny / 127,
      nz: snz / 127,
      qx,
      qy,
      qz,
      snx,
      sny,
      snz,
    });
  }
  const tris: Tri[] = [];
  for (let i = 0; i < surf.indices.length; i += 3) {
    tris.push({
      a: verts[surf.indices[i]!]!,
      b: verts[surf.indices[i + 1]!]!,
      c: verts[surf.indices[i + 2]!]!,
    });
  }
  return { verts, tris };
}

/** Vertical ray hits against triangles covering world (wx, wz), highest first. */
function surfaceHitsAt(tris: readonly Tri[], wx: number, wz: number): Array<{ y: number; ny: number; nx: number; nz: number }> {
  const hits: Array<{ y: number; ny: number; nx: number; nz: number }> = [];
  const eps = 1e-6;
  for (const t of tris) {
    const { a, b, c } = t;
    const det = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
    if (Math.abs(det) < 1e-9) continue;
    const u = ((b.z - c.z) * (wx - c.x) + (c.x - b.x) * (wz - c.z)) / det;
    const v = ((c.z - a.z) * (wx - c.x) + (a.x - c.x) * (wz - c.z)) / det;
    const w = 1 - u - v;
    if (u < -eps || v < -eps || w < -eps) continue;
    const y = u * a.y + v * b.y + w * c.y;
    const nx = u * a.nx + v * b.nx + w * c.nx;
    const ny = u * a.ny + v * b.ny + w * c.ny;
    const nz = u * a.nz + v * b.nz + w * c.nz;
    hits.push({ y, nx, ny, nz });
  }
  hits.sort((p, q) => q.y - p.y);
  return hits;
}

describe('terrain mesher against solid non-terrain bodies', () => {
  it.each([
    ['terrain beneath foundation (y <= -3)', (x: number, y: number): number => {
      if (x < 0) return y <= -1 ? TERRAIN() : 0;
      if (y <= -3) return TERRAIN();
      if (y === -2 || y === -1) return FOUNDATION;
      return x === 0 && y >= 0 ? WALL : 0;
    }],
    ['deep foundation (no terrain beneath)', (x: number, y: number): number => {
      if (x < 0) return y <= -1 ? TERRAIN() : 0;
      if (y <= -1) return FOUNDATION;
      return x === 0 && y >= 0 ? WALL : 0;
    }],
    ['foundation only at y = -2, -1 (air beneath)', (x: number, y: number): number => {
      if (x < 0) return y <= -1 ? TERRAIN() : 0;
      if (y === -2 || y === -1) return FOUNDATION;
      return x === 0 && y >= 0 ? WALL : 0;
    }],
  ])('keeps flat ground at y = 0 right up to the wall face: %s', (_label, voxelAt) => {
    const origin: [number, number, number] = [-8, -8, -8];
    const n = buildNeighbourhood((x, y) => voxelAt(x, y), origin);
    const { verts, tris } = unpack(terrainSurface(n), origin);

    // No vertex outside the wall (x < 0) should swell above y = 0 or drop into a slit.
    for (const v of verts) {
      if (v.x < -1e-4 && v.y > -0.9) {
        expect(v.y).toBeCloseTo(0, 4);
      }
    }

    // Sample along x approaching the wall at several z positions.
    for (const wz of [-2.5, -0.3, 0.4, 2.7]) {
      for (const wx of [-2.5, -0.9, -0.5, -0.35, -0.2, -0.1, -0.02]) {
        const hits = surfaceHitsAt(tris, wx, wz);
        expect(hits.length).toBeGreaterThan(0);
        expect(hits[0]!.y).toBeCloseTo(0, 4);
        expect(hits[0]!.ny).toBeGreaterThan(0.99);
      }
    }
  });

  it('keeps a dug pit floor beside a foundation wall flat at y = -1 right up to the wall face', () => {
    const origin: [number, number, number] = [-8, -8, -8];
    // 2-cell-wide pit (x = -2, -1): floor at y = -1 is completely flat right up to the wall.
    const widePit = buildNeighbourhood((x, y) => {
      if (x === -1 || x === -2) return y <= -2 ? TERRAIN() : 0;
      if (x < -2) return y <= -1 ? TERRAIN() : 0;
      if (y <= -1) return FOUNDATION;
      return x === 0 && y >= 0 ? WALL : 0;
    }, origin);
    const wide = unpack(terrainSurface(widePit), origin);
    for (const wz of [-1.5, 0.3, 2.2]) {
      for (const wx of [-0.9, -0.5, -0.35, -0.2, -0.1, -0.02]) {
        const hits = surfaceHitsAt(wide.tris, wx, wz);
        expect(hits.length).toBeGreaterThan(0);
        expect(hits[0]!.y).toBeCloseTo(-1, 4);
        expect(hits[0]!.ny).toBeGreaterThan(0.99);
      }
    }

    // 1-cell-wide pit (x = -1): pit wall rounds softly into the vertex pinned at (x = 0, y = -1) with no slit.
    const narrowPit = buildNeighbourhood((x, y) => {
      if (x === -1) return y <= -2 ? TERRAIN() : 0;
      if (x < -1) return y <= -1 ? TERRAIN() : 0;
      if (y <= -1) return FOUNDATION;
      return x === 0 && y >= 0 ? WALL : 0;
    }, origin);
    const narrow = unpack(terrainSurface(narrowPit), origin);
    const wallVerts = narrow.verts.filter((v) => Math.abs(v.x) < 1e-4 && v.z > -4 && v.z < 4);
    expect(wallVerts.length).toBeGreaterThan(0);
    for (const v of wallVerts) {
      expect(v.y).toBeCloseTo(-1, 4);
    }
    for (const wz of [-1.5, 0.3, 2.2]) {
      const ys = [-0.5, -0.35, -0.2, -0.1, -0.02].map((wx) => surfaceHitsAt(narrow.tris, wx, wz)[0]!.y);
      // Monotonically settles toward -1 at the wall with no slit below -1 and no swell toward the wall.
      for (let i = 1; i < ys.length; i++) expect(ys[i]!).toBeLessThanOrEqual(ys[i - 1]! + 1e-5);
      expect(ys[ys.length - 1]!).toBeGreaterThanOrEqual(-1 - 1e-4);
      expect(Math.abs(ys[ys.length - 2]! - -1)).toBeLessThan(0.05);
    }
  });

  it('keeps ground flat at y = 0 along an exterior building corner', () => {
    const origin: [number, number, number] = [-8, -8, -8];
    const n = buildNeighbourhood((x, y, z) => {
      if (x >= 0 && z >= 0) {
        if (y <= -3) return TERRAIN();
        if (y === -2 || y === -1) return FOUNDATION;
        return (x === 0 || z === 0) && y >= 0 ? WALL : 0;
      }
      return y <= -1 ? TERRAIN() : 0;
    }, origin);
    const { tris } = unpack(terrainSurface(n), origin);

    // Along x = -0.1 beside the wall.
    for (const wz of [0.2, 1.5, 3.3]) {
      const hits = surfaceHitsAt(tris, -0.1, wz);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.y).toBeCloseTo(0, 4);
      expect(hits[0]!.ny).toBeGreaterThan(0.99);
    }
    // Along z = -0.1 beside the perpendicular wall.
    for (const wx of [0.2, 1.5, 3.3]) {
      const hits = surfaceHitsAt(tris, wx, -0.1);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.y).toBeCloseTo(0, 4);
      expect(hits[0]!.ny).toBeGreaterThan(0.99);
    }
    // Right outside the corner itself.
    const cornerHits = surfaceHitsAt(tris, -0.1, -0.1);
    expect(cornerHits.length).toBeGreaterThan(0);
    expect(cornerHits[0]!.y).toBeCloseTo(0, 4);
  });

  it('keeps a 1-cell-deep foundation corner flat at y = 0 without dipping', () => {
    const origin: [number, number, number] = [-8, -8, -8];
    const n = buildNeighbourhood((x, y, z) => {
      if (x >= 0 && z >= 0) {
        if (y <= -2) return TERRAIN();
        if (y === -1) return FOUNDATION;
        return (x === 0 || z === 0) && y >= 0 ? WALL : 0;
      }
      return y <= -1 ? TERRAIN() : 0;
    }, origin);
    const { tris } = unpack(terrainSurface(n), origin);

    for (const [wx, wz] of [[-0.1, 0.2], [0.2, -0.1], [-0.1, -0.1]] as const) {
      const hits = surfaceHitsAt(tris, wx, wz);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.y).toBeCloseTo(0, 4);
    }
  });

  it('produces bit-identical shared vertices across chunk boundaries perpendicular to the wall', () => {
    const voxelAt = (x: number, y: number): number => {
      if (x < 0) return y <= -1 ? TERRAIN() : 0;
      if (y <= -3) return TERRAIN();
      if (y === -2 || y === -1) return FOUNDATION;
      return x === 0 && y >= 0 ? WALL : 0;
    };
    const originA: [number, number, number] = [-8, -8, -16];
    const originB: [number, number, number] = [-8, -8, 0];
    const a = unpack(terrainSurface(buildNeighbourhood(voxelAt, originA)), originA);
    const b = unpack(terrainSurface(buildNeighbourhood(voxelAt, originB)), originB);

    // Collect vertices sitting exactly on the shared chunk face z = 0 with x in [-4, 0].
    const key = (v: Vtx): string => `${v.x.toFixed(4)},${v.y.toFixed(4)},${v.z.toFixed(4)}`;
    const onSeamA = new Map<string, Vtx>();
    const onSeamB = new Map<string, Vtx>();
    for (const v of a.verts) if (Math.abs(v.z) < 1e-6 && v.x >= -4 && v.x <= 0 && v.y > -0.5) onSeamA.set(key(v), v);
    for (const v of b.verts) if (Math.abs(v.z) < 1e-6 && v.x >= -4 && v.x <= 0 && v.y > -0.5) onSeamB.set(key(v), v);

    // Must include the vertex right on the wall face (0, 0, 0).
    expect(onSeamA.has('0.0000,0.0000,0.0000')).toBe(true);
    expect([...onSeamA.keys()].sort()).toEqual([...onSeamB.keys()].sort());
    for (const [k, va] of onSeamA) {
      const vb = onSeamB.get(k)!;
      expect([va.snx, va.sny, va.snz]).toEqual([vb.snx, vb.sny, vb.snz]);
    }
  });

  it('respects bodyOf for broken walls and broken foundations', () => {
    const origin: [number, number, number] = [-8, -8, -8];
    const n = buildNeighbourhood((x, y) => {
      if (x < 0) return y <= -1 ? TERRAIN() : 0;
      if (y <= -3) return TERRAIN();
      if (y === -2 || y === -1) return FOUNDATION;
      return x === 0 && y >= 0 ? WALL : 0;
    }, origin);

    // Broken wall above ground while foundation remains intact: still flat at y = 0.
    const wallBroken = unpack(
      terrainSurface(n, (v) => (v === WALL ? 0 : DENSITY_FULL)),
      origin,
    );
    const intactHits = surfaceHitsAt(wallBroken.tris, -0.1, 0.3);
    expect(intactHits.length).toBeGreaterThan(0);
    expect(intactHits[0]!.y).toBeCloseTo(0, 4);

    // Broken foundation (and wall): ground must not stay pinned flat at x = 0 against empty space.
    const foundBroken = unpack(
      terrainSurface(n, (v) => (v === FOUNDATION || v === WALL ? 0 : DENSITY_FULL)),
      origin,
    );
    const brokenHits = surfaceHitsAt(foundBroken.tris, -0.1, 0.3);
    expect(brokenHits.length === 0 || brokenHits[0]!.y < -0.1).toBe(true);
  });

  it('does not pin ground flat across a doorway opening below ground or a lower foundation ledge', () => {
    const origin: [number, number, number] = [-8, -8, -8];

    // Foundation ends at y = -2 (below terrain top y = 0), air above: must soften downward.
    const lower = buildNeighbourhood((x, y) => {
      if (x < 0) return y <= -1 ? TERRAIN() : 0;
      return y <= -2 ? FOUNDATION : 0;
    }, origin);
    const lowerHits = surfaceHitsAt(unpack(terrainSurface(lower), origin).tris, -0.1, 0.3);
    expect(lowerHits.length === 0 || lowerHits[0]!.y < -0.1).toBe(true);

    // Doorway opening right at y = -1 (no foundation covering the ground edge): must not pin flat.
    const openEdge = buildNeighbourhood((x, y) => {
      if (x < 0) return y <= -1 ? TERRAIN() : 0;
      if (y <= -2) return FOUNDATION;
      if (y === -1) return OPENING;
      return x === 0 && y >= 0 ? WALL : 0;
    }, origin);
    const openHits = surfaceHitsAt(unpack(terrainSurface(openEdge), origin).tris, -0.1, 0.3);
    expect(openHits.length === 0 || openHits[0]!.y < -0.1).toBe(true);

    // Doorway opening at ground level y >= 0 over intact foundation at y = -2, -1: stays flat at y = 0.
    const doorAbove = buildNeighbourhood((x, y) => {
      if (x < 0) return y <= -1 ? TERRAIN() : 0;
      if (y === -2 || y === -1) return FOUNDATION;
      if (y <= -3) return TERRAIN();
      return x === 0 && y >= 0 ? OPENING : 0;
    }, origin);
    const doorHits = surfaceHitsAt(unpack(terrainSurface(doorAbove), origin).tris, -0.1, 0.3);
    expect(doorHits.length).toBeGreaterThan(0);
    expect(doorHits[0]!.y).toBeCloseTo(0, 4);
  });

  it('leaves cantilevered walls over air and caves under ground soft', () => {
    const origin: [number, number, number] = [-8, -8, -8];

    // Wall cantilevered at y >= 0 over air at y = -2, -1: ground must not pin flat to x = 0 at y = 0.
    const cantilever = buildNeighbourhood((x, y) => {
      if (x < 0) return y <= -1 ? TERRAIN() : 0;
      return x === 0 && y >= 0 ? WALL : 0;
    }, origin);
    const cantVerts = unpack(terrainSurface(cantilever), origin).verts;
    const pinnedAtWall = cantVerts.filter((v) => Math.abs(v.x) < 1e-4 && Math.abs(v.y) < 1e-4);
    expect(pinnedAtWall.length).toBe(0);

    // Cave cavity at y = -2 right under the ground beside the wall: must stay soft (no lattice pinning at x = 0, y = 0).
    const cave = buildNeighbourhood((x, y) => {
      if (x < 0) {
        if (y === -2) return 0;
        return y <= -1 ? TERRAIN() : 0;
      }
      if (y <= -1) return FOUNDATION;
      return x === 0 && y >= 0 ? WALL : 0;
    }, origin);
    const caveVerts = unpack(terrainSurface(cave), origin).verts;
    const pinnedCave = caveVerts.filter((v) => Math.abs(v.x) < 1e-4 && Math.abs(v.y) < 1e-4);
    expect(pinnedCave.length).toBe(0);
  });

  it('follows a gentle slope running along a foundation wall cleanly', () => {
    const origin: [number, number, number] = [-8, -8, -8];
    const slope = 0.25;
    const heightAt = (wz: number): number => wz * slope;
    const n = buildNeighbourhood((x, y, z) => {
      if (x >= 0) {
        if (y <= -4) return TERRAIN();
        if (y >= -3 && y <= 1) return x === 0 && y >= 1 ? WALL : FOUNDATION;
        return 0;
      }
      const h = heightAt(z);
      const frac = h - y;
      if (frac >= 1) return TERRAIN(SHAPE_FULL);
      if (frac <= 0) return 0;
      const sh = Math.round(frac * SHAPE_FULL);
      return sh > 0 ? TERRAIN(sh) : 0;
    }, origin);
    const { tris } = unpack(terrainSurface(n), origin);

    for (const wz of [-2.3, -0.4, 0.7, 2.5]) {
      const expected = heightAt(wz);
      const hits = surfaceHitsAt(tris, -0.1, wz);
      expect(hits.length).toBeGreaterThan(0);
      expect(Math.abs(hits[0]!.y - expected)).toBeLessThan(0.15);
      expect(hits[0]!.ny).toBeGreaterThan(0.9);
    }
  });

  it('preserves normal gentle terrain slopes with no built cells', () => {
    const origin: [number, number, number] = [-8, -8, -8];
    const slope = 0.2;
    const n = buildNeighbourhood((x, y) => {
      const frac = x * slope - y;
      if (frac >= 1) return TERRAIN(SHAPE_FULL);
      if (frac <= 0) return 0;
      const sh = Math.round(frac * SHAPE_FULL);
      return sh > 0 ? TERRAIN(sh) : 0;
    }, origin);
    const { tris } = unpack(terrainSurface(n), origin);

    for (const wx of [-3.2, -1.1, 0.4, 2.8]) {
      const hits = surfaceHitsAt(tris, wx, 0.3);
      expect(hits.length).toBeGreaterThan(0);
      expect(Math.abs(hits[0]!.y - wx * slope)).toBeLessThan(0.15);
    }
  });

  it('keeps flat ground at y = 0 right up to the wall at coarser level 1', () => {
    const origin: [number, number, number] = [-8, -8, -8];
    const n = buildNeighbourhood((x, y) => {
      if (x < 0) return y <= -1 ? TERRAIN() : 0;
      if (y <= -3) return TERRAIN();
      if (y === -2 || y === -1) return FOUNDATION;
      return x === 0 && y >= 0 ? WALL : 0;
    }, origin, EDGE, PAD, 1);
    const { tris } = unpack(terrainSurface(n), origin);

    for (const wx of [-0.5, -0.35, -0.2, -0.1, -0.02]) {
      const hits = surfaceHitsAt(tris, wx, 0.3);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.y).toBeCloseTo(0, 4);
      expect(hits[0]!.ny).toBeGreaterThan(0.99);
    }
  });
});
