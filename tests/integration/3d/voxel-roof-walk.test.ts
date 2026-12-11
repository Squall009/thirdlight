/**
 * A character on a voxel world's collision, built by the real derive (the
 * chunks' joined sections, collisionGeometry, the port's compound bodies):
 * a side-view character (locked to the plane z = 0, a chunk seam) walks
 * down and back up a 1:2 roof plane and down a 1:1 one whose top sits on a
 * chunk seam in x, and rests on flat construction cells for a minute; no
 * move goes past the port's collision bound and the walk ends where it
 * should.
 */
import { describe, expect, it } from 'vitest';

import { createPhysicsPort3D, type ColliderShape3D, type RapierPhysicsPort3D } from '@thirdlight/physics-rapier';
import type { StaticColliderSpec3D } from '@thirdlight/runtime';
import { buildApron, chunkGrid, chunkOrigin, collisionBodyParts, collisionGeometry, createWorldStore, deriveSectionsWithApron, jobRadius, joinSections, SHAPE_FULL, VOXEL_ROLE, VOXEL_SIZE_M, voxel, WORLD_RULES } from '@thirdlight/voxel';

const grid = chunkGrid(32);
const R = jobRadius(WORLD_RULES);
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const HZ = 120;
const G = -19.62;
/** The slope's top edge, cells: on the seam between chunks 0 and 1 in x. */
const TOP = 32;
type Store = ReturnType<typeof createWorldStore>;
type Parts = Extract<ColliderShape3D, { type: 'compound' }>['parts'];

function fill(store: Store, x0: number, x1: number, y0: number, y1: number, role: number, material: number): void {
  for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) for (let z = -4; z < 4; z++) store.setVoxel(x, y, z, voxel(material, role, SHAPE_FULL));
}

/**
 * An upper floor (top at 1 m) for x < TOP, a roof stair down to a lower
 * floor (top at 0 m) over `run` metres, the lower floor after it. A roof
 * column's cell has its top at the slope's lower end over it, rounded down
 * to a cell (the plane is drawn over the steps' downhill top corners).
 */
function world(run: number): StaticColliderSpec3D[] {
  const store = createWorldStore(grid);
  fill(store, TOP - 8, TOP, -6, 2, VOXEL_ROLE.wall, 3);
  const cols = run / VOXEL_SIZE_M;
  for (let k = 0; k < cols; k++) {
    const low = 1 - ((k + 1) * VOXEL_SIZE_M) / run;
    const topCell = Math.floor(low / VOXEL_SIZE_M);
    if (topCell - 1 > -6) fill(store, TOP + k, TOP + k + 1, -6, topCell - 1, VOXEL_ROLE.wall, 3);
    fill(store, TOP + k, TOP + k + 1, topCell - 1, topCell, VOXEL_ROLE.roof, 12);
  }
  fill(store, TOP + cols, TOP + 40, -6, 0, VOXEL_ROLE.wall, 3);
  const out: StaticColliderSpec3D[] = [];
  for (let cx = 0; cx <= 2; cx++) for (let cy = -1; cy <= 0; cy++) for (let cz = -1; cz <= 0; cz++) {
    const derived = deriveSectionsWithApron(grid, WORLD_RULES, buildApron(store, cx, cy, cz, R), (o) => store.exportChunk(cx, cy, cz, o), 32, [0])[0]?.assembly ?? null;
    if (derived === null) continue;
    const parts = collisionBodyParts(collisionGeometry(joinSections(32, 32, [derived]))) as unknown as Parts;
    if (parts.length === 0) continue;
    const at = (c: number): number => chunkOrigin(grid, c) * VOXEL_SIZE_M;
    out.push({ entityId: `voxel:${cx},${cy},${cz}`, shape: { type: 'compound', parts }, position: { x: at(cx), y: at(cy), z: at(cz) }, rotation: IDENTITY });
  }
  return out;
}

const RADIUS = 0.182;
const HALF = 1.013 / 2 - RADIUS;

async function walker(run: number, x: number, floorY: number): Promise<RapierPhysicsPort3D> {
  const made = await createPhysicsPort3D({
    character: { position: { x, y: floorY + HALF + RADIUS + 0.02, z: 0 }, radius: RADIUS, halfHeight: HALF, offset: { x: 0, y: 0, z: 0 }, plane: { axis: 'z', origin: 0 } },
    statics: world(run),
    solver: { hz: HZ, gravityY: G },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: (46 * Math.PI) / 180, minSlopeSlideRad: Math.PI / 6, autostep: false, autostepRide: true },
  });
  if (!made.ok) throw new Error(made.error.message);
  return made.port;
}

/** Walk at 4.5 m/s along x (`dir`, 0: stand) under gravity for `seconds`; where it ends. */
function walk(port: RapierPhysicsPort3D, dir: number, seconds: number): { x: number; y: number } {
  let vy = 0;
  let grounded = false;
  let at = { x: 0, y: 0 };
  for (let i = 0; i < seconds * HZ; i++) {
    vy = grounded ? 0 : Math.max(-30, vy + G / HZ);
    port.stageCharacterMove({ x: (dir * 4.5) / HZ, y: vy / HZ, z: 0 });
    const r = port.step();
    grounded = r.grounded;
    at = { x: r.position.x, y: r.position.y };
  }
  return at;
}

const top = TOP * VOXEL_SIZE_M;
const stand = HALF + RADIUS;

describe('a character on voxel roof planes', () => {
  it('walks down and back up a 1:2 roof plane with no move past the bound', async () => {
    const port = await walker(2, top - 2, 1);
    const down = walk(port, 1, 1.5);
    expect(down.x).toBeGreaterThan(top + 2.5);
    expect(down.y).toBeCloseTo(stand, 1);
    const up = walk(port, -1, 1.5);
    expect(up.x).toBeLessThan(top - 0.5);
    expect(up.y).toBeCloseTo(1 + stand, 1);
    expect(port.diagnostics!().boundOverrunCount).toBe(0);
    port.dispose();
  });

  it('walks down a 1:1 roof plane with no move past the bound', async () => {
    const port = await walker(1, top - 2, 1);
    const down = walk(port, 1, 1.2);
    expect(down.x).toBeGreaterThan(top + 1.5);
    expect(down.y).toBeCloseTo(stand, 1);
    expect(port.diagnostics!().boundOverrunCount).toBe(0);
    port.dispose();
  });

  it('rests on flat construction cells for a minute without moving or a move past the bound', async () => {
    const port = await walker(2, top - 2, 1);
    walk(port, 0, 0.5);
    const from = walk(port, 0, 0.1);
    const after = walk(port, 0, 60);
    expect(Math.abs(after.x - from.x)).toBeLessThan(1e-6);
    expect(Math.abs(after.y - from.y)).toBeLessThan(1e-3);
    expect(port.diagnostics!().boundOverrunCount).toBe(0);
    port.dispose();
  });
});
