/**
 * The stamped models' cut read from the one mask of the levels drawn: the levels chosen as the streamer chooses them
 * (voxel `chooseLevels`), sent by a real draw batcher as its near cover (`NearCoverWire.levels`), held by the far
 * view's `FarCover` and read by `StampedDrawCut`; the cells drawn where the level does not leave them open (voxel
 * `propCellsOpenAt`, the derive's rule). For every object exactly one of its model and its cells draws, across a
 * level-1 node's edge, with a second focus and with level 0 held back, and where the mesh rings end and the far
 * field's cells take over (walking there and back, chunks kept to the unload ring). What the first near cover finds
 * drawn takes its place at once: before it the world has no mask (cut by distance), never "nothing drawn here" that
 * would fade every model in. Counts, not pixels.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DEFAULT_QUALITY_LEVELS, resolveVoxelWorld } from '@thirdlight/project-model';
import { ChunkDrawBatcher, chooseLevels, chunkGrid, FloatingOrigin, propCellsOpenAt, VOXEL_SIZE_M, worldLevelRings, type ChunkDrawBatch, type ChunkDrawFeed, type DrawnLevels, type LevelNode, type NearCoverWire, type StreamEvent } from '@thirdlight/voxel';

import { RenderGraph } from './render-graph';
import { applyStampedCut, propCellsFromUrl, StampedDrawCut, type VoxelDrawnLevels } from './stamped-draw-cut';
import { FarCover } from './voxel-far-common';
import { drawnLevelsOf } from './voxel-world-draws';
import type { SceneAdapterModels } from './models';

const LOW = DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'low')!;
const WORLD = { world: 'far' };
const DRAW = resolveVoxelWorld(WORLD, LOW).draw;
const grid = chunkGrid(32);
const MAX_LEVEL = 2;
const MODELS = { assets: [{ assetId: 'tree', version: 1, sourceDigest: 'a'.repeat(64), stamped: true }], animation: [] } as unknown as SceneAdapterModels;

/** The level-2 nodes over the ground row round (x, z) metres, `reachM` each way: the level choice's roots. */
function roots(x: number, z: number, reachM: number): LevelNode[] {
  const span = grid.edge * 2 ** MAX_LEVEL * VOXEL_SIZE_M;
  const out: LevelNode[] = [];
  for (let nx = Math.floor((x - reachM) / span); nx <= Math.floor((x + reachM) / span); nx++) for (let nz = Math.floor((z - reachM) / span); nz <= Math.floor((z + reachM) / span); nz++) out.push({ level: MAX_LEVEL, nx, ny: 0, nz });
  return out;
}

/** The page's side of one world: a draw batcher fed the chosen levels, and the far view's cover it sends to. */
function page(): { choose(drawn: DrawnLevels): void; cover: FarCover; levels: VoxelDrawnLevels } {
  let listener: ((e: StreamEvent) => void) | null = null;
  let nodes: LevelNode[] = [];
  const feed = { grid, on: (l: (e: StreamEvent) => void) => void (listener = l), joinedChunk: () => null, setPart: () => true, mips: { lod: { drawn: { drawn: () => true, nodes: () => nodes } }, derivedOf: () => null, seams: { seamOf: () => null }, gpuBytes: 0 } } as unknown as ChunkDrawFeed;
  const cover = new FarCover(grid, new FloatingOrigin({ grid }));
  let flush = (): void => {};
  new ChunkDrawBatcher('far', feed, 16, (b: ChunkDrawBatch) => b.nearCover !== undefined && cover.set(b.nearCover as NearCoverWire), (fn) => (flush = fn));
  return {
    cover,
    choose(drawn) {
      nodes = [...drawn.nodes()];
      listener?.({ type: 'levels', reason: 'swap', added: nodes, removed: [] } as unknown as StreamEvent);
      flush();
    },
    levels: { at: (w, x, y, z) => (w === 'far' ? cover.levelAt(x, y, z) : undefined), version: (w) => (w === 'far' ? cover.version : undefined) },
  };
}

