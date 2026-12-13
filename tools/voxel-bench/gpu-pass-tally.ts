/**
 * The page's GPU work counted pass by pass at the WebGPU device (`scene-shots --pass-tally`): an init script wraps the
 * command encoder's passes, their draws and dispatches, the queue's writes and the device's bind groups, and for a few
 * frames on request times every pass with timestamp queries. A pass the renderer already times (three's
 * `trackTimestamp`) keeps its own query slots, which the script resolves as well (a resolve reads, it does not take);
 * a pass without one gets the script's. So two pages that differ by one switch can be compared pass by pass: which
 * pass grew, and what it drew, wrote and bound a frame. It counts what the page asked the device for, whatever made it,
 * and nothing in the engine keeps a count of its own.
 *
 * A pass is named by what it draws into (each attachment's texture label, format and size) or, for compute, by its
 * pipelines; the pipelines are three's (`renderPipeline_<material>_<id>`, the id dropped).
 */

/** One pass of one frame as the script lists it. */
export interface TalliedPass {
  readonly kind: 'render' | 'compute';
  readonly key: string;
  /** GPU ms from the pass's timestamps (null: not resolved). */
  readonly ms: number | null;
  readonly draws: number;
  readonly indirectDraws: number;
  readonly dispatches: number;
  /** Instances asked by direct draws (indirect draws' counts are on the GPU). */
  readonly instances: number;
  readonly pipelineSwitches: number;
  readonly bindGroupSets: number;
  /** Draws (or dispatches) by pipeline name. */
  readonly pipelines: Readonly<Record<string, number>>;
}

/** One frame's passes and calls. */
export interface TalliedFrame {
  readonly passes: readonly TalliedPass[];
  readonly writeBuffers: number;
  readonly writeBufferBytes: number;
  /** `writeBuffer` calls by their byte size, and the page-thread ms spent inside them ([calls, ms]). */
  readonly writeSizes: Readonly<Record<string, readonly [number, number]>>;
  readonly writeTextures: number;
  readonly writeTextureBytes: number;
  readonly bindGroupsMade: number;
  readonly buffersMade: number;
  readonly copies: number;
  readonly submits: number;
  readonly maps: number;
}

/** What the page's `__tlPassTally` answers. */
export interface PassTallyState {
  readonly capturing: boolean;
  /** Frames whose timestamps are all read (in order). */
  readonly frames: readonly TalliedFrame[];
  readonly timestamps: boolean;
}

