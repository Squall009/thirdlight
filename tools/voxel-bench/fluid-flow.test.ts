/**
 * Flow (`@thirdlight/voxel` water/flow.ts) on real worlds from the bench generators: a river written by the spline
 * writer flows its curve's way (each top vertex's flow against the curve's own tangent, read independently from the
 * spline's curve); the town's ponds, still and unguided, read exactly zero; a flow guide laid over a pond turns it
 * along the guide inside its band and blends out past it; a fall cut into the cliff world's face gives its point (its
 * place at the lip, its width, its height to the foot) and its face flows down; and the same answer from the liquid
 * part derived in real `worker_threads` workers (the streamer's derive jobs, the field cut to each chunk), from the
 * point form over the cells on the calling thread (the page), and from the runtime's world host (the simulation
 * thread's `flowAt`), streaming the same region files.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { flowFieldOf, splineVoxelDefinition, SplineCurve, type SceneVoxelSpline, type SplineComponent } from '@thirdlight/project-model';
import { VoxelWorldHost, type VoxelHostEvents } from '@thirdlight/runtime';
import {
  bankWetness,
  chunkGrid,
  chunkOfKey,
  createWorldStore,
  deriveFromStore,
  emptyWorldRecord,
  fallPointsIn,
  flowCellsOf,
  FALL_LIP_MS,
  LIQUID_FACE,
  LIQUID_FLOW_STEPS_PER_MS,
  LIQUID_STEPS_PER_CELL,
  liquidFlowAt,
  liquidQuad,
  rewriteInWorld,
  RIVER_SINK_M,
  SPLINE_WRITER,
  valueOf,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WorkerPool,
  wetsAsBank,
  WORLD_RULES,
  type FlowField,
  type LiquidPart,
  type PaletteStore,
  type VoxelStreamer,
} from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RegionSet } from './regions';
import { putVoxel } from './scenes';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from './stream-node';
import { townWorld } from './town';
import { loadAreaCached } from './world-cache';
import { MAT } from './world-kit';
import { cliffWorld } from './worlds';

const grid = chunkGrid(32);
const E = grid.edge;
const S = LIQUID_STEPS_PER_CELL;
const m = VOXEL_SIZE_M;
const C = VOXEL_ROLE;
const WATER = [{ voxel: { id: MAT.water, use: 'liquid' } }];

/** A top face's cell: its world cell, row and height (steps from row 0), and its four corners' flow ((x, z), (x+1, z), (x+1, z+1), (x, z+1)). */
interface Top {
  x: number;
  z: number;
  row: number;
  height: number;
  flow: number[][];
}

/** The top faces of a part whose corner is world cell (ox, oy, oz), a cell each (a merged quad's cells share its one value). */
function topsOf(l: LiquidPart | null | undefined, ox: number, oy: number, oz: number): Top[] {
  const out: Top[] = [];
  for (let k = 0; k < (l?.count ?? 0); k++) {
    const q = liquidQuad(l!, k);
    // The liquid's own tops: one carried under a bank stands over ground, where the point form answers no liquid.
    if (q.face !== LIQUID_FACE.py || q.bank) continue;
    const nx = (q.max[0] - q.min[0]) / S;
    const nz = (q.max[2] - q.min[2]) / S;
    const row = oy + Math.ceil(q.min[1] / S) - 1;
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const flow = nx * nz > 1 ? [0, 1, 2, 3].map(() => [...q.vertices[0]!.flow]) : q.vertices.map((v) => [...v.flow]);
      out.push({ x: ox + q.min[0] / S + i, z: oz + q.min[2] / S + j, row, height: oy * S + q.min[1], flow });
    }
  }
  return out;
}

/** Every top of a store's chunks derived with a field. */
function storeTops(store: PaletteStore, field: FlowField | null): Top[] {
  const out: Top[] = [];
  for (const key of store.chunkKeys()) {
    const { cx, cy, cz } = chunkOfKey(grid, key);
    out.push(...topsOf(deriveFromStore(store, cx, cy, cz, WORLD_RULES, undefined, null, field).liquid, cx * E, cy * E, cz * E));
  }
  return out;
}

