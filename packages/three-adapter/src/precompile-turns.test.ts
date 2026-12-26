import { frameArbiter } from '@thirdlight/shared';
import * as THREE from 'three';
import { mrt, output } from 'three/tsl';
import { MeshBasicNodeMaterial, type MRTNode, WebGPURenderer } from 'three/webgpu';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildPacerOf } from './build-pacer';
import { installBuildMarks, installPrecompileTargets, type KeptLights } from './node-builds';
import { installPrecompileTurns } from './precompile-turns';

interface Inner {
  _callDepth: number;
  _precompilationState: object | null;
  _currentRenderContext: { id: number } | null;
  _handleObjectFunction: unknown;
  _compilationPromises: unknown;
  _textures: unknown;
  _background: { update(...a: unknown[]): void };
  _geometries: { updateForRender(ro: unknown): void };
  _bindings: { updateForRender(ro: unknown): void };
  _pipelines: { getForRender(ro: { object: THREE.Object3D; context: { mrt: unknown } }): void };
}

/** three's own renderer and compile, only the GPU absent; `made`: whether each pipeline was made with its context's outputs. */
async function compiler(): Promise<{ r: WebGPURenderer; inner: Inner; scene: THREE.Scene; made: Record<string, boolean>; failOn: Set<string>; mesh(name: string): THREE.Mesh; compile(mesh: THREE.Object3D, outputs: MRTNode | null): Promise<void> }> {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 } } });
  await r.init();
  const inner = r as unknown as Inner;
  const made: Record<string, boolean> = {};
  const failOn = new Set<string>();
  const targets = new WeakMap<THREE.RenderTarget, object>();
  inner._textures = {
    updateRenderTarget() {},
    get: (t: THREE.RenderTarget) => {
      if (!targets.has(t)) targets.set(t, { textures: t.textures, depthTexture: null, width: 8, height: 8 });
      return targets.get(t);
    },
  };
  inner._background.update = () => undefined;
  inner._geometries.updateForRender = () => undefined;
  inner._bindings.updateForRender = () => undefined;
  inner._pipelines.getForRender = (ro) => {
    if (failOn.has(ro.object.name)) throw new Error('no pipeline');
    made[ro.object.name] = r.getMRT() === ro.context.mrt;
  };
  installBuildMarks(r);
  installPrecompileTargets(r);
  installPrecompileTurns(r);
  const camera = new THREE.PerspectiveCamera();
  const scene = new THREE.Scene();
  return {
    r,
    inner,
    scene,
    made,
    failOn,
    mesh: (name) => {
      const material = new MeshBasicNodeMaterial();
      const m = new THREE.Mesh(new THREE.BoxGeometry(), material);
      m.name = name;
      m.frustumCulled = false;
      return m;
    },
    compile: (mesh, outputs) => {
      const target = new THREE.RenderTarget(8, 8, { count: outputs === null ? 1 : 2 });
      target.textures[0]!.name = 'output';
      if (outputs !== null) target.textures[1]!.name = 'velocity';
      r.setRenderTarget(target);
      r.setMRT(outputs);
      const job = r.compileAsync(mesh, camera, scene) as unknown as Promise<void>;
      r.setRenderTarget(null);
      r.setMRT(null);
      return job;
    },
  };
}

// Three's compile pauses for a frame; Node draws none.
beforeEach(() => void vi.stubGlobal('requestAnimationFrame', (go: () => void) => setTimeout(go, 0)));
afterEach(() => void vi.unstubAllGlobals());

const atRest = (c: { r: WebGPURenderer; inner: Inner }): unknown[] => [c.inner._callDepth, c.inner._precompilationState, c.inner._currentRenderContext?.id ?? null, c.r.getMRT(), c.r.getRenderTarget()];

