/**
 * The page's render CPU pass by pass (play-start's `--render-cpu N`): once a play has settled, the game page's three
 * renderer (the voxel play hook's `renderer()`) is wrapped on its instance for N drawn frames, and each of its passes
 * (a `_renderScene` call: the scene or a full-screen quad, into its target, from its camera) is counted: its own page
 * ms (the time inside it less the passes and computes nested in it, a shadow map drawn from a lit object's update), the
 * objects three's projection walked, the items it put on the render list, the render objects drawn, how each render
 * object was refreshed (none, shared, full), the node updates, the uniform bindings written and the device's buffer
 * writes. Computes are counted beside them. Bench data only: the wrappers live in the bench's own page script, are
 * removed when the capture ends, and nothing in the engine keeps a count or names a three internal for it.
 */

/** One pass's counts summed over a frame. */
export interface RenderPassCounts {
  calls: number;
  selfMs: number;
  walked: number;
  items: number;
  drawn: number;
  refreshNone: number;
  refreshShared: number;
  refreshFull: number;
  nodeUpdates: number;
  uniformWrites: number;
  bufferWrites: number;
  bundles: number;
  /** Objects the walk met hidden (`visible` false: left at once, their subtrees with them). */
  walkedHidden: number;
  /** Objects the walk met that are an instance set's draws (shown or hidden). */
  walkedSets: number;
}

/**
 * What one kind of draw (object type and material; an instance set's row draw tagged `set`) cost a pass in a frame: draws, full refreshes, own ms, and the draws
 * whose count is indirect (culled on the GPU).
 */
export type DrawKind = [drawn: number, full: number, ms: number, indirect: number];

/** One drawn frame: its passes by key, and what ran outside any pass. */
export interface RenderCpuFrame {
  readonly passes: Record<string, RenderPassCounts>;
  /** Per pass key, its draws by kind (`<object type> <material name or type>`). */
  readonly kinds: Record<string, Record<string, DrawKind>>;
  readonly outside: { bufferWrites: number; nodeUpdates: number; uniformWrites: number };
}

/** What the page's `__tlRenderCpu` answers. */
export interface RenderCpuState {
  readonly installed: boolean;
  readonly capturing: boolean;
  readonly frames: readonly RenderCpuFrame[];
  /** Animation frames in the capture that drew nothing (the page under its frame cap). */
  readonly idle: number;
}

/**
 * Runs in the game's page: wraps its renderer for the next `frames` drawn frames (false: no renderer reachable). The
 * wrappers are own properties of the renderer's instance and its parts, deleted when the capture ends.
 */
