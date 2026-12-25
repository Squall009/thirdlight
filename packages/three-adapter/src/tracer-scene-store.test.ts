/**
 * The traced scene kept on the GPU while its models come, go and wait for their samples: in every frame a ray finds one
 * whole scene there, the one before until all that a change brought is there, and then exactly the new one.
 */
import { mulberry32 } from '@thirdlight/shared';
import { buildDistanceBrickSet, type DistanceBrickSet } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { GrowingGpuBuffer, gpuWords } from './growing-gpu-buffer';
import { memoryDevice } from './memory-device-fixture';
import { modelPieceTiles, type ModelTile } from './surface-cache-scene';
import { ATLAS_SIDE_BLOCKS, GrowingBrickAtlas } from './tracer-brick-atlas';
import { sceneView, traceRayCpu, type SceneView, type V3 } from './tracer-cpu';
import { INSTANCE_WORDS, SET_WORDS } from './tracer-objects';
import { SCENE_HEADER_WORDS, TRACE_BRICKS, TRACE_MISS, packTraceScene, worldToLocalOf } from './tracer-scene';
import { TraceSceneStore } from './tracer-scene-store';

/** A closed box of `size` metres standing on the origin. */
function boxSet(size: V3): DistanceBrickSet {
  const positions = Array.from({ length: 8 }, (_, i) => [((i & 1) - 0.5) * size[0], (i >> 1) & 1 ? size[1] : 0, ((i >> 2) - 0.5) * size[2]] as V3);
  const quads = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  return buildDistanceBrickSet('', [{ positions, triangles: quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]] as V3[]), uv1: null }])!;
}
const SETS = ([[1, 1, 1], [0.6, 2, 0.6], [1.6, 0.7, 1.1], [0.9, 1.4, 1.3]] as V3[]).map(boxSet);

let placed = 0;
function model(r: () => number, set = SETS[Math.floor(r() * SETS.length)]!): ModelTile {
  const a = r() * 3;
  placed += 1;
  return modelPieceTiles({ key: `m${placed}`, worldToLocal: worldToLocalOf([r() * 24, r() * 2, r() * 24], [0, Math.sin(a), 0, Math.cos(a)], [1, 1, 1]), bricks: { sets: [set] }, version: 1 })[0]!;
}

/** Rays through the models' ground from around it. */
function rays(n: number): { o: V3; d: V3 }[] {
  const r = mulberry32(21);
  return Array.from({ length: n }, () => {
    const o: V3 = [r() * 40 - 8, 1 + r() * 5, r() * 40 - 8];
    const to: V3 = [r() * 24, r() * 2, r() * 24];
    const l = Math.hypot(to[0] - o[0], to[1] - o[1], to[2] - o[2]);
    return { o, d: [0, 1, 2].map((k) => (to[k]! - o[k]!) / l) as V3 };
  });
}
const RAYS = rays(260);

/** What a ray finds: how far, and the model there (null: nothing). */
type Found = { t: number; model: ModelTile | null };
function trace(s: SceneView, modelOf: (i: number) => ModelTile | null): Found[] {
  return RAYS.map(({ o, d }) => {
    const h = traceRayCpu(s, o, d, 0, 60);
    expect([TRACE_BRICKS, TRACE_MISS]).toContain(h.kind);
    return h.kind === TRACE_MISS ? { t: -1, model: null } : { t: h.t, model: modelOf(h.object) };
  });
}
const packed = (tiles: readonly ModelTile[]): Found[] => trace(sceneView(packTraceScene({ bricks: tiles.map((t) => ({ set: t.set, worldToLocal: t.worldToLocal })) })), (i) => tiles[i]!);