/** The highest solid (not air, not liquid) cell of a column, from row 200 down. */
function groundTop(store: PaletteStore, x: number, z: number): number {
  const v = { material: 0, role: 0, shape: 0, wetness: 0 };
  for (let y = 200; y > -200; y--) {
    store.voxelAt(x, y, z, v);
    if (v.material !== 0 && v.role !== C.liquid) return y;
  }
  return -200;
}

/** A river spline (curved), as its scene holds it, at height `y` metres. */
function riverSpline(y: number, flow: SplineComponent['flow']): SplineComponent {
  return {
    points: [
      { at: [12, y, 40] },
      { at: [30, y, 22] },
      { at: [52, y, 46] },
      { at: [76, y, 26] },
      { at: [100, y, 44] },
    ],
    width: 4,
    voxels: { kind: 'river', material: MAT.water, bed: { material: MAT.gravel, depth: 0.5 }, clear: 3 },
    ...(flow !== undefined ? { flow } : {}),
  } as SplineComponent;
}

/** The town (256 cells square) with a river written along `riverSpline` at its ground's lowest height there. */
function townWithRiver(flow: SplineComponent['flow']): { store: PaletteStore; spline: SplineComponent } {
  const store = createWorldStore(grid);
  loadAreaCached(townWorld({ footprint: 256 }).grids[0]!, store, 0, 0, 256, 256);
  let low = Infinity;
  for (let x = 24; x < 200; x += 4) for (let z = 44; z < 92; z += 4) low = Math.min(low, groundTop(store, x, z));
  const spline = riverSpline((low + 1) * m, flow);
  const scene: SceneVoxelSpline = { sceneId: null, entityId: 'river', spline: spline as SceneVoxelSpline['spline'], position: [0, 0, 0], worlds: ['w'] };
  rewriteInWorld(SPLINE_WRITER, store, emptyWorldRecord(grid), splineVoxelDefinition(scene, [])!);
  return { store, spline };
}

const angle = (ax: number, az: number, bx: number, bz: number): number => (Math.acos(Math.max(-1, Math.min(1, (ax * bx + az * bz) / (Math.hypot(ax, az) * Math.hypot(bx, bz))))) * 180) / Math.PI;

/** The town's tops of its first pond (the chunk holding most tops; the pond's cells joined by side), still. */
function firstPond(tops: readonly Top[]): Top[] {
  const at = new Map(tops.map((t) => [`${t.x},${t.z}`, t]));
  const seen = new Set<string>();
  const start = tops[0]!;
  const out: Top[] = [];
  const q = [start];
  seen.add(`${start.x},${start.z}`);
  while (q.length > 0) {
    const t = q.pop()!;
    out.push(t);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const k = `${t.x + dx!},${t.z + dz!}`;
      const n = at.get(k);
      if (n === undefined || seen.has(k) || n.row !== t.row) continue;
      seen.add(k);
      q.push(n);
    }
  }
  return out;
}

