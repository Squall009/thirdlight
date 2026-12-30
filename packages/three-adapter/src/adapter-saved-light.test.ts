/**
 * Saved light as scenes come and go: what the materials find on each prop, frame by frame, by the lookup they read it
 * by and in the texture they have bound. Each prop's light is a number of its own, saved by a bake in real files.
 */
import * as THREE from 'three/webgpu';
import { buildDistanceBrickSet, DEFAULT_PROBE_SPACING, encodeDistanceBricks } from '@thirdlight/project-model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdapterSurfaceLight } from './adapter-surface-light';
import { computeTestDevice, settled } from './compute-device-fixture';
import { brickSide, PROBE_BRICK_SIDE } from './probe-bricks';
import { PROBE_BRICK_HALVES } from './probe-pack';
import { unchangedDraw } from './reading-draw-fixture';
import { cpuRenderer, type CpuRenderer } from './region-renderer-fixture';
import { runSavedLightWorker } from './saved-light-worker';
import { SURFACE_PAGE_HALVES } from './saved-pages';
import { encodeSavedSurface, savedSurfaceFiles, type SavedSurfaceLight } from './surface-bake-file';
import { SURFACE_TEXEL_BYTES } from './surface-cache-atlas';
import { SurfaceCacheHost } from './surface-cache-host';
import { SURFACE_READ, lookupSurfaceCpu } from './surface-cache-lookup';
import { SURFACE_READ_LIVE_KEY, SURFACE_READ_TEXTURES, SURFACE_READ_VARIANT, type SurfaceCacheTextures } from './surface-cache-read';
import type { MeshWorkerFactory } from './worker-port';
import { workerPair } from './worker-pair-fixture';

/** A model file of a metre-wide box standing on the origin. */
function crateFile(): Uint8Array {
  const positions = Array.from({ length: 8 }, (_, i) => [(i & 1) - 0.5, (i >> 1) & 1, (i >> 2) - 0.5] as [number, number, number]);
  const quads = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  return encodeDistanceBricks({ sets: [buildDistanceBrickSet('', [{ positions, triangles: quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]] as [number, number, number][]), uv1: null }])!] });
}
const CRATE = crateFile();

/** A scene of crates in a row from `x`: the light its bake saved on each is `light`, and up. */
interface Zone {
  readonly x: number;
  readonly count: number;
  readonly light: number;
}
const ZONES: Readonly<Record<string, Zone>> = { a: { x: 0, count: 3, light: 100 }, b: { x: 12, count: 4, light: 200 }, c: { x: 32, count: 3, light: 300 } };

const placesOf = ({ x, count }: Zone): number[] => Array.from({ length: count }, (_, i) => x + i * 3);
const lightOf = ({ count, light }: Zone): number[] => Array.from({ length: count }, (_, i) => light + i);
const modelsOf = (zones: readonly string[]) => zones.flatMap((z) => placesOf(ZONES[z]!).map((x, i) => ({ id: `${z}${i}`, assetId: 'crate', version: 1, piece: null, world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1] })));

/** The files a bake of a zone's crates saves: each crate on a page of its own, full of its light, `more` than the zone says, `beside` that many pages on. */
async function bakeOf(name: string, more = 0, beside = 0): Promise<Uint8Array[]> {
  const host = new SurfaceCacheHost({ models: () => modelsOf([name]), bricks: () => Promise.resolve(CRATE) }, 16 * 1024 * 1024);
  host.cache.setBakeLevel(0);
  do {
    host.update([0, 1, 3], performance.now(), false);
    await settled();
  } while (host.arriving || host.looking);
  const zone = ZONES[name]!;
  const saved: SavedSurfaceLight = {
    level: 0,
    pages: zone.count,
    texels: Uint16Array.from({ length: zone.count * SURFACE_PAGE_HALVES }, (_, i) => zone.light + more + Math.floor(i / SURFACE_PAGE_HALVES)),
    tiles: host.savedTiles().map((t) => ({ ...t, blocks: t.blocks.map((b) => ({ ...b, page: Number(t.key.slice(1).split('/')[0]) + beside })) })),
    probes: [],
  };
  return savedSurfaceFiles(encodeSavedSurface(saved));
}

