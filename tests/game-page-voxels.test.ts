import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { chunkGrid, type ChunkDrawBatch } from '../packages/voxel/src/index';
import type { SceneAdapter, VoxelGridRenderer } from '../packages/three-adapter/src/index';
import type { WarmDraw } from '../packages/three-adapter/src/program-warmer';
import type { VoxelCoverTable } from '../packages/runtime/src/index';
import { pageVoxelWorlds, type PageVoxelKits } from '../packages/game-host/src/game-page';
import type { SimWorkerHandle } from '../packages/game-host/src/sim-protocol';

const KITS: PageVoxelKits = { records: [], seed: 0, bytes: async () => null, loader: () => ({}) as never, texture: async () => null as never, materials: [] };
const TEXTURES = { file: async () => null as never, edge: () => null };
const COVER = { materials: [], dressings: [] } as unknown as VoxelCoverTable;

/** A scene adapter as the voxel worlds use it: the scene, a renderer that can draw, the warmer, the plants. */
function adapterOf(warmed: WarmDraw[], plantWorlds: string[]): SceneAdapter {
  const scene = new THREE.Scene();
  const renderer = { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined } as VoxelGridRenderer;
  const plants = { setTable: () => undefined, setWorld: (world: string) => void plantWorlds.push(world), setTiles: () => undefined, watch: () => undefined, close: () => undefined };
  return { threeScene: () => scene, rendererStarting: () => false, currentRenderer: () => renderer, warm: (d: WarmDraw) => void warmed.push(d), plants: () => plants } as unknown as SceneAdapter;
}

/** The page's voxel worlds over a worker handle whose messages the test posts, with the adapter the test makes when it likes. */
function page() {
  const ref: { current: SceneAdapter | null } = { current: null };
  const worlds = pageVoxelWorlds({ voxels: { root: 'voxels', ports: () => ({}) as never, plants: { whole: async () => [] } }, adapter: () => ref.current, kits: KITS, qualityLevels: [], materials: [], cover: COVER, stampedModels: [], textures: TEXTURES, startLevel: undefined });
  let deliver: (m: unknown) => void = () => undefined;
  const other: unknown[] = [];
  const handle = { post: () => undefined, listen: (fn: (m: unknown) => void) => void (deliver = fn), terminate: () => undefined } as unknown as SimWorkerHandle;
  worlds.worker(handle)!.listen((m) => void other.push(m));
  const post = (world: string): void => deliver({ t: 'voxels', batch: { world, edge: chunkGrid(32).edge, chunks: [], swaps: [], sentAt: 0, joinMs: 0 } satisfies ChunkDrawBatch });
  return { ref, worlds, post, other, drawn: () => Object.keys(worlds.draws.stats().worlds) };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('the page voxel worlds before the scene adapter exists', () => {
  it('keeps every batch posted before the adapter, applies them all in order once it is made, and throws on none', async () => {
    const p = page();
    // The worker posts while the page reads its assets (several frames' worth of time).
    expect(() => p.post('vale')).not.toThrow();
    await settle();
    expect(() => ['vale#1', 'ridge', 'vale#2'].forEach((w) => p.post(w))).not.toThrow();
    expect([p.worlds.waitingForAdapter(), p.drawn()]).toEqual([4, []]);
    const warmed: WarmDraw[] = [];
    const plantWorlds: string[] = [];
    p.ref.current = adapterOf(warmed, plantWorlds);
    // A batch arriving after the adapter is made but before the page said so still comes after the early ones.
    p.post('dale');
    expect([p.worlds.waitingForAdapter(), p.drawn()]).toEqual([0, ['vale', 'vale#1', 'ridge', 'vale#2', 'dale']]);
    p.worlds.adapterReady();
    expect(p.drawn()).toEqual(['vale', 'vale#1', 'ridge', 'vale#2', 'dale']);
    // Each world's plants are read from its first batch applied (none of a structure grid's), and handed over with the next batch after the read.
    await settle();
    p.post('vale');
    expect(plantWorlds).toEqual(['vale', 'ridge', 'dale']);
    expect(p.other).toEqual([]);
    p.worlds.draws.dispose();
  });

  it('hands the warmer and the plants what the same batches hand them when the adapter was there first', async () => {
    const run = async (adapterFirst: boolean): Promise<{ warm: number; drawn: string[]; plants: string[] }> => {
      const p = page();
      const warmed: WarmDraw[] = [];
      const plantWorlds: string[] = [];
      if (adapterFirst) p.ref.current = adapterOf(warmed, plantWorlds);
      p.post('vale');
      p.post('ridge');
      p.post('vale#1');
      if (!adapterFirst) {
        p.ref.current = adapterOf(warmed, plantWorlds);
        p.worlds.adapterReady();
      }
      await settle();
      p.post('vale#2');
      const out = { warm: warmed.length, drawn: p.drawn(), plants: [...plantWorlds] };
      p.worlds.draws.dispose();
      return out;
    };
    const first = await run(true);
    const late = await run(false);
    expect(first.warm).toBeGreaterThan(0);
    expect(late).toEqual(first);
  });
});
