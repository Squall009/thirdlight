/**
 * A page's voxel worlds where several players look at them on one screen: drawn once in the page's one scene, fed by the
 * simulation's batches (real chunks through the real draws), and answering the simulation.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { pageVoxelWorlds } from '../packages/game-host/src/page-voxel-worlds';
import type { SimWorkerHandle } from '../packages/game-host/src/sim-protocol';
import type { VoxelCoverTable } from '../packages/runtime/src/index';
import { frameArbiter } from '../packages/shared/src/index';
import type { SceneAdapter, VoxelGridRenderer } from '../packages/three-adapter/src/index';
import { seesAsView } from '../packages/three-adapter/src/view-hidden';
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

/** A page of a split screen whose simulation's messages the test sends; `told` is what the simulation hears. */
function page() {
  const scene = new THREE.Scene();
  const renderer = { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined } as VoxelGridRenderer;
  const adapter = { threeScene: () => scene, rendererStarting: () => false, currentRenderer: () => renderer } as unknown as SceneAdapter;
  const told: Record<string, unknown>[] = [];
  let deliver: (m: unknown) => void = () => undefined;
  const worlds = pageVoxelWorlds({
    voxels: { root: 'voxels', ports: () => ({}) as never },
    adapter: () => adapter,
    kits: { records: [], seed: 0, bytes: async () => null, loader: () => ({}) as never, texture: async () => null as never, materials: [] },
    qualityLevels: [],
    materials: [],
    cover: { materials: [], dressings: [] } as unknown as VoxelCoverTable,
    stampedModels: [],
    textures: { file: async () => null as never, edge: () => null },
    startLevel: undefined,
  });
  worlds.worker({ post: (m: Record<string, unknown>) => told.push(m), listen: (fn: (m: unknown) => void) => void (deliver = fn), terminate: () => undefined } as unknown as SimWorkerHandle)!.listen(() => undefined);
  worlds.adapterReady();
  const pictures = ['main', 'player-2'].map((name, slot) => {
    const camera = new THREE.PerspectiveCamera();
    seesAsView(camera, slot);
    return { slot, name, camera };
  });
  return {
    worlds,
    told: (t: string) => told.filter((m) => m['t'] === t),
    give: (more: Partial<ChunkDrawBatch>): void => deliver({ t: 'voxels', batch: { world: 'w', edge: GRID.edge, chunks: [], swaps: [], sentAt: 0, joinMs: 0, ...more } }),
    answer: (n: number): void => deliver({ t: 'voxels.again', n }),
    roots: () => scene.children.filter((c) => c.name.startsWith('voxel-world ')).map((c) => c.name.slice(12)).sort(),
    chunks: () => Object.fromEntries(Object.entries(worlds.draws.stats().worlds).map(([w, d]) => [w, d.chunks])),
    /** The page draws so many players' pictures from now on. */
    show: (players: number): void => worlds.draws.pictures.seen(pictures.slice(0, players)),
    /** The columns of chunks whose ground the picture of a player shows. */
    shows(player: number): number[] {
      const { camera } = pictures[player]!;
      const out = new Set<number>();
      scene.traverse((o) => {
        const at = /^voxel-chunk (-?\d+),/.exec(o.name);
        if (at !== null) o.traverseVisible((d) => (d as THREE.Mesh).isMesh === true && d.layers.test(camera.layers) && out.add(Number(at[1])));
      });
      return [...out].sort((a, b) => a - b);
    },
  };
}

