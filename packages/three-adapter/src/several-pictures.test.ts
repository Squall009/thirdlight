/**
 * Several pictures of one scene: a split screen's players each have a canvas and a view of their own, and everything
 * there is to see is there once. On three's own renderer, with only the GPU absent: what is asked to be drawn is taken
 * down with the canvas the renderer had then and what the camera saw.
 */
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import type { ScreenAim } from '@thirdlight/project-model';
import { createSimulationRegistry, instantiateRuntime, type RuntimeSnapshot } from '@thirdlight/runtime';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSceneAdapter } from './index';
import { setInputRefresh } from './node-inputs';
import { inRehearsal } from './stack-rehearsal';
import { baseScene, cloneJson, snapshotOf } from './test-scene';

// A renderer made here installs the page's refresh rules; the files run after this one build with three's own.
afterAll(() => setInputRefresh(false));
beforeEach(() => void vi.stubGlobal('requestAnimationFrame', (go: () => void) => setTimeout(go, 0)));
afterEach(() => void vi.unstubAllGlobals());

const canvasOf = (name: string, clientWidth = 64) => ({ name, width: 64, height: 64, clientWidth, clientHeight: 64, style: { imageRendering: '' }, getContext: () => ({}), addEventListener() {}, removeEventListener() {}, setAttribute() {} });
const task = (): Promise<void> => new Promise((go) => setTimeout(go, 0));

interface Drawn {
  readonly on: string;
  readonly camera: THREE.PerspectiveCamera;
  readonly at: number[];
  /** The ids of the objects some of whose meshes the camera sees. */
  readonly sees: string[];
  /** The middle (x) of what the sun's shadow maps cover for it (null: no sun). */
  readonly sunAt: number | null;
  /** The box of the canvas that is drawn: its left edge, upper edge, width and height (null: all of it). */
  readonly cut: number[] | null;
}

