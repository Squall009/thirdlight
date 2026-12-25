/**
 * The traced scene and its light's places kept on the GPU beside the frames (`surface-scene-gpu.ts`): the light waits
 * for a scene that changed until it is whole, but not without end, and what joined after it stopped waiting is lit then.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildDistanceBrickSet, encodeDistanceBricks } from '@thirdlight/project-model';

import { GrowingGpuBuffer } from './growing-gpu-buffer';
import { memoryDevice } from './memory-device-fixture';
import type { SurfaceHostModel } from './surface-models';
import { SurfaceCacheHost } from './surface-cache-host';
import type { ModelTile } from './surface-cache-scene';
import type { ChangedBox } from './surface-changes';
import type { GpuResolve } from './surface-resolve-gpu';
import { SCENE_WAIT_MS, SurfaceSceneGpu } from './surface-scene-gpu';
import { resolveHitCpu } from './surface-resolve';
import { ATLAS_SIDE_BLOCKS } from './tracer-brick-atlas';
import { sceneView, traceRayCpu, type V3 } from './tracer-cpu';
import type { GpuBuffer, GpuTracer, TracerDevice } from './tracer-gpu';
import { HIT_WORDS, TRACE_BRICKS } from './tracer-scene';

/** A model file: a closed box, its size its asset's name (`<w>x<h>`). */
function file(assetId: string): Uint8Array {
  const [w, h] = assetId.split('x').map(Number) as [number, number];
  const positions = Array.from({ length: 8 }, (_, k) => [((k & 1) - 0.5) * w, ((k >> 1) & 1) * h, ((k >> 2) - 0.5) * w] as V3);
  const quads = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  return encodeDistanceBricks({ sets: [buildDistanceBrickSet('', [{ positions, triangles: quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]] as V3[]), uv1: null }])!] });
}
const at = (x: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];

afterEach(() => void vi.restoreAllMocks());

/** A model found by a ray: the tile it is one of now (null: it left), and the texel its light is read at ([0, 0]: none). */
interface Seen {
  readonly tile: ModelTile | null;
  readonly light: readonly number[];
}

/**
 * A page's cache of static models, its traced scene on a device in memory, and a clock. A look at the clock takes
 * `slow` ms: at 0 a frame has time for all there is to do, at more than its part for nothing but what it does anyway.
 */
async function page(models: SurfaceHostModel[]) {
  let now = 0;
  let clock = 0;
  let slow = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += slow));
  const files = new Map<string, Uint8Array>();
  const read = (id: string): Uint8Array => files.get(id) ?? files.set(id, file(id)).get(id)!;
  const host = new SurfaceCacheHost({ models: () => models, bricks: (id) => Promise.resolve(read(id)) }, 64 * 1024 * 1024, 1);
  host.setLive(true);
  host.probesReplaced = () => true;
  const memory = memoryDevice();
  const table = new GrowingGpuBuffer(memory.device, 16, 'resolve table');
  const bound: { words: GpuBuffer | null; samples: unknown } = { words: null, samples: null };
  const tracer = { bindScene: (words: GpuBuffer, samples: unknown) => void Object.assign(bound, { words, samples }) } as unknown as GpuTracer;
  const scene = new SurfaceSceneGpu(memory.device as unknown as TracerDevice, host, tracer, { table } as unknown as GpuResolve);
  // What the traced scene itself marks as changed (the host marks what it finds in its update).
  const marked: ChangedBox[] = [];
  let inScene = false;
  const { geometriesChanged } = host.changes;
  host.changes.geometriesChanged = (boxes, floorY) => {
    if (inScene) marked.push(...boxes);
    geometriesChanged.call(host.changes, boxes, floorY);
  };
  const frame = (ms: number): void => {
    now += ms;
    host.update([0, 1, 0], now);
    inScene = true;
    scene.frame(now);
    inScene = false;
    host.time.close();
  };
  const look = (x: number): Seen | null => {
    const { data, size } = memory.texels(bound.samples);
    const s = sceneView({ words: memory.words(bound.words!), brickAtlas: { data, size, blocksPerAxis: ATLAS_SIDE_BLOCKS }, bytes: { blocks: 0, terrain: 0, arch: 0, bricks: 0 } });
    const h = traceRayCpu(s, [x + 0.01, 0.31, 9], [0, 0, -1], 0, 20);
    if (h.kind !== TRACE_BRICKS) return null;
    const hit = new Uint32Array(HIT_WORDS);
    new Float32Array(hit.buffer).set([h.t, ...h.normal]);
    hit.set([h.kind | (h.face << 8), h.object, h.a0, h.a1], 4);
    return { tile: host.tiles.find((t) => scene.indexOf(t) === h.object) ?? null, light: resolveHitCpu(memory.words(table.buffer!), hit, 0) };
  };
  /** Whether a model's light is read in the place the cache gave it. */
  const inPlace = ({ tile, light }: Seen): boolean =>
    tile !== null && host.cache.residentOf(tile.key)!.blocks.some((b) => {
      const [x, y] = [light[1]! & 0xffff, light[1]! >>> 16];
      return (light[0]! & 0x3fffffff) === b.page && x >= b.x && y >= b.y && x < b.x + b.side && y < b.y + b.side;
    });
  /** The scene changes, and its files are read by the time it is looked at. */
  const change = async (to: SurfaceHostModel[]): Promise<void> => {
    models.splice(0, models.length, ...to);
    for (const m of to) read(m.assetId);
    host.touch();
    for (let i = 0; i < 4; i += 1) {
      slow = 0;
      host.update([0, 1, 0], now);
      host.time.close();
      for (let k = 0; k < 4; k += 1) await Promise.resolve();
    }
  };
  await change([...models]);
  return { host, scene, frame, look, inPlace, change, marked, now: () => now, noTime: (on: boolean) => void (slow = on ? 5 : 0) };
}