describe('the voxel worlds of a page with several players', () => {
  it('are there once, and the simulation is told of them once, however many pictures show them', () => {
    const p = page();
    p.give({ chunks: [floor(0), floor(1), floor(2)] });
    p.give({ chunks: [{ kind: 'remove', cx: 1, cy: 0, cz: 0 }] });
    p.give({ world: 'gone', chunks: [floor(0)] });
    p.give({ world: 'gone', closed: true });
    expect([p.chunks(), p.roots()]).toEqual([{ w: 2 }, ['w']]);
    const bytes = p.told('voxels.drawn').map((m) => m['bytes'] as number[]);
    const [one] = bytes[0]!.slice(3);
    expect(one).toBeGreaterThan(0);
    // Somebody joins, and leaves again: nothing is made or let go for it.
    p.show(2);
    expect([p.chunks(), p.roots(), p.told('voxels.drawn').length]).toEqual([{ w: 2 }, ['w'], bytes.length]);
    p.give({ chunks: [floor(5)] });
    expect(p.told('voxels.drawn').at(-1)!['bytes']).toEqual([5, 0, 0, one]);
    p.show(1);
    expect(p.chunks()).toEqual({ w: 3 });
    p.worlds.dispose();
  });

  it('show each picture the ground round its own player', () => {
    const p = page();
    const near = (view: string, chunk: number, more = {}): ViewPartWire => ({ view, at: [chunk * 32 + 16, 16], reach: 40, ...more });
    p.give({ chunks: [0, 1, 2, 20, 21].map(floor), nearCover: NEAR });
    p.show(2);
    expect([p.shows(0), p.shows(1), p.worlds.draws.nearSettled()]).toEqual([[0, 1, 2, 20, 21], [0, 1, 2, 20, 21], false]);
    p.give({ parts: [near('main', 0, { nearCover: NEAR }), near('player-2', 20, { nearCover: NEAR })] });
    expect([p.shows(0), p.shows(1), p.worlds.draws.nearSettled()]).toEqual([[0, 1], [20, 21], true]);
    // The friend walks up to the first: both show what lies near both.
    p.give({ parts: [near('main', 0), near('player-2', 1)] });
    expect([p.shows(0), p.shows(1)]).toEqual([[0, 1], [0, 1, 2]]);
    p.give({ chunks: [{ kind: 'remove', cx: 0, cy: 0, cz: 0 }, floor(1)] });
    expect([p.shows(0), p.shows(1)]).toEqual([[1], [1, 2]]);
    p.worlds.dispose();
  });

  it('go with a lost graphics device, are asked for once, and come back as they are then', () => {
    const p = page();
    p.give({ chunks: [floor(0), floor(1)], nearCover: NEAR });
    p.show(2);
    p.worlds.renderer('lost');
    expect(p.roots()).toEqual([]);
    p.worlds.renderer('ready');
    expect(p.told('voxels.again')).toEqual([{ t: 'voxels.again', n: 1 }]);
    // Still a change of the draws that went.
    p.give({ chunks: [floor(2)] });
    expect([p.roots(), p.worlds.whole()]).toEqual([[], false]);
    p.answer(1);
    p.give({ chunks: [floor(0)], nearCover: NEAR });
    expect([p.roots(), p.chunks()]).toEqual([['w'], { w: 1 }]);
    p.worlds.dispose();
  });

  it('say whether somebody looks at a picture: from the first one shown, not while a loading screen hides it', () => {
    const p = page();
    const playing = (): unknown[] => p.told('voxels.playing').map((m) => m['on']);
    try {
      frameArbiter.cover(true);
      frameArbiter.cover(false);
      expect(playing()).not.toContain(true);
      frameArbiter.cover(true);
      p.worlds.presented();
      p.worlds.presented();
      expect(p.told('voxels.presented')).toHaveLength(1);
      expect(playing()).not.toContain(true);
      frameArbiter.cover(false);
      expect(playing().at(-1)).toBe(true);
      frameArbiter.cover(true);
      expect(playing().at(-1)).toBe(false);
      frameArbiter.cover(false);
      p.worlds.dispose();
      expect(playing().at(-1)).toBe(false);
      // Gone, it says nothing more.
      const said = playing().length;
      frameArbiter.cover(true);
      expect(playing()).toHaveLength(said);
    } finally {
      frameArbiter.cover(false);
    }
  });

  it('hand on what was seen of the far field', () => {
    const p = page();
    const seen: FarSeenWire = { round: 1, farSeq: 3, nodes: [2, 7, 0, 0, 10, 5] };
    p.worlds.draws['opts'].farSeen!('w', seen);
    expect(p.told('voxels.farSeen')).toEqual([{ t: 'voxels.farSeen', world: 'w', seen }]);
    p.worlds.dispose();
  });
});