describe('programs built ahead by two compiles', () => {
  it('are each made with their own outputs when both go on at once, and leave the renderer as it was', async () => {
    const c = await compiler();
    const rest = atRest(c);
    const pacer = buildPacerOf(c.r);
    // Frames are drawn: both builds wait for room; then frames stop, and both go on in one task.
    pacer.frameDrawn(performance.now() - 100, 16);
    const jobs = [c.compile(c.mesh('one output'), null), c.compile(c.mesh('two outputs'), mrt({ output, velocity: output }))];
    await new Promise((go) => setTimeout(go, 0));
    pacer.quiet();
    await Promise.all(jobs);
    expect(c.made).toEqual({ 'one output': true, 'two outputs': true });
    expect(atRest(c)).toEqual(rest);
  });

  it('each read their own material: a program never samples a texture only the other has', async () => {
    const c = await compiler();
    const pacer = buildPacerOf(c.r);
    const nodes = (c.r as unknown as { _nodes: { getForRenderAsync(ro: { object: THREE.Object3D }, y?: unknown): Promise<{ fragmentShader: string }> } })._nodes;
    const sampled: Record<string, boolean> = {};
    const build = nodes.getForRenderAsync.bind(nodes);
    nodes.getForRenderAsync = async (ro, y) => {
      const state = await build(ro, y);
      sampled[ro.object.name] = state.fragmentShader.includes('textureSample');
      return state;
    };
    const mapped = c.mesh('mapped');
    (mapped.material as MeshBasicNodeMaterial).map = new THREE.Texture();
    pacer.frameDrawn(performance.now() - 100, 16);
    const jobs = [c.compile(mapped, null), c.compile(c.mesh('plain'), null)];
    await new Promise((go) => setTimeout(go, 0));
    pacer.quiet();
    await Promise.allSettled(jobs);
    expect(sampled).toEqual({ mapped: true, plain: false });
  });

  it('are not begun in the task that asked, whose frame is still to be drawn, also when the program is there', async () => {
    const c = await compiler();
    const rest = atRest(c);
    const mesh = c.mesh('kept');
    await c.compile(mesh, null);
    const again = c.compile(mesh, null);
    expect(atRest(c)).toEqual(rest);
    await again;
    expect(atRest(c)).toEqual(rest);
  });
});

describe('the textures of draws built ahead while a game\'s frames are shown', () => {
  const FRAME_MS = 1000 / 60;
  afterEach(() => {
    frameArbiter.held();
    frameArbiter.setInterval(null);
  });

  /** A precompile of three draws of one program, each with a picture that takes a frame's share; `frames` frames of a game are drawn meanwhile. */
  const watched = async (frames: number): Promise<{ sent: number[]; made(): number; job: Promise<void>; quiet(): void }> => {
    const c = await compiler();
    const there = new Set<object>();
    const kept = c.inner._textures as { get(t: object): object };
    c.inner._textures = { ...kept, has: (t: object) => there.has(t), get: (t: object) => (there.has(t) ? { initialized: true } : kept.get(t)), updateTexture: (t: object) => void there.add(t) };
    // Three sends what a draw it has the program of wears.
    c.inner._bindings.updateForRender = (ro) => void there.add((ro as { material: MeshBasicNodeMaterial }).material.map!);
    const draws = new THREE.Group();
    for (let i = 0; i < 3; i += 1) {
      const mesh = c.mesh(`worn ${i}`);
      (mesh.material as MeshBasicNodeMaterial).map = Object.assign(new THREE.DataTexture(null, 1024, 1024), { needsUpdate: true });
      draws.add(mesh);
    }
    const pacer = buildPacerOf(c.r);
    let at = 1000;
    vi.stubGlobal('document', { timeline: { get currentTime() { return at; } } });
    frameArbiter.setInterval(FRAME_MS);
    const frame = async (): Promise<void> => {
      at += FRAME_MS;
      frameArbiter.beginFrame(at);
      frameArbiter.shown(at + 1);
      frameArbiter.endFrame();
      pacer.frameDrawn(performance.now(), FRAME_MS);
      await new Promise((go) => setTimeout(go, 2));
    };
    await frame();
    const job = c.compile(draws, null);
    const sent: number[] = [];
    for (let i = 0; i < frames; i += 1) {
      await frame();
      sent.push(there.size);
    }
    return { sent, made: () => Object.keys(c.made).length, job, quiet: () => pacer.quiet() };
  };

  it('go a few a frame, also where the program is there already', async () => {
    const w = await watched(60);
    await w.job;
    for (const [i, n] of w.sent.entries()) expect(n - (w.sent[i - 1] ?? 0)).toBeLessThanOrEqual(1);
    expect(w.sent.at(-1)).toBe(3);
    expect(w.made()).toBe(3);
  });

  it('hold nothing up once no frame is drawn any more', async () => {
    const w = await watched(1);
    expect(w.sent[0]).toBeLessThan(3);
    w.quiet();
    await w.job;
    expect(w.made()).toBe(3);
  });
});