/** A scene with the world and a stand of stamped trees every 4 m over 180 × 80 m, `heightM` tall. */
function stand(heightM: number, levelZeroCut = false): { graph: RenderGraph; cut: StampedDrawCut; trees: Array<[string, number, number]> } {
  const graph = new RenderGraph(new THREE.Scene(), () => false);
  const cut = new StampedDrawCut(levelZeroCut);
  graph.addEntity('world', null);
  cut.realized({ id: 'world', components: { voxelWorld: WORLD } }, 'main');
  const trees: Array<[string, number, number]> = [];
  for (let x = -20; x <= 160; x += 4) for (let z = -40; z <= 40; z += 4) {
    const id = `t${x},${z}`;
    graph.addEntity(id, null);
    graph.world.setLocal(id, [x, 0.25, z], [0, 0, 0, 1], [1, heightM, 1]);
    graph.nodeFor(id)!.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    cut.realized({ id, static: true, components: { model: { asset: { assetId: 'tree' } } } }, 'main');
    trees.push([id, x, z]);
  }
  graph.update();
  return { graph, cut, trees };
}

/** The render graph as the cut talks to it, its cut set handed to `setCut` (fades and kept levels not drawn here). */
function fakeGraph(graph: RenderGraph, setCut: (c: ReadonlySet<string>) => void): never {
  return { world: graph.world, node: (id: string) => graph.node(id), setCutAndFades: (c: ReadonlySet<string> | null) => void (c !== null && setCut(c)), setKeepLastLevel: () => {} } as never;
}

interface Walk {
  readonly detailHeld?: boolean;
  readonly secondFocus?: readonly [number, number];
  readonly heightM?: number;
  readonly levelZeroCut?: boolean;
}

/**
 * Walks the camera 48 m along x across the level-1 node edge at x = 0: at each step the trees drawn by neither and by
 * both once the step's fades are done (the cut looked at again a fade time later, the camera still), and how many
 * were fading when the step was taken.
 */
function walk(w: Walk): Array<{ x: number; neither: number; both: number; models: number; fading: number; levels: Set<string> }> {
  const rings = worldLevelRings({ level0: DRAW.detailM, level1: DRAW.level1M }, DRAW.collisionM, DRAW.levelHysteresisM);
  const chosen = w.detailHeld === true ? { radii: [0, ...rings.radii.slice(1)], hysteresis: rings.hysteresis } : rings;
  const s = stand(w.heightM ?? 20, w.levelZeroCut);
  const p = page();
  let previous: DrawnLevels | null = null;
  const out: Array<{ x: number; neither: number; both: number; models: number; fading: number; levels: Set<string> }> = [];
  // The cut set as the graph holds it (handed over only when it changes).
  let cutSet: ReadonlySet<string> = new Set();
  for (let x = -24; x <= 24; x += 2) {
    const eye = { x: x / VOXEL_SIZE_M, y: 3.4, z: 0 };
    const foci = w.secondFocus === undefined ? [eye] : [eye, { x: w.secondFocus[0] / VOXEL_SIZE_M, y: 3.4, z: w.secondFocus[1] / VOXEL_SIZE_M }];
    const { drawn } = chooseLevels({ grid, maxLevel: MAX_LEVEL, rings: chosen, foci, roots: roots(x, 0, DRAW.meshRingsEndM + 64), ready: () => true, previous, standIns: true });
    previous = drawn;
    p.choose(drawn);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(x, 1.7, 0);
    const now = 10 * (x + 30);
    applyStampedCut(s.cut, fakeGraph(s.graph, (c) => void (cutSet = c)), MODELS, LOW, camera, p.levels, now);
    const fading = s.cut.counts.fading;
    applyStampedCut(s.cut, fakeGraph(s.graph, (c) => void (cutSet = c)), MODELS, LOW, camera, p.levels, now + DRAW.fadeS + 0.01);
    let neither = 0;
    let both = 0;
    let models = 0;
    const levels = new Set<string>();
    for (const [id, tx, tz] of s.trees) {
      const level = p.cover.levelAt(tx, 0.25, tz);
      levels.add(String(level));
      const model = !cutSet.has(id);
      const cells = level === null || !propCellsOpenAt(level, w.levelZeroCut === true ? 1 : DRAW.propCellsLevel);
      if (model) models++;
      if (!model && !cells) neither++;
      if (model && cells) both++;
    }
    out.push({ x, neither, both, models, fading, levels });
  }
  return out;
}