const model = (id: string, assetId: string, x: number): SurfaceHostModel => ({ id, assetId, version: 1, piece: null, world: at(x) });
/** Twenty models of as many files, two metres apart. */
const MANY = 20;
const many = (): SurfaceHostModel[] => Array.from({ length: MANY }, (_, i) => model(`m${i}`, `${(1 + (i % 8) * 0.05).toFixed(2)}x${(0.8 + Math.floor(i / 8) * 0.1).toFixed(1)}`, 10 + i * 2));

describe('the traced scene beside the frames', () => {
  it('is the one before until all of a change is there, and the light waits; a model that left has no light meanwhile', async () => {
    const p = await page([model('stays', '1x1', 0), model('leaves', '1.2x1', 3)]);
    p.frame(16);
    expect([p.scene.ready, p.scene.waits(p.now())]).toEqual([true, false]);
    for (const x of [0, 3]) expect(p.inPlace(p.look(x)!)).toBe(true);

    await p.change([model('stays', '1x1', 0), ...many()]);
    p.noTime(true);
    let frames = 0;
    do {
      p.frame(16);
      frames += 1;
      if (!p.scene.waits(p.now())) break;
      expect(p.look(0)!.tile!.key).toBe('stays/');
      expect(p.look(3)).toEqual({ tile: null, light: [0, 0] });
      for (const m of [many()[0]!, many()[MANY - 1]!]) expect(p.look(m.world[12]!)).toBeNull();
    } while (frames < 200);
    // Shorter than the longest the light waits.
    expect(frames).toBeGreaterThan(20);
    expect(frames * 16).toBeLessThan(SCENE_WAIT_MS);
    expect(p.look(3)).toBeNull();
    // Where their light lies comes in beside it.
    const lit = (): number => many().filter((m) => p.inPlace(p.look(m.world[12]!)!)).length;
    while (lit() < MANY && frames < 1000) {
      p.frame(16);
      frames += 1;
    }
    expect(lit()).toBe(MANY);
    for (const m of many()) expect(p.look(m.world[12]!)!.tile!.key).toBe(`${m.id}/`);
    // The light went on with the whole scene: nothing joined it afterwards.
    expect(p.marked).toEqual([]);
  });

  it('does not keep the light waiting without end: it has what there is by then, and what joins later is lit when it does', async () => {
    const p = await page([model('stays', '1x1', 0)]);
    p.frame(16);
    await p.change([model('stays', '1x1', 0), ...many()]);
    p.noTime(true);
    const found = (): string[] => many().filter((m) => p.look(m.world[12]!) !== null).map((m) => m.id);
    const from = p.now();
    const counts: number[] = [];
    let before: string[] = [];
    for (let frames = 0; frames < 100; frames += 1) {
      const waited = p.scene.waits(p.now());
      p.marked.length = 0;
      p.frame(100);
      const now = found();
      if (p.now() - from <= SCENE_WAIT_MS) expect(now).toEqual([]);
      else if (!waited) {
        // Each that joined is marked as it does, and no other.
        const came = now.filter((id) => !before.includes(id));
        const boxes = p.host.tiles.filter((t) => came.includes(t.key.slice(0, -1))).map((t) => t.min[0]);
        expect(p.marked.map((b) => b.min[0]).sort()).toEqual(boxes.sort());
        if (came.length > 0) counts.push(now.length);
      }
      before = now;
      if (now.length === MANY) break;
    }
    expect(before).toHaveLength(MANY);
    // In several parts.
    expect(counts.length).toBeGreaterThan(3);
    expect(p.scene.waits(p.now())).toBe(false);
    // The next change is waited for as the first was.
    await p.change([model('stays', '1x1', 0), ...many(), model('last', '2x2', -6)]);
    p.noTime(true);
    p.frame(16);
    expect(p.scene.waits(p.now())).toBe(true);
    expect(p.look(-6)).toBeNull();
  });

  it('is made at once where the light is read back', async () => {
    const p = await page([model('stays', '1x1', 0)]);
    await p.change([model('stays', '1x1', 0), ...many()]);
    p.noTime(true);
    p.scene.finish(p.now());
    expect(p.scene.waits(p.now())).toBe(false);
    for (const m of many()) expect(p.inPlace(p.look(m.world[12]!)!)).toBe(true);
  });
});
