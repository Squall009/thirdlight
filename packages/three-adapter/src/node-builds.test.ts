import * as THREE from 'three';
import { mrt, output } from 'three/tsl';
import { MeshStandardNodeMaterial, type MRTNode, WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { buildKeepFromUrl, installBuildMarks, installBuildReuse, installPrecompileTargets, installProgramKeys, listenBuildReleased, listenFrameBuilds, NODE_BUILD_MARK, pinBuilds, pipelinesLeft, RELEASED_BUILD_KEEP_MS, setPrecompileSyncBuild } from './node-builds';
import { programRenderer } from './test-programs';
import { buildOnly } from './test-wgsl';

/**
 * The parts of three 0.186's NodeManager and Pipelines the reuse patches,
 * with three's own release rules: a render object deleted takes a use off
 * its build (gone from the cache at none); a pipeline or program no render
 * object uses is released.
 */
function stubRenderer(): {
  renderer: Record<string, unknown>;
  nodes: { nodeBuilderCache: Map<string, { usedTimes: number }>; data: Map<object, { nodeBuilderState?: { usedTimes: number } }> };
  pipelines: { caches: Map<string, { usedTimes: number; cacheKey: string }>; released: string[] };
  draw(key: string): object;
  drop(ro: object): void;
} {
  const nodeBuilderCache = new Map<string, { usedTimes: number }>();
  const data = new Map<object, { nodeBuilderState?: { usedTimes: number } }>();
  const caches = new Map<string, { usedTimes: number; cacheKey: string }>();
  const released: string[] = [];
  const nodes = {
    nodeBuilderCache,
    data,
    getForRender(ro: { initialCacheKey: string }) {
      const d = data.get(ro)!;
      let state = nodeBuilderCache.get(ro.initialCacheKey);
      if (state === undefined) nodeBuilderCache.set(ro.initialCacheKey, (state = { usedTimes: 0 }));
      state.usedTimes += 1;
      d.nodeBuilderState = state;
      return state;
    },
    getForRenderCacheKey: (ro: { initialCacheKey: string }) => ro.initialCacheKey,
    get(o: object) {
      if (!data.has(o)) data.set(o, {});
      return data.get(o)!;
    },
    delete(o: object) {
      const state = data.get(o)?.nodeBuilderState;
      if (state !== undefined) {
        state.usedTimes -= 1;
        if (state.usedTimes === 0) nodeBuilderCache.delete((o as { initialCacheKey: string }).initialCacheKey);
      }
      data.delete(o);
    },
  };
  const pipelines = {
    caches,
    released,
    _getRenderPipeline: () => undefined,
    _releasePipeline(p: { cacheKey: string }) {
      caches.delete(p.cacheKey);
      released.push(p.cacheKey);
    },
    _releaseProgram: () => undefined,
  };
  const renderer = { _nodes: nodes, _pipelines: pipelines };
  const pipelineOf = new Map<object, { usedTimes: number; cacheKey: string }>();
  return {
    renderer,
    nodes,
    pipelines,
    draw(key) {
      const ro = { isRenderObject: true, initialCacheKey: key };
      nodes.get(ro);
      nodes.getForRender(ro);
      let p = caches.get(key);
      if (p === undefined) caches.set(key, (p = { usedTimes: 0, cacheKey: key }));
      p.usedTimes += 1;
      pipelineOf.set(ro, p);
      return ro;
    },
    drop(ro) {
      renderer._nodes.delete(ro);
      const p = pipelineOf.get(ro)!;
      p.usedTimes -= 1;
      if (p.usedTimes === 0) renderer._pipelines._releasePipeline(p);
    },
  };
}

describe('installBuildReuse', () => {
  it('keeps a build and its pipeline after their last user went, for the object made in its place', () => {
    const s = stubRenderer();
    let now = 0;
    const reuse = installBuildReuse(s.renderer, 1000, () => now)!;
    expect(reuse).not.toBeNull();
    const old = s.draw('tree');
    const state = s.nodes.nodeBuilderCache.get('tree');
    s.drop(old);
    // Gone from three's view of the users, still in its caches.
    expect(s.nodes.nodeBuilderCache.get('tree')).toBe(state);
    expect(s.pipelines.caches.has('tree')).toBe(true);
    expect(reuse.held()).toEqual({ builds: 1, pipelines: 1, programs: 0, pinned: 0 });
    // The object made again in its place: the same build, no new one.
    now = 500;
    const again = s.draw('tree');
    expect(s.nodes.data.get(again)?.nodeBuilderState).toBe(state);
    reuse.sweep();
    expect(reuse.held().pipelines).toBe(0);
    // The hold ends on time; the new user keeps the build.
    now = 1001;
    reuse.sweep();
    expect(reuse.held().builds).toBe(0);
    expect(s.nodes.nodeBuilderCache.get('tree')).toBe(state);
    expect(state?.usedTimes).toBe(1);
    // Its last user goes again: held again, then released as three would have.
    s.drop(again);
    expect(reuse.held()).toEqual({ builds: 1, pipelines: 1, programs: 0, pinned: 0 });
    now = 2100;
    reuse.sweep();
    expect(s.nodes.nodeBuilderCache.has('tree')).toBe(false);
    expect(s.pipelines.caches.has('tree')).toBe(false);
    expect(s.pipelines.released).toEqual(['tree']);
    expect(state?.usedTimes).toBe(0);
  });

  it('holds a build only for its last user, and releases everything at once when the renderer goes', () => {
    const s = stubRenderer();
    const reuse = installBuildReuse(s.renderer, 1000, () => 0)!;
    const a = s.draw('rock');
    const b = s.draw('rock');
    s.drop(a);
    expect(reuse.held().builds).toBe(0);
    s.drop(b);
    expect(reuse.held().builds).toBe(1);
    reuse.releaseAll();
    expect(reuse.held()).toEqual({ builds: 0, pipelines: 0, programs: 0, pinned: 0 });
    expect(s.nodes.nodeBuilderCache.size).toBe(0);
    expect(s.pipelines.caches.size).toBe(0);
  });

  it('keeps the pipelines let go last past their time, without what they were made for, for a thing drawn now and then', () => {
    const s = stubRenderer();
    let now = 0;
    const reuse = installBuildReuse(s.renderer, 1000, () => now, 2)!;
    const told: unknown[] = [];
    listenBuildReleased(s.renderer, (o) => told.push(o));
    const [bark, door, rock] = ['bark', 'door', 'rock'].map((key) => s.draw(key));
    for (const ro of [bark!, door!, rock!]) s.drop(ro);
    now = 1001;
    reuse.sweep();
    // The builds went, and all three were told of; only the pipeline let go first is released.
    expect(s.nodes.nodeBuilderCache.size).toBe(0);
    expect(told).toHaveLength(6);
    expect(s.pipelines.released).toEqual(['bark']);
    expect(reuse.held()).toEqual({ builds: 0, pipelines: 2, programs: 0, pinned: 0 });
    // Minutes later one is drawn again with the pipeline it had, and let go again: it is the last let go now.
    now = 300_000;
    const again = s.draw('door');
    expect([...s.pipelines.caches.keys()]).toEqual(['door', 'rock']);
    reuse.sweep();
    expect(reuse.held().pipelines).toBe(1);
    s.drop(again);
    s.drop(s.draw('tree'));
    now = 302_000;
    reuse.sweep();
    expect(s.pipelines.released).toEqual(['bark', 'rock']);
    reuse.releaseAll();
    expect(s.pipelines.released).toEqual(['bark', 'rock', 'door', 'tree']);
  });

  it('keeps the builds let go last past their time while their scenes stay, and lets them go with the second scene let go', () => {
    const s = stubRenderer();
    let now = 0;
    const reuse = installBuildReuse(s.renderer, 1000, () => now, 0, 2)!;
    const told: unknown[] = [];
    listenBuildReleased(s.renderer, (o) => told.push(o));
    const unpin = pinBuilds(() => false, true);
    const pool = pinBuilds(() => false);
    const cached = (): string[] => [...s.nodes.nodeBuilderCache.keys()].sort();
    const [wall, pane, rock] = ['wall', 'pane', 'rock'].map((key) => s.draw(key));
    for (const ro of [wall!, pane!, rock!]) s.drop(ro);
    now = 300_000;
    reuse.sweep();
    expect(cached()).toEqual(['pane', 'rock']);
    // All three are told of once (and their pipelines): what a build was made for is not held with it.
    expect(told).toHaveLength(6);
    reuse.sweep();
    expect(told).toHaveLength(6);
    // One that is drawn again and let go is the last let go, with the build it had.
    const state = s.nodes.nodeBuilderCache.get('pane');
    s.drop(s.draw('pane'));
    s.drop(s.draw('door'));
    now = 600_000;
    reuse.sweep();
    expect(cached()).toEqual(['door', 'pane']);
    expect([s.nodes.nodeBuilderCache.get('pane'), state?.usedTimes]).toEqual([state, 1]);
    // Another pin's end says nothing of the scenes, and the first scene let go (a menu's) takes nothing along.
    pool();
    now = 700_000;
    reuse.sweep();
    expect(cached()).toEqual(['door', 'pane']);
    unpin();
    now = 760_000;
    reuse.sweep();
    expect(cached()).toEqual(['door', 'pane']);
    // The next takes what nobody draws a keep time later.
    pinBuilds(() => false, true)();
    const drawn = s.draw('door');
    now = 760_500;
    reuse.sweep();
    expect(cached()).toEqual(['door', 'pane']);
    now = 761_001;
    reuse.sweep();
    expect(cached()).toEqual(['door']);
    expect(reuse.held().builds).toBe(0);
    s.drop(drawn);
    reuse.releaseAll();
    expect(cached()).toEqual([]);
  });

  it('installs once per renderer and not without three\'s internals', () => {
    const s = stubRenderer();
    expect(installBuildReuse(s.renderer)).not.toBeNull();
    expect(installBuildReuse(s.renderer)).toBeNull();
    expect(installBuildReuse({})).toBeNull();
    expect(installBuildReuse(null)).toBeNull();
  });

  it('notifies listenBuildReleased when a held build or pipeline is finally evicted', () => {
    const s = stubRenderer();
    let now = 0;
    const reuse = installBuildReuse(s.renderer, 1000, () => now)!;
    const evicted: unknown[] = [];
    const unlisten = listenBuildReleased(s.renderer, (o) => evicted.push(o));
    const draw = s.draw('evict-me') as { object: unknown };
    s.drop(draw);
    // Still inside hold: nothing evicted yet.
    now = 500;
    reuse.sweep();
    expect(evicted).toEqual([]);
    // Past hold: both node build and pipeline drop for draw.object.
    now = 1001;
    reuse.sweep();
    expect(evicted).toEqual([draw.object, draw.object]);
    unlisten();
  });
});

describe('a build made ahead while its texture lands', () => {
  const plant = (map: THREE.Texture | null): THREE.Mesh => new THREE.Mesh(new THREE.PlaneGeometry(), new MeshStandardNodeMaterial({ map }) as unknown as THREE.Material);
  const leaf = (): THREE.Texture => Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1), { name: 'leaf' });

  it('is not what the next material still waiting for its texture draws through', async () => {
    const draw = await programRenderer((r) => void installBuildMarks(r));
    const first = plant(null);
    const built = await draw.ahead(first, async () => {
      const m = first.material as THREE.MeshStandardMaterial;
      if (m.map !== null) return;
      m.map = leaf();
      m.needsUpdate = true;
    });
    const waiting = draw(plant(null));
    expect(waiting.state).not.toBe(built);
    expect(waiting.textures).not.toContain('leaf');
    expect(draw(first).textures).toContain('leaf');
  });

  it('nor when a draw asked for its program before the texture came, and a frame built it after', async () => {
    const draw = await programRenderer((r) => void installBuildMarks(r));
    const first = plant(null);
    draw.keyed(first);
    // Without a new version three keeps what it keyed.
    (first.material as THREE.MeshStandardMaterial).map = leaf();
    expect(draw(first).textures).toContain('leaf');
    expect(draw(plant(null)).textures).not.toContain('leaf');
  });

  it('a draw that throws names itself and is built again', async () => {
    const draw = await programRenderer((r) => void installBuildMarks(r));
    const first = plant(leaf());
    first.name = 'fern';
    draw(first);
    (first.material as THREE.MeshStandardMaterial).map = null;
    expect(() => draw(first)).toThrow(/at "fern"/);
    expect(draw(first).textures).not.toContain('leaf');
  });

  it('is shared as before when nothing changed under it', async () => {
    const draw = await programRenderer((r) => void installBuildMarks(r));
    const built = await draw.ahead(plant(null), async () => undefined);
    expect(draw(plant(null)).state).toBe(built);
  });
});

