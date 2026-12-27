/**
 * A further picture of a split screen: a whole scene adapter that draws with another adapter's renderer, on a canvas of
 * its own. Two adapters on three's own renderer, with only the GPU absent: what is asked to be built or drawn is taken
 * down with the canvas the renderer had then.
 */
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import type { ScreenAim } from '@thirdlight/project-model';
import { createSimulationRegistry, instantiateRuntime, type RuntimeSnapshot } from '@thirdlight/runtime';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSceneAdapter } from './index';
import { setInputRefresh } from './node-inputs';
import { baseScene, cloneJson, snapshotOf } from './test-scene';

// A renderer made here installs the page's refresh rules; the files run after this one build with three's own.
afterAll(() => setInputRefresh(false));
beforeEach(() => void vi.stubGlobal('requestAnimationFrame', (go: () => void) => setTimeout(go, 0)));
afterEach(() => void vi.unstubAllGlobals());

const canvasOf = (name: string) => ({ name, width: 64, height: 64, clientWidth: 64, clientHeight: 64, style: {}, getContext: () => ({}), addEventListener() {}, removeEventListener() {}, setAttribute() {} });

function game() {
  const snapshot = snapshotOf(cloneJson(baseScene())) as RuntimeSnapshot;
  const made = instantiateRuntime({ snapshot, registry: createSimulationRegistry(), driver: { kind: 'manual' }, clock: () => 0 });
  if (!made.ok) throw new Error('instantiate failed');
  made.runtime.start();
  made.runtime.tick(0);
  return { runtime: made.runtime, snapshot };
}

/** Two pictures of a game: what was built and drawn of each scene, by the canvas the renderer had. */
function pictures() {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const { runtime, snapshot } = game();
  const [left, right] = [canvasOf('left'), canvasOf('right')];
  /** (`cut`: the box of the canvas that is drawn, its left edge, upper edge, width and height; null: all of it.) */
  const asked: { what: 'build' | 'draw'; scene: THREE.Object3D; on: string; cut: number[] | null }[] = [];
  const createNode = (): never => {
    const r = new WebGPURenderer({ canvas: left as unknown as HTMLCanvasElement });
    const on = (): string => (r.domElement as unknown as { name: string }).name;
    Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, updateSize: () => undefined, device: { limits: { maxUniformBufferBindingSize: 65536 }, destroy() {} } });
    Object.assign(r, {
      render: (scene: THREE.Object3D) => void asked.push({ what: 'draw', scene, on: on(), cut: r.getScissorTest() ? r.getScissor(new THREE.Vector4()).toArray() : null }),
      compileAsync: async (objects: THREE.Object3D, _camera: THREE.Camera, of: THREE.Scene | null) => void asked.push({ what: 'build', scene: of ?? objects, on: on(), cut: null }),
      _destroyCanvasTarget: () => undefined,
    });
    return r as never;
  };
  const device = { lost: new Promise(() => undefined), destroy() {} };
  const first = createSceneAdapter(left, { runtime, snapshot, renderer: { preference: 'webgpu', source: 'url', deps: { gpu: () => ({}) as never, secureContext: () => true, probe: async () => ({ ok: true, device, info: {} }) as never, createNode } } });
  const second = createSceneAdapter(right, { runtime, snapshot, renderer: { preference: 'webgpu', source: 'url', shared: () => first.rendererHandle?.() ?? null } });
  return { runtime, first, second, asked, of: (a: typeof first) => asked.filter((x) => x.scene === a.threeScene!()) };
}
const task = (): Promise<void> => new Promise((go) => setTimeout(go, 0));

