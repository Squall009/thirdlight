/**
 * What the surface cache does on a page nothing reads it on (the low tier
 * with no saved light), and when it says that more of the light is to come:
 * the page's light object over a real host.
 */
import * as THREE from 'three/webgpu';
import { buildDistanceBrickSet, encodeDistanceBricks } from '@thirdlight/project-model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdapterSurfaceLight } from './adapter-surface-light';
import { computeTestDevice } from './compute-device-fixture';
import type { ProbeLightingHost } from './probe-grids';
import { SurfaceCacheHost } from './surface-cache-host';
import { SURFACE_READ, lookupSurfaceCpu } from './surface-cache-lookup';
import { SURFACE_READ_LIVE_KEY, type SurfaceCacheTextures } from './surface-cache-read';
import { SurfaceProbePass } from './surface-probe-pass';

const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 1, 5, 1];

/** A model file of a metre-wide box standing on the origin. */
function crate(): Uint8Array {
  const positions = Array.from({ length: 8 }, (_, i) => [(i & 1) - 0.5, (i >> 1) & 1, (i >> 2) - 0.5] as [number, number, number]);
  const quads = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  return encodeDistanceBricks({ sets: [buildDistanceBrickSet('', [{ positions, triangles: quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]] as [number, number, number][]), uv1: null }])!] });
}

/** A page with one static model, on a renderer with no device; `frame` runs a frame's surface light, listing each time. */
function page(): { host: SurfaceCacheHost; light: AdapterSurfaceLight; alive: Set<string>; reads: () => number; frame: () => void } {
  let reads = 0;
  const alive = new Set(['crate']);
  const host = new SurfaceCacheHost(
    {
      models: () => [{ id: 'crate', assetId: 'crate', version: 1, piece: null, world }],
      bricks: () => {
        reads += 1;
        return new Promise<Uint8Array>(() => undefined);
      },
      modelAlive: (id) => alive.has(id),
    },
    1024 * 1024,
  );
  const light = new AdapterSurfaceLight(host, new THREE.Scene(), new Map(), { worldMatrixOf: () => false } as never);
  const frame = (): void => {
    host.touch();
    light.beforeFrame({} as never, { forEachLight: () => undefined } as never, [0, 0, 0]);
  };
  return { host, light, alive, reads: () => reads, frame };
}

describe('the surface cache on a page', () => {
  it('reads no model while nothing reads it, and its objects\' slots still go as they leave', () => {
    const p = page();
    const slot = p.host.modelSlots.slotOf('gone', '');
    p.frame();
    expect(p.reads()).toBe(0);
    expect(p.host.probes.count).toBe(0);
    expect(p.host.modelSlots.slotOf('next', '')).toBe(slot);
    p.light.dispose();
  });

  it('lists the scene once the live light has a budget, the scene has saved light, or a view is asked for', () => {
    const live = page();
    live.host.setRelightBudget(1.5);
    live.frame();
    expect(live.reads()).toBe(1);

    const saved = page();
    saved.light.setBakes({ town: { surface: { files: ['a'], createdAt: 'now' } } });
    saved.light.followScenes(['elsewhere']);
    saved.frame();
    expect(saved.reads()).toBe(0);
    saved.light.followScenes(['town']);
    saved.frame();
    expect(saved.reads()).toBe(1);

    const viewed = page();
    viewed.light.setLightingView({ cache: false, probes: true, rooms: false, stale: false });
    viewed.frame();
    expect(viewed.reads()).toBe(1);
    for (const p of [live, saved, viewed]) p.light.dispose();
  });
});

describe('the live light on a graphics device that was lost while it started', () => {
  it('stays off there, and starts on the one that takes its place', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const p = page();
    p.host.setRelightBudget(1.5);
    const gpu = computeTestDevice();
    const rendererOn = (device: object) => ({ backend: { isWebGPUBackend: true, device, get: () => ({ texture: { createView: () => ({}) }, buffer: {} }) }, initTexture: () => undefined });
    const frame = (renderer: object): void => p.light.beforeFrame(renderer as never, { forEachLight: () => undefined } as never, [0, 0, 0]);
    const lost = rendererOn(Object.assign(Object.create(gpu.device) as object, { createShaderModule: () => { throw new Error('the instance is gone'); } }));
    frame(lost);
    expect(p.light.offReason).toBe('starting');
    for (let i = 0; i < 5; i += 1) await gpu.give();
    frame(lost);
    expect([p.light.offReason, p.light.live, said.mock.calls.length]).toEqual(['failed', false, 1]);
    const next = rendererOn(gpu.device);
    frame(next);
    expect(p.light.offReason).toBe('starting');
    for (let i = 0; i < 20 && !p.light.live; i += 1) await gpu.give();
    expect(p.light.live).toBe(true);
    p.light.dispose();
    said.mockRestore();
  });
});