describe('a program built for a pass with other outputs', () => {
  it('is not shared with the colour pass that writes velocity too, and is with the passes that write the same', () => {
    const nodes = { nodeBuilderCache: new Map(), get: () => ({}), delete: () => undefined, getForRender: () => null, getForRenderCacheKey: (ro: { initialCacheKey: number }): unknown => ro.initialCacheKey };
    const r = { _nodes: nodes, _pipelines: { caches: new Map(), _getRenderPipeline: () => null, _releasePipeline: () => null, _releaseProgram: () => null } };
    expect(installProgramKeys(r)).toBe(true);
    expect(installProgramKeys(r)).toBe(false);
    const key = (mrt: MRTNode | null) => nodes.getForRenderCacheKey({ initialCacheKey: 7, context: { mrt } } as never);
    const velocity = (): MRTNode => mrt({ output, velocity: output });
    expect(key(null)).toBe(7);
    expect(key(velocity())).not.toBe(key(null));
    // A rebuilt post stack writes the same through a node of its own.
    expect(key(velocity())).toBe(key(velocity()));
    expect(key(mrt({ output, normal: output }))).not.toBe(key(velocity()));
  });
});

describe('buildKeepFromUrl', () => {
  it('reads a shorter hold from the page flag and keeps the default otherwise', () => {
    expect(buildKeepFromUrl('')).toBe(RELEASED_BUILD_KEEP_MS);
    expect(buildKeepFromUrl('?buildKeep=500')).toBe(500);
    expect(buildKeepFromUrl('?buildKeep=0')).toBe(0);
    // Never longer than the product's hold, never a negative or unreadable one.
    expect(buildKeepFromUrl('?buildKeep=600000')).toBe(RELEASED_BUILD_KEEP_MS);
    expect(buildKeepFromUrl('?buildKeep=-5')).toBe(RELEASED_BUILD_KEEP_MS);
    expect(buildKeepFromUrl('?buildKeep=soon')).toBe(RELEASED_BUILD_KEEP_MS);
    expect(buildKeepFromUrl('?buildKeep=')).toBe(RELEASED_BUILD_KEEP_MS);
  });
});