/** The files of a bake without crates: one brick of bounce points, their red light `half` (every fourth number is a weight, one). */
const PROBES = 'live:b0:0,0,0';
function probesOf(half: number): Promise<Uint8Array[]> {
  const side = brickSide(DEFAULT_PROBE_SPACING, 0);
  const n = PROBE_BRICK_SIDE;
  const brick = { key: PROBES, min: [0, 0, 0], max: [side, side, side], resolution: [n, n, n], brick: true, validity: new Float32Array(n ** 3).fill(1), data: Uint16Array.from({ length: PROBE_BRICK_HALVES }, (_, i) => (i % 4 === 3 ? 0x3c00 : half)) } as const;
  return savedSurfaceFiles(encodeSavedSurface({ level: 0, pages: 0, texels: new Uint16Array(0), tiles: [], probes: [brick] }));
}

const files = new Map<string, Uint8Array[]>();
let now = 0;
/** How far the clock goes each time it is looked at (ms). */
let tick = 0;

beforeEach(async () => {
  for (const name of Object.keys(ZONES)) if (!files.has(name)) files.set(name, await bakeOf(name));
  // A scene without crates of its own whose bake has another light on the first zone's.
  if (!files.has('x')) files.set('x', await bakeOf('a', 700));
  // One whose file names a page past its last.
  if (!files.has('w')) files.set('w', await bakeOf('a', 700, 1));
  // Two with bounce points at one place: 2 and 3 as half floats.
  if (!files.has('p')) files.set('p', await probesOf(0x4000));
  if (!files.has('q')) files.set('q', await probesOf(0x4200));
  now = 0;
  tick = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += tick));
});
afterEach(() => void vi.restoreAllMocks());

/** `worker` starts what reads the files (absent: the page does). */
function page(worker?: MeshWorkerFactory) {
  let shown: readonly string[] = [];
  let reads = 0;
  const host = new SurfaceCacheHost({ models: () => modelsOf(shown), bricks: () => Promise.resolve(CRATE), modelAlive: (id) => shown.includes(id[0]!) }, 16 * 1024 * 1024);
  const scene = new THREE.Scene();
  const loadBytes = async (id: string): Promise<Uint8Array> => {
    reads += 1;
    return files.get(id[0]!)![Number(id.slice(1))]!;
  };
  const bakes = Object.fromEntries([...files].map(([name, of]) => [name, { surface: { files: of.map((_, i) => `${name}${i}`), createdAt: 'then' } }]));
  const light = new AdapterSurfaceLight(host, scene, new Map(), { worldMatrixOf: () => false } as never, null, { bakes, loadBytes, worker });
  const p = {
    host,
    light,
    renderer: cpuRenderer(false, SURFACE_TEXEL_BYTES) as CpuRenderer,
    reads: () => reads,
    /** These scenes are there from now on; the crates of `leaving` stay a while longer. */
    show(zones: readonly string[], leaving: readonly string[] = []): void {
      shown = [...zones, ...leaving].filter((z) => ZONES[z] !== undefined);
      host.touch();
      light.followScenes(zones);
      // Its props' draws carry their slots from the start on.
      for (const z of shown) placesOf(ZONES[z]!).forEach((_, i) => host.modelSlots.slotOf(`${z}${i}`, ''));
    },
    async frame(): Promise<void> {
      now += 16;
      light.beforeFrame(p.renderer as never, { forEachLight: () => undefined } as never, [5, 1, 3]);
      await settled();
    },
    /** Frames drawn for as long as more is to come, `each` after every one of them. */
    async drawOn(each: () => void = () => undefined): Promise<number> {
      let frames = 0;
      do {
        await p.frame();
        each();
        frames += 1;
      } while ((light.settling || !light.settled) && frames < 200);
      expect(frames).toBeLessThan(200);
      return frames;
    },
    textures: () => scene.userData[SURFACE_READ_LIVE_KEY] as SurfaceCacheTextures | undefined,
    /** The light a material finds on top of each of a zone's crates (null: none). */
    found(zone: string): (number | null)[] {
      const tex = p.textures();
      return placesOf(ZONES[zone]!).map((x, i) => {
        const slot = host.modelSlots.peek(`${zone}${i}/`);
        const at = tex === undefined || slot === undefined ? null : lookupSurfaceCpu(tex.table.array as Uint32Array, SURFACE_READ.model, [x + 0.1, 1, 0.1], [0, 1, 0], { slot });
        if (at === null) return null;
        const all = p.renderer.texels(tex!.atlas);
        return new Uint16Array(all.buffer, all.byteOffset)[((at.layer * 256 + Math.floor(at.y)) * 256 + Math.floor(at.x)) * 4]!;
      });
    },
  };
  return p;
}

