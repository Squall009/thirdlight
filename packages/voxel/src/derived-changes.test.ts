/**
 * What a section's new result changed of the one before it. The parts named
 * are those whose bytes differ, and what it draws outside the cells named
 * is what it drew: the shadows cast there are left as they are.
 */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import { buildApron } from './apron';
import { jobRadius } from './assembly';
import { chunkGrid } from './coords';
import type { DamageLooksSource } from './damage-stages';
import { deriveSectionsWithApron } from './derive-assembly';
import { changedParts, drawnOtherwise, sameBytes } from './derived-changes';
import { encodeDerived, type DerivedData } from './derived-data';
import { INSTANCE_BYTES, POSITION_STEPS_PER_CELL, SURFACE_VERTEX_BYTES, type SurfaceBuffer } from './derived-mesh';
import { createWorldStore, type PaletteStore } from './palette-store';
import type { PieceKitSource } from './piece-table';
import { DERIVED_PART, SHAPE_FULL, voxel, VOXEL_ROLE } from './record';
import { WORLD_RULES } from './rule-registry';
import type { CellBox } from './stroke';
import { worldPieceTable } from './world-streamer';

const grid = chunkGrid(32);
const EDGE = 16;
const RADIUS = jobRadius(WORLD_RULES);
const EARTH = 1;
const BRICK = 3;
const STONE = 4;
const TILE = 5;
/** Brick breaks along ragged chunks, stone in whole cells. */
const LOOKS: DamageLooksSource[] = [
  { material: BRICK, looks: [{ material: 40, from: 11 }, { material: 41, from: 6 }] },
  { material: STONE, looks: [{ material: 42, from: 11 }], edge: 'square' },
];
/** Trim along the standing corners of brick and along its top. */
const KITS: PieceKitSource[] = [{ voxelKitId: 'brick', materials: [BRICK], slots: { 'edge-out-vertical': { meshes: [{ weight: 1 }] }, 'edge-out-top': { meshes: [{ weight: 1 }] } } }];
const table = worldPieceTable(KITS, 7, LOOKS);

const set = (s: PaletteStore, x: number, y: number, z: number, material: number, role: number, shape = SHAPE_FULL): void => s.setVoxel(x, y, z, { material, role, shape, wetness: 0 });

/** Uneven ground, a house on it with a floor and a roof, and loose cells of every kind about it. */
function world(): PaletteStore {
  const s = createWorldStore(grid);
  const rnd = mulberry32(3);
  for (let x = -4; x < 36; x++) for (let z = -4; z < 36; z++) {
    const top = 4 + Math.floor(2 * Math.sin(x / 5) + 2 * Math.cos(z / 4));
    for (let y = -4; y < top; y++) set(s, x, y, z, EARTH, VOXEL_ROLE.terrain, y === top - 1 ? 1 + Math.floor(rnd() * SHAPE_FULL) : SHAPE_FULL);
  }
  for (let x = 6; x <= 26; x++) for (let z = 8; z <= 24; z++) for (let y = 2; y < 16; y++) {
    const wall = x === 6 || x === 26 || z === 8 || z === 24;
    if (wall) set(s, x, y, z, x < 18 ? BRICK : STONE, VOXEL_ROLE.wall);
    else set(s, x, y, z, y === 8 ? STONE : 0, y === 8 ? VOXEL_ROLE.floor : 0, y === 8 ? SHAPE_FULL : 0);
  }
  for (let x = 5; x <= 27; x++) for (let z = 7; z <= 25; z++) set(s, x, 16 + Math.min(z - 7, 25 - z), z, TILE, VOXEL_ROLE.roof);
  for (let n = 0; n < 260; n++) set(s, Math.floor(rnd() * 32), 6 + Math.floor(rnd() * 22), Math.floor(rnd() * 32), 2 + Math.floor(rnd() * 3), rnd() < 0.5 ? VOXEL_ROLE.wall : VOXEL_ROLE.pillar);
  return s;
}

const ids = Array.from({ length: (grid.edge / EDGE) ** 3 }, (_, i) => i);
const cornerOf = (id: number): readonly [number, number, number] => [(id >> 2) * EDGE, (id & 1) * EDGE, ((id >> 1) & 1) * EDGE];

function derive(s: PaletteStore): (DerivedData | null)[] {
  return deriveSectionsWithApron(grid, WORLD_RULES, buildApron(s, 0, 0, 0, RADIUS), (out) => s.exportChunk(0, 0, 0, out), EDGE, ids, 0, { table, chunk: [0, 0, 0] }, true).map((r) => r.assembly);
}

type At = readonly [number, number, number];