const SUN = { id: 'sun', name: 'Sun', components: { transform: { position: [0, 20, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, light: { type: 'directional', color: '#ffffff', intensity: 1, direction: [0.3, -1, 0.2], castShadow: true } } };

/** (`stack`: whether the frames go through image effects; else the scene is drawn straight on the canvas; `sun`: one that casts is in the scene.) */
async function setup({ webgpu = true, stack = false, sun = false } = {}) {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const scene = cloneJson(baseScene());
  if (sun) (scene as { entities: unknown[] }).entities.push(cloneJson(SUN));
  const snapshot = snapshotOf(scene) as RuntimeSnapshot;
  const made = instantiateRuntime({ snapshot, registry: createSimulationRegistry(), driver: { kind: 'manual' }, clock: () => 0 });
  if (!made.ok) throw new Error('instantiate failed');
  const { runtime } = made;
  runtime.start();
  runtime.tick(0);
  const drawn: Drawn[] = [];
  /** The canvases a stack put its picture on. */
  const quads: string[] = [];
  const left = canvasOf('left');
  const createNode = (): never => {
    const r = new WebGPURenderer({ canvas: left as unknown as HTMLCanvasElement });
    Object.assign(r.backend, { isWebGPUBackend: webgpu, init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, updateSize: () => undefined, device: { limits: { maxUniformBufferBindingSize: 65536 }, destroy() {} } });
    Object.assign(r, {
      render: (scene: THREE.Object3D, camera: THREE.PerspectiveCamera) => {
        if (scene.name === 'Render Pipeline' && !inRehearsal()) quads.push((r.domElement as unknown as { name: string }).name);
        if (scene !== adapter.threeScene!()) return;
        const sees = new Set<string>();
        scene.traverseVisible((o) => {
          const id = (o as THREE.Mesh).isMesh === true && camera.layers.test(o.layers) ? adapter.entityOf!(o) : null;
          if (id !== null) sees.add(id);
        });
        const light = scene.children.find((c) => (c as THREE.DirectionalLight).isDirectionalLight === true) as THREE.DirectionalLight | undefined;
        drawn.push({ on: (r.domElement as unknown as { name: string }).name, camera, at: camera.position.toArray(), sees: [...sees].sort(), sunAt: light === undefined ? null : Math.round(light.target.position.x), cut: r.getScissorTest() ? r.getScissor(new THREE.Vector4()).toArray() : null });
      },
      compileAsync: async () => undefined,
      _destroyCanvasTarget: () => undefined,
    });
    return r as never;
  };
  const device = { lost: new Promise(() => undefined), destroy() {} };
  const adapter = createSceneAdapter(left, { runtime, snapshot, renderer: { preference: 'webgpu', source: 'url', deps: { gpu: () => ({}) as never, secureContext: () => true, probe: async () => ({ ok: true, device, info: {} }) as never, createNode } }, ...(stack ? {} : { occlusion: 'off' as const, render: { sharpPixels: true } }) });
  /** One more picture, seen from (x, 2, 9) towards the boxes; `hidden`: what its view does not show; `aim`: how much of it is seen, and where its middle is. */
  const add = (name: string, x: number, width?: number) => {
    const view = { x, hidden: new Set<string>() as ReadonlySet<string>, told: [] as string[], aim: undefined as ScreenAim | undefined };
    const picture = adapter.addPicture!(canvasOf(name, width), {
      readCameraView: (p, r) => {
        [view.x, 2, 9].forEach((v, i) => (p[i] = v));
        [0, 0, 0, 1].forEach((v, i) => (r[i] = v));
        return { fovY: 50, near: 0.1, far: 200, between: 1, aim: view.aim } as never;
      },
      setCameraViewport: (w, h) => (view.told.push(`${w}x${h}`), true),
      hiddenEntities: () => view.hidden,
    });
    return { picture, view };
  };
  /** A frame's draws of the scene. */
  const frame = async (): Promise<Drawn[]> => {
    drawn.length = quads.length = 0;
    expect(adapter.renderFrame()).toEqual({ ok: true });
    await task();
    return [...drawn];
  };
  for (let i = 0; i < 12 && (await frame()).length + quads.length === 0; i += 1) await task();
  return { adapter, runtime, add, frame, quads };
}

describe('several pictures of one scene', () => {
  it('are drawn in one frame, the further ones first, each on its canvas and through its camera', async () => {
    const { adapter, runtime, add, frame } = await setup();
    expect((await frame()).map((d) => d.on)).toEqual(['left']);
    const [b, c] = [add('middle', 3, 32), add('right', -3)];
    for (let i = 0; i < 30 && b.picture.frames === 0; i += 1) await frame();
    const all = await frame();
    expect(all.map((d) => d.on)).toEqual(['middle', 'right', 'left']);
    expect(all.slice(0, 2).map((d) => d.at)).toEqual([[3, 2, 9], [-3, 2, 9]]);
    expect(new Set(all.map((d) => d.camera)).size).toBe(3);
    expect(all.map((d) => d.camera.aspect)).toEqual([0.5, 1, 1]);
    expect(b.view.told).toEqual(['32x64']);
    // One that nobody sees is not drawn, and is again as soon as somebody does.
    const seen = b.picture.frames;
    b.picture.rest(true);
    expect((await frame()).map((d) => d.on)).toEqual(['right', 'left']);
    expect(b.picture.frames).toBe(seen);
    b.picture.rest(false);
    expect((await frame()).map((d) => d.on)).toEqual(['middle', 'right', 'left']);
    // Its player goes.
    b.picture.remove();
    expect((await frame()).map((d) => d.on)).toEqual(['right', 'left']);
    adapter.dispose();
    runtime.dispose();
  });

  it("far from each other have the sun's shadow round their own place, those of one place drawn one after another", async () => {
    const { adapter, runtime, add, frame } = await setup({ sun: true });
    const [b, c] = [add('middle', 4), add('right', 400)];
    for (let i = 0; i < 30 && (b.picture.frames === 0 || c.picture.frames === 0); i += 1) await frame();
    for (let i = 0; i < 80; i += 1) await frame();
    expect((await frame()).map((d) => [d.on, d.sunAt])).toEqual([['right', 400], ['middle', 2], ['left', 2]]);
    adapter.dispose();
    runtime.dispose();
  });

  it('have their image effects each: one that comes is shown from the frame on its own are ready in', async () => {
    const { adapter, runtime, add, frame, quads } = await setup({ stack: true });
    await frame();
    expect(quads).toEqual(['left']);
    const b = add('right', 3);
    const seen: string[] = [];
    for (let i = 0; i < 40 && b.picture.frames === 0; i += 1) {
      await frame();
      seen.push(quads.join());
    }
    // The first player's goes on all the while.
    expect(seen.every((on) => on.endsWith('left'))).toBe(true);
    expect(seen.at(-1)).toBe('right,left');
    adapter.dispose();
    runtime.dispose();
  });

  it('each leave out what their view does not show; what none shows is gone from the scene', async () => {
    const { adapter, runtime, add, frame } = await setup();
    const b = add('right', 0);
    for (let i = 0; i < 30 && b.picture.frames === 0; i += 1) await frame();
    const seen = async (): Promise<Record<string, boolean>> => Object.fromEntries((await frame()).map((d) => [d.on, d.sees.includes('box-0001')]));
    expect(await seen()).toEqual({ right: true, left: true });
    b.view.hidden = new Set(['box-0001']);
    expect(await seen()).toEqual({ right: false, left: true });
    runtime.hiddenEntities = () => b.view.hidden;
    expect(await seen()).toEqual({ right: false, left: false });
    b.view.hidden = new Set();
    runtime.hiddenEntities = () => new Set(['box-0001']);
    expect(await seen()).toEqual({ right: true, left: false });
    adapter.dispose();
    runtime.dispose();
  });

  it('are drawn on their canvas no further than what is seen of them, and the first goes by its own', async () => {
    const { adapter, runtime, add, frame } = await setup();
    const b = add('right', 0);
    for (let i = 0; i < 30 && b.picture.frames === 0; i += 1) await frame();
    const cuts = async (seen?: ScreenAim['seen']): Promise<unknown[]> => {
      b.view.aim = seen === undefined ? undefined : { x: 0.25, y: 0, wide: 1, seen };
      return (await frame()).map((d) => [d.on, d.cut]);
    };
    const whole = [['right', null], ['left', null]];
    expect(await cuts()).toEqual(whole);
    // Of 64 pixels: the right half, and some round it.
    expect(await cuts([[0.5, 0], [1, 0], [1, 1], [0.5, 1]])).toEqual([['right', [25, 0, 39, 64]], ['left', null]]);
    expect(await cuts()).toEqual(whole);
    adapter.dispose();
    runtime.dispose();
  });

  it('each say where a place is in them', async () => {
    const { adapter, runtime, add, frame } = await setup();
    const b = add('right', 0);
    for (let i = 0; i < 30 && b.picture.frames === 0; i += 1) await frame();
    const where = async (x: number): Promise<number[]> => {
      b.view.x = x;
      await frame();
      const out = [0, 0, 0];
      expect(b.picture.projectToScreen({ point: [0, 2, 0] }, out)).toBe(true);
      return out;
    };
    expect(await where(0)).toEqual([0.5, 0.5, 1]);
    expect((await where(2))[0]).toBeLessThan(0.5);
    expect(b.picture.cameraEye()).toEqual([2, 2, 9]);
    // Something behind it: on the side one turns to for seeing it, as far off as what lies the same way ahead.
    const at = (target: Parameters<typeof b.picture.projectToScreen>[0]): number[] => {
      const out = [0, 0, 0];
      return b.picture.projectToScreen(target, out) ? out : [];
    };
    const ahead = at({ point: [0, 3, 0] });
    expect(at({ point: [4, 1, 18] })).toEqual([expect.closeTo(1 - ahead[0]!, 6), expect.closeTo(1 - ahead[1]!, 6), 0]);
    expect(at({ point: [0, 2, 0], offset: [0, 1, 0] })).toEqual(ahead);
    expect([at({ entityId: 'nobody' }), at({ point: [Number.NaN, 0, 0] })]).toEqual([[], []]);
    adapter.dispose();
    runtime.dispose();
  });

  it('are not to be had from a renderer that draws on one canvas only: the first goes on alone', async () => {
    const { adapter, runtime, add, frame } = await setup({ webgpu: false });
    const b = add('right', 0);
    for (let i = 0; i < 6; i += 1) expect((await frame()).map((d) => d.on)).toEqual(['left']);
    expect([b.picture.refused, b.picture.frames]).toEqual([true, 0]);
    adapter.dispose();
    runtime.dispose();
  });
});