describe('saved light where no light is made', () => {
  it('stays where it is on what was there, in the same textures, while a second scene\'s comes, goes and comes again', async () => {
    const p = page();
    p.show(['a']);
    await p.drawOn();
    expect(p.found('a')).toEqual(lightOf(ZONES['a']!));
    const textures = p.textures()!;
    const sent = p.renderer.writes;
    expect(sent).toBe(3);
    const places = (): (readonly unknown[] | undefined)[] => [0, 1, 2].map((i) => p.host.cache.residentOf(`a${i}/`)?.blocks);
    const held = places();
    const asBefore = (): void => {
      expect(p.textures()).toBe(textures);
      expect(p.found('a')).toEqual(lightOf(ZONES['a']!));
      // Not let go and placed again either: with many of them that would take frames.
      places().forEach((blocks, i) => expect(blocks).toBe(held[i]));
    };
    p.show(['a', 'b']);
    await p.drawOn(asBefore);
    expect(p.found('b')).toEqual(lightOf(ZONES['b']!));
    expect(p.light.diagnostics().saved).toMatchObject({ scenes: 2, pages: 7 });
    p.show(['a']);
    await p.drawOn(asBefore);
    expect(p.found('b')).toEqual([null, null, null, null]);
    expect(p.host.cache.diagnostics().tiles.resident).toBe(3);
    const { reads, renderer } = p;
    const readSoFar = reads();
    p.show(['a', 'b']);
    await p.drawOn(asBefore);
    expect(p.found('b')).toEqual(lightOf(ZONES['b']!));
    // Only the second one's pages were sent, each time; its file was kept.
    expect(renderer.writes - sent).toBe(4 + 4);
    expect(reads()).toBe(readSoFar);
    p.light.dispose();
  });

  it('is read by a worker where there is one, ahead of its scene where that is being prepared, and is the same', async () => {
    const pair = workerPair((endpoint) => runSavedLightWorker(endpoint, () => Promise.resolve()));
    const p = page(() => pair.port);
    p.show(['a']);
    await p.drawOn();
    expect(p.found('a')).toEqual(lightOf(ZONES['a']!));
    const files = (): number => pair.sent.filter(({ message }) => (message as { t: string }).t === 'savedLightFile').length;
    expect([p.reads(), files()]).toEqual([1, 1]);
    const { ready, release } = p.light.expectScene('b');
    await ready;
    expect([p.reads(), files(), p.light.settled]).toEqual([2, 2, true]);
    p.show(['a', 'b']);
    release();
    await p.drawOn();
    expect([...p.found('a'), ...p.found('b')]).toEqual([...lightOf(ZONES['a']!), ...lightOf(ZONES['b']!)]);
    expect([p.reads(), files(), pair.ended]).toEqual([2, 2, false]);
    p.light.dispose();
    expect(pair.ended).toBe(true);
  });

  it('is never another scene\'s, though one\'s pages go where another\'s were', async () => {
    const p = page();
    p.show(['a', 'b']);
    await p.drawOn();
    const { atlas } = p.textures()!;
    const own = (zone: string): void => p.found(zone).forEach((v, i) => expect([null, ZONES[zone]!.light + i]).toContain(v));
    // The first one's crates are drawn on while its bake is let go.
    p.show(['b', 'c'], ['a']);
    await p.drawOn(() => {
      for (const zone of ['a', 'c']) own(zone);
      expect(p.found('b')).toEqual(lightOf(ZONES['b']!));
    });
    expect([p.found('a'), p.found('c')]).toEqual([[null, null, null], lightOf(ZONES['c']!)]);
    // As many pages as those that went: no larger texture.
    expect(p.textures()!.atlas).toBe(atlas);
    p.light.dispose();
  });

  it('is the later scene\'s where two have some for one thing, and the other\'s again once that one went', async () => {
    const p = page();
    p.show(['a']);
    await p.drawOn();
    p.show(['a', 'x']);
    await p.drawOn();
    expect(p.found('a')).toEqual(lightOf(ZONES['a']!).map((v) => v + 700));
    p.show(['a']);
    await p.drawOn();
    expect(p.found('a')).toEqual(lightOf(ZONES['a']!));
    p.light.dispose();
  });

  it('starts the live light with the later scene\'s of two that have bounce points at one place', async () => {
    const p = page();
    const given = vi.spyOn(p.host.seeding, 'set');
    p.host.setRelightBudget(1.5);
    const redWith = async (...zones: string[]): Promise<number> => {
      p.show(zones);
      for (let i = 0; i < 50 && given.mock.lastCall?.[0]?.parts.length !== zones.length; i += 1) await p.frame();
      const light = new Float32Array(12);
      expect(given.mock.lastCall![0]!.probes(PROBES)!.read(0, light, new Float32Array(6))).toEqual({ filled: false });
      return light[0]!;
    };
    expect([await redWith('p', 'q'), await redWith('p'), await redWith('q', 'p')]).toEqual([3, 2, 2]);
    p.light.dispose();
  });

  it('is left out where its file names a page that it does not have', async () => {
    const p = page();
    p.show(['b', 'w'], ['a']);
    await p.drawOn();
    expect(p.found('a')).toEqual([801, 802, null]);
    expect(p.found('b')).toEqual(lightOf(ZONES['b']!));
    p.light.dispose();
  });

  it('goes with its scene where that was the only one, and what the materials read stays for the next', async () => {
    const p = page();
    p.show(['a']);
    await p.drawOn();
    const textures = p.textures()!;
    p.show(['d']);
    for (let i = 0; i < 4; i += 1) await p.frame();
    expect([p.light.settling, p.light.settled]).toEqual([false, true]);
    expect(p.found('a')).toEqual([null, null, null]);
    p.show(['b']);
    await p.drawOn();
    expect(p.found('b')).toEqual(lightOf(ZONES['b']!));
    expect(p.textures()).toBe(textures);
    p.light.dispose();
  });

  it('is sent a page a frame where there is time for no more, and found once all of its scene\'s are there', async () => {
    const p = page();
    // Every look at the clock takes longer than a frame has.
    tick = 50;
    p.show(['b']);
    const sent: number[] = [];
    await p.drawOn(() => {
      sent.push(p.renderer.writes);
      if (p.renderer.writes < 4) expect(p.found('b')).toEqual([null, null, null, null]);
    });
    const steps = sent.map((n, i) => n - (sent[i - 1] ?? 0));
    expect(Math.max(...steps)).toBe(1);
    expect(sent.at(-1)).toBe(4);
    // One after the other, with no frame between them left out.
    expect(sent.lastIndexOf(3) - sent.indexOf(1)).toBe(2);
    expect(p.found('b')).toEqual(lightOf(ZONES['b']!));
    p.light.dispose();
  });

  it('is sent again, all of it before anything is drawn, on another device', async () => {
    const p = page();
    p.show(['a', 'b']);
    await p.drawOn();
    tick = 50;
    p.renderer = cpuRenderer(false, SURFACE_TEXEL_BYTES);
    await p.frame();
    expect(p.renderer.writes).toBe(7);
    expect([...p.found('a'), ...p.found('b')]).toEqual([...lightOf(ZONES['a']!), ...lightOf(ZONES['b']!)]);
    p.light.dispose();
  });

  it('is left out, and said to be, where the device has no room for its pages, until there is', async () => {
    const p = page();
    Object.assign((p.renderer as unknown as { backend: { device: object } }).backend.device, { limits: { maxTextureArrayLayers: 5 } });
    // The first one has its layers before the second is read (read together, whichever is ready first takes them).
    p.show(['a']);
    await p.drawOn();
    p.show(['a', 'b']);
    await p.drawOn();
    expect(p.found('a')).toEqual(lightOf(ZONES['a']!));
    expect(p.found('b')).toEqual([null, null, null, null]);
    expect(p.light.diagnostics().saved.error).toMatch(/no room/);
    p.show(['b']);
    await p.drawOn();
    expect(p.found('b')).toEqual(lightOf(ZONES['b']!));
    expect(p.light.diagnostics().saved.error).toBeUndefined();
    p.light.dispose();
  });
});