describe('installPrecompileTargets', () => {
  /** A renderer of three's own (never initialised: only its precompile state steps run) with the hook. */
  function hooked(): WebGPURenderer & { _beginPreCompile(state: object): void; _finishPreCompile(): void; _precompilationState: unknown } {
    const canvas = { style: {}, width: 1, height: 1, addEventListener() {}, removeEventListener() {}, getContext: () => null };
    const r = buildOnly(new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement, forceWebGL: true }));
    // Made by three's init (needs a device); the states here carry no render context, so it is never read.
    (r as unknown as { _textures: unknown })._textures = { updateRenderTarget() {}, get: () => ({}) };
    expect(installPrecompileTargets(r)).toBe(true);
    return r as never;
  }

  it('a build ends with the target its caller bound since it began, not the one compileAsync was called with', () => {
    const r = hooked();
    const bake = new THREE.RenderTarget(64, 64);
    const other = new THREE.RenderTarget(8, 8);
    // compileAsync's own state: called with the bake's target bound (its snapshot keeps it as the target to go back to).
    r.setRenderTarget(bake);
    const snapshot = { useFrameBufferTarget: false, renderTarget: bake, outputRenderTarget: bake, activeCubeFace: 0, activeMipmapLevel: 0, item: null, materialSide: null, mrt: null, outputMRT: null };
    r._beginPreCompile(snapshot);
    r._finishPreCompile();
    expect(r.getRenderTarget(), 'the call itself ends with its own target').toBe(bake);
    // Its first collected draw begins building before compileAsync returns (the bake's target still bound); the caller
    // then puts the renderer's target back, and the build ends later, between frames.
    const item = { ...snapshot, useFrameBufferTarget: true, renderTarget: bake, item: null };
    r._beginPreCompile(item);
    expect(r.getRenderTarget(), 'the draw builds for its target').toBe(bake);
    r.setRenderTarget(null);
    r._finishPreCompile();
    expect(r.getRenderTarget(), 'the frame after draws to the screen again').toBe(null);
    expect(r._precompilationState).toBe(null);
    // A later draw begun and ended between frames ends with the screen bound, as it began.
    r._beginPreCompile({ ...item });
    expect(r.getRenderTarget()).toBe(bake);
    r._finishPreCompile();
    expect(r.getRenderTarget()).toBe(null);
    // One begun while a frame's pass has its own target bound ends with that one.
    r.setRenderTarget(other, 0, 0);
    r._beginPreCompile({ ...item });
    r._finishPreCompile();
    expect(r.getRenderTarget()).toBe(other);
    bake.dispose();
    other.dispose();
  });
});