/**
 * Walks the camera 96 m along x towards a stand of 20 m trees from 150 m to 270 m and back, the chunks resident as the
 * streamer keeps them (read within the load ring by their centre, kept to the unload ring) and a node drawn only once
 * every chunk under it is: so the walk crosses the mesh rings' end, where the models end and the far field's cells
 * take over, and the far cover's edge ring, where the far field draws behind the near field. At each step (fades done)
 * the trees drawn by neither, by both outside the edge ring, by both inside it, and by their model. The cells' side is
 * read from what each field draws (the near field from `propCellsLevel` up, the far field where the cover does not hide
 * it), not from the cut's own rule.
 */
function walkToLoadRing(): Array<{ x: number; neither: number; both: number; bothEdge: number; models: number; cellsFar: number }> {
  // The trees stand in the second chunk row of the nodes (a chunk the cover's erosion keeps inside, not its floor).
  const Y = 20;
  const rings = worldLevelRings({ level0: DRAW.detailM, level1: DRAW.level1M }, DRAW.collisionM, DRAW.levelHysteresisM);
  const graph = new RenderGraph(new THREE.Scene(), () => false);
  const cut = new StampedDrawCut();
  graph.addEntity('world', null);
  cut.realized({ id: 'world', components: { voxelWorld: WORLD } }, 'main');
  const trees: Array<[string, number, number]> = [];
  for (let x = 150; x <= 270; x += 4) for (let z = -40; z <= 40; z += 8) {
    const id = `t${x},${z}`;
    graph.addEntity(id, null);
    graph.world.setLocal(id, [x, Y, z], [0, 0, 0, 1], [1, 20, 1]);
    graph.nodeFor(id)!.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    cut.realized({ id, static: true, components: { model: { asset: { assetId: 'tree' } } } }, 'main');
    trees.push([id, x, z]);
  }
  graph.update();
  const p = page();
  const chunkM = grid.edge * VOXEL_SIZE_M;
  const resident = new Set<string>();
  let previous: DrawnLevels | null = null;
  let cutSet: ReadonlySet<string> = new Set();
  const out: Array<{ x: number; neither: number; both: number; bothEdge: number; models: number; cellsFar: number }> = [];
  const xs = [...Array.from({ length: 25 }, (_, i) => i * 4), ...Array.from({ length: 24 }, (_, i) => 92 - i * 4)];
  for (const [step, x] of xs.entries()) {
    // Residency by chunk centre: read within the load ring, kept until past the unload ring.
    const span = Math.ceil(DRAW.unloadM / chunkM) + 1;
    for (let cx = Math.floor(x / chunkM) - span; cx <= Math.floor(x / chunkM) + span; cx++) for (let cz = -span; cz <= span; cz++) {
      const d = Math.hypot((cx + 0.5) * chunkM - x, (cz + 0.5) * chunkM);
      if (d <= DRAW.loadM) resident.add(`${cx},${cz}`);
      else if (d > DRAW.unloadM) resident.delete(`${cx},${cz}`);
    }
    for (const k of [...resident]) {
      const [cx, cz] = k.split(',').map(Number) as [number, number];
      if (Math.hypot((cx + 0.5) * chunkM - x, (cz + 0.5) * chunkM) > DRAW.unloadM) resident.delete(k);
    }
    const ready = (l: number, nx: number, ny: number, nz: number): boolean => {
      if (ny !== 0) return false;
      const n = 2 ** l;
      for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) if (!resident.has(`${nx * n + i},${nz * n + k}`)) return false;
      return true;
    };
    const eye = { x: x / VOXEL_SIZE_M, y: 3.4, z: 0 };
    const { drawn } = chooseLevels({ grid, maxLevel: MAX_LEVEL, rings, foci: [eye], roots: roots(x, 0, DRAW.unloadM + 64), ready, previous, standIns: true });
    previous = drawn;
    p.choose(drawn);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(x, 1.7, 0);
    const now = 10 * (step + 1);
    applyStampedCut(cut, fakeGraph(graph, (c) => void (cutSet = c)), MODELS, LOW, camera, p.levels, now);
    applyStampedCut(cut, fakeGraph(graph, (c) => void (cutSet = c)), MODELS, LOW, camera, p.levels, now + DRAW.fadeS + 0.01);
    const row = { x, neither: 0, both: 0, bothEdge: 0, models: 0, cellsFar: 0 };
    for (const [id, tx, tz] of trees) {
      const level = p.cover.levelAt(tx, Y, tz);
      const model = !cutSet.has(id);
      const near = level !== null && level >= DRAW.propCellsLevel;
      const far = !p.cover.hides([tx - 0.01, Y - 0.01, tz - 0.01], [tx + 0.01, Y + 0.01, tz + 0.01]);
      const cells = near || far;
      if (model) row.models++;
      if (far && level === null) row.cellsFar++;
      if (!model && !cells) row.neither++;
      // Where the near field draws the chunk and the far field draws behind it (the edge ring), both may draw.
      if (model && cells) {
        if (level !== null && far) row.bothEdge++;
        else row.both++;
      }
    }
    out.push(row);
  }
  return out;
}

