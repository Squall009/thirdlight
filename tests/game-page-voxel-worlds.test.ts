/**
 * A page's voxel worlds in the pictures of a split screen: draws of their own, fed by the one simulation's batches
 * (real chunks through the real draws), given to a picture that comes later as they are, and answering the simulation
 * as one page.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { pageVoxelWorlds } from '../packages/game-host/src/page-voxel-worlds';
import type { SimWorkerHandle } from '../packages/game-host/src/sim-protocol';
import type { VoxelCoverTable } from '../packages/runtime/src/index';
import type { SceneAdapter, VoxelGridRenderer } from '../packages/three-adapter/src/index';
import { buildApron, chunkGrid, createWorldStore, deriveSectionsWithApron, jobRadius, joinSectionsForDraw, PLACEHOLDER_RULES, shaderGridSide, VOXEL_ROLE, type ChunkDrawBatch, type FarSeenWire, type NearCoverWire, type ViewPartWire } from '../packages/voxel/src/index';

const GRID = chunkGrid(32);
const SECTION = 16;

/** A floor's chunk as a batch draws it. */
const FLOOR = ((): Omit<ChunkDrawBatch['chunks'][number], 'cx' | 'cy' | 'cz' | 'kind'> => {
  const s = createWorldStore(GRID);
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 3; y++) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  const cells = new Uint16Array(shaderGridSide(GRID.edge) ** 3);
  const sections = deriveSectionsWithApron(GRID, PLACEHOLDER_RULES, buildApron(s, 0, 0, 0, jobRadius(PLACEHOLDER_RULES)), (out) => s.exportChunk(0, 0, 0, out), SECTION, Array.from({ length: (GRID.edge / SECTION) ** 3 }, (_, i) => i));
  const d = joinSectionsForDraw(GRID.edge, SECTION, sections.map((r) => r.assembly), cells);
  return { ground: d.ground, base: d.base, instances: d.instances, solid: d.solid, ...(d.solid < 0 ? { cells } : {}) };
})();
const floor = (cx: number): ChunkDrawBatch['chunks'][number] => ({ kind: 'draw', cx, cy: 0, cz: 0, ...FLOOR });
const NEAR: NearCoverWire = { min: [0, 0, 0], size: [1, 1, 1], cells: new Uint8Array(1), levels: new Uint8Array(1) };

/** A picture as the worlds' draws find it: a scene, and a renderer that can draw. */
function picture() {
  const scene = new THREE.Scene();
  const renderer = { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined } as VoxelGridRenderer;
  const adapter = { threeScene: () => scene, rendererStarting: () => false, currentRenderer: () => renderer } as unknown as SceneAdapter;
  return { adapter, roots: () => scene.children.filter((c) => c.name.startsWith('voxel-world ')).map((c) => c.name.slice(12)).sort() };
}

/** A page of a split screen whose simulation's messages the test sends; `told` is what the simulation hears. */
function page() {
  const told: Record<string, unknown>[] = [];
  let deliver: (m: unknown) => void = () => undefined;
  const first = picture();
  const worlds = pageVoxelWorlds({
    voxels: { root: 'voxels', ports: () => ({}) as never },
    adapter: () => first.adapter,
    kits: { records: [], seed: 0, bytes: async () => null, loader: () => ({}) as never, texture: async () => null as never, materials: [] },
    qualityLevels: [],
    materials: [],
    cover: { materials: [], dressings: [] } as unknown as VoxelCoverTable,
    stampedModels: [],
    textures: { file: async () => null as never, edge: () => null },
    startLevel: undefined,
    split: true,
  });
  worlds.worker({ post: (m: Record<string, unknown>) => told.push(m), listen: (fn: (m: unknown) => void) => void (deliver = fn), terminate: () => undefined } as unknown as SimWorkerHandle)!.listen(() => undefined);
  worlds.adapterReady();
  return {
    worlds,
    first,
    told: (t: string) => told.filter((m) => m['t'] === t),
    give: (more: Partial<ChunkDrawBatch>): void => deliver({ t: 'voxels', batch: { world: 'w', edge: GRID.edge, chunks: [], swaps: [], sentAt: 0, joinMs: 0, ...more } }),
    answer: (n: number): void => deliver({ t: 'voxels.again', n }),
    /** Somebody joins: a picture of their own. */
    join(view = 'player-2') {
      const p = picture();
      let made: SceneAdapter | null = null;
      const own = worlds.beside(view, () => made, () => [8, 0, 8]);
      made = p.adapter;
      own.adapterReady();
      return { ...p, ...own };
    },
  };
}