function kept(limit?: number): { store: TraceSceneStore<ModelTile>; frame: (more: () => boolean, joined?: (min: readonly number[], max: readonly number[]) => void) => void; found: (tiles: Iterable<ModelTile>) => Found[] } {
  const d = memoryDevice();
  const words = new GrowingGpuBuffer(d.device, 16, 'scene');
  const atlas = new GrowingBrickAtlas(d.device);
  const store = new TraceSceneStore<ModelTile>(gpuWords(words), atlas, limit);
  return {
    store,
    frame: (more, joined) => {
      if (!store.whole) store.step(more, joined);
      words.frame(4096);
    },
    found: (tiles) => {
      const { data, size } = atlas.view === null ? { data: new Uint8Array(1), size: [1, 1, 1] as const } : d.texels(atlas.view);
      const by = new Map([...tiles].flatMap((t) => (store.indexOf(t) === undefined ? [] : [[store.indexOf(t)!, t] as const])));
      const view = sceneView({ words: d.words(words.buffer!), brickAtlas: { data, size, blocksPerAxis: ATLAS_SIDE_BLOCKS }, bytes: { blocks: 0, terrain: 0, arch: 0, bricks: 0 } });
      return trace(view, (i) => by.get(i) ?? null);
    },
  };
}
/** Time for `n` steps, and for none. */
const time = (n: number): (() => boolean) => () => n-- > 0;
const NEVER = (): boolean => false;

