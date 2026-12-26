/**
 * The runtime's static bodies of a voxel grid (`SectionBodies`) while its
 * cells change: made from really derived sections, standing in the engine's
 * physics world (Rapier through physics-rapier's port). Only what collides
 * otherwise than before is made again, all of it in one change of the world,
 * and what stands then answers a ray as bodies made fresh from the same
 * cells do. The house stands turned, off its cells' axes, and is one thing
 * to whatever meets it.
 */
import { createPhysicsPort3D, type RapierPhysicsPort3D } from '@thirdlight/physics-rapier';
import { bytesToHex } from '@thirdlight/shared';
import {
  boxChunks,
  BUILDING_GENERATOR,
  chunkGrid,
  chunkKey,
  collisionGeometry,
  createWorldStore,
  DEFAULT_SECTION_EDGE,
  dependentChunks,
  deriveSectionFromStore,
  encodeDerived,
  GridFrame,
  jobRadius,
  MATERIAL_AIR,
  sectionGrid,
  sectionsOfChunk,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WORLD_RULES,
  type CellBox,
  type ChunkCoord,
  type DerivedData,
  type PaletteStore,
  type VoxelRecord,
  type VoxelStoreCandidate,
} from '@thirdlight/voxel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PhysicsPort3D } from '../../packages/runtime/src/ports';
import { gridBodyId, SectionBodies } from '../../packages/runtime/src/voxel-bodies';
import { putVoxel } from './scenes';
import { generateStructure, lHouse } from './structure-houses';
import { loadAreaCached } from './world-cache';
import { MAT } from './world-kit';
import { hillyWorld } from './worlds';

const grid = chunkGrid(32);
const sections = sectionGrid(DEFAULT_SECTION_EDGE);
const M = VOXEL_SIZE_M;
type Bodies = (port: PhysicsPort3D) => SectionBodies;

const ports: RapierPhysicsPort3D[] = [];
async function physics(): Promise<RapierPhysicsPort3D> {
  const made = await createPhysicsPort3D({
    character: { position: { x: 0, y: 0, z: 0 }, radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0, z: 0 } },
    noCharacter: true,
    statics: [],
    solver: { hz: 60, gravityY: -9.81 },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: 0.8, minSlopeSlideRad: 0.9, autostep: false },
  });
  if (!made.ok) throw new Error(made.error.message);
  ports.push(made.port);
  return made.port;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const p of ports.splice(0)) p.dispose();
});

const derive = (store: VoxelStoreCandidate, c: ChunkCoord): DerivedData[] => sectionsOfChunk(grid, sections, c.cx, c.cy, c.cz).map((s) => deriveSectionFromStore(store, sections, s.sx, s.sy, s.sz, WORLD_RULES));

/** A grid's cells and the bodies made of them, kept as its host keeps them: an edit derives every section in its reach again. */
class Kept {
  readonly results = new Map<string, DerivedData[]>();
  readonly told: string[] = [];

  constructor(readonly store: VoxelStoreCandidate, readonly port: RapierPhysicsPort3D, readonly bodies: SectionBodies) {}

  place(chunks: readonly ChunkCoord[]): void {
    for (const c of chunks) {
      const made = derive(this.store, c);
      this.results.set(`${c.cx},${c.cy},${c.cz}`, made);
      this.bodies.set(chunkKey(grid, c.cx, c.cy, c.cz), c.cx, c.cy, c.cz, made);
    }
    this.bodies.flush();
  }