const chunksOf = (draws: { stats(): { worlds: Record<string, { chunks: number }> } }): Record<string, number> => Object.fromEntries(Object.entries(draws.stats().worlds).map(([w, s]) => [w, s.chunks]));

describe('the voxel worlds in the pictures of a split screen', () => {
  it('are given to one that joins as the first draws them, and both draw what comes from then on', () => {
    const p = page();
    p.give({ chunks: [floor(0), floor(1), floor(2)] });
    p.give({ chunks: [{ kind: 'remove', cx: 1, cy: 0, cz: 0 }] });
    p.give({ world: 'gone', chunks: [floor(0)] });
    p.give({ world: 'gone', closed: true });
    const friend = p.join();
    expect(chunksOf(p.worlds.draws)).toEqual({ w: 2 });
    expect(chunksOf(friend.draws)).toEqual({ w: 2 });
    expect([p.first.roots(), friend.roots()]).toEqual([['w'], ['w']]);
    p.give({ chunks: [floor(3)] });
    expect([chunksOf(p.worlds.draws), chunksOf(friend.draws)]).toEqual([{ w: 3 }, { w: 3 }]);
    // They leave: their picture's draws go, the first one's go on.
    friend.close();
    p.give({ chunks: [floor(4)] });
    expect([p.first.roots(), friend.roots()]).toEqual([['w'], []]);
    expect(chunksOf(p.worlds.draws)).toEqual({ w: 4 });
    p.worlds.dispose();
  });

  it('count what they hold in every picture that draws it', () => {
    const p = page();
    p.give({ chunks: [floor(0), floor(1)] });
    p.give({ chunks: [{ kind: 'remove', cx: 0, cy: 0, cz: 0 }] });
    const last = (): number[] => p.told('voxels.drawn').at(-1)!['bytes'] as number[];
    const [one] = (p.told('voxels.drawn')[0]!['bytes'] as number[]).slice(3);
    expect(one).toBeGreaterThan(0);
    const friend = p.join();
    // Told again of what is drawn: all of it is there twice.
    expect(last()).toEqual([1, 0, 0, 2 * one!]);
    p.give({ chunks: [floor(5)] });
    expect(last()).toEqual([5, 0, 0, 2 * one!]);
    friend.close();
    expect(last()).toEqual([1, 0, 0, one, 5, 0, 0, one]);
    p.worlds.dispose();
  });

  it('draw each the ground round its own player, and hold no more of it than they draw', () => {
    const p = page();
    const near = (view: string, chunk: number, more = {}): ViewPartWire => ({ view, at: [chunk * 32 + 16, 16], reach: 40, ...more });
    p.give({ chunks: [0, 1, 2, 3, 20, 21].map(floor), nearCover: NEAR });
    const friend = p.join();
    const held = (): unknown[] => [chunksOf(p.worlds.draws), chunksOf(friend.draws)];
    expect(held()).toEqual([{ w: 6 }, { w: 6 }]);
    /** The bytes last told of each chunk since `from`, in chunks' bytes. */
    const one = (p.told('voxels.drawn')[0]!['bytes'] as number[])[3]!;
    const bytes = (from: number): Record<string, number> => Object.fromEntries(p.told('voxels.drawn').slice(from).flatMap((m) => ((b) => Array.from({ length: b.length / 4 }, (_, i) => [b[4 * i], b[4 * i + 3]! / one]))(m['bytes'] as number[])));
    expect(bytes(0)).toEqual({ 0: 2, 1: 2, 2: 2, 3: 2, 20: 2, 21: 2 });
    let from = p.told('voxels.drawn').length;
    p.give({ parts: [near('main', 0, { nearCover: NEAR }), near('player-2', 20, { nearCover: NEAR })] });
    expect(held()).toEqual([{ w: 2 }, { w: 2 }]);
    // (Two chunks neither draws stay loaded, for a character's feet: nothing of them is on the GPU.)
    expect(bytes(from)).toEqual({ 0: 1, 1: 1, 2: 0, 3: 0, 20: 1, 21: 1 });
    expect(friend.nearSettled()).toBe(true);
    // The friend walks back to the first: what both see is drawn by both, given by the page alone.
    from = p.told('voxels.drawn').length;
    p.give({ parts: [near('main', 0), near('player-2', 1)] });
    expect(held()).toEqual([{ w: 2 }, { w: 3 }]);
    expect(bytes(from)).toEqual({ 0: 2, 1: 2, 2: 1, 20: 0, 21: 0 });
    // What comes and goes there reaches who draws it.
    p.give({ chunks: [{ kind: 'remove', cx: 0, cy: 0, cz: 0 }, floor(2)] });
    expect(held()).toEqual([{ w: 1 }, { w: 2 }]);
    // Somebody else joins, far off: their picture begins with the ground round them.
    p.give({ parts: [near('main', 0), near('player-2', 1), near('player-3', 21)] });
    expect(chunksOf(p.join('player-3').draws)).toEqual({ w: 2 });
    p.worlds.dispose();
  });

  it('say as one page what was seen of the far field', () => {
    const p = page();
    const friend = p.join();
    const saw = (draws: typeof friend.draws, round: number, farSeq: number, node: number): void => draws['opts'].farSeen!('w', { round, farSeq, nodes: [2, node, 0, 0, 10, 5] });
    const last = (): FarSeenWire => p.told('voxels.farSeen').at(-1)!['seen'] as FarSeenWire;
    saw(p.worlds.draws, 40, 3, 7);
    expect(last()).toEqual({ round: 1, farSeq: 3, nodes: [2, 7, 0, 0, 10, 5] });
    saw(friend.draws, 1, 2, 9);
    expect(last()).toEqual({ round: 2, farSeq: 3, nodes: [2, 7, 0, 0, 10, 5, 2, 9, 0, 0, 10, 5] });
    friend.close();
    saw(p.worlds.draws, 41, 4, 7);
    expect(last()).toEqual({ round: 3, farSeq: 4, nodes: [2, 7, 0, 0, 10, 5] });
    p.worlds.dispose();
  });

  it('go from every picture with a lost graphics device, are asked for once, and come back to every picture', () => {
    const p = page();
    p.give({ chunks: [floor(0), floor(1)], nearCover: NEAR });
    const friend = p.join();
    p.worlds.renderer('lost');
    expect([p.first.roots(), friend.roots()]).toEqual([[], []]);
    // Somebody else comes just then.
    const late = p.join();
    expect(late.roots()).toEqual([]);
    p.worlds.renderer('ready');
    expect(p.told('voxels.again')).toEqual([{ t: 'voxels.again', n: 1 }]);
    // Still a change of the draws that went.
    p.give({ chunks: [floor(2)] });
    expect([p.first.roots(), friend.roots(), late.roots()]).toEqual([[], [], []]);
    expect(p.worlds.whole()).toBe(false);
    p.answer(1);
    p.give({ chunks: [floor(0)], nearCover: NEAR });
    expect([p.worlds.draws, friend.draws, late.draws].map(chunksOf)).toEqual([{ w: 1 }, { w: 1 }, { w: 1 }]);
    // Whoever joins now finds what was sent since, and nothing of before.
    expect(chunksOf(p.join().draws)).toEqual({ w: 1 });
    p.worlds.dispose();
  });

  it('a picture is settled with the ground round its player whole', () => {
    const p = page();
    p.give({ chunks: [floor(0)] });
    p.give({ world: 'ship#2', chunks: [floor(0)] });
    p.give({ nearCover: NEAR });
    let made: SceneAdapter | null = null;
    const own = p.worlds.beside('player-2', () => made, () => null);
    expect(own.nearSettled()).toBe(false);
    made = picture().adapter;
    own.adapterReady();
    expect(own.nearSettled()).toBe(true);
    p.worlds.dispose();
  });
});