describe('a target that changed while a program waited for its turn', () => {
  it('gives the build up when its attachments are others, and takes the new textures when only the size changed', () => {
    const canvas = { style: {}, width: 1, height: 1, addEventListener() {}, removeEventListener() {}, getContext: () => null };
    const r = buildOnly(new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement, forceWebGL: true })) as unknown as { _textures: unknown; _beginPreCompile(s: object): void; _finishPreCompile(): void; _precompilationState: unknown; getRenderTarget(): unknown };
    const old = [new THREE.Texture()];
    let now = [new THREE.Texture()];
    r._textures = { updateRenderTarget() {}, get: () => ({ textures: now, width: 8, height: 8 }) };
    expect(installPrecompileTargets(r)).toBe(true);
    const target = new THREE.RenderTarget(8, 8);
    const context: { textures: unknown } = { textures: old };
    const state = { useFrameBufferTarget: true, renderTarget: target, outputRenderTarget: null, activeCubeFace: 0, activeMipmapLevel: 0, item: null, materialSide: null, mrt: null, outputMRT: null, renderContext: context };
    r._beginPreCompile(state);
    r._finishPreCompile();
    expect(context.textures).toBe(now);
    const kept = now;
    now = [new THREE.Texture(), new THREE.Texture()];
    expect(() => r._beginPreCompile(state)).toThrow(/other attachments/);
    // Nothing of the renderer was touched, so the frame after draws as before.
    expect(context.textures).toBe(kept);
    expect(r._precompilationState).toBe(null);
    expect(r.getRenderTarget()).toBe(null);
    target.dispose();
  });
});