export function startRenderCpu(frames: number): boolean {
  type Fn = (this: unknown, ...a: unknown[]) => unknown;
  type Obj = Record<string, unknown>;
  const g = globalThis as unknown as { __tlVoxelPlay?: { renderer?: () => unknown }; __tlRenderCpu?: unknown };
  const r = g.__tlVoxelPlay?.renderer?.() as Obj | null | undefined;
  if (r === null || r === undefined || typeof r['_renderScene'] !== 'function') return false;
  const nodes = r['_nodes'] as Obj | undefined;
  const nodeFrame = nodes?.['nodeFrame'] as Obj | undefined;
  const backend = r['backend'] as Obj | undefined;
  const pipeline = r['drawingPipeline'] as Obj | undefined;
  const queue = (backend?.['device'] as Obj | undefined)?.['queue'] as Obj | undefined;
  const done: RenderCpuFrame[] = [];
  let idle = 0;
  let left = frames;
  const newFrame = (): RenderCpuFrame => ({ passes: {}, kinds: {}, outside: { bufferWrites: 0, nodeUpdates: 0, uniformWrites: 0 } });
  let frame = newFrame();
  let drew = false;
  type Open = { key: string; counts: RenderPassCounts; t0: number; nested: number };
  const stack: Open[] = [];
  const zero = (): RenderPassCounts => ({ calls: 0, selfMs: 0, walked: 0, items: 0, drawn: 0, refreshNone: 0, refreshShared: 0, refreshFull: 0, nodeUpdates: 0, uniformWrites: 0, bufferWrites: 0, bundles: 0, walkedHidden: 0, walkedSets: 0 });
  const top = (): RenderPassCounts | null => stack[stack.length - 1]?.counts ?? null;
  const name = (o: unknown): string => {
    const x = o as Obj | null | undefined;
    if (x === null || x === undefined) return '?';
    return String(x['name'] || x['type'] || '?');
  };
  const keyOf = (scene: Obj, camera: Obj): string => {
    const rt = (typeof r['getRenderTarget'] === 'function' ? (r['getRenderTarget'] as Fn).call(r) : null) as Obj | null;
    const what = scene['isQuadMesh'] === true ? `quad ${name(scene['material'])}` : name(scene);
    const into = rt === null ? 'canvas' : `${name(rt['texture']) === 'Texture' ? (rt['depthTexture'] !== null && rt['depthTexture'] !== undefined ? 'depth target' : 'target') : name(rt['texture'])} ${String(rt['width'])}x${String(rt['height'])}`;
    return `${what} → ${into} (${name(camera)})`;
  };
  // Each wrapper with what it replaced: an own property put back, an inherited one uncovered.
  const installed: Array<[Obj, string, Fn | null]> = [];
  const wrap = (o: Obj | undefined, m: string, around: (base: Fn) => Fn): void => {
    if (o === undefined || typeof o[m] !== 'function') return;
    const base = o[m] as Fn;
    installed.push([o, m, Object.prototype.hasOwnProperty.call(o, m) ? base : null]);
    o[m] = around(base);
  };
  const timed = (keyFor: (a: unknown[]) => string) => (base: Fn): Fn =>
    function (this: unknown, ...a: unknown[]): unknown {
      const key = keyFor(a);
      const counts = (frame.passes[key] ??= zero());
      counts.calls += 1;
      drew = true;
      const open: Open = { key, counts, t0: performance.now(), nested: 0 };
      stack.push(open);
      try {
        return base.apply(this, a);
      } finally {
        stack.pop();
        const dt = performance.now() - open.t0;
        counts.selfMs += dt - open.nested;
        const parent = stack[stack.length - 1];
        if (parent !== undefined) parent.nested += dt;
      }
    };
  const count = (what: (c: RenderPassCounts, out: unknown) => void, outside?: (o: RenderCpuFrame['outside']) => void) => (base: Fn): Fn =>
    function (this: unknown, ...a: unknown[]): unknown {
      const out = base.apply(this, a);
      const c = top();
      if (c !== null) what(c, out);
      else outside?.(frame.outside);
      return out;
    };
  wrap(r, '_renderScene', timed((a) => keyOf(a[0] as Obj, a[1] as Obj)));
  wrap(r, 'compute', timed(() => 'compute'));
  // A draw's own ms (less a pass drawn inside it) and whether it was refreshed in full, by its kind.
  wrap(r, '_renderObjectDirect', (base: Fn): Fn =>
    function (this: unknown, ...a: unknown[]): unknown {
      const open = stack[stack.length - 1];
      if (open === undefined) return base.apply(this, a);
      const fullBefore = open.counts.refreshFull;
      const nestedBefore = open.nested;
      const t0 = performance.now();
      try {
        return base.apply(this, a);
      } finally {
        const ms = performance.now() - t0 - (open.nested - nestedBefore);
        open.counts.drawn += 1;
        const o = a[0] as Obj;
        // An instance set's row draw carries its row under this key (three-adapter copy-rows-draw.ts COPY_ROW_KEY;
        // this function runs in the page, so it is written out).
        const setRow = (o['userData'] as Obj | undefined)?.['__tlCopyRow'] !== undefined;
        const kind = `${setRow ? 'set ' : ''}${String(o['type'])} ${name(a[1])}`;
        const k = ((frame.kinds[open.key] ??= {})[kind] ??= [0, 0, 0, 0]);
        k[0] += 1;
        k[1] += open.counts.refreshFull - fullBefore;
        k[2] += ms;
        const geometry = o['geometry'] as Obj | undefined;
        if (geometry?.['indirect'] !== null && geometry?.['indirect'] !== undefined) k[3] += 1;
      }
    });
  wrap(r, '_renderBundle', count((c) => (c.bundles += 1)));
  wrap(pipeline, 'project', (base: Fn): Fn =>
    function (this: unknown, ...a: unknown[]): unknown {
      const c = top();
      if (c !== null) {
        c.walked += 1;
        if ((a[0] as Obj)['visible'] === false) c.walkedHidden += 1;
        // An instance set's draws are marked so (three-adapter instancing.ts INSTANCE_SET_KEY, written out).
        if (((a[0] as Obj)['userData'] as Obj | undefined)?.['tlInstanceSet'] === true) c.walkedSets += 1;
      }
      return base.apply(this, a);
    });
  wrap(pipeline, 'pushRenderItem', count((c) => (c.items += 1)));
  wrap(nodes, 'needsRefresh', count((c, t) => (t === 2 ? (c.refreshFull += 1) : t === 1 ? (c.refreshShared += 1) : (c.refreshNone += 1))));
  wrap(nodeFrame, 'updateNode', count((c) => (c.nodeUpdates += 1), (o) => (o.nodeUpdates += 1)));
  wrap(backend, 'updateBinding', count((c) => (c.uniformWrites += 1), (o) => (o.uniformWrites += 1)));
  wrap(queue, 'writeBuffer', count((c) => (c.bufferWrites += 1), (o) => (o.bufferWrites += 1)));
  const remove = (): void => {
    for (const [o, m, own] of installed.reverse()) {
      if (own !== null) o[m] = own;
      else delete o[m];
    }
  };
  const state = { installed: true, capturing: true, frames: done, idle: 0 };
  g.__tlRenderCpu = state;
  const tick = (): void => {
    if (drew) {
      done.push(frame);
      left -= 1;
    } else idle += 1;
    state.idle = idle;
    frame = newFrame();
    drew = false;
    if (left > 0) requestAnimationFrame(tick);
    else {
      remove();
      state.capturing = false;
    }
  };
  requestAnimationFrame(tick);
  return true;
}