  /**
   * Cells of `box` changed by `write`: their chunks' bodies set again. `updates`: how often the physics world was
   * changed for it (it brings itself up to date once for each); `told`: the bodies that came or went; `differ`: the
   * sections that collide otherwise than before, compared as the physics engine is handed them; `again`: how many
   * sections were derived again.
   */
  change(box: CellBox, write: () => void): { updates: number; told: string[]; differ: string[]; again: number } {
    write();
    const chunks = dependentChunks(grid, box, jobRadius(WORLD_RULES)).filter((c) => this.results.has(`${c.cx},${c.cy},${c.cz}`));
    const before = chunks.map((c) => this.results.get(`${c.cx},${c.cy},${c.cz}`)!);
    const calls = (['addStaticColliders', 'removeStaticColliders', 'replaceStaticColliders'] as const).map((k) => vi.spyOn(this.port, k));
    const told = new Set<string>();
    this.port.solids!.watch((id) => told.add(id));
    this.place(chunks);
    this.port.solids!.watch(null);
    const updates = calls.reduce((n, c) => n + c.mock.calls.length, 0);
    vi.restoreAllMocks();
    const differ: string[] = [];
    chunks.forEach((c, i) => this.results.get(`${c.cx},${c.cy},${c.cz}`)!.forEach((now, id) => {
      if (JSON.stringify(collisionGeometry(now)) !== JSON.stringify(collisionGeometry(before[i]![id]!))) differ.push(`${c.cx},${c.cy},${c.cz}/${id}`);
    }));
    return { updates, told: [...told].sort(), differ: differ.sort(), again: chunks.length * 8 };
  }

  /** The same cells' bodies made in a world of their own, as if the grid had just been loaded. */
  async fresh(of: Bodies): Promise<RapierPhysicsPort3D> {
    const port = await physics();
    new Kept(this.store, port, of(port)).place([...this.results.keys()].map((k) => k.split(',').map(Number)).map(([cx, cy, cz]) => ({ cx: cx!, cy: cy!, cz: cz! })));
    return port;
  }
}

interface Ray { readonly from: readonly [number, number, number]; readonly to: readonly [number, number, number] }
/** What a ray meets first, and how far on (mm). */
const meets = (port: RapierPhysicsPort3D, r: Ray): string => {
  const d = [r.to[0] - r.from[0], r.to[1] - r.from[1], r.to[2] - r.from[2]] as const;
  const l = Math.hypot(...d);
  const hit = port.raycast({ x: r.from[0], y: r.from[1], z: r.from[2] }, { x: d[0] / l, y: d[1] / l, z: d[2] / l }, l);
  return hit === null ? 'nothing' : `${hit.entityId} at ${Math.round(hit.distance * 1000)}`;
};
const grid2 = (n: number, of: (i: number, k: number) => Ray): Ray[] => Array.from({ length: n * n }, (_, j) => of(Math.floor(j / n), j % n));

/** Hills over 2 × 2 chunk columns round the origin: the chunks that hold their surface, and its top cell under a column. */
function hills(): { store: PaletteStore; chunks: ChunkCoord[]; top: (x: number, z: number) => number } {
  const store = createWorldStore(grid);
  loadAreaCached(hillyWorld({ footprint: 96 }).grids[0]!, store, -48, -48, 48, 48);
  const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  const top = (x: number, z: number): number => {
    for (let y = 200; y > -140; y--) if (store.voxelAt(x, y, z, v).material !== 0) return y;
    throw new Error(`no ground at ${x}, ${z}`);
  };
  const across = [-32, -16, 0, 16, 31];
  const rows = across.flatMap((x) => across.map((z) => top(x, z) >> grid.shift));
  const chunks: ChunkCoord[] = [];
  for (const cx of [-1, 0]) for (const cz of [-1, 0]) for (let cy = Math.min(...rows) - 1; cy <= Math.max(...rows) + 1; cy++) chunks.push({ cx, cy, cz });
  return { store, chunks, top };
}
/** Down over all of it, a little aslant and off the cells' own lines. */
const OVER_HILLS = grid2(60, (i, k) => ({ from: [-15.8 + i * 0.53, 60, -15.7 + k * 0.53], to: [-15.6 + i * 0.53, -40, -15.8 + k * 0.53] }));

const boxOf = (lo: readonly [number, number, number], hi: readonly [number, number, number]): CellBox => ({ minX: lo[0], minY: lo[1], minZ: lo[2], maxX: hi[0], maxY: hi[1], maxZ: hi[2] });
function dig(store: PaletteStore, b: CellBox): void {
  for (let x = b.minX; x <= b.maxX; x++) for (let y = b.minY; y <= b.maxY; y++) for (let z = b.minZ; z <= b.maxZ; z++) putVoxel(store, x, y, z, MATERIAL_AIR, VOXEL_ROLE.air);
}