describe('the light of the sky on the live probes', () => {
  it('is waited for: a probe lit without it would show the dark where the scene starts until its turn came again', async () => {
    const gpu = computeTestDevice();
    /** The sky's light on its way back from the GPU: it is there once called. */
    let give: (() => void) | null = null;
    const renderer = {
      backend: { isWebGPUBackend: true, device: gpu.device, get: () => ({ texture: { createView: () => ({}) }, buffer: {} }) },
      initTexture: () => undefined, getRenderTarget: () => null, setRenderTarget: () => undefined, render: () => undefined,
      readRenderTargetPixelsAsync: (_t: unknown, _x: number, _y: number, w: number) => new Promise((there) => (give = () => there(new Float32Array(w * 4).fill(2)))),
    };
    /** The model's file, read once the light runs: the frame that places the probes then has the light to light them. */
    let read: (() => void) | null = null;
    const host = new SurfaceCacheHost({ models: () => [{ id: 'crate', assetId: 'crate', version: 1, piece: null, world }], bricks: () => new Promise((there) => (read = () => there(crate()))) }, 1024 * 1024);
    const scene = new THREE.Scene();
    scene.environment = new THREE.Texture();
    const probes = { setLive: () => undefined, light: () => null, behind: false } as unknown as ProbeLightingHost;
    const light = new AdapterSurfaceLight(host, scene, new Map(), { worldMatrixOf: () => false } as never, probes);
    host.setRelightBudget(1.5);
    const given = vi.spyOn(SurfaceProbePass.prototype, 'run');
    const draw = async (frames: number): Promise<void> => {
      for (let i = 0; i < frames; i += 1) {
        light.prepare(renderer as never);
        light.beforeFrame(renderer as never, { forEachLight: () => undefined } as never, [5, 1, 3]);
        await gpu.give();
      }
    };
    for (let i = 0; i < 40 && !(light.live && read !== null); i += 1) await draw(1);
    expect([light.live, host.probes.count]).toEqual([true, 0]);
    read!();
    for (let i = 0; i < 80 && host.probes.count === 0; i += 1) await draw(1);
    await draw(5);
    expect([host.probes.count > 0, give !== null, given.mock.calls.length]).toEqual([true, true, 0]);
    give!();
    await draw(2);
    expect(given.mock.calls.length).toBeGreaterThan(0);
    for (const [input] of given.mock.calls) expect(input.sky[0]).toBeGreaterThan(0);
    given.mockRestore();
    light.dispose();
  });
});

describe('the live light of a view drawn on demand', () => {
  afterEach(() => void vi.restoreAllMocks());

  it('says that more is to come until every prop is lit and in the table the materials read it by, and again once one moved', async () => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const gpu = computeTestDevice();
    const renderer = { backend: { isWebGPUBackend: true, device: gpu.device, get: () => ({ texture: { createView: () => ({}) }, buffer: {} }) }, initTexture: () => undefined };
    const at = [0, 6, 12].map((x) => ({ x }));
    const world = (x: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1];
    const host = new SurfaceCacheHost({ models: () => at.map(({ x }, i) => ({ id: `p${i}`, assetId: 'crate', version: 1, piece: null, world: world(x) })), bricks: () => Promise.resolve(crate()) }, 16 * 1024 * 1024);
    const scene = new THREE.Scene();
    const light = new AdapterSurfaceLight(host, scene, new Map(), { worldMatrixOf: () => false } as never);
    // A block world's light takes the probes' place: their updates need a GPU that answers.
    host.probesReplaced = () => true;
    host.setRelightBudget(1.5);
    const slots = at.map((_, i) => host.modelSlots.slotOf(`p${i}`, ''));
    const frame = (): void => {
      now += 16;
      light.beforeFrame(renderer as never, { forEachLight: () => undefined } as never, [5, 1, 3]);
    };
    /** The props whose light the materials find, on their tops where they stand now. */
    const found = (): number => {
      const tex = scene.userData[SURFACE_READ_LIVE_KEY] as SurfaceCacheTextures | undefined;
      return tex === undefined ? 0 : at.filter(({ x }, i) => lookupSurfaceCpu(tex.table.array as Uint32Array, SURFACE_READ.model, [x + 0.1, 1, 0.1], [0, 1, 0], { slot: slots[i]! }) !== null).length;
    };
    /** Frames drawn as long as it says that more is to come. */
    const drawOn = async (): Promise<number> => {
      let frames = 0;
      do {
        frame();
        frames += 1;
        // What is read or built beside the frames comes between them.
        await gpu.give();
      } while (light.settling && frames < 200);
      return frames;
    };
    expect(light.settled).toBe(false);
    expect(await drawOn()).toBeLessThan(200);
    // Its programs were built meanwhile, or they are here now: the page draws again when they are.
    for (let i = 0; i < 20 && !light.live; i += 1) await gpu.give();
    expect(light.live).toBe(true);
    expect(await drawOn()).toBeLessThan(200);
    expect(light.settled).toBe(true);
    expect(found()).toBe(3);
    expect(host.relight.isSettled).toBe(true);
    // Nothing changes while it stands still.
    frame();
    expect([light.settling, light.settled]).toEqual([false, true]);

    at[1]!.x = 8;
    host.touch();
    frame();
    expect([light.settling, light.settled]).toEqual([true, false]);
    expect(await drawOn()).toBeLessThan(200);
    expect(found()).toBe(3);
    expect(light.settled).toBe(true);
    light.dispose();
  });
});
