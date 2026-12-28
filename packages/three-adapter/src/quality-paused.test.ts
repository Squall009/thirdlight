/**
 * A quality change made behind the menu of a paused game: its picture stands still anyway, so the last one stays until
 * all of the next has its programs. A whole adapter on three's own renderer, with only the GPU device absent: what it
 * asks to have built is there once the test says so, and each picture drawn is taken down by what it shows.
 */
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { createSimulationRegistry, instantiateRuntime, type RuntimeSnapshot } from '@thirdlight/runtime';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSceneAdapter } from './index';
import { setInputRefresh } from './node-inputs';
import { baseScene, snapshotOf } from './test-scene';

// A renderer made here installs the page's refresh rules; the files run after this one build with three's own.
afterAll(() => setInputRefresh(false));
// Three's compile pauses for a frame; Node draws none.
beforeEach(() => void vi.stubGlobal('requestAnimationFrame', (go: () => void) => setTimeout(go, 0)));
afterEach(() => void vi.unstubAllGlobals());

const BOX = 'box-0001';

async function page() {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const snapshot = snapshotOf(baseScene()) as RuntimeSnapshot;
  const made = instantiateRuntime({ snapshot, registry: createSimulationRegistry(), driver: { kind: 'manual' }, clock: () => 0 });
  if (!made.ok) throw new Error('instantiate failed');
  const { runtime } = made;
  runtime.start();
  let now = 0;
  const canvas = { width: 64, height: 64, clientWidth: 64, clientHeight: 64, style: {}, getContext: () => ({}), addEventListener() {}, removeEventListener() {}, setAttribute() {} };
  /** What each picture shows, and the builds under way while `slow`. */
  const pictures: string[][] = [];
  const builds: (() => void)[] = [];
  let slow = false;
  const createNode = (): never => {
    const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
    Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 }, destroy() {} } });
    Object.assign(r, { render: () => undefined, compileAsync: () => (slow ? new Promise<void>((built) => builds.push(built)) : Promise.resolve()) });
    return r as never;
  };
  const device = { lost: new Promise(() => undefined), destroy() {} };
  const adapter = createSceneAdapter(canvas, {
    runtime,
    snapshot,
    occlusion: 'off',
    renderer: { preference: 'webgpu', source: 'url', deps: { gpu: () => ({}) as never, secureContext: () => true, probe: async () => ({ ok: true, device, info: {} }) as never, createNode } },
    onFrameDrawn: () => {
      const sees = new Set<string>();
      adapter.threeScene!().traverseVisible((o) => {
        const id = (o as THREE.Mesh).isMesh === true ? adapter.entityOf!(o) : null;
        if (id !== null) sees.add(id);
      });
      pictures.push([...sees]);
    },
  });
  /** So many frames of the page; the pictures drawn in them. */
  const frames = async (count: number): Promise<string[][]> => {
    const from = pictures.length;
    for (let i = 0; i < count; i += 1) {
      expect(runtime.tick((now += 1 / 60)).ok).toBe(true);
      expect(adapter.renderFrame()).toEqual({ ok: true });
      await new Promise((go) => setTimeout(go, 0));
    }
    return pictures.slice(from);
  };
  expect((await frames(20)).at(-1)).toEqual([BOX]);
  return {
    adapter,
    runtime,
    frames,
    building: () => builds.length,
    slow: (on: boolean): void => {
      slow = on;
      if (!on) for (const built of builds.splice(0)) built();
    },
    close: () => (adapter.dispose(), runtime.dispose()),
  };
}

describe('a quality change', () => {
  it('leaves a paused game its picture until all of the next one can be drawn', async () => {
    const p = await page();
    try {
      p.runtime.setPaused!(true);
      await p.frames(2);
      p.slow(true);
      p.adapter.setGraphics!({ antialias: 'off' });
      expect(await p.frames(6)).toEqual([]);
      expect(p.building()).toBeGreaterThan(0);
      expect(p.adapter.preparing!()).toBe(true);
      p.slow(false);
      const next = await p.frames(8);
      expect(next.length).toBeGreaterThan(0);
      for (const shows of next) expect(shows).toEqual([BOX]);
      expect(p.adapter.preparing!()).toBe(false);
    } finally {
      p.close();
    }
  });

  it('holds up no game that runs: what is still built is missing from its pictures meanwhile', async () => {
    const p = await page();
    try {
      p.slow(true);
      p.adapter.setGraphics!({ antialias: 'off' });
      const meanwhile = await p.frames(6);
      expect(meanwhile.length).toBeGreaterThan(0);
      expect(meanwhile.at(-1)).toEqual([]);
      expect(p.adapter.preparing!()).toBe(false);
      p.slow(false);
      expect((await p.frames(8)).at(-1)).toEqual([BOX]);
    } finally {
      p.close();
    }
  });
});
