/**
 * The reflections' rest: which pixels a look for a glossy one reads, when a
 * look is made and what its answers let the passes do (a renderer that draws
 * nothing answers for the GPU).
 */
import * as THREE from 'three/webgpu';
import { texture, uniform } from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { buildsBeside } from './compute-device-fixture';
import { GLOSSY_LOOK_EVERY, GLOSSY_LOOK_STEP, REFLECTION_LEVELS, REFLECTION_REST_FRAMES, ReflectionsLight, reflectionsFlag } from './post-reflections';
import { buildReflections } from './post-reflections-pass';
import { glossyLookPlace } from './post-reflections-watch';
import { recordingRenderer } from './shadow-renderer-fixture';

/** A renderer whose looks are answered by hand: `glossy` tells whether the picture shows a glossy pixel. */
function answering() {
  const { renderer } = recordingRenderer();
  const said = { glossy: false, fails: false, silent: false };
  const quads: string[] = [];
  const looks: number[] = [];
  let waiting: (() => void)[] = [];
  const r = Object.assign(renderer, {
    backend: { get: () => undefined },
    getDrawingBufferSize: (into: THREE.Vector2) => into.set(1280, 720),
    initRenderTarget: () => undefined,
    copyTextureToTexture: () => undefined,
    render: (o: THREE.Object3D) => void quads.push(((o as THREE.Mesh).material as THREE.Material).name),
    compute: () => void looks.push(looks.length + 1),
    getArrayBufferAsync: (_: unknown, into: THREE.ReadbackBuffer) =>
      new Promise<unknown>((done, failed) => {
        const word = said.glossy ? looks.length : 0;
        const fails = said.fails;
        waiting.push(() => {
          if (fails) return failed(new Error('lost'));
          into.buffer = Uint32Array.of(word).buffer;
          done(into);
        });
      }),
  });
  /** The GPU gets to what it was asked. */
  const answer = async (): Promise<void> => {
    if (said.silent) return;
    const all = waiting;
    waiting = [];
    for (const w of all) w();
    await new Promise((done) => setTimeout(done, 0));
  };
  return { r, said, quads, looks, answer };
}

function stage(always = false) {
  const g = answering();
  const light = new ReflectionsLight();
  const map = texture(new THREE.Texture());
  const pass = { getTextureNode: () => map, getViewZNode: () => map, _cameraNear: uniform(0.1), _cameraFar: uniform(100) };
  const camera = new THREE.PerspectiveCamera();
  const built = buildReflections(g.r as never, pass as never, new THREE.Scene(), light, REFLECTION_LEVELS.medium, false, true, null, true, null, always);
  const node = built.passes as { updateBefore(frame: object): void };
  return {
    ...g,
    light,
    dispose: () => built.dispose(),
    /** Draws a frame. Its passes, and whether the scene pass read a reflection of the frame before. */
    async frame(): Promise<{ passes: number; read: boolean }> {
      const from = g.quads.length;
      built.beforeFrame(camera);
      const read = light.active.value === 1;
      node.updateBefore({ renderer: g.r });
      built.afterFrame(camera);
      await g.answer();
      return { passes: g.quads.length - from, read };
    },
  };
}

describe('a look for a glossy pixel', () => {
  it('reads another pixel of each square every time, spread over it, and all of them in time', () => {
    const n = GLOSSY_LOOK_STEP;
    const seen = new Set<string>();
    for (let k = 0; k < 4 * n * n; k += 1) {
      const [x, y] = glossyLookPlace(k);
      for (const at of [x, y]) expect(at >= 0 && at < n && Number.isInteger(at)).toBe(true);
      // Sixteen looks on end meet a thing a quarter of a square wide wherever it lies in it.
      if (k < 16) seen.add(`${Math.floor(x / (n / 4))},${Math.floor(y / (n / 4))}`);
    }
    expect(seen.size).toBeGreaterThanOrEqual(12);
    const all = new Set(Array.from({ length: 4 * n * n }, (_, k) => glossyLookPlace(k).join()));
    expect(all.size).toBe(n * n);
  });
});

describe('the reflections\' passes', () => {
  it('rest once nothing glossy was in view for a while, and start again in the frame after one is met, without a history', async () => {
    const s = stage();
    const first = await s.frame();
    expect(first).toEqual({ passes: 2, read: false });
    expect(await s.frame()).toEqual({ passes: 2, read: true });
    let ran = 2;
    while ((await s.frame()).passes > 0) ran += 1;
    expect(ran).toBeGreaterThanOrEqual(REFLECTION_REST_FRAMES);
    expect(ran).toBeLessThan(REFLECTION_REST_FRAMES + 2 * GLOSSY_LOOK_EVERY);
    // While they ran a look was made now and then; at rest each frame's is answered before the next.
    expect(s.looks.length).toBeLessThan(ran / GLOSSY_LOOK_EVERY + 3);
    const looks = s.looks.length;
    for (let i = 0; i < 10; i += 1) expect(await s.frame()).toEqual({ passes: 0, read: false });
    expect(s.looks.length).toBe(looks + 10);
    expect(s.light.stats).toMatchObject({ resting: true, rays: 0 });

    s.said.glossy = true;
    expect((await s.frame()).passes).toBe(0);
    expect(await s.frame()).toEqual({ passes: 2, read: false });
    expect(await s.frame()).toEqual({ passes: 2, read: true });
    expect(s.light.stats.resting).toBe(false);
    for (let i = 0; i < 2 * REFLECTION_REST_FRAMES; i += 1) expect((await s.frame()).passes).toBe(2);
    s.dispose();
  });

  it('go on while the program of a look is built, the first look made once it is there', async () => {
    const s = stage();
    const programs = buildsBeside(s.r);
    for (let i = 0; i < 2 * REFLECTION_REST_FRAMES; i += 1) expect((await s.frame()).passes).toBe(2);
    expect([programs.building.length, s.looks.length]).toEqual([1, 0]);
    await programs.built();
    await s.frame();
    expect(s.looks.length).toBe(1);
    let ran = 1;
    while ((await s.frame()).passes > 0 && ran < 1000) ran += 1;
    expect(s.light.stats.resting).toBe(true);
    s.dispose();
  });

  it('go on while no look is answered or one failed, and with `always`', async () => {
    const silent = stage();
    silent.said.silent = true;
    for (let i = 0; i < 2 * REFLECTION_REST_FRAMES; i += 1) expect((await silent.frame()).passes).toBe(2);
    // One look at a time.
    expect(silent.looks.length).toBe(1);

    const failing = stage();
    failing.said.fails = true;
    for (let i = 0; i < 2 * REFLECTION_REST_FRAMES; i += 1) expect((await failing.frame()).passes).toBe(2);

    const always = stage(true);
    for (let i = 0; i < 2 * REFLECTION_REST_FRAMES; i += 1) expect((await always.frame()).passes).toBe(2);
    expect(always.looks.length).toBe(0);
    expect(reflectionsFlag('?reflections=always')).toBe('always');
    for (const s of [silent, failing, always]) s.dispose();
  });
});