describe("a picture drawn with another one's renderer", () => {
  it('waits for that renderer, then is built and drawn on its own canvas, and leaves the renderer as the first has it', async () => {
    const { runtime, first, second, asked } = pictures();
    expect(second.renderFrame()).toEqual({ ok: true });
    expect(second.frameSkipped!()).toBe(true);
    const frameOf = (a: typeof first): { what: string; on: string }[] => {
      const before = asked.length;
      expect(a.renderFrame()).toEqual({ ok: true });
      return asked.slice(before);
    };
    const seen = { left: [] as ReturnType<typeof frameOf>, right: [] as ReturnType<typeof frameOf> };
    for (let i = 0; i < 12; i += 1) {
      seen.left.push(...frameOf(first));
      seen.right.push(...frameOf(second));
      await task();
    }
    for (const [on, all] of Object.entries(seen)) {
      expect(new Set(all.map((x) => x.what))).toEqual(new Set(['build', 'draw']));
      expect(new Set(all.map((x) => x.on))).toEqual(new Set([on]));
    }
    // It goes, and the other goes on.
    second.dispose();
    expect(new Set(frameOf(first).map((x) => x.on))).toEqual(new Set(['left']));
    first.dispose();
    runtime.dispose();
  });

  it('has what is built for it between two frames built on its own canvas too', async () => {
    const { runtime, first, second, of } = pictures();
    for (let i = 0; i < 6; i += 1) {
      first.renderFrame();
      await task();
    }
    // Draws handed over while its first picture is on its way: each group is begun when the last one is through, frame or not.
    const meshes = Array.from({ length: 40 }, () => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    second.threeScene!()!.add(...meshes);
    second.warm!({ objects: () => meshes, wanted: () => true, hold: () => undefined, release: () => undefined, alive: () => true });
    second.renderFrame();
    const before = of(second).length;
    for (let i = 0; i < 12; i += 1) await task();
    const between = of(second).slice(before);
    expect(between.map((x) => x.what)).toContain('build');
    expect(new Set(between.map((x) => x.on))).toEqual(new Set(['right']));
    second.dispose();
    first.dispose();
    runtime.dispose();
  });

  it('is drawn on its canvas no further than what is seen of it, and the other one goes by its own', async () => {
    const { runtime, first, second, asked } = pictures();
    const read = runtime.readCameraView!.bind(runtime);
    let aim: ScreenAim | undefined;
    runtime.readCameraView = (...to) => {
      const lens = read(...to);
      return lens === null || aim === undefined ? lens : { ...lens, aim };
    };
    const drawn = async (a: typeof first, seen?: ScreenAim['seen']): Promise<unknown[]> => {
      aim = seen === undefined ? undefined : { x: 0.25, y: 0, wide: 1, seen };
      const before = asked.length;
      expect(a.renderFrame()).toEqual({ ok: true });
      await task();
      return [...new Set(asked.slice(before).filter((x) => x.what === 'draw').map((x) => JSON.stringify(x.cut)))].map((x) => JSON.parse(x));
    };
    const RIGHT = [[0.5, 0], [1, 0], [1, 1], [0.5, 1]] as const;
    for (let i = 0; i < 8; i += 1) {
      await drawn(first);
      await drawn(second);
    }
    expect([await drawn(first), await drawn(second)]).toEqual([[null], [null]]);
    // Of 64 pixels: the right half, and some round it.
    expect(await drawn(second, RIGHT)).toEqual([[25, 0, 39, 64]]);
    expect(await drawn(first)).toEqual([null]);
    expect(await drawn(second)).toEqual([null]);
    second.dispose();
    first.dispose();
    runtime.dispose();
  });

  it('says where a place is in the picture it drew, and to which side one turns for what lies behind', async () => {
    const { runtime, first, second } = pictures();
    for (let i = 0; i < 6; i += 1) {
      first.renderFrame();
      await task();
    }
    const at = (target: { entityId?: string; point?: number[]; offset?: number[] }): number[] | null => {
      const out = [0, 0, 0];
      return first.projectToScreen!(target, out) ? out : null;
    };
    const box = [0.5, 0.5, 0];
    const ahead = at({ entityId: 'box-0001' })!;
    expect([ahead[0]! > 0.5, ahead[2]]).toEqual([true, 1]);
    expect(at({ point: box })).toEqual(ahead);
    expect(at({ point: box, offset: [0, 0.5, 0] })![1]).toBeLessThan(ahead[1]!);
    // The same way off behind the camera: on the other side, left for right and up for down.
    const opposite = first.cameraEye!()!.map((v, i) => 2 * v - box[i]!);
    expect(at({ point: opposite })).toEqual([expect.closeTo(1 - ahead[0]!, 6), expect.closeTo(1 - ahead[1]!, 6), 0]);
    expect([at({ entityId: 'no-such-one' }), at({ point: [Number.NaN, 0, 0] })]).toEqual([null, null]);
    second.dispose();
    first.dispose();
    runtime.dispose();
  });
});
