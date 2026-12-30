/**
 * What the derive side tells of a chunk that took new results: which of its
 * outputs are others than before, where, and in which sections its surfaces
 * are. The jobs are answered on this thread, by the derive the workers run.
 */
import { describe, expect, it } from 'vitest';
import { jobRadius } from './assembly';
import { joinChangedSurfaces, SECTION_COUNTS, type JoinedDraw } from './chunk-join';
import { chunkGrid, chunkKey } from './coords';
import { MESH_CHANGED } from './derived-changes';
import { SURFACE_VERTEX_BYTES, type SurfaceBuffer } from './derived-mesh';
import { shaderGridSide } from './derived-shader';
import { DirtyTracker } from './dirty-tracker';
import { createWorldStore } from './palette-store';
import { ALL_DERIVED_PARTS, DERIVED_PART, SHAPE_FULL, voxel, VOXEL_ROLE } from './record';
import { WORLD_RULES } from './rule-registry';
import { deriveNow } from './stream-handlers';
import type { DeriveInput } from './stream-job';
import { SectionDerives, type SectionEvent, type SectionHost } from './stream-sections';
import { SampleRing, type JobOutcome, type PoolJob, type WorkerPool } from './worker-pool';

const grid = chunkGrid(32);
const RADIUS = jobRadius(WORLD_RULES);
type ChunkEvent = Extract<SectionEvent, { type: 'chunk' }>;

/** Chunk (0, 0, 0) with ground 5 cells deep and a wall on it, among empty chunks that are all there. */
function ground() {
  const store = createWorldStore(grid, 'sections-test');
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 5; y++) store.setVoxel(x, y, z, voxel(1, VOXEL_ROLE.terrain, SHAPE_FULL));
  for (let x = 4; x < 28; x++) for (let y = 5; y < 12; y++) store.setVoxel(x, y, 24, voxel(3, VOXEL_ROLE.wall, SHAPE_FULL));
  const events: ChunkEvent[] = [];
  let seq = 0;
  let running = 0;
  const pool = {
    size: 4,
    room: () => 100,
    nextJobId: () => ++seq,
    cancel: () => true,
    cancelQueued: () => true,
    async submit(job: PoolJob): Promise<JobOutcome> {
      running++;
      await Promise.resolve();
      const output = deriveNow(job.input as DeriveInput);
      running--;
      return { status: 'done', output, workerUs: 1, queuedMs: 0, ms: 0 } as unknown as JobOutcome;
    },
  } as unknown as WorkerPool;
  const near = (v: number): boolean => v >= -1 && v <= 1;
  const host: SectionHost = {
    store: { grid, voxelAt: (x, y, z, out) => store.voxelAt(x, y, z, out), chunkForm: (cx, cy, cz) => store.chunkForm(cx, cy, cz), chunkPayload: (cx, cy, cz) => store.chunkPayload(cx, cy, cz) },
    grid,
    gridId: 0,
    pool,
    tracker: new DirtyTracker(() => ++seq),
    radius: RADIUS,
    rules: WORLD_RULES,
    pieceTable: () => null,
    counters: { derives: 0, shaderDerives: 0, liquidDerives: 0, gasDerives: 0, staleRefused: 0, deriveChecks: 0, swaps: 0, airDerives: 0, oneValueDerives: 0, cancelledDerives: 0, cutDerives: 0, cutJobs: 0 },
    rings: { apronMs: new SampleRing(), apronBytes: new SampleRing(), deriveUs: new SampleRing(), joinUs: new SampleRing() },
    isResident: (cx, cy, cz) => near(cx) && near(cy) && near(cz),
    coming: () => false,
    lane: () => 'near',
    distance2: (cx, cy, cz) => cx * cx + cy * cy + cz * cz,
    setPart: () => true,
    emit: (e) => {
      if (e.type === 'chunk') events.push(e);
    },
    poke: () => undefined,
  };
  const derives = new SectionDerives(host, 16, () => 100);
  /** What chunk (0, 0, 0) told since the last call, once every job is answered. */
  const told = async (): Promise<ChunkEvent[]> => {
    do {
      derives.request(100);
      for (let i = 0; i < 20; i++) await Promise.resolve();
    } while (running > 0 || derives.deriving > 0);
    return events.splice(0).filter((e) => chunkKey(grid, e.cx, e.cy, e.cz) === chunkKey(grid, 0, 0, 0));
  };
  const cell = (x: number, y: number, z: number) => ({ minX: x, minY: y, minZ: z, maxX: x, maxY: y, maxZ: z });
  return { store, derives, told, cell };
}