/** The init script (runs in every frame before the page's own scripts). */
export function passTallyScript(): void {
  // The WebGPU types are not in the tools' type set: the fields used here, typed by hand.
  type Fn = (this: object, ...a: unknown[]) => unknown;
  type Proto = { prototype: Record<string, Fn> };
  type Device = { queue: object; createQuerySet(d: unknown): QuerySet; createBuffer(d: unknown): Buffer; createCommandEncoder(d?: unknown): Encoder; features: { has(n: string): boolean } };
  type QuerySet = { destroy(): void };
  type Buffer = { mapAsync(mode: number): Promise<void>; getMappedRange(): ArrayBuffer; destroy(): void };
  type Encoder = { resolveQuerySet(q: QuerySet, first: number, count: number, dst: Buffer, offset: number): void; copyBufferToBuffer(a: Buffer, ao: number, b: Buffer, bo: number, n: number): void; finish(): object };
  type Slot = { set: QuerySet; begin: number; end: number; pass: PassRecord };
  type PassRecord = { kind: 'render' | 'compute'; key: string; ms: number | null; draws: number; indirectDraws: number; dispatches: number; instances: number; pipelineSwitches: number; bindGroupSets: number; pipelines: Record<string, number>; current: string; frame: FrameRecord | null };
  type FrameRecord = { passes: PassRecord[]; writeBuffers: number; writeBufferBytes: number; writeSizes: Record<string, [number, number]>; writeTextures: number; writeTextureBytes: number; bindGroupsMade: number; buffersMade: number; copies: number; submits: number; maps: number; unread: number; closed: boolean };
  const g = globalThis as unknown as Record<string, Proto | undefined>;
  const QUERY_COUNT = 4096;
  const QUERY_RESOLVE = 0x0200;
  const COPY_SRC = 0x0004;
  const COPY_DST = 0x0008;
  const MAP_READ = 0x0001;
  const viewKey = new WeakMap<object, string>();
  const pipelineName = new WeakMap<object, string>();
  const encoderDevice = new WeakMap<object, Device>();
  const queueDevice = new WeakMap<object, Device>();
  const encoderSlots = new WeakMap<object, Slot[]>();
  const bufferSlots = new WeakMap<object, Slot[]>();
  const passOf = new WeakMap<object, PassRecord>();
  const ownSets = new WeakMap<Device, { set: QuerySet; next: number; all: QuerySet[] }>();
  let capturing = 0;
  let frame: FrameRecord | null = null;
  const done: FrameRecord[] = [];
  let timestamps = false;
  let internal = false;
  const newFrame = (): FrameRecord => ({ passes: [], writeBuffers: 0, writeBufferBytes: 0, writeSizes: {}, writeTextures: 0, writeTextureBytes: 0, bindGroupsMade: 0, buffersMade: 0, copies: 0, submits: 0, maps: 0, unread: 0, closed: false });
  const wrap = (proto: Proto | undefined, name: string, around: (base: Fn) => Fn): void => {
    if (proto === undefined || typeof proto.prototype[name] !== 'function') return;
    proto.prototype[name] = around(proto.prototype[name]!);
  };
  const tick = (): void => {
    if (frame !== null) {
      frame.closed = true;
      if (frame.unread === 0) done.push(frame);
      frame = null;
      capturing -= 1;
    }
    if (capturing > 0) frame = newFrame();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const finishRead = (f: FrameRecord): void => {
    f.unread -= 1;
    if (f.unread === 0 && f.closed) done.push(f);
  };
  // The device asked for timestamp queries wherever the adapter has them.
  wrap(g['GPUAdapter'], 'requestDevice', (base) =>
    function (this: object, d?: unknown): unknown {
      const has = (this as unknown as { features: { has(n: string): boolean } }).features.has('timestamp-query');
      const desc = (d ?? {}) as { requiredFeatures?: string[] };
      const features = [...(desc.requiredFeatures ?? [])];
      if (has && !features.includes('timestamp-query')) features.push('timestamp-query');
      return base.call(this, { ...desc, requiredFeatures: features });
    },
  );
  wrap(g['GPUTexture'], 'createView', (base) =>
    function (this: object, d?: unknown): unknown {
      const v = base.call(this, d) as object;
      const t = this as unknown as { label: string; format: string; width: number; height: number };
      viewKey.set(v, `${t.label || '?'} ${t.format} ${t.width}x${t.height}`);
      return v;
    },
  );
  const named = (base: Fn): Fn =>
    function (this: object, d: unknown): unknown {
      const p = base.call(this, d);
      const label = String((d as { label?: string }).label ?? '').replace(/_\d+$/, '');
      if (p instanceof Promise) return p.then((x: object) => (pipelineName.set(x, label), x));
      pipelineName.set(p as object, label);
      return p;
    };
  for (const n of ['createRenderPipeline', 'createRenderPipelineAsync', 'createComputePipeline', 'createComputePipelineAsync']) wrap(g['GPUDevice'], n, named);
  wrap(g['GPUDevice'], 'createCommandEncoder', (base) =>
    function (this: object, d?: unknown): unknown {
      const e = base.call(this, d) as object;
      const dev = this as unknown as Device;
      encoderDevice.set(e, dev);
      queueDevice.set(dev.queue, dev);
      return e;
    },
  );
  wrap(g['GPUDevice'], 'createBindGroup', (base) =>
    function (this: object, d: unknown): unknown {
      if (frame !== null && !internal) frame.bindGroupsMade += 1;
      return base.call(this, d);
    },
  );
  wrap(g['GPUDevice'], 'createBuffer', (base) =>
    function (this: object, d: unknown): unknown {
      if (frame !== null && !internal) frame.buffersMade += 1;
      return base.call(this, d);
    },
  );
  const ownSlot = (dev: Device): { set: QuerySet; begin: number } | null => {
    if (!dev.features.has('timestamp-query')) return null;
    let s = ownSets.get(dev);
    if (s === undefined || s.next + 2 > QUERY_COUNT) {
      internal = true;
      const set = dev.createQuerySet({ type: 'timestamp', count: QUERY_COUNT });
      internal = false;
      s = { set, next: 0, all: [...(s?.all ?? []), set] };
      ownSets.set(dev, s);
    }
    const begin = s.next;
    s.next += 2;
    return { set: s.set, begin };
  };
  const beginPass = (kind: 'render' | 'compute') => (base: Fn): Fn =>
    function (this: object, d?: unknown): unknown {
      if (frame === null || internal) return base.call(this, d);
      const desc = { ...((d ?? {}) as Record<string, unknown>) };
      const colors = (desc['colorAttachments'] as ({ view: object } | null)[] | undefined) ?? [];
      const depth = desc['depthStencilAttachment'] as { view: object; depthLoadOp?: string } | undefined;
      const key = kind === 'render' ? [...colors.map((c) => (c === null ? '-' : (viewKey.get(c.view) ?? '?'))), depth !== undefined ? `depth ${viewKey.get(depth.view) ?? '?'} ${depth.depthLoadOp ?? ''}` : 'no depth'].join(' + ') : '';
      const rec: PassRecord = { kind, key, ms: null, draws: 0, indirectDraws: 0, dispatches: 0, instances: 0, pipelineSwitches: 0, bindGroupSets: 0, pipelines: {}, current: '?', frame };
      const dev = encoderDevice.get(this);
      let slot: Slot | null = null;
      const tw = desc['timestampWrites'] as { querySet: QuerySet; beginningOfPassWriteIndex?: number; endOfPassWriteIndex?: number } | undefined;
      if (tw !== undefined && tw.beginningOfPassWriteIndex !== undefined && tw.endOfPassWriteIndex !== undefined) slot = { set: tw.querySet, begin: tw.beginningOfPassWriteIndex, end: tw.endOfPassWriteIndex, pass: rec };
      else if (tw === undefined && dev !== undefined) {
        const own = ownSlot(dev);
        if (own !== null) {
          desc['timestampWrites'] = { querySet: own.set, beginningOfPassWriteIndex: own.begin, endOfPassWriteIndex: own.begin + 1 };
          slot = { set: own.set, begin: own.begin, end: own.begin + 1, pass: rec };
        }
      }
      if (slot !== null) {
        timestamps = true;
        frame.unread += 1;
        const list = encoderSlots.get(this) ?? [];
        list.push(slot);
        encoderSlots.set(this, list);
      }
      frame.passes.push(rec);
      const p = base.call(this, desc) as object;
      passOf.set(p, rec);
      return p;
    };
  wrap(g['GPUCommandEncoder'], 'beginRenderPass', beginPass('render'));
  wrap(g['GPUCommandEncoder'], 'beginComputePass', beginPass('compute'));
  wrap(g['GPUCommandEncoder'], 'finish', (base) =>
    function (this: object, d?: unknown): unknown {
      const b = base.call(this, d) as object;
      const s = encoderSlots.get(this);
      if (s !== undefined) bufferSlots.set(b, s);
      return b;
    },
  );
  for (const n of ['copyBufferToBuffer', 'copyTextureToTexture', 'copyBufferToTexture', 'copyTextureToBuffer'])
    wrap(g['GPUCommandEncoder'], n, (base) =>
      function (this: object, ...a: unknown[]): unknown {
        if (frame !== null && !internal) frame.copies += 1;
        return base.apply(this, a);
      },
    );
  const counted = (what: (r: PassRecord, a: unknown[]) => void) => (base: Fn): Fn =>
    function (this: object, ...a: unknown[]): unknown {
      const r = passOf.get(this);
      if (r !== undefined) what(r, a);
      return base.apply(this, a);
    };
  const use = (r: PassRecord): void => {
    r.pipelines[r.current] = (r.pipelines[r.current] ?? 0) + 1;
  };
  for (const proto of [g['GPURenderPassEncoder'], g['GPURenderBundleEncoder']]) {
    wrap(proto, 'draw', counted((r, a) => (r.draws += 1, r.instances += Number(a[1] ?? 1), use(r))));
    wrap(proto, 'drawIndexed', counted((r, a) => (r.draws += 1, r.instances += Number(a[1] ?? 1), use(r))));
    wrap(proto, 'drawIndirect', counted((r) => (r.draws += 1, r.indirectDraws += 1, use(r))));
    wrap(proto, 'drawIndexedIndirect', counted((r) => (r.draws += 1, r.indirectDraws += 1, use(r))));
    wrap(proto, 'setPipeline', counted((r, a) => (r.pipelineSwitches += 1, r.current = pipelineName.get(a[0] as object) ?? '?')));
    wrap(proto, 'setBindGroup', counted((r) => (r.bindGroupSets += 1)));
  }
  wrap(g['GPUComputePassEncoder'], 'dispatchWorkgroups', counted((r) => (r.dispatches += 1, use(r))));
  wrap(g['GPUComputePassEncoder'], 'dispatchWorkgroupsIndirect', counted((r) => (r.dispatches += 1, use(r))));
  wrap(g['GPUComputePassEncoder'], 'setPipeline', counted((r, a) => {
    r.pipelineSwitches += 1;
    r.current = pipelineName.get(a[0] as object) ?? '?';
    if (r.key === '') r.key = r.current;
    else if (!r.key.split(' / ').includes(r.current)) r.key = `${r.key} / ${r.current}`;
  }));
  wrap(g['GPUComputePassEncoder'], 'setBindGroup', counted((r) => (r.bindGroupSets += 1)));
  wrap(g['GPUQueue'], 'writeBuffer', (base) =>
    function (this: object, ...a: unknown[]): unknown {
      if (frame !== null && !internal) {
        const f = frame;
        f.writeBuffers += 1;
        const data = a[2] as { byteLength?: number; length?: number; BYTES_PER_ELEMENT?: number };
        const elems = a[4] as number | undefined;
        const per = data.BYTES_PER_ELEMENT ?? 1;
        const bytes = elems !== undefined ? elems * per : (data.byteLength ?? 0) - Number(a[3] ?? 0) * per;
        f.writeBufferBytes += bytes;
        const t0 = performance.now();
        const out = base.apply(this, a);
        const size = (f.writeSizes[String(bytes)] ??= [0, 0]);
        size[0] += 1;
        size[1] += performance.now() - t0;
        return out;
      }
      return base.apply(this, a);
    },
  );
  wrap(g['GPUQueue'], 'writeTexture', (base) =>
    function (this: object, ...a: unknown[]): unknown {
      if (frame !== null && !internal) {
        frame.writeTextures += 1;
        frame.writeTextureBytes += (a[1] as { byteLength?: number }).byteLength ?? 0;
      }
      return base.apply(this, a);
    },
  );
  wrap(g['GPUBuffer'], 'mapAsync', (base) =>
    function (this: object, ...a: unknown[]): unknown {
      if (frame !== null && !internal) frame.maps += 1;
      return base.apply(this, a);
    },
  );
  // At submit: the submitted passes' timestamps resolved (one 256-byte slot a query: a resolve's offset steps by 256),
  // copied to a mapped buffer and read once the GPU is done with them.
  wrap(g['GPUQueue'], 'submit', (base) =>
    function (this: object, buffers: unknown): unknown {
      if (frame !== null && !internal) frame.submits += 1;
      const list = [...((buffers as object[]) ?? [])];
      const slots = list.flatMap((b) => bufferSlots.get(b) ?? []);
      const dev = queueDevice.get(this);
      if (slots.length === 0 || dev === undefined) return base.call(this, list);
      internal = true;
      try {
        const bytes = 512 * slots.length;
        const resolve = dev.createBuffer({ size: bytes, usage: QUERY_RESOLVE | COPY_SRC });
        const read = dev.createBuffer({ size: bytes, usage: MAP_READ | COPY_DST });
        const e = dev.createCommandEncoder();
        slots.forEach((s, i) => {
          e.resolveQuerySet(s.set, s.begin, 1, resolve, 512 * i);
          e.resolveQuerySet(s.set, s.end, 1, resolve, 512 * i + 256);
        });
        e.copyBufferToBuffer(resolve, 0, read, 0, bytes);
        list.push(e.finish());
        const out = base.call(this, list);
        void read.mapAsync(MAP_READ).then(
          () => {
            const v = new BigInt64Array(read.getMappedRange());
            slots.forEach((s, i) => {
              const ns = Number(v[64 * i + 32]! - v[64 * i]!);
              s.pass.ms = ns > 0 ? ns / 1e6 : 0;
              if (s.pass.frame !== null) finishRead(s.pass.frame);
            });
            read.destroy();
            resolve.destroy();
          },
          () => {
            for (const s of slots) if (s.pass.frame !== null) finishRead(s.pass.frame);
          },
        );
        return out;
      } finally {
        internal = false;
      }
    },
  );
  (window as unknown as { __tlPassTally?: unknown }).__tlPassTally = {
    /** Counts the next `n` frames (timed); the last capture's frames are dropped. */
    start(n: number): void {
      done.length = 0;
      capturing = n + 1;
    },
    state(): unknown {
      return {
        capturing: capturing > 0,
        timestamps,
        frames: done.map((f) => ({ ...f, passes: f.passes.map((p) => ({ kind: p.kind, key: p.key, ms: p.ms, draws: p.draws, indirectDraws: p.indirectDraws, dispatches: p.dispatches, instances: p.instances, pipelineSwitches: p.pipelineSwitches, bindGroupSets: p.bindGroupSets, pipelines: p.pipelines })) })),
      };
    },
  };
}

/** A pass key's frames summed: per frame, the median over the frames. */
export interface PassSummary {
  readonly kind: 'render' | 'compute';
  readonly key: string;
  /** Passes of this key a frame (median). */
  readonly passes: number;
  readonly ms: number;
  readonly draws: number;
  readonly indirectDraws: number;
  readonly dispatches: number;
  readonly instances: number;
  readonly bindGroupSets: number;
  /** The pipelines drawn most in it (draws a frame, median of the frames that drew it). */
  readonly pipelines: readonly (readonly [string, number])[];
}

/**
 * The drawn frames' passes by key and their calls, medians over the frames (a frame missing a key counts it as 0). An
 * animation frame that drew nothing (the page skipped it under its frame cap) is left out.
 */
export function summarizePassTally(tallied: readonly TalliedFrame[], topPipelines = 6): { frames: number; skipped: number; gpuMs: number; calls: Record<string, number>; writeSizes: { bytes: number; calls: number; ms: number }[]; passes: PassSummary[] } {
  const frames = tallied.filter((f) => f.passes.length > 0);
  const median = (xs: number[]): number => {
    if (xs.length === 0) return 0;
    const s = [...xs].sort((a, b) => a - b);
    const m = s.length >> 1;
    return Number((s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2).toFixed(3));
  };
  const keys = new Map<string, 'render' | 'compute'>();
  for (const f of frames) for (const p of f.passes) keys.set(`${p.kind}: ${p.key}`, p.kind);
  const passes: PassSummary[] = [...keys].map(([key, kind]) => {
    const per = frames.map((f) => f.passes.filter((p) => `${p.kind}: ${p.key}` === key));
    const sum = (read: (p: TalliedPass) => number): number => median(per.map((ps) => ps.reduce((a, p) => a + read(p), 0)));
    const byPipeline = new Map<string, number[]>();
    for (const ps of per) {
      const here = new Map<string, number>();
      for (const p of ps) for (const [n, c] of Object.entries(p.pipelines)) here.set(n, (here.get(n) ?? 0) + c);
      for (const [n, c] of here) byPipeline.set(n, [...(byPipeline.get(n) ?? []), c]);
    }
    const pipelines = [...byPipeline].map(([n, cs]) => [n, median(cs)] as const).sort((a, b) => b[1] - a[1]).slice(0, topPipelines);
    return { kind, key: key.slice(kind.length + 2), passes: median(per.map((ps) => ps.length)), ms: sum((p) => p.ms ?? 0), draws: sum((p) => p.draws), indirectDraws: sum((p) => p.indirectDraws), dispatches: sum((p) => p.dispatches), instances: sum((p) => p.instances), bindGroupSets: sum((p) => p.bindGroupSets), pipelines };
  });
  passes.sort((a, b) => b.ms - a.ms);
  const calls: Record<string, number> = {};
  for (const k of ['writeBuffers', 'writeBufferBytes', 'writeTextures', 'writeTextureBytes', 'bindGroupsMade', 'buffersMade', 'copies', 'submits', 'maps'] as const) calls[k] = median(frames.map((f) => f[k]));
  calls['passes'] = median(frames.map((f) => f.passes.length));
  // The write sizes most called, each its calls and page-thread ms a frame (medians).
  const sizes = new Set(frames.flatMap((f) => Object.keys(f.writeSizes)));
  const writeSizes = [...sizes]
    .map((k) => ({ bytes: Number(k), calls: median(frames.map((f) => f.writeSizes[k]?.[0] ?? 0)), ms: median(frames.map((f) => f.writeSizes[k]?.[1] ?? 0)) }))
    .sort((a, b) => b.calls - a.calls)
    .slice(0, 8);
  calls['draws'] = median(frames.map((f) => f.passes.reduce((a, p) => a + p.draws, 0)));
  calls['dispatches'] = median(frames.map((f) => f.passes.reduce((a, p) => a + p.dispatches, 0)));
  return { frames: frames.length, skipped: tallied.length - frames.length, gpuMs: median(frames.map((f) => f.passes.reduce((a, p) => a + (p.ms ?? 0), 0))), calls, writeSizes, passes };
}