describe('a draw that changes while its program is built a step a frame', () => {
  /** Every step waits for a frame, and `change` happens in the one before the `at`-th wait ends. */
  const paced = async (at: number, change: (mesh: THREE.Mesh, c: Awaited<ReturnType<typeof compiler>>) => void): Promise<{ c: Awaited<ReturnType<typeof compiler>>; rest: unknown[]; job: Promise<void>; built: { fragmentShader: string }[]; waits: () => number }> => {
    const c = await compiler();
    const rest = atRest(c);
    const pacer = buildPacerOf(c.r);
    const mesh = c.mesh('changing');
    let waits = 0;
    pacer.stepDone = () => true;
    pacer.turn = async () => {
      waits += 1;
      if (waits === at) change(mesh, c);
    };
    const nodes = (c.r as unknown as { _nodes: { nodeBuilderCache: Map<unknown, { fragmentShader: string }> } })._nodes;
    const job = c.compile(mesh, null);
    await job.catch(() => undefined);
    return { c, rest, job, built: [...nodes.nodeBuilderCache.values()], waits: () => waits };
  };

  it('is built from its material as it is now, never half of each', async () => {
    for (const at of [1, 2, 4, 6, 9]) {
      const p = await paced(at, (mesh) => {
        const m = mesh.material as MeshBasicNodeMaterial;
        m.map = new THREE.Texture();
        m.needsUpdate = true;
      });
      await p.job;
      expect(p.waits()).toBeGreaterThanOrEqual(at);
      expect(p.built.map((b) => b.fragmentShader.includes('textureSample')), `changed at wait ${at}`).toEqual([true]);
      expect(p.c.made).toEqual({ changing: true });
      expect(atRest(p.c)).toEqual(p.rest);
    }
  });

  it('has no program when it was let go, and no plain one in its place', async () => {
    for (const at of [1, 3, 6]) {
      const p = await paced(at, (mesh) => {
        for (const name of Object.keys(mesh.geometry.attributes)) mesh.geometry.deleteAttribute(name);
      });
      await expect(p.job).rejects.toThrow(/geometry/);
      expect(p.built).toEqual([]);
      expect(atRest(p.c)).toEqual(p.rest);
    }
  });

  it('nor when the scene is lit by others meanwhile: half of it would be of those, and shared as the first ones\'', async () => {
    for (const at of [1, 3, 6]) {
      const p = await paced(at, (_, { r, scene }) => {
        ((r as unknown as { lighting: { getNode(s: THREE.Scene): KeptLights } }).lighting.getNode(scene)).past = true;
      });
      await expect(p.job).rejects.toThrow(/lights/);
      expect(p.built).toEqual([]);
      expect(atRest(p.c)).toEqual(p.rest);
    }
  });
});

describe('a compile that fails', () => {
  it('at a draw is ended, and the next one builds', async () => {
    const c = await compiler();
    const rest = atRest(c);
    c.failOn.add('bad');
    await expect(c.compile(c.mesh('bad'), null)).rejects.toThrow('no pipeline');
    expect(atRest(c)).toEqual(rest);
    await c.compile(c.mesh('good'), null);
    expect(c.made).toEqual({ good: true });
    expect(atRest(c)).toEqual(rest);
  });

  it('while its scene is collected leaves the renderer drawing, not collecting', async () => {
    const c = await compiler();
    const rest = atRest(c);
    const { _handleObjectFunction, _compilationPromises } = c.inner;
    const mesh = c.mesh('thrown');
    Object.defineProperty(mesh, 'layers', { get: () => { throw new Error('gone'); } });
    await expect(c.compile(mesh, null)).rejects.toThrow('gone');
    expect(atRest(c)).toEqual(rest);
    expect([c.inner._handleObjectFunction, c.inner._compilationPromises]).toEqual([_handleObjectFunction, _compilationPromises]);
  });
});
