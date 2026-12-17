/**
 * Why three refreshes each draw (top-shaped measure's `--refresh-causes N`): for the next N drawn frames the game
 * page's node manager is wrapped on its instance, and each render object's refresh answer (none, shared, full) is
 * counted by pass, by kind of draw (an instance set's row draw, another set draw, anything else) and, for a full
 * answer, by its first cause in three's order: a material with node properties (`hasNode`), a skinned mesh, dynamic
 * instancing, a first draw, the compare (`equals`: the world matrix moved, or another value), the output target, the
 * draw's last answer full (the motion vectors' one more frame, or a rule after its own full), or a rule (the observer's
 * own `needsRefresh`, wrapped by a feature, answered full with none of the above). Bench data only: the wrappers are
 * own properties of the page's objects, removed when the count ends; the engine keeps no count of it.
 */

/** One pass's answers: `<kind> <answer or full cause>` → count a frame. */
export interface RefreshCauseState {
  readonly installed: boolean;
  readonly counting: boolean;
  readonly frames: number;
  /** Per pass key, per `<kind> <cause>`, the summed count over the frames. */
  readonly passes: Record<string, Record<string, number>>;
}

/** Runs in the game's page: wraps the renderer's node manager for the next `frames` drawn frames (false: no renderer reachable). */
export function startRefreshCauses(frames: number): boolean {
  type Fn = (this: unknown, ...a: unknown[]) => unknown;
  type Obj = Record<string, unknown>;
  const g = globalThis as unknown as { __tlVoxelPlay?: { renderer?: () => unknown }; __tlRefreshCauses?: unknown };
  const r = g.__tlVoxelPlay?.renderer?.() as Obj | null | undefined;
  const nodes = r?.['_nodes'] as Obj | undefined;
  if (r === null || r === undefined || nodes === undefined || typeof nodes['needsRefresh'] !== 'function') return false;
  const state = { installed: true, counting: true, frames: 0, passes: {} as Record<string, Record<string, number>> };
  g.__tlRefreshCauses = state;
  const installed: Array<[Obj, string, Fn | null]> = [];
  const wrap = (o: Obj, m: string, around: (base: Fn) => Fn): void => {
    const base = o[m] as Fn;
    installed.push([o, m, Object.prototype.hasOwnProperty.call(o, m) ? base : null]);
    o[m] = around(base);
  };
  const name = (o: unknown): string => {
    const x = o as Obj | null | undefined;
    return x === null || x === undefined ? '?' : String(x['name'] || x['type'] || '?');
  };
  const passes: string[] = [];
  let drew = false;
  wrap(r, '_renderScene', (base) =>
    function (this: unknown, ...a: unknown[]): unknown {
      const rt = (r['getRenderTarget'] as Fn).call(r) as Obj | null;
      const mrt = (r['getMRT'] as Fn).call(r) as { has?: (n: string) => boolean } | null;
      const into = rt === null ? 'canvas' : `${String(rt['width'])}x${String(rt['height'])}${mrt?.has?.('velocity') === true ? ' motion' : ''}`;
      passes.push(`${name(a[0])} → ${into} (${name(a[1])})`);
      drew = true;
      try {
        return base.apply(this, a);
      } finally {
        passes.pop();
      }
    });
  let equalsFalse = false;
  let protoWrapped = false;
  const lastFull = new WeakSet<object>();
  wrap(nodes, 'needsRefresh', (base) =>
    function (this: unknown, ...a: unknown[]): unknown {
      const ro = a[0] as Obj;
      const mon = (ro['getMonitor'] as Fn).call(ro) as Obj;
      if (!protoWrapped) {
        protoWrapped = true;
        wrap(Object.getPrototypeOf(mon) as Obj, 'equals', (eq) =>
          function (this: unknown, ...b: unknown[]): unknown {
            const same = eq.apply(this, b);
            if (same === false) equalsFalse = true;
            return same;
          });
      }
      const object = ro['object'] as Obj;
      const data = (mon['renderObjects'] as WeakMap<object, Obj>).get(ro);
      const first = data === undefined;
      const world = data?.['worldMatrix'] as { equals(m: unknown): boolean } | undefined;
      const moved = world !== undefined && !world.equals(object['matrixWorld']);
      const target = data !== undefined && data['outputTarget'] !== (mon['getOutputTarget'] as Fn).call(mon, r);
      const dyn = (mon['hasDynamicInstancing'] as Fn).call(mon, object) === true;
      const ruled = Object.prototype.hasOwnProperty.call(mon, 'needsRefresh');
      equalsFalse = false;
      const t = base.apply(this, a) as number;
      const ud = object['userData'] as Obj | undefined;
      const kind = ud?.['__tlCopyRow'] !== undefined ? 'set-row' : ud?.['tlInstanceSet'] === true ? 'set' : `other ${String(object['type'])}/${name(ro['material'])}`;
      let cause: string;
      if (t !== 2) cause = t === 1 ? 'shared' : 'none';
      else if (mon['hasNode'] === true) cause = 'full hasNode';
      else if (mon['hasAnimation'] === true) cause = 'full animation';
      else if (dyn) cause = 'full dynamicInstancing';
      else if (first) cause = 'full first';
      else if (equalsFalse) cause = moved ? 'full equals:world' : 'full equals:other';
      else if (target) cause = 'full target';
      else if (lastFull.has(ro)) cause = ruled ? 'full afterFull(ruled)' : 'full afterFull';
      else cause = ruled ? 'full rule' : 'full other';
      if (t === 2) lastFull.add(ro);
      else lastFull.delete(ro);
      const key = `${kind}${ruled ? '*' : ''}${object['static'] === true ? ' static' : ''} ${cause}`;
      const pass = (state.passes[passes[passes.length - 1] ?? 'outside'] ??= {});
      pass[key] = (pass[key] ?? 0) + 1;
      return t;
    });
  const remove = (): void => {
    for (const [o, m, own] of installed.reverse()) {
      if (own !== null) o[m] = own;
      else delete o[m];
    }
  };
  let left = frames;
  const tick = (): void => {
    if (drew) {
      state.frames += 1;
      left -= 1;
    }
    drew = false;
    if (left > 0) requestAnimationFrame(tick);
    else {
      remove();
      state.counting = false;
    }
  };
  requestAnimationFrame(tick);
  return true;
}

/** Reads the count in the page (null: none started). */
export function readRefreshCauses(): RefreshCauseState | null {
  return ((globalThis as unknown as { __tlRefreshCauses?: RefreshCauseState }).__tlRefreshCauses ?? null) as RefreshCauseState | null;
}

/** The counts as means a frame, by pass, largest first. */
export function summarizeRefreshCauses(s: RefreshCauseState): Record<string, Array<readonly [string, number]>> {
  const n = Math.max(1, s.frames);
  return Object.fromEntries(
    Object.entries(s.passes).map(([pass, c]) => [pass, Object.entries(c).map(([k, v]) => [k, Math.round((v / n) * 10) / 10] as const).sort((a, b) => b[1] - a[1])]),
  );
}