describe('setPrecompileSyncBuild', () => {
  it('passes null yieldFn while active, keeps ahead:true marks without notifying frame listeners, and restores yieldFn when off', () => {
    const seenYields: unknown[] = [];
    const nodes = {
      nodeBuilderCache: new Map<string, { usedTimes: number }>(),
      data: new Map<object, { nodeBuilderState?: { usedTimes: number } }>(),
      getForRender(ro: { initialCacheKey: string }, yieldFn?: unknown) {
        seenYields.push(yieldFn);
        const state = { usedTimes: 1 };
        this.nodeBuilderCache.set(ro.initialCacheKey, state);
        this.data.set(ro, { nodeBuilderState: state });
        return state;
      },
      getForRenderCacheKey: (ro: { initialCacheKey: string }) => ro.initialCacheKey,
      get(o: object) {
        let entry = this.data.get(o);
        if (entry === undefined) this.data.set(o, (entry = {}));
        return entry;
      },
      delete: () => undefined,
    };
    const pipelines = {
      caches: new Map(),
      _getRenderPipeline: () => undefined,
      _releasePipeline: () => undefined,
      _releaseProgram: () => undefined,
    };
    const renderer = { _nodes: nodes, _pipelines: pipelines };
    expect(installBuildMarks(renderer)).toBe(true);
    const frameBuilds: unknown[] = [];
    const stop = listenFrameBuilds(renderer, (b) => frameBuilds.push(b));
    const marks: { name: string; detail: unknown }[] = [];
    const origMark = globalThis.performance.mark.bind(globalThis.performance);
    globalThis.performance.mark = ((name: string, options?: PerformanceMarkOptions) => {
      marks.push({ name, detail: options?.detail });
      return origMark(name, options);
    }) as typeof globalThis.performance.mark;
    try {
      const yieldFn = async () => undefined;
      setPrecompileSyncBuild(renderer, true);
      nodes.getForRender({ isRenderObject: true, initialCacheKey: 'k1', object: { name: 'a' }, material: { name: 'm1' } } as never, yieldFn);
      expect(seenYields[0]).toBeNull();
      expect(frameBuilds).toEqual([]);
      const m1 = marks.find((m) => m.name === NODE_BUILD_MARK && (m.detail as { material?: string })?.material === 'm1');
      expect((m1?.detail as { ahead?: boolean })?.ahead).toBe(true);

      setPrecompileSyncBuild(renderer, false);
      nodes.getForRender({ isRenderObject: true, initialCacheKey: 'k2', object: { name: 'b' }, material: { name: 'm2' } } as never, yieldFn);
      expect(seenYields[1]).toBe(yieldFn);
      expect(frameBuilds).toEqual([]);
    } finally {
      globalThis.performance.mark = origMark;
      stop();
    }
  });

  it('leaves a precompile\'s pipelines to the driver while active: they are in its list, one another draw had made with them, and not in what three waits for', () => {
    const making = new Promise<void>(() => undefined);
    const pipeline = {};
    const nodes = { nodeBuilderCache: new Map(), getForRender: () => ({}), getForRenderCacheKey: () => '', get: () => ({}), delete: () => undefined };
    const pipelines = {
      caches: new Map(),
      // Three's: asked for once, what a second draw of the text gets is the same object, its promise given to the first alone.
      getForRender(ro: object, promises: Promise<void>[] | null = null): object {
        return this._getRenderPipeline(ro, null, null, '', promises);
      },
      _getRenderPipeline(_ro: object, _vertex: unknown, _fragment: unknown, _key: unknown, promises: Promise<void>[] | null): object {
        if (this.caches.size === 0) promises?.push(making);
        this.caches.set('one', pipeline);
        return pipeline;
      },
      _releasePipeline: () => undefined,
      _releaseProgram: () => undefined,
    };
    const renderer = { _nodes: nodes, _pipelines: pipelines };
    expect(installBuildMarks(renderer)).toBe(true);
    expect(pipelinesLeft(renderer)).toBeNull();
    setPrecompileSyncBuild(renderer, true);
    const waited: Promise<void>[] = [];
    pipelines.getForRender({ object: null, material: null }, waited);
    expect([waited.length, pipelinesLeft(renderer)]).toEqual([0, [making]]);
    pipelines.getForRender({ object: null, material: null }, waited);
    expect([waited.length, pipelinesLeft(renderer)!.length]).toEqual([0, 2]);
    // A draw of a frame is no part of it.
    pipelines.getForRender({ object: null, material: null });
    expect(pipelinesLeft(renderer)).toHaveLength(2);
    setPrecompileSyncBuild(renderer, false);
    pipelines.getForRender({ object: null, material: null }, waited);
    expect([waited.length, pipelinesLeft(renderer)]).toEqual([1, null]);
  });
});