/** A page whose device makes the live light's passes when the test gives them, and the frames until that light is there. */
async function livePage(...zones: string[]) {
  const gpu = computeTestDevice();
  const p = page();
  p.renderer = { backend: { isWebGPUBackend: true, device: gpu.device, get: () => ({ texture: { createView: () => ({}) }, buffer: {} }) }, initTexture: () => undefined, copyTextureToTexture: () => undefined } as never;
  // A block world's light takes the probes' place: their updates need a GPU that answers.
  p.host.probesReplaced = () => true;
  p.host.setRelightBudget(1.5);
  p.show(zones);
  return {
    ...p,
    /** Frames with `draw` in each until `until`. */
    async frames(until: () => boolean, draw: () => void = () => undefined): Promise<void> {
      for (let i = 0; !until(); i += 1) {
        if (i > 60) throw new Error('never');
        draw();
        await gpu.give();
        await p.frame();
      }
    },
  };
}

/** Draws of a material that reads `textures`, and how often what it reads was let go. */
function reader(textures: SurfaceCacheTextures) {
  let gone = 0;
  textures.table.addEventListener('dispose' as never, () => (gone += 1));
  textures.atlas.addEventListener('dispose', () => (gone += 1));
  return { draw: unchangedDraw(Object.assign(new THREE.MeshStandardNodeMaterial(), { [SURFACE_READ_VARIANT]: SURFACE_READ.model, [SURFACE_READ_TEXTURES]: textures })), gone: () => gone };
}