describe('the stamped models cut by the levels drawn', () => {
  it('draws every tree by exactly one of its model and its cells across a level-1 node edge, with a second focus and with level 0 held back', () => {
    expect(DRAW.propCellsLevel).toBe(3);
    for (const w of [{}, { secondFocus: [60, 50] as const }, { detailHeld: true }]) {
      const steps = walk(w);
      const seen = new Set<string>();
      for (const s of steps) {
        expect([s.neither, s.both], `${JSON.stringify(w)} x ${s.x}`).toEqual([0, 0]);
        for (const l of s.levels) seen.add(l);
      }
      // The walk crosses chunks drawn at level 0 (none while held) and at the mesh rings: the mask, not a circle.
      expect([seen.has('0'), seen.has('1'), seen.has('null')]).toEqual([w.detailHeld !== true, true, false]);
      // A 20 m tree reaches the mesh rings' end: every tree of the stand draws as its model.
      expect(steps.every((s) => s.models === 46 * 21)).toBe(true);
    }
  });

  it('draws every tree by exactly one of its model and its cells where the models end and the far field\'s cells start, at the load ring', () => {
    const steps = walkToLoadRing();
    for (const st of steps) expect([st.neither, st.both], `x ${st.x}`).toEqual([0, 0]);
    // The walk crosses the edge: models and far cells both drawn, their split moving with the camera.
    expect(steps.every((st) => st.models > 0 && st.cellsFar > 0)).toBe(true);
    expect(new Set(steps.map((st) => st.models)).size).toBeGreaterThan(3);
  });

  it('on a world with no mesh rings (baked fine, near-only) cuts at the level-0 edge of the same mask: the far field keeps the cells', () => {
    let listener: ((e: StreamEvent) => void) | null = null;
    const surface = { vertexCount: 3, vertices: new Uint8Array(36), indices: new Uint32Array([0, 1, 2]) };
    const joined = { edge: 32, ground: surface, base: surface, instances: { count: 0, data: new Uint32Array(0) }, solid: 1, side: 34, liquid: null, gas: null };
    // No mip levels: the chunks drawn are level 0, the rest the far field's.
    const feed = { grid, on: (l: (e: StreamEvent) => void) => void (listener = l), joinedChunk: () => joined, setPart: () => true } as unknown as ChunkDrawFeed;
    const cover = new FarCover(grid, new FloatingOrigin({ grid }));
    let flush = (): void => {};
    new ChunkDrawBatcher('far', feed, 16, (b: ChunkDrawBatch) => b.nearCover !== undefined && cover.set(b.nearCover as NearCoverWire), (fn) => (flush = fn));
    // Level 0 over the chunks within 3 of the camera's (16 m chunks: about 48 m).
    for (let cx = -3; cx <= 3; cx++) for (let cz = -3; cz <= 3; cz++) listener!({ type: 'chunk', cx, cy: 0, cz, shaderOnly: false, reliefOnly: false, parts: 0xff } as unknown as StreamEvent);
    flush();
    const s = stand(20);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 1.7, 0);
    let cutSet: ReadonlySet<string> = new Set();
    applyStampedCut(s.cut, fakeGraph(s.graph, (c) => void (cutSet = c)), MODELS, LOW, camera, { at: (_w, x, y, z) => cover.levelAt(x, y, z), version: () => cover.version });
    let models = 0;
    for (const [id, tx, tz] of s.trees) {
      const level = cover.levelAt(tx, 0.25, tz);
      const inside = [tx, tz].every((v) => Math.floor(v / 16) >= -3 && Math.floor(v / 16) <= 3);
      expect(level, id).toBe(inside ? 0 : null);
      // The model on a level-0 chunk, the far field's cells everywhere else: exactly one.
      expect(!cutSet.has(id), id).toBe(level === 0);
      if (level === 0) models++;
    }
    expect(models).toBeGreaterThan(0);
    expect(models).toBeLessThan(s.trees.length);
  });

  it('draws what the first near cover finds at once: no model fades in when a world opens', () => {
    const rings = worldLevelRings({ level0: DRAW.detailM, level1: DRAW.level1M }, DRAW.collisionM, DRAW.levelHysteresisM);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 1.7, 0);
    const opened = (levelsOf: (p: ReturnType<typeof page>) => VoxelDrawnLevels): { before: number; first: { fading: number; fades: number; drawn: number } } => {
      const s = stand(20);
      const p = page();
      const levels = levelsOf(p);
      const cut = (nowS: number, x = 0): void => {
        camera.position.set(x, 1.7, 0);
        applyStampedCut(s.cut, fakeGraph(s.graph, () => undefined), MODELS, LOW, camera, levels, nowS);
      };
      // Frames before the first cover arrives.
      cut(1, -24);
      cut(1.1, -24);
      const before = s.cut.counts.fading;
      let previous: DrawnLevels | null = null;
      const choose = (x: number): void => {
        previous = chooseLevels({ grid, maxLevel: MAX_LEVEL, rings, foci: [{ x: x / VOXEL_SIZE_M, y: 3.4, z: 0 }], roots: roots(x, 0, DRAW.meshRingsEndM + 64), ready: () => true, previous, standIns: true }).drawn;
        p.choose(previous);
      };
      choose(-24);
      // The first cover's frame, then half a fade time on (a fade begun at the cover is under way then).
      cut(2, -24);
      cut(2 + DRAW.fadeS / 2, -24);
      return { before, first: { fading: s.cut.counts.fading, fades: s.cut.fades.size, drawn: s.cut.counts.drawn } };
    };
    // The page's mask (`drawnLevelsOf`): no mask until the far view's cover is sent.
    const page0 = page();
    const mask = drawnLevelsOf((() => ({ farOf: (w: string) => (w === 'far' ? { cover: page0.cover } : undefined) })) as never);
    expect([mask.at('far', 0, 0, 0), mask.version('far')]).toEqual([undefined, undefined]);
    const fixed = opened((p) => drawnLevelsOf((() => ({ farOf: (w: string) => (w === 'far' ? { cover: p.cover } : undefined) })) as never));
    expect(fixed.before).toBe(0);
    expect(fixed.first).toMatchObject({ fading: 0, fades: 0 });
    expect(fixed.first.drawn).toBeGreaterThan(0);
    // The cover read as a mask before it was sent ("nothing drawn here"): every model the first cover finds fades in
    // (a flip after the first cover still fades: stamped-band.test.ts).
    const unsent = opened((p) => ({ at: (w, x, y, z) => (w === 'far' ? p.cover.levelAt(x, y, z) : undefined), version: (w) => (w === 'far' ? p.cover.version : undefined) }));
    expect(unsent.first.fading).toBe(fixed.first.drawn);
  });

  it('ends a small model by its size inside the mesh rings, its cells left out there too, never on level 0', () => {
    const steps = walk({ heightM: 0.5 });
    // Half a metre high: 39 m at low, under the detail ring, so it ends at the detail ring's chunks.
    expect(steps.every((s) => s.both === 0)).toBe(true);
    expect(Math.max(...steps.map((s) => s.neither))).toBeGreaterThan(0);
  });

  it('keeps the cut by distance under the bench switch: the band drawn by neither past the detail ring', () => {
    expect(propCellsFromUrl('?propCells=level0')).toBe(1);
    expect(propCellsFromUrl('?propCells=other')).toBeNull();
    const steps = walk({ levelZeroCut: true });
    expect(Math.max(...steps.map((s) => s.neither))).toBeGreaterThan(0);
    expect(Math.max(...steps.map((s) => s.models))).toBeLessThan(46 * 21);
  });
});