describe('flow on real worlds', () => {
  it('a river written by the spline writer flows along its curve: every top vertex inside its band within 5° of the curve\'s tangent (half a step of 16 in a component is up to 2.5°, the 0.25 m chords about 1°) at the guide\'s speed', { timeout: 120_000 }, () => {
    const { store, spline } = townWithRiver({ speed: 2 });
    const field = flowFieldOf([{ components: { spline, transform: { position: [0, 0, 0] } } }], WATER);
    expect(field.guides.length).toBe(1);
    const curve = SplineCurve.of(spline, [0, 0, 0]);
    let inside = 0;
    let band = 0;
    for (const t of storeTops(store, field)) {
      [[t.x, t.z], [t.x + 1, t.z], [t.x + 1, t.z + 1], [t.x, t.z + 1]].forEach(([cx, cz], q) => {
        const f = t.flow[q]!;
        const px = cx! * m;
        const pz = cz! * m;
        const near = curve.nearest(px, (t.height / S) * m, pz, true);
        const frame = curve.frameAt(near.distance);
        // Past the curve's ends the band is cut square: nothing to compare there.
        if (near.distance <= 0.5 || near.distance >= curve.length - 0.5) return;
        expect(f[1], 'a surface flows level').toBe(0);
        if (near.offset <= 2 - 0.3) {
          expect(angle(f[0]!, f[2]!, frame.tx, frame.tz), `flow at ${px},${pz}`).toBeLessThan(5);
          expect(Math.abs(Math.hypot(f[0]!, f[2]!) - 2 * LIQUID_FLOW_STEPS_PER_MS), `speed at ${px},${pz}`).toBeLessThanOrEqual(1);
          inside++;
        } else if (Math.hypot(f[0]!, f[2]!) > 0) {
          expect(angle(f[0]!, f[2]!, frame.tx, frame.tz), `flow at the band's edge ${px},${pz}`).toBeLessThan(10);
          band++;
        }
      });
    }
    console.log(JSON.stringify({ river: { inside, band } }));
    expect(inside).toBeGreaterThan(400);
  });

  it('a river\'s writer wets its banks: the ground within a cell past its half width, most at its surface and fading up a metre', { timeout: 120_000 }, () => {
    const { store, spline } = townWithRiver({ speed: 2 });
    const curve = SplineCurve.of(spline, [0, 0, 0]);
    const v = { material: 0, role: 0, shape: 0, wetness: 0 };
    let checked = 0;
    for (let x = 0; x < 256; x++) for (let z = 0; z < 140; z++) {
      const near = curve.nearest((x + 0.5) * m, 0, (z + 0.5) * m, true);
      if (near.offset <= 2.05 || near.offset >= 2.45 || near.distance <= 0.5 || near.distance >= curve.length - 0.5) continue;
      const from = Math.floor((near.y - RIVER_SINK_M) / m);
      for (let r = from; r < from + 4; r++) {
        store.voxelAt(x, r, z, v);
        if (!wetsAsBank(valueOf(v))) continue;
        // Wet from the water's surface, which lies under the course.
        expect(v.wetness, `bank at ${x},${r},${z}`).toBe(bankWetness(r * m - (near.y - RIVER_SINK_M)));
        checked++;
      }
    }
    console.log(JSON.stringify({ riverBank: checked }));
    expect(checked).toBeGreaterThan(200);
  });

  it('the town\'s ponds, still and unguided, read exactly zero at every vertex; a guide laid over one turns it along the guide inside its band and blends out past it', { timeout: 120_000 }, () => {
    const store = createWorldStore(grid);
    loadAreaCached(townWorld({ footprint: 256 }).grids[0]!, store, 0, 0, 256, 256);
    const still = storeTops(store, null);
    expect(still.length).toBeGreaterThan(500);
    for (const t of still) for (const f of t.flow) expect(f, `pond top ${t.x},${t.z}`).toEqual([0, 0, 0]);
    // A guide straight across the first pond along +x through its middle, 2 m wide, blending out over 1 m.
    const pond = firstPond(still);
    const z0 = Math.round(pond.reduce((a, t) => a + t.z, 0) / pond.length);
    const xs = pond.map((t) => t.x);
    const y = (pond[0]!.height / S) * m;
    const guide: SplineComponent = { points: [{ at: [(Math.min(...xs) - 4) * m, y, z0 * m] }, { at: [(Math.max(...xs) + 5) * m, y, z0 * m] }], width: 2, flow: { speed: 1, falloff: 1 } };
    const field = flowFieldOf([{ components: { spline: guide, transform: { position: [0, 0, 0] } } }], WATER);
    const turned = new Map(storeTops(store, field).map((t) => [`${t.x},${t.z},${t.row}`, t]));
    let along = 0;
    let blended = 0;
    let rest = 0;
    for (const t of pond) {
      const g = turned.get(`${t.x},${t.z},${t.row}`)!;
      [t.z, t.z, t.z + 1, t.z + 1].forEach((cz, q) => {
        const d = Math.abs(cz - z0) * m;
        const f = g.flow[q]!;
        if (d <= 1) {
          expect(f, `inside the band at ${t.x},${cz}`).toEqual([LIQUID_FLOW_STEPS_PER_MS, 0, 0]);
          along++;
        } else if (d < 2) {
          expect(f[0]!).toBeGreaterThan(0);
          expect(f[0]!).toBeLessThan(LIQUID_FLOW_STEPS_PER_MS);
          expect(f[2]).toBe(0);
          blended++;
        } else {
          expect(f, `past the falloff at ${t.x},${cz}`).toEqual([0, 0, 0]);
          rest++;
        }
      });
    }
    console.log(JSON.stringify({ pond: pond.length, along, blended, rest }));
    expect(along).toBeGreaterThan(20);
    expect(blended).toBeGreaterThan(4);
    expect(rest).toBeGreaterThan(20);
  });

  it('a fall cut into the cliff\'s face gives its point at the lip (place, width, height to the foot) and its face flows out and down', { timeout: 120_000 }, () => {
    const store = createWorldStore(grid);
    loadAreaCached(cliffWorld({ footprint: 256 }).grids[0]!, store, -64, -64, 64, 64);
    // Along z 0 … 7 the plateau (high, smaller x) ends at its edge column; the face is cut straight at the lowest edge.
    const Z0 = 0;
    const W = 8;
    const edge: number[] = [];
    for (let z = Z0; z < Z0 + W; z++) {
      let x = -60;
      while (groundTop(store, x + 1, z) > 30) x++;
      edge.push(x);
    }
    const lip = Math.min(...edge);
    const foot = groundTop(store, Math.max(...edge) + 3, Z0);
    let top = Infinity;
    for (let z = Z0; z < Z0 + W; z++) for (let x = lip - 6; x <= lip; x++) top = Math.min(top, groundTop(store, x, z));
    const air = { material: 0, role: 0, shape: 0, wetness: 0 };
    for (let z = Z0 - 1; z <= Z0 + W; z++) {
      // The face cut straight: the plateau past the lip taken down to the foot's ground.
      for (let x = lip + 1; x <= Math.max(...edge) + 2; x++) for (let y = foot + 1; y <= top + 8; y++) store.setVoxel(x, y, z, air);
      if (z < Z0 || z >= Z0 + W) {
        // The pool's two ends walled whatever the plateau's noise left there.
        for (let x = lip - 7; x <= lip; x++) for (let y = top - 3; y <= top + 1; y++) putVoxel(store, x, y, z, MAT.rock, C.terrain);
        continue;
      }
      // A pool on the plateau at the lip: two full rows under its top (the ground's, made level), air over it.
      for (let y = top - 3; y <= top + 1; y++) putVoxel(store, lip - 7, y, z, MAT.rock, C.terrain);
      for (let x = lip - 6; x <= lip; x++) {
        for (let y = top - 1; y <= top + 8; y++) store.setVoxel(x, y, z, air);
        putVoxel(store, x, top - 2, z, MAT.water, C.liquid);
        putVoxel(store, x, top - 1, z, MAT.water, C.liquid);
      }
    }
    const cells = flowCellsOf((x, y, z) => valueOf(store.voxelAt(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 })));
    const points = fallPointsIn(cells, null, { minX: lip - 8, maxX: lip + 2, minY: top - 4, maxY: top + 2, minZ: Z0 - 2, maxZ: Z0 + W + 1 });
    console.log(JSON.stringify({ lip, top, foot, points }));
    expect(points.length).toBe(1);
    const p = points[0]!;
    expect(p.normal).toEqual([1, 0]);
    expect(p.at).toEqual([(lip + 1) * m, top * m, (Z0 + W / 2) * m]);
    expect(p.width).toBe(W * m);
    let drop = 0;
    for (let z = Z0; z < Z0 + W; z++) drop += (top - groundTop(store, lip + 1, z) - 1) * m;
    expect(p.height).toBeCloseTo(drop / W, 6);
    expect(p.speed).toBeCloseTo(Math.sqrt(FALL_LIP_MS ** 2 + 2 * 9.81 * p.height), 6);
    expect(p.height).toBeGreaterThan(10);
    // The lip's faces toward +x: out over the lip and down, faster at the face's foot than at its top.
    const { cx, cy, cz } = { cx: Math.floor(lip / E), cy: Math.floor((top - 1) / E), cz: Math.floor(Z0 / E) };
    const part = deriveFromStore(store, cx, cy, cz, WORLD_RULES).liquid!;
    let faces = 0;
    for (let k = 0; k < part.count; k++) {
      const q = liquidQuad(part, k);
      if (q.face !== LIQUID_FACE.px || q.min[0] / S + cx * E !== lip + 1) continue;
      const [a, , c] = q.vertices;
      expect(a!.flow[0]).toBe(FALL_LIP_MS * LIQUID_FLOW_STEPS_PER_MS);
      expect(c!.flow[1]).toBe(-FALL_LIP_MS * LIQUID_FLOW_STEPS_PER_MS);
      expect(a!.flow[1]).toBeLessThan(c!.flow[1]!);
      faces++;
    }
    expect(faces).toBe(2 * W);
  });
});