/** Reads the capture in the page (null: none started). */
export function readRenderCpu(): RenderCpuState | null {
  return ((globalThis as unknown as { __tlRenderCpu?: RenderCpuState }).__tlRenderCpu ?? null) as RenderCpuState | null;
}

/** A pass key's counts a frame: the mean over the drawn frames (a frame without the key counts it as 0). */
export type RenderPassSummary = { readonly key: string; readonly kinds: ReadonlyArray<readonly [string, ...DrawKind]> } & RenderPassCounts;

/** The drawn frames' passes by key, means a frame, heaviest own ms first; the totals a frame beside them. */
export function summarizeRenderCpu(frames: readonly RenderCpuFrame[], topKinds = 40): { frames: number; total: RenderPassCounts; outside: RenderCpuFrame['outside']; passes: RenderPassSummary[] } {
  const n = Math.max(1, frames.length);
  const keys = new Set(frames.flatMap((f) => Object.keys(f.passes)));
  const fields = ['calls', 'selfMs', 'walked', 'walkedHidden', 'walkedSets', 'items', 'drawn', 'refreshNone', 'refreshShared', 'refreshFull', 'nodeUpdates', 'uniformWrites', 'bufferWrites', 'bundles'] as const;
  const round = (v: number): number => Math.round(v * 1000) / 1000;
  const mean = (read: (f: RenderCpuFrame) => number): number => round(frames.reduce((a, f) => a + read(f), 0) / n);
  // A pass's draws by kind: draws, full refreshes and own ms a frame, the costliest first.
  const kindsOf = (key: string): Array<readonly [string, ...DrawKind]> => {
    const names = new Set(frames.flatMap((f) => Object.keys(f.kinds[key] ?? {})));
    return [...names]
      .map((k) => [k, ...([0, 1, 2, 3] as const).map((i) => mean((f) => f.kinds[key]?.[k]?.[i] ?? 0))] as unknown as readonly [string, ...DrawKind])
      .sort((a, b) => b[3] - a[3])
      .slice(0, topKinds);
  };
  const passes = [...keys].map((key) => ({ key, ...(Object.fromEntries(fields.map((k) => [k, mean((f) => f.passes[key]?.[k] ?? 0)])) as unknown as RenderPassCounts), kinds: kindsOf(key) }));
  passes.sort((a, b) => b.selfMs - a.selfMs);
  const total = Object.fromEntries(fields.map((k) => [k, round(passes.reduce((a, p) => a + p[k], 0))])) as unknown as RenderPassCounts;
  const outside = { bufferWrites: mean((f) => f.outside.bufferWrites), nodeUpdates: mean((f) => f.outside.nodeUpdates), uniformWrites: mean((f) => f.outside.uniformWrites) };
  return { frames: frames.length, total, outside, passes };
}