const bytesOf = (d: DerivedData): string => bytesToHex(encodeDerived(d));
const ofWorld: Bodies = (port) => SectionBodies.ofWorld(port, grid, 'w');

describe('the static bodies of a voxel grid while its cells change', () => {
  it('a dig makes again only what collides otherwise, in one change of the world, and it stands as ground just loaded would', async () => {
    const { store, chunks, top } = hills();
    const port = await physics();
    const kept = new Kept(store, port, ofWorld(port));
    kept.place(chunks);
    expect(kept.bodies.stats().bodies).toBe(port.diagnostics().worldBodyCount);
    const before = OVER_HILLS.map((r) => meets(port, r));
    for (const b of before) expect(b).toMatch(/^voxel:w:-?\d+,-?\d+,-?\d+ at /);

    // 2 m across in the middle of a section, then where four chunk columns meet.
    const digs = [[8, 8], [0, 0]] as const;
    const changed = digs.map(([x, z]) => {
      const y = top(x, z);
      const box = boxOf([x - 2, y - 2, z - 2], [x + 1, y + 1, z + 1]);
      const down: Ray = { from: [(x - 0.4) * M, 60, (z - 0.4) * M], to: [(x - 0.3) * M, -40, (z - 0.4) * M] };
      const was = meets(port, down);
      const done = kept.change(box, () => dig(store, box));
      expect(meets(port, down)).not.toBe(was);
      expect(done.updates).toBe(1);
      expect(done.told).toEqual(done.differ.map((s) => `voxel:w:${s.split('/')[0]}/${s}`));
      return done;
    });
    // In its middle the section alone (or with the one under or over it); at the corner a section of each column.
    expect(changed[0]!.differ.length).toBeLessThanOrEqual(2);
    expect(new Set(changed[1]!.differ.map((s) => s.split(',').filter((_, i) => i !== 1).join())).size).toBe(4);
    for (const c of changed) expect(c.again).toBeGreaterThan(3 * c.differ.length);

    const now = OVER_HILLS.map((r) => meets(port, r));
    expect(now.filter((n, i) => n !== before[i]).length).toBeGreaterThan(10);
    const fresh = await kept.fresh(ofWorld);
    expect(now).toEqual(OVER_HILLS.map((r) => meets(fresh, r)));
    expect(port.diagnostics().worldBodyCount).toBe(fresh.diagnostics().worldBodyCount);

    kept.bodies.clear();
    expect(port.diagnostics().worldBodyCount).toBe(0);
  });

  it('ground made of another material collides as it did: its bodies stand, though every section of it is derived again', async () => {
    const { store, chunks, top } = hills();
    const port = await physics();
    const kept = new Kept(store, port, ofWorld(port));
    kept.place(chunks);
    const { builds, bodies } = kept.bodies.stats();
    const y = top(8, 8);
    const was = kept.results.get(`0,${y >> grid.shift},0`)!.map(bytesOf);
    const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
    const done = kept.change(boxOf([5, y - 3, 5], [11, y + 3, 11]), () => {
      for (let x = 5; x <= 11; x++) for (let z = 5; z <= 11; z++) for (let i = y - 3; i <= y + 3; i++) if (store.voxelAt(x, i, z, v).material !== MATERIAL_AIR) putVoxel(store, x, i, z, v.material === MAT.stone ? MAT.grass : MAT.stone, v.role, v.shape);
    });
    expect(kept.results.get(`0,${y >> grid.shift},0`)!.map(bytesOf)).not.toEqual(was);
    expect(done).toMatchObject({ updates: 0, told: [], differ: [] });
    expect(kept.bodies.stats()).toMatchObject({ builds, bodies });
  });

  it('a hole in a turned house makes that piece of its wall again; to a ray the house stays one thing', async () => {
    const house = lHouse();
    const store = generateStructure(house, grid);
    const frame = new GridFrame({ gridId: 3, position: [37.25, 2, -11.5], yawRad: Math.PI / 6 });
    const name = gridBodyId('w', 3);
    const ofHouse: Bodies = (port) => SectionBodies.ofStructure(port, grid, frame, name);
    const port = await physics();
    const kept = new Kept(store, port, ofHouse(port));
    kept.place(boxChunks(grid, BUILDING_GENERATOR.box(house)));
    const { bodies } = kept.bodies.stats();
    expect(bodies).toBeGreaterThan(8);
    expect(port.diagnostics().worldBodyCount).toBe(bodies);

    // From all round it, level and down onto its roof, in its own metres.
    const into = (from: readonly [number, number, number], to: readonly [number, number, number]): Ray => ({ from: frame.toWorld(...from), to: frame.toWorld(...to) });
    const round = [
      ...grid2(24, (i, k) => into([-1.9 + i * 0.7, 0.13 + k * 0.4, -6], [-1.8 + i * 0.7, 0.23 + k * 0.4, 20])),
      ...grid2(24, (i, k) => into([-6, 0.13 + k * 0.4, -1.9 + i * 0.7], [20, 0.23 + k * 0.4, -1.8 + i * 0.7])),
      ...grid2(24, (i, k) => into([-1.9 + i * 0.7, 20, -1.9 + k * 0.7], [-1.8 + i * 0.7, -3, -1.8 + k * 0.7])),
    ];
    const before = round.map((r) => meets(port, r));
    expect(new Set(before.map((b) => b.split(' at ')[0]))).toEqual(new Set([name, 'nothing']));

    // The front wall between its door and its corner, a metre square, at a height to look through.
    const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
    expect(store.voxelAt(17, 3, 0, v).role).toBe(VOXEL_ROLE.wall);
    const hole = boxOf([17, 3, 0], [18, 4, 0]);
    const through = into([9, 2, -2], [9, 2.02, 1]);
    expect(meets(port, through)).toBe(`${name} at 2000`);
    const done = kept.change(hole, () => dig(store, hole));
    expect(meets(port, through)).toBe('nothing');
    expect(done.updates).toBe(1);
    expect(done.told).toEqual(done.differ.map((s) => `${name}/${s}`));
    expect(done.differ.length).toBeLessThan(bodies / 3);

    const now = round.map((r) => meets(port, r));
    expect(now).not.toEqual(before);
    const fresh = await kept.fresh(ofHouse);
    expect(now).toEqual(round.map((r) => meets(fresh, r)));
  });

  it('what comes and goes between two flushes never reaches the physics world, and a port that cannot replace bodies takes them out and puts them in', async () => {
    const { store, chunks, top } = hills();
    const port = await physics();
    const calls: string[] = [];
    const plain = {
      addStaticColliders: (specs: Parameters<RapierPhysicsPort3D['addStaticColliders']>[0]) => {
        calls.push(`in ${specs.length}`);
        port.addStaticColliders(specs);
      },
      removeStaticColliders: (ids: readonly string[]) => {
        calls.push(`out ${ids.length}`);
        port.removeStaticColliders(ids);
      },
    } as unknown as PhysicsPort3D;
    const kept = new Kept(store, port, ofWorld(plain));
    const all = kept.bodies;
    const keyOf = (c: ChunkCoord): number => chunkKey(grid, c.cx, c.cy, c.cz);
    for (const c of chunks) all.set(keyOf(c), c.cx, c.cy, c.cz, derive(store, c));
    for (const c of chunks) all.remove(keyOf(c));
    all.flush();
    expect(calls).toEqual([]);
    expect(all.stats()).toMatchObject({ bodies: 0, shapes: 0, chunks: 0 });

    kept.place(chunks);
    expect(calls).toEqual([`in ${all.stats().bodies}`]);
    calls.length = 0;
    const y = top(8, 8);
    const box = boxOf([6, y - 2, 6], [9, y + 1, 9]);
    const { differ } = kept.change(box, () => dig(store, box));
    expect(calls).toEqual([`out ${differ.length}`, `in ${differ.length}`]);
    const fresh = await kept.fresh(ofWorld);
    expect(OVER_HILLS.map((r) => meets(port, r))).toEqual(OVER_HILLS.map((r) => meets(fresh, r)));
  });
});