describe('what materials read until others take its place', () => {
  it('saved light stays while something is drawn with it after the live light took over, and goes then', async () => {
    const p = await livePage('a');
    // The live light's passes are not built yet, however long the file takes to be unpacked beside the frames.
    while (p.textures() === undefined) await p.frame();
    const textures = p.textures()!;
    expect(textures.saved).toBe(true);
    const { draw, gone } = reader(textures);
    await p.frames(() => p.light.live, draw);
    // Its program for the live light is still being built: it is drawn as before.
    for (let i = 0; i < 100; i += 1) {
      await p.frame();
      draw();
    }
    expect(p.textures()?.saved).not.toBe(true);
    expect(gone()).toBe(0);
    for (let i = 0; i < 100 && gone() === 0; i += 1) await p.frame();
    expect(gone()).toBe(2);
    p.light.dispose();
    expect(gone()).toBe(2);
  });

  it('live light stays likewise when another budget makes its textures anew', async () => {
    const p = await livePage('d');
    await p.frames(() => p.light.live && p.textures() !== undefined);
    const textures = p.textures()!;
    expect(textures.saved).toBe(false);
    const { draw, gone } = reader(textures);
    p.host.setBudget(32 * 1024 * 1024);
    await p.frames(() => p.textures() !== undefined && p.textures() !== textures, draw);
    for (let i = 0; i < 100; i += 1) {
      await p.frame();
      draw();
    }
    expect(gone()).toBe(0);
    for (let i = 0; i < 100 && gone() === 0; i += 1) await p.frame();
    expect(gone()).toBe(2);
    // One out of view all that time is drawn with it yet: it binds what three makes of it again.
    expect([draw(), draw()].map((r) => r === THREE.RenderObjectRefreshType.FULL)).toEqual([true, false]);
    p.light.dispose();
  });

  it('goes with the page, whatever is drawn with it', async () => {
    const p = await livePage('d');
    await p.frames(() => p.light.live && p.textures() !== undefined);
    const { draw, gone } = reader(p.textures()!);
    p.host.setBudget(32 * 1024 * 1024);
    for (let i = 0; i < 3; i += 1) {
      await p.frame();
      draw();
    }
    expect(gone()).toBe(0);
    p.light.dispose();
    expect(gone()).toBe(2);
  });
});