describe('the same flow on the page, in a worker and on the simulation thread', () => {
  let dir = '';
  let workerFile = '';
  let store: PaletteStore;
  let field: FlowField;

  beforeAll(async () => {
    mkdirSync(join(REPO, 'dist', 'voxel-bench'), { recursive: true });
    dir = mkdtempSync(join(REPO, 'dist', 'voxel-bench', 'fluid-flow-'));
    workerFile = await bundleWorker('stream-worker-node', join(REPO, 'dist', 'voxel-bench', `stream-worker-flow-${process.pid}.mjs`));
    const river = townWithRiver({ speed: 1.5, width: 2, falloff: 2 });
    store = river.store;
    field = flowFieldOf([{ components: { spline: river.spline, transform: { position: [0, 0, 0] } } }], [{ voxel: { id: MAT.water, use: 'liquid', fluid: { flow: { speedScale: 1.25 } } } }]);
    const set = new RegionSet(store, 'stacked', 512, TEST_WORLD_ID);
    for (const [name, b] of set.allFiles()) writeFileSync(join(dir, name), b);
  }, 120_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(workerFile, { force: true });
  });

  it('answers each river and pond top cell alike from the liquid part derived in real workers, the point form over the cells here, and the world host\'s flowAt', { timeout: 120_000 }, async () => {
    const disk = new DiskRegions(dir);
    let streamer: VoxelStreamer | null = null;
    const events: VoxelHostEvents = { changed: () => undefined, answered: () => undefined, nextWait: () => 0, saved: () => undefined, nextSave: () => 0, mismatch: () => undefined, pathAnswered: () => undefined, reachAnswered: () => undefined, nextQuery: () => 0, warn: (msg) => console.warn(msg) };
    const pool = new WorkerPool({ size: 2, create: () => nodePoolWorker(workerFile), timeoutMs: 60_000, maxQueued: 512 });
    const host = new VoxelWorldHost(
      { world: 'w', ring: { loadRadius: 40, loadHeight: 24 }, collision: { radius: 8, height: 8 } } as never,
      null,
      { open: async () => ({ grid, worldId: TEST_WORLD_ID, source: disk.source(grid, 'stacked', 512), pool, present: (s) => (streamer = s) }) },
      undefined,
      events,
      () => 0,
    );
    try {
      host.setFlow(field);
      const at: [number, number, number] = [28, groundTop(store, 56, 32) * m, 16];
      for (let i = 0; i < 200 && streamer === null; i++) {
        host.step({ stream: [at], collide: [] });
        await new Promise((d) => setTimeout(d, 5));
      }
      expect(streamer).not.toBeNull();
      host.step({ stream: [at], collide: [] });
      await streamer!.settle();
      const page = flowCellsOf((x, y, z) => valueOf(store.voxelAt(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 })));
      let compared = 0;
      let moving = 0;
      for (const d of streamer!.derivedChunks()) {
        const a = d.result.assembly;
        const l = a?.liquid;
        if (l == null || a!.level !== 0) continue;
        const se = a!.edge;
        for (const t of topsOf(l, d.cx * se, d.cy * se, d.cz * se)) {
          // The worker's: the cell's four vertices blended at its middle, as the point form blends its corners.
          const q = t.flow;
          const blend = (a: number): number => ((q[0]![a]! * 0.5 + q[1]![a]! * 0.5) * 0.5 + (q[3]![a]! * 0.5 + q[2]![a]! * 0.5) * 0.5) / LIQUID_FLOW_STEPS_PER_MS;
          const worker = [blend(0), blend(1), blend(2)];
          const p = [(t.x + 0.5) * m, (t.row + 0.25) * m, (t.z + 0.5) * m] as const;
          const here = liquidFlowAt(page, field, ...p);
          const sim = host.flowAt(...p);
          expect(here?.flow, `page at ${p.join(',')}`).toEqual(worker);
          expect(sim?.flow, `simulation at ${p.join(',')}`).toEqual(worker);
          compared++;
          if (worker.some((v) => v !== 0)) moving++;
        }
      }
      console.log(JSON.stringify({ compared, moving }));
      expect(compared).toBeGreaterThan(300);
      expect(moving).toBeGreaterThan(100);
    } finally {
      host.dispose();
      await disk.close();
    }
  });
});