/** What each section brought to a surface, as text: its vertices, and its indices from the first of those (`counts`: the draw's `sections`, a surface's numbers from `at` on). */
function cut(s: SurfaceBuffer, counts: Uint32Array, at: 0 | 2): string[] {
  let v = 0;
  let i = 0;
  return Array.from({ length: counts.length / SECTION_COUNTS }, (_, id) => {
    const vertices = counts[id * SECTION_COUNTS + at]!;
    const indices = counts[id * SECTION_COUNTS + at + 1]!;
    const text = `${s.vertices.slice(v * SURFACE_VERTEX_BYTES, (v + vertices) * SURFACE_VERTEX_BYTES).join()}|${Array.from(s.indices.slice(i, i + indices), (x) => x - v).join()}`;
    v += vertices;
    i += indices;
    return text;
  });
}

describe("a chunk's news", () => {
  it('is everything with its first results, then only what is another, where, and in which sections', async () => {
    const w = ground();
    w.derives.chunkLanded(0, 0, 0);
    const [first, ...more] = await w.told();
    expect(more).toEqual([]);
    expect(first!.changed & ALL_DERIVED_PARTS).toBe(ALL_DERIVED_PARTS);
    expect(first!.within).toEqual({ minX: -1, minY: -1, minZ: -1, maxX: 32, maxY: 32, maxZ: 32 });

    // A heap of earth on the ground, in one section (x and z from 16 on: id 6) and in reach of another.
    w.store.setVoxel(22, 5, 18, voxel(1, VOXEL_ROLE.terrain, 9));
    w.derives.invalidate(w.cell(22, 5, 18), 'yes', ALL_DERIVED_PARTS, null);
    const [heap] = await w.told();
    expect(heap!.within).toEqual({ minX: 22 - RADIUS, minY: 5 - RADIUS, minZ: 18 - RADIUS, maxX: 22 + RADIUS, maxY: 5 + RADIUS, maxZ: 18 + RADIUS });
    expect([...heap!.surfaces]).toEqual([[6, MESH_CHANGED.ground]]);
    expect(heap!.changed & (DERIVED_PART.mesh | DERIVED_PART.collision | DERIVED_PART.shader)).toBe(DERIVED_PART.mesh | DERIVED_PART.collision | DERIVED_PART.shader);
    expect(heap!.changed & (MESH_CHANGED.base | DERIVED_PART.liquid | DERIVED_PART.gas)).toBe(0);

    // The wall loses a cell well over the ground: its own surface alone, in the one section that holds it.
    w.store.setVoxel(10, 10, 24, voxel());
    w.derives.invalidate(w.cell(10, 10, 24), 'yes', ALL_DERIVED_PARTS, null);
    const [hole] = await w.told();
    expect([...hole!.surfaces]).toEqual([[2, MESH_CHANGED.base]]);
    expect(hole!.changed & MESH_CHANGED.ground).toBe(0);
    expect(hole!.changed & (DERIVED_PART.mesh | DERIVED_PART.nav | DERIVED_PART.light)).toBe(DERIVED_PART.mesh | DERIVED_PART.nav | DERIVED_PART.light);

    // Derived again with nothing of it another: it is told so.
    w.derives.invalidate(w.cell(10, 10, 24), 'yes', ALL_DERIVED_PARTS, null);
    const [same] = await w.told();
    expect(same!.parts).toBe(ALL_DERIVED_PARTS);
    expect([same!.changed, same!.surfaces.size]).toEqual([0, 0]);
  });

  it('names the shader data alone where a wall was painted, and nothing where it wears that already', async () => {
    const w = ground();
    w.derives.chunkLanded(0, 0, 0);
    await w.told();
    w.store.setVoxel(12, 8, 24, voxel(7, VOXEL_ROLE.wall, SHAPE_FULL));
    w.derives.invalidate(w.cell(12, 8, 24), 'yes', DERIVED_PART.shader, null);
    const [painted] = await w.told();
    expect([painted!.shaderOnly, painted!.changed, painted!.surfaces.size]).toEqual([true, DERIVED_PART.shader, 0]);
    expect(painted!.within.minX).toBeGreaterThanOrEqual(12 - RADIUS);
    w.derives.invalidate(w.cell(12, 8, 24), 'yes', DERIVED_PART.shader, null);
    expect((await w.told()).map((e) => e.changed)).toEqual([0]);
  });

  it('is everything, anywhere in the chunk, once it was wanted for more than cells, however its cells changed after', async () => {
    const w = ground();
    w.derives.chunkLanded(0, 0, 0);
    await w.told();
    w.derives.rederiveChunk(0, 0, 0, w.derives.newGroup());
    w.store.setVoxel(22, 5, 18, voxel(1, VOXEL_ROLE.terrain, 9));
    w.derives.invalidate(w.cell(22, 5, 18), 'yes', ALL_DERIVED_PARTS, null);
    const [all] = await w.told();
    // (Made from other tables, what is drawn from the same bytes may be another piece.)
    expect(all!.within).toEqual({ minX: -1, minY: -1, minZ: -1, maxX: 32, maxY: 32, maxZ: 32 });
    expect(all!.changed).toBe(ALL_DERIVED_PARTS | MESH_CHANGED.ground | MESH_CHANGED.base | MESH_CHANGED.pieces);
  });

  it("names surfaces that stand in for their sections' in the draw sent before", async () => {
    const w = ground();
    w.derives.chunkLanded(0, 0, 0);
    await w.told();
    const cells = new Uint16Array(shaderGridSide(32) ** 3);
    const was = w.derives.joinedDraw(0, 0, 0, cells)!;
    // A heap at the foot of the wall, and the wall loses a cell above it: two sections, by a surface each.
    w.store.setVoxel(22, 5, 18, voxel(1, VOXEL_ROLE.terrain, 9));
    w.store.setVoxel(10, 10, 24, voxel());
    w.derives.invalidate(w.cell(22, 5, 18), 'yes', ALL_DERIVED_PARTS, null);
    w.derives.invalidate(w.cell(10, 10, 24), 'yes', ALL_DERIVED_PARTS, null);
    const [news] = await w.told();
    const changed = joinChangedSurfaces(w.derives.sectionResults(0, 0, 0)!, news!.surfaces)!;
    expect(changed.map((s) => s.id).sort()).toEqual([...news!.surfaces.keys()].sort());
    const now = w.derives.joinedDraw(0, 0, 0, cells)!;
    for (const kind of ['ground', 'base'] as const) {
      const pieces = (d: JoinedDraw): string[] => cut(d[kind], d.sections!, kind === 'ground' ? 0 : 2);
      const put = pieces(was);
      for (const s of changed) if (s[kind] !== undefined) put[s.id] = cut(s[kind], Uint32Array.of(s[kind].vertexCount, s[kind].indices.length, 0, 0), 0)[0]!;
      expect(put, kind).toEqual(pieces(now));
    }
    // Nothing of it is asked for: nothing of it is joined.
    const shader = w.derives.joinedDraw(0, 0, 0, cells, undefined, DERIVED_PART.shader)!;
    expect([shader.ground.vertexCount, shader.base.vertexCount, shader.instances.count, shader.collision.boxes.length, shader.sections]).toEqual([0, 0, 0, 0, undefined]);
    expect([shader.solid, shader.materials]).toEqual([now.solid, now.materials]);
  });
});