describe('the traced scene on the GPU', () => {
  it('a ray finds the scene before a change until all of the new one is there, and then exactly that', () => {
    const r = mulberry32(8);
    const { store, frame, found } = kept();
    let now: ModelTile[] = [];
    let was = packed([]);
    let waited = 0;
    for (let change = 0; change < 25; change += 1) {
      // Some leave, some come (a moved one is another tile); all of a kind go now and then, and come again.
      const next = now.filter(() => r() < 0.55);
      const kinds = change % 7 < 4 ? SETS.slice(0, 1) : SETS;
      for (let n = 2 + Math.floor(r() * 12); n > 0; n -= 1) next.push(model(r, kinds[Math.floor(r() * kinds.length)]));
      store.sync(next, () => 1);
      now = next;
      const want = packed(now);
      let frames = 0;
      while (!store.whole) {
        const got = found(now);
        // What it finds is the scene before, where that model is still listed or not.
        got.forEach((g, i) => expect(g.t).toBeCloseTo(was[i]!.t, 4));
        // No time at all: one row of blocks a frame.
        frame(NEVER);
        frames += 1;
        expect(frames).toBeLessThan(300);
      }
      waited = Math.max(waited, frames);
      const got = found(now);
      got.forEach((g, i) => {
        expect(g.t).toBeCloseTo(want[i]!.t, 4);
        expect(g.model).toBe(want[i]!.model);
      });
      was = want;
    }
    expect(waited).toBeGreaterThan(3);
    expect(store.refused).toBe(0);
  });

  it('listed early, a scene holds the models whose samples are there; the others join it later, and are told of', () => {
    const r = mulberry32(4);
    const { store, frame, found } = kept();
    const first = Array.from({ length: 6 }, () => model(r, SETS[0]));
    store.sync(first, () => 1);
    while (!store.whole) frame(time(99));
    const late = Array.from({ length: 5 }, () => model(r, SETS[1]));
    const here = Array.from({ length: 5 }, () => model(r, SETS[0]));
    const all = [...first, ...late, ...here];
    store.sync(all, () => 1);
    const joined: string[] = [];
    const hear = (min: readonly number[]): void => void joined.push(min.join());
    // Asked for once: it is made in the frames after, though samples go on arriving.
    store.step(NEVER, hear, true);
    expect(store.whole).toBe(false);
    expect(joined).toEqual([]);
    for (let i = 0; i < 8 && joined.length === 0; i += 1) store.step(NEVER, hear);
    // The kind that is there already joined; the scene is not whole yet.
    expect(joined.sort()).toEqual(here.map((t) => t.min.join()).sort());
    expect(store.whole).toBe(false);
    const part = [...first, ...here];
    const want = packed(part);
    found(part).forEach((g, i) => expect(g.t).toBeCloseTo(want[i]!.t, 4));
    joined.length = 0;
    while (!store.whole) frame(time(4), hear);
    expect(joined.sort()).toEqual(late.map((t) => t.min.join()).sort());
    const whole = packed(all);
    found(all).forEach((g, i) => expect(g.t).toBeCloseTo(whole[i]!.t, 4));
  });

  it('more models than there was room for: whenever their records move, a ray finds one whole scene', () => {
    const r = mulberry32(6);
    const { store, frame, found } = kept();
    const many = (n: number): ModelTile[] => Array.from({ length: n }, () => model(r, SETS[0]));
    const first = many(200);
    store.sync(first, () => 1);
    while (!store.whole) frame(time(99));
    // The records have room for these; for those that come while the grid with them is made, elsewhere, and other kinds' words lie where they were.
    const second = [...first, ...many(20)];
    const third = [...second, ...many(200), ...SETS.slice(1).map((set) => model(r, set))];
    const scenes = [first, second, third].map(packed);
    let seen = 0;
    const look = (): void => {
      const got = found(third);
      const one = scenes.findIndex((s) => got.every((g, i) => Math.abs(g.t - s[i]!.t) < 1e-4));
      expect(one).toBeGreaterThanOrEqual(seen);
      seen = one;
    };
    store.sync(second, () => 1);
    look();
    frame(NEVER);
    look();
    expect(seen).toBe(0);
    store.sync(third, () => 1);
    look();
    let had = false;
    while (!store.whole) {
      frame(NEVER);
      look();
      had ||= seen === 1;
    }
    expect([had, seen]).toEqual([true, 2]);
    // A model in other light layers is the same model, elsewhere on no grid.
    store.sync(third, (t) => (t === third[0] ? 2 : 1));
    expect(store.whole).toBe(true);
  });

  it('models that come and go in every frame: each is there a few frames later, and what a ray finds was there', () => {
    const r = mulberry32(12);
    const { store, frame, found } = kept();
    const all = Array.from({ length: 700 }, () => model(r, SETS[0]));
    const heard = new Set<string>();
    const hear = (min: readonly number[]): void => void heard.add(min.join());
    const HERE = 620;
    store.sync(all.slice(0, HERE), () => 1);
    while (!store.whole) frame(NEVER, hear);
    let latest = 0;
    for (let k = 1; k <= all.length - HERE; k += 1) {
      // The first of them leaves, another comes, and there is no time beyond one step.
      store.sync(all.slice(k, HERE + k), () => 1);
      frame(NEVER, hear);
      expect(store.whole).toBe(false);
      let there = HERE + k - 1;
      while (!heard.has(all[there]!.min.join())) there -= 1;
      latest = Math.max(latest, HERE + k - 1 - there);
      if (k % 13 > 0) continue;
      // Only models that are, or were a moment ago: none of another's words, none twice.
      const some = found(all.slice(Math.max(0, k - 20), HERE + k));
      const most = packed(all.slice(Math.max(0, k - 20), HERE + k));
      const least = packed(all.slice(k, there + 1));
      const far = (t: number): number => (t < 0 ? Infinity : t);
      some.forEach((g, i) => {
        expect(far(g.t)).toBeGreaterThanOrEqual(far(most[i]!.t) - 1e-3);
        expect(far(g.t)).toBeLessThanOrEqual(far(least[i]!.t) + 1e-3);
      });
    }
    expect(latest).toBeLessThan(20);
    while (!store.whole) frame(NEVER, hear);
    const now = all.slice(-HERE);
    const want = packed(now);
    found(now).forEach((g, i) => expect(g.t).toBeCloseTo(want[i]!.t, 4));
  });

  it('leaves out what a device cannot bind, and says how many', () => {
    const r = mulberry32(9);
    const all = SETS.map((set) => model(r, set));
    const most = SCENE_HEADER_WORDS + 256 * INSTANCE_WORDS + SETS.reduce((n, s) => n + SET_WORDS + s.bricks.length + 4, 0) + 4096;
    const held: number[] = [];
    for (const limit of [most / 2, most * 0.57, most * 0.6, most * 0.65, most]) {
      const { store, frame, found } = kept(Math.floor(limit));
      store.sync(all, () => 1);
      for (let i = 0; i < 40 && !store.whole; i += 1) frame(time(99));
      const inn = store.refused === all.length ? [] : all.filter((t) => store.indexOf(t) !== undefined);
      expect(store.refused).toBe(all.length - inn.length);
      const want = packed(inn);
      found(inn).forEach((g, i) => expect(g.t).toBeCloseTo(want[i]!.t, 4));
      held.push(inn.length);
    }
    expect(held).toEqual([...held].sort((a, b) => a - b));
    expect(held[0]).toBe(0);
    expect(held.at(-1)).toBe(all.length);
    expect(held.some((n) => n > 0 && n < all.length)).toBe(true);
  });
});