/** Points of a surface on lines through the cells along each axis, however it is cut into triangles: where each lies (cells), and how it faces there. */
function pointsOf(b: SurfaceBuffer, corner: At, out: Map<string, At>): void {
  const view = new DataView(b.vertices.buffer, b.vertices.byteOffset);
  const at = (v: number): At => [0, 1, 2].map((a) => view.getUint16(v * SURFACE_VERTEX_BYTES + a * 2, true) / POSITION_STEPS_PER_CELL - 1 + corner[a]!) as unknown as At;
  for (let t = 0; t < b.indices.length; t += 3) {
    const [p, q, r] = [at(b.indices[t]!), at(b.indices[t + 1]!), at(b.indices[t + 2]!)];
    const e = [0, 1, 2].map((a) => q[a]! - p[a]!);
    const f = [0, 1, 2].map((a) => r[a]! - p[a]!);
    const n = [0, 1, 2].map((a) => e[(a + 1) % 3]! * f[(a + 2) % 3]! - e[(a + 2) % 3]! * f[(a + 1) % 3]!);
    const axis = [0, 1, 2].reduce((m, a) => (Math.abs(n[a]!) > Math.abs(n[m]!) ? a : m), 0);
    if (n[axis] === 0) continue;
    const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
    const range = (a: number): [number, number] => [Math.floor(Math.min(p[a]!, q[a]!, r[a]!)), Math.ceil(Math.max(p[a]!, q[a]!, r[a]!))];
    const [u0, u1] = range(u);
    const [v0, v1] = range(v);
    // (No edge of a triangle runs through such a point.)
    for (let i = u0; i < u1; i++) for (let j = v0; j < v1; j++) for (const [du, dv] of [[0.2931, 0.6177], [0.7193, 0.1871]] as const) {
      const [x, y] = [i + du - p[u]!, j + dv - p[v]!];
      const d = e[u]! * f[v]! - e[v]! * f[u]!;
      const s = (x * f[v]! - y * f[u]!) / d;
      const k = (y * e[u]! - x * e[v]!) / d;
      if (s < 0 || k < 0 || s + k > 1) continue;
      const w = p[axis]! + s * e[axis]! + k * f[axis]!;
      const point = [0, 0, 0];
      point[u] = i + du;
      point[v] = j + dv;
      point[axis] = w;
      out.set(`${axis}${n[axis]! > 0 ? '+' : '-'} ${i + du} ${j + dv} ${Math.round(w * 256)}`, point as unknown as At);
    }
  }
}

/** Everything a section draws that casts a shadow, by what it is and where. */
function drawnBy(d: DerivedData | null, id: number): Map<string, At> {
  const out = new Map<string, At>();
  if (d === null) return out;
  const corner = cornerOf(id);
  pointsOf(d.ground, corner, out);
  pointsOf(d.base, corner, out);
  const { data, count } = d.instances;
  for (let k = 0; k < count; k++) {
    const b = data.subarray(k * INSTANCE_BYTES, (k + 1) * INSTANCE_BYTES);
    out.set(`piece ${b.join()}`, [b[0]! + corner[0] + 0.5, b[1]! + corner[1] + 0.5, b[2]! + corner[2] + 0.5]);
  }
  return out;
}

const inside = (b: CellBox, [x, y, z]: At): boolean => x >= b.minX && x <= b.maxX + 1 && y >= b.minY && y <= b.maxY + 1 && z >= b.minZ && z <= b.maxZ + 1;

describe('what a new result changed', () => {
  it('is named part by part, and what is drawn outside the cells named is what was drawn', () => {
    const s = world();
    const rnd = mulberry32(17);
    let was = derive(s);
    let changes = 0;
    let stood = 0;
    let stoodBeside = 0;
    for (let edit = 0; edit < 15; edit++) {
      const at = [0, 1, 2].map(() => Math.floor(rnd() * 30));
      const moved: CellBox = { minX: at[0]!, minY: at[1]!, minZ: at[2]!, maxX: at[0]! + Math.floor(rnd() * 3), maxY: at[1]! + Math.floor(rnd() * 2), maxZ: at[2]! + Math.floor(rnd() * 3) };
      const kind = edit % 5;
      const v = voxel();
      for (let x = moved.minX; x <= moved.maxX; x++) for (let y = moved.minY; y <= moved.maxY; y++) for (let z = moved.minZ; z <= moved.maxZ; z++) {
        if (kind === 0) s.setVoxel(x, y, z, voxel());
        else if (kind === 1) set(s, x, y, z, BRICK, VOXEL_ROLE.wall);
        else if (kind === 2) set(s, x, y, z, EARTH, VOXEL_ROLE.terrain, 1 + Math.floor(rnd() * SHAPE_FULL));
        else if (kind === 3) {
          // What is there breaks a little.
          s.voxelAt(x, y, z, v);
          if (v.material !== 0) set(s, x, y, z, v.material, v.role, Math.max(1, v.shape - 4));
        } else set(s, x, y, z, TILE, VOXEL_ROLE.roof);
      }
      const now = derive(s);
      for (const id of ids) {
        const [a, b] = [was[id]!, now[id]!];
        if (a === null || b === null) continue;
        const parts = changedParts(a, b);
        const same = sameBytes(encodeDerived(a), encodeDerived(b)) && sameBytes(a.relief?.patches, b.relief?.patches);
        expect(parts === 0, `edit ${edit}, section ${id}: parts ${parts}`).toBe(same);
        if (same) stood++;
        const corner = cornerOf(id);
        const box = drawnOtherwise({ minX: corner[0], minY: corner[1], minZ: corner[2], maxX: corner[0] + EDGE - 1, maxY: corner[1] + EDGE - 1, maxZ: corner[2] + EDGE - 1 }, moved, RADIUS);
        const before = drawnBy(a, id);
        const after = drawnBy(b, id);
        for (const [from, to] of [[before, after], [after, before]] as const) for (const [key, p] of from) {
          if (to.has(key)) {
            if (!inside(box, p)) stoodBeside++;
            continue;
          }
          changes++;
          expect(inside(box, p), `edit ${edit} (${JSON.stringify(moved)}), section ${id}: ${key} at ${p.join()}`).toBe(true);
          expect(parts & DERIVED_PART.mesh, key).not.toBe(0);
        }
      }
      was = now;
    }
    // (The edits did change what is drawn, left sections as they were, and most of what stood lies outside.)
    expect(changes).toBeGreaterThan(200);
    expect(stood).toBeGreaterThan(50);
    expect(stoodBeside).toBeGreaterThan(changes);
  });
});
