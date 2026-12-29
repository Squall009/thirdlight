// Records what a page asks of WebGPU: every object made, and (while asked) every command of whole frames. window.__rec drives it.
(() => {
  if (!self.GPUDevice) return;
  const ids = new WeakMap(); const defs = []; const live = new Map(); // id -> WeakRef of buffers/textures
  let ops = null; // while recording
  const errors = (window.__gpuErrors = []);
  const id = (o) => (o == null ? null : ids.get(o) ?? -1);
  const def = (o, d) => { const i = defs.length; ids.set(o, i); defs.push(d); return i; };
  const bufs = new Map(); // id -> object (strong, until destroyed)
  const texs = new Map();
  const wrap = (P, name, f) => { const o = P.prototype[name]; if (o) P.prototype[name] = f(o); };
  const plain = (d) => (d == null ? d : JSON.parse(JSON.stringify(d)));
  const res = (r) => { if (r instanceof GPUBuffer) return { buffer: id(r) }; if (r instanceof GPUSampler) return { sampler: id(r) }; if (r instanceof GPUTextureView) return { view: id(r) }; if (r instanceof GPUTexture) return { view: viewOf(r) }; return { buffer: id(r.buffer), offset: r.offset ?? 0, size: r.size ?? null }; };
  const viewOf = (t) => id(t.createView());
  const stage = (s) => (s == null ? null : { module: id(s.module), entry: s.entryPoint ?? null, constants: s.constants ? { ...s.constants } : null });
  const lay = (l) => (l === 'auto' || l == null ? 'auto' : id(l));
  const dep = (f) => (f === 'depth24plus' ? 'depth32float' : f === 'depth24plus-stencil8' ? 'depth32float-stencil8' : f);
  const D = GPUDevice;
  wrap(GPUAdapter, 'requestDevice', (o) => async function (d = {}) { const dev = await o.call(this, d); dev.addEventListener('uncapturederror', (e) => errors.length < 50 && errors.push(String(e.error.message).slice(0, 400))); window.__recDevice = dev; window.__recNeeds = { features: [...dev.features], limits: plain(d.requiredLimits ?? {}) }; return dev; });
  wrap(D, 'createBuffer', (o) => function (d) {
    const map = (d.usage & (GPUBufferUsage.MAP_READ | GPUBufferUsage.MAP_WRITE)) !== 0;
    const b = o.call(this, map ? d : { ...d, usage: d.usage | GPUBufferUsage.COPY_SRC }); const i = def(b, { k: 'buffer', size: d.size, usage: d.usage, label: d.label ?? '', map }); if (!map) bufs.set(i, b); return b; });
  wrap(D, 'createTexture', (o) => function (d) {
    const s = d.size; const size = Array.isArray(s) || (s[Symbol.iterator] && s.width === undefined) ? [...s] : [s.width, s.height ?? 1, s.depthOrArrayLayers ?? 1]; while (size.length < 3) size.push(1);
    const format = dep(d.format), n = d.sampleCount ?? 1;
    const t = o.call(this, { ...d, format, usage: n > 1 || (d.usage & 32) ? d.usage : d.usage | GPUTextureUsage.COPY_SRC });
    const i = def(t, { k: 'texture', size, format, mips: d.mipLevelCount ?? 1, samples: n, dim: d.dimension ?? '2d', usage: d.usage, viewFormats: [...(d.viewFormats ?? [])], label: d.label ?? '' }); texs.set(i, t); return t; });
  for (const [P, m] of [[GPUBuffer, bufs], [GPUTexture, texs]]) wrap(P, 'destroy', (o) => function () { const i = id(this); m.delete(i); if (ops && i >= 0) ops.push({ op: 'destroy', id: i }); return o.call(this); });
  wrap(GPUTexture, 'createView', (o) => function (d) { const e = d && d.format ? { ...d, format: dep(d.format) } : d; const v = e === undefined ? o.call(this) : o.call(this, e); def(v, { k: 'view', of: id(this), d: plain(e ?? {}) }); return v; });
  wrap(D, 'createSampler', (o) => function (d) { const s = o.call(this, d); def(s, { k: 'sampler', d: plain(d ?? {}) }); return s; });
  wrap(D, 'createBindGroupLayout', (o) => function (d) { const l = o.call(this, d); def(l, { k: 'bgl', entries: plain([...d.entries]) }); return l; });
  wrap(D, 'createPipelineLayout', (o) => function (d) { const l = o.call(this, d); def(l, { k: 'pl', groups: [...d.bindGroupLayouts].map(id) }); return l; });
  wrap(D, 'createBindGroup', (o) => function (d) { const g = o.call(this, d); def(g, { k: 'bg', layout: id(d.layout), entries: [...d.entries].map((e) => ({ b: e.binding, ...res(e.resource) })) }); return g; });
  wrap(D, 'createShaderModule', (o) => function (d) { const m = o.call(this, d); def(m, { k: 'module', code: d.code, label: d.label ?? '' }); return m; });
  const rp = (d) => ({ k: 'rp', label: d.label ?? '', layout: lay(d.layout), vertex: { ...stage(d.vertex), buffers: plain([...(d.vertex.buffers ?? [])]) }, fragment: d.fragment ? { ...stage(d.fragment), targets: plain([...d.fragment.targets]) } : null, primitive: plain(d.primitive ?? {}), depth: d.depthStencil ? { ...plain(d.depthStencil), format: dep(d.depthStencil.format) } : null, multisample: plain(d.multisample ?? {}) });
  const cp = (d) => ({ k: 'cp', label: d.label ?? '', layout: lay(d.layout), compute: stage(d.compute) });
  const fix = (d) => (d.depthStencil ? { ...d, depthStencil: { ...d.depthStencil, format: dep(d.depthStencil.format) } } : d);
  wrap(D, 'createRenderPipeline', (o) => function (d) { const p = o.call(this, fix(d)); def(p, rp(d)); return p; });
  wrap(D, 'createComputePipeline', (o) => function (d) { const p = o.call(this, d); def(p, cp(d)); return p; });
  wrap(D, 'createRenderPipelineAsync', (o) => async function (d) { const r = rp(d); const p = await o.call(this, fix(d)); def(p, r); return p; });
  wrap(D, 'createComputePipelineAsync', (o) => async function (d) { const r = cp(d); const p = await o.call(this, d); def(p, r); return p; });
  for (const P of [GPURenderPipeline, GPUComputePipeline]) wrap(P, 'getBindGroupLayout', (o) => function (n) { const l = o.call(this, n); def(l, { k: 'bglOf', of: id(this), n }); return l; });
  wrap(D, 'createQuerySet', (o) => function (d) { const q = o.call(this, d); def(q, { k: 'query', type: d.type, count: d.count }); return q; });
  wrap(GPUCanvasContext, 'configure', (o) => function (d) { this.__d = d; return o.call(this, d); });
  wrap(GPUCanvasContext, 'getCurrentTexture', (o) => function () { const t = o.call(this); if (!ids.has(t)) { def(t, { k: 'texture', canvas: true, size: [t.width, t.height, 1], format: t.format, mips: 1, samples: 1, dim: '2d', usage: this.__d?.usage ?? 16, viewFormats: [...(this.__d?.viewFormats ?? [])], label: 'canvas' }); } return t; });
  // Commands: each encoder, pass and bundle keeps its own list; a submit names the encoders in order.
  const lists = new WeakMap(); const list = (o) => lists.get(o);
  wrap(D, 'createCommandEncoder', (o) => function (d) { const e = d === undefined ? o.call(this) : o.call(this, d); lists.set(e, []); return e; });
  wrap(D, 'createRenderBundleEncoder', (o) => function (d) { const f = d.depthStencilFormat ? { ...d, depthStencilFormat: dep(d.depthStencilFormat) } : d; const e = o.call(this, f); const l = []; lists.set(e, l); e.__d = plain({ ...f, colorFormats: [...d.colorFormats] }); return e; });
  wrap(GPURenderBundleEncoder, 'finish', (o) => function (d) { const b = d === undefined ? o.call(this) : o.call(this, d); def(b, { k: 'bundle', d: this.__d, cmds: list(this) }); return b; });
  wrap(GPUCommandEncoder, 'finish', (o) => function (d) { const b = d === undefined ? o.call(this) : o.call(this, d); lists.set(b, list(this)); return b; });
  const view = (v) => (v == null ? null : v instanceof GPUTexture ? viewOf(v) : id(v));
  const tw = (t) => (t ? { set: id(t.querySet), a: t.beginningOfPassWriteIndex ?? null, b: t.endOfPassWriteIndex ?? null } : null);
  const clr = (c) => (c == null ? null : c.r !== undefined ? [c.r, c.g, c.b, c.a] : [...c]);
  // While timing, every pass writes the card's clock at its two ends into our own set, in place of the engine's (which leaves passes out).
  let clock = null;
  const timed = (d, c, label, size) => { if (!clock || clock.n >= clock.max) return d; const i = clock.n++; clock.names.push([c, label ?? '', size]); return { ...(d ?? {}), timestampWrites: { querySet: clock.set, beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 } }; };
  const sizeOf = (d) => { const a = [...d.colorAttachments].find(Boolean)?.view ?? d.depthStencilAttachment?.view; const v = a == null ? null : defs[id(a)]; const t = v?.k === 'view' ? defs[v.of] : v; return t?.size ? t.size.slice(0, 2).join('x') : ''; };
  wrap(GPUCommandEncoder, 'beginRenderPass', (o) => function (d) { const p = o.call(this, clock ? timed(d, 'render', d.label, sizeOf(d)) : d); const l = []; lists.set(p, l); list(this)?.push({ c: 'render', label: d.label ?? '', color: [...d.colorAttachments].map((a) => (a ? { view: view(a.view), resolve: view(a.resolveTarget), load: a.loadOp, store: a.storeOp, clear: clr(a.clearValue), slice: a.depthSlice ?? null } : null)), depth: d.depthStencilAttachment ? { ...plain({ ...d.depthStencilAttachment, view: undefined }), depthClearValue: d.depthStencilAttachment.depthClearValue, depthLoadOp: d.depthStencilAttachment.depthLoadOp, depthStoreOp: d.depthStencilAttachment.depthStoreOp, depthReadOnly: d.depthStencilAttachment.depthReadOnly ?? false, stencilLoadOp: d.depthStencilAttachment.stencilLoadOp, stencilStoreOp: d.depthStencilAttachment.stencilStoreOp, stencilClearValue: d.depthStencilAttachment.stencilClearValue, stencilReadOnly: d.depthStencilAttachment.stencilReadOnly ?? false, view: view(d.depthStencilAttachment.view) } : null, times: tw(d.timestampWrites), cmds: l }); return p; });
  wrap(GPUCommandEncoder, 'beginComputePass', (o) => function (d) { const e = clock ? timed(d, 'compute', d?.label, '') : d; const p = e === undefined ? o.call(this) : o.call(this, e); const l = []; lists.set(p, l); list(this)?.push({ c: 'compute', label: d?.label ?? '', times: tw(d?.timestampWrites), cmds: l }); return p; });
  for (const P of [GPURenderPassEncoder, GPURenderBundleEncoder, GPUComputePassEncoder]) {
    const cmd = (n, f) => wrap(P, n, (o) => function (...a) { const l = lists.get(this); if (l) { const c = f(...a); if (c) l.push(c); } return o.apply(this, a); });
    cmd('setPipeline', (p) => ['P', id(p)]);
    cmd('setBindGroup', (i, g, off, st, n) => ['G', i, id(g), off == null ? [] : st === undefined ? [...off] : [...off.subarray(st, st + n)]]);
    cmd('setVertexBuffer', (i, b, o = 0, s) => ['V', i, id(b), o, s ?? null]);
    cmd('setIndexBuffer', (b, f, o = 0, s) => ['I', id(b), f, o, s ?? null]);
    const who = () => window.__recObj ?? -1; const by = () => window.__recCam ?? -1;
    cmd('draw', (v, n = 1, fv = 0, fi = 0) => ['d', v, n, fv, fi, who(), by()]);
    cmd('drawIndexed', (v, n = 1, fx = 0, bv = 0, fi = 0) => ['D', v, n, fx, bv, fi, who(), by()]);
    cmd('drawIndirect', (b, o) => ['di', id(b), o, who(), by()]);
    cmd('drawIndexedIndirect', (b, o) => ['Di', id(b), o, who(), by()]);
    cmd('dispatchWorkgroups', (x, y = 1, z = 1) => ['X', x, y, z]);
    cmd('dispatchWorkgroupsIndirect', (b, o) => ['Xi', id(b), o]);
    if (P === GPURenderPassEncoder) { cmd('setViewport', (...a) => ['vp', ...a]); cmd('setScissorRect', (...a) => ['sc', ...a]); cmd('setBlendConstant', (c) => ['bc', clr(c)]); cmd('setStencilReference', (r) => ['sr', r]); cmd('executeBundles', (b) => ['B', [...b].map(id)]); }
  }
  const tex = (t) => ({ t: id(t.texture), mip: t.mipLevel ?? 0, o: plain(t.origin ?? null), aspect: t.aspect ?? 'all' });
  const ext = (s) => (s.width !== undefined ? [s.width, s.height ?? 1, s.depthOrArrayLayers ?? 1] : [...s, 1, 1].slice(0, 3));
  const enc = (n, f) => wrap(GPUCommandEncoder, n, (o) => function (...a) { list(this)?.push(f(...a)); return o.apply(this, a); });
  enc('copyBufferToBuffer', (s, a, d, b, n) => (typeof a === 'object' ? { c: 'bb', s: id(s), so: 0, d: id(a), o: 0, n: d ?? null } : { c: 'bb', s: id(s), so: a, d: id(d), o: b, n: n ?? null }));
  enc('copyTextureToTexture', (s, d, e) => ({ c: 'tt', s: tex(s), d: tex(d), e: ext(e) }));
  enc('copyTextureToBuffer', (s, d, e) => ({ c: 'tb', s: tex(s), d: { b: id(d.buffer), offset: d.offset ?? 0, bpr: d.bytesPerRow ?? null, rpi: d.rowsPerImage ?? null }, e: ext(e) }));
  enc('copyBufferToTexture', (s, d, e) => ({ c: 'bt', s: { b: id(s.buffer), offset: s.offset ?? 0, bpr: s.bytesPerRow ?? null, rpi: s.rowsPerImage ?? null }, d: tex(d), e: ext(e) }));
  enc('clearBuffer', (b, o = 0, n) => ({ c: 'cb', b: id(b), o, n: n ?? null }));
  enc('resolveQuerySet', () => ({ c: 'rq' }));
  // Data given in the recorded time.
  let blobs = [], blobAt = 0;
  const blob = (u8) => { const c = u8.slice(); blobs.push(c); const at = blobAt; blobAt += c.byteLength; const pad = (4 - (blobAt & 3)) & 3; if (pad) { blobs.push(new Uint8Array(pad)); blobAt += pad; } return [at, c.byteLength]; };
  const bytes = (d, o = 0, n) => { if (ArrayBuffer.isView(d)) { const el = d.BYTES_PER_ELEMENT ?? 1; return new Uint8Array(d.buffer, d.byteOffset + o * el, (n === undefined || n === null ? (d.byteLength / el) - o : n) * el); } return new Uint8Array(d, o, n ?? d.byteLength - o); };
  wrap(GPUQueue, 'writeBuffer', (o) => function (b, at, d, off, n) { if (ops) ops.push({ op: 'wb', b: id(b), o: at, d: blob(bytes(d, off, n)) }); return n === undefined ? (off === undefined ? o.call(this, b, at, d) : o.call(this, b, at, d, off)) : o.call(this, b, at, d, off, n); });
  wrap(GPUQueue, 'writeTexture', (o) => function (t, d, l, s) { if (ops) ops.push({ op: 'wt', t: tex(t), d: blob(bytes(d)), offset: l.offset ?? 0, bpr: l.bytesPerRow ?? null, rpi: l.rowsPerImage ?? null, e: ext(s) }); return o.call(this, t, d, l, s); });
  wrap(GPUQueue, 'copyExternalImageToTexture', (o) => function (...a) { if (ops) ops.push({ op: 'external', t: id(a[1].texture) }); return o.apply(this, a); });
  wrap(GPUBuffer, 'getMappedRange', (o) => function (at = 0, n) { const r = n === undefined ? o.call(this, at) : o.call(this, at, n); if (ops) (this.__ranges ??= []).push([at, r]); return r; });
  wrap(GPUBuffer, 'unmap', (o) => function () { if (ops && this.__ranges && (this.usage & 1) === 0) for (const [at, r] of this.__ranges) ops.push({ op: 'wb', mapped: true, b: id(this), o: at, d: blob(new Uint8Array(r)) }); this.__ranges = undefined; return o.call(this); });
  let quiet = false;
  wrap(GPUQueue, 'submit', (o) => function (bs) { bs = [...bs]; if (ops && !quiet) ops.push({ op: 'submit', enc: bs.map((b) => list(b)) }); return o.call(this, bs); });
  // Frames: the page's own frame calls wait while held.
  const raf = window.requestAnimationFrame.bind(window); let held = false; const waiting = [];
  window.requestAnimationFrame = (f) => raf((t) => { if (held) waiting.push(f); else f(t); });
  const post = (name, body) => fetch('/__cap/' + name, { method: 'POST', body }).then((r) => { if (!r.ok) throw new Error('post ' + name + ' ' + r.status); });
  const objects = []; const objIds = new Map();
  const sceneObj = (o, extra) => { let i = objIds.get(o); if (i === undefined) { i = objects.length; objIds.set(o, i); const g = o.geometry; let s = o.boundingSphere ?? g?.boundingSphere ?? null; objects.push({ name: o.name ?? '', type: o.type, m: [...o.matrixWorld.elements], s: s ? [s.center.x, s.center.y, s.center.z, s.radius] : null, cull: o.frustumCulled, cast: o.castShadow, skinned: !!o.isSkinnedMesh, vis: o.visible, order: o.renderOrder, ...extra }); } return i; };
  const cams = []; const camIds = new Map(); const camOf = (c) => { if (!c) return -1; let i = camIds.get(c); if (i === undefined) { i = cams.length; camIds.set(c, i); cams.push({ name: c.name ?? '', type: c.type, near: c.near, far: c.far, p: [...c.projectionMatrix.elements], v: [...c.matrixWorldInverse.elements], w: [...c.matrixWorld.elements], cs: c.coordinateSystem, rev: c.reversedDepth ?? false }); } return i; };
  const hook = () => { const R = window.__tlVoxelPlay.renderer(); if (R.__recHook) return; R.__recHook = true; const B = R.backend, draw = B.draw; B.draw = function (rec, info) { window.__recObj = ops ? sceneObj(rec.object, {}) : undefined; window.__recCam = ops ? camOf(rec.camera) : undefined; try { return draw.call(this, rec, info); } finally { window.__recObj = undefined; } }; };
  const wholeFrame = () => new Promise((ok) => { const go = waiting.splice(0); held = false; raf((t) => { for (const f of go) f(t); held = true; raf(() => setTimeout(ok, 0)); }); });
  // Everything a list of operations reads or writes, through its bind groups.
  const used = (all) => {
    const b = new Set(), t = new Set(), o = new Set(); const T = (v) => { if (v != null && v >= 0) { o.add(v); const d = defs[v]; if (d.k === 'view') { t.add(d.of); o.add(d.of); } } };
    const mark = (i) => { if (i == null || i < 0 || o.has(i)) return; o.add(i); const d = defs[i]; if (d.k === 'bg') { mark(d.layout); for (const e of d.entries) { if (e.buffer != null) { b.add(e.buffer); o.add(e.buffer); } if (e.sampler != null) o.add(e.sampler); if (e.view != null) T(e.view); } } else if (d.k === 'rp') { mark(d.vertex.module); if (d.fragment) mark(d.fragment.module); if (d.layout !== 'auto') mark(d.layout); } else if (d.k === 'cp') { mark(d.compute.module); if (d.layout !== 'auto') mark(d.layout); } else if (d.k === 'pl') d.groups.forEach(mark); else if (d.k === 'bglOf') mark(d.of); else if (d.k === 'bundle') cmds(d.cmds); };
    const B = (i) => { if (i != null && i >= 0) { b.add(i); o.add(i); } }; const X = (x) => { t.add(x); o.add(x); };
    const cmds = (l) => { for (const c of l) { const k = c[0]; if (k === 'P') mark(c[1]); else if (k === 'G') mark(c[2]); else if (k === 'V') B(c[2]); else if (k === 'I' || k === 'di' || k === 'Di' || k === 'Xi') B(c[1]); else if (k === 'B') c[1].forEach(mark); } };
    for (const p of all) { if (p.op === 'wb') B(p.b); else if (p.op === 'wt') X(p.t.t); else if (p.op === 'external') X(p.t); else if (p.op === 'submit') for (const e of p.enc) for (const c of e ?? []) { if (c.c === 'render') { for (const a of c.color) if (a) { T(a.view); T(a.resolve); } if (c.depth) T(c.depth.view); cmds(c.cmds); } else if (c.c === 'compute') cmds(c.cmds); else if (c.c === 'bb') { B(c.s); B(c.d); } else if (c.c === 'tt') { X(c.s.t); X(c.d.t); } else if (c.c === 'tb') { X(c.s.t); B(c.d.b); } else if (c.c === 'bt') { B(c.s.b); X(c.d.t); } else if (c.c === 'cb') B(c.b); } }
    return { b, t, o };
  };
  const BLOCK = { 'bc1': 8, 'bc4': 8 };
  const texel = (f) => { if (/^bc/.test(f)) return { w: 4, b: BLOCK[f.slice(0, 3)] ?? 16 }; if (f === 'depth32float' || f === 'depth32float-stencil8') return { w: 1, b: 4, aspect: 'depth-only' }; if (f === 'depth16unorm') return { w: 1, b: 2, aspect: 'depth-only' }; if (/^(rgb10a2|rg11b10|rgb9e5)/.test(f)) return { w: 1, b: 4 }; const m = /^([rgba]+)(\d+)/.exec(f); if (!m) return null; return { w: 1, b: (m[1].length * Number(m[2])) / 8 }; };
  // Bytes read back through one buffer, many pieces to a file: [file, place] of each piece.
  const PACK = 16 << 20;
  function packer(dev, dir) {
    let stage = null, enc = null, at = 0, file = 0;
    const open = () => { quiet = true; stage ??= dev.createBuffer({ size: PACK, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }); enc ??= dev.createCommandEncoder(); };
    const flush = async () => { if (at === 0) return; dev.queue.submit([enc.finish()]); enc = null; await stage.mapAsync(GPUMapMode.READ, 0, at); const u8 = new Uint8Array(stage.getMappedRange(0, at)).slice(); stage.unmap(); at = 0; await post(dir + '/p' + file, u8); file++; };
    return { async add(size, copy) { if (at + size > PACK) await flush(); if (size > PACK) { stage?.destroy(); quiet = true; stage = dev.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }); enc ??= dev.createCommandEncoder(); copy(enc, stage, 0); at = size; const f = file; await flush(); stage.destroy(); stage = null; return { f: 'p' + f, off: 0, len: size }; } open(); const place = at; copy(enc, stage, place); at = (at + size + 255) & ~255; return { f: 'p' + file, off: place, len: size }; }, async end() { await flush(); stage?.destroy(); quiet = false; } };
  }
  // The card's time of every pass of the page's own running frames: the medians over the frames whose passes are the most common kind.
  async function passes(frames, dir) {
    const dev = window.__recDevice; if (!dev.features.has('timestamp-query')) return { none: 'the card gives no times' };
    const max = 512; const sets = [0, 1, 2].map(() => ({ set: dev.createQuerySet({ type: 'timestamp', count: max * 2 }), res: dev.createBuffer({ size: max * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }), out: dev.createBuffer({ size: max * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), busy: false })); const got = []; let seen = 0, from = 0;
    const close = (c) => { const n = c.n; if (n === 0) { c.of.busy = false; return; } const e = dev.createCommandEncoder(); e.resolveQuerySet(c.of.set, 0, n * 2, c.of.res, 0); e.copyBufferToBuffer(c.of.res, 0, c.of.out, 0, n * 16); dev.queue.submit([e.finish()]); c.of.out.mapAsync(GPUMapMode.READ, 0, n * 16).then(() => { const v = new BigUint64Array(c.of.out.getMappedRange(0, n * 16).slice(0)); c.of.out.unmap(); c.of.busy = false; let a = v[0], b = v[0]; for (const x of v) { if (x < a) a = x; if (x > b) b = x; } got.push({ names: c.names, ms: c.names.map((_, i) => Number(v[i * 2 + 1] - v[i * 2]) / 1e6), span: Number(b - a) / 1e6 }); }, () => { c.of.busy = false; }); };
    // A page frame is what lies between two of our own frame calls.
    await new Promise((ok) => { const tick = () => { if (clock) { const c = clock; clock = null; close(c); } if (seen === 0) from = performance.now(); if (++seen > frames) return ok(); const s = sets.find((x) => !x.busy); if (s) { s.busy = true; clock = { set: s.set, of: s, n: 0, max, names: [] }; } raf(tick); }; raf(tick); });
    const fps = (frames / (performance.now() - from)) * 1000; await new Promise((ok) => setTimeout(ok, 500));
    const kinds = new Map(); for (const g of got) { const k = JSON.stringify(g.names); if (!kinds.has(k)) kinds.set(k, []); kinds.get(k).push(g); } const list = [...kinds.values()].sort((a, b) => b.length - a.length); const most = list[0]; if (!most) return { none: 'no frame was timed' };
    const mid = (v) => v.sort((a, b) => a - b)[v.length >> 1]; const each = most[0].names.map(([c, label, size], i) => ({ c, label, size, ms: mid(most.map((g) => g.ms[i])) })); const sum = (c) => each.filter((p) => p.c === c).reduce((n, p) => n + p.ms, 0);
    const r = { frames: got.length, alike: most.length, kinds: list.length, fps, render: sum('render'), compute: sum('compute'), span: mid(got.map((g) => g.span)), passes: each }; await post(dir + '/passes.json', JSON.stringify(r)); return { ...r, passes: each.length };
  }
  window.__rec = {
    passes,
    live: () => { const r = []; for (const i of texs.keys()) { const d = defs[i], x = texel(d.format) ?? { w: 1, b: 4 }; let n = 0; for (let m = 0; m < d.mips; m++) n += Math.ceil(Math.max(1, d.size[0] >> m) / x.w) * Math.ceil(Math.max(1, d.size[1] >> m) / x.w) * x.b * (d.dim === '3d' ? Math.max(1, d.size[2] >> m) : d.size[2]) * d.samples; r.push([Math.round(n / 1e6), d.label, d.format, d.size.join('x'), d.usage]); } return r.sort((a, b) => b[0] - a[0]); },
    errors, sizes: () => ({ defs: defs.length, bufs: bufs.size, texs: texs.size, mb: Math.round([...bufs.keys()].reduce((n, i) => n + defs[i].size, 0) / 1e6) }),
    async hold() { held = true; await new Promise((ok) => raf(() => raf(ok))); return waiting.length; },
    release() { held = false; const go = waiting.splice(0); raf((t) => { for (const f of go) f(t); }); },
    async capture(dir) {
      const dev = window.__recDevice; hook(); held = true; await new Promise((ok) => raf(() => raf(ok))); await dev.queue.onSubmittedWorkDone();
      ops = []; blobs = []; blobAt = 0; await wholeFrame(); const first = ops; const A = used(first); // what a frame uses
      ops = []; blobs = []; blobAt = 0; await dev.queue.onSubmittedWorkDone();
      const files = {}; const skipped = []; let total = 0; const pack = packer(dev, dir);
      const readTexture = async (i) => {
          const d = defs[i], t = texs.get(i); if (d.canvas) return; if (!t || d.samples > 1) { skipped.push([i, d.label, d.format, 'gone or multisampled']); return; }
          const x = texel(d.format); if (!x || (d.usage & 32)) { skipped.push([i, d.label, d.format, 'format']); return; } const parts = [];
          for (let m = 0; m < d.mips; m++) { const w = Math.max(1, d.size[0] >> m), h = Math.max(1, d.size[1] >> m), l = d.dim === '3d' ? Math.max(1, d.size[2] >> m) : d.size[2]; const bw = Math.ceil(w / x.w), bh = Math.ceil(h / x.w), bpr = Math.ceil((bw * x.b) / 256) * 256; const whole = x.aspect ? bh : Math.min(bh, Math.floor(PACK / bpr));
            for (let z = 0; z < l; ) { const n = whole < bh || x.aspect ? 1 : Math.max(1, Math.min(l - z, Math.floor(PACK / (bpr * bh)))); for (let y = 0; y < bh; ) { const r = x.aspect ? bh : Math.min(Math.floor(PACK / bpr), bh - y); const size = bpr * (n > 1 ? bh * n : r); const ww = bw * x.w, hh = r * x.w; const at = await pack.add(size, (e, b, off) => e.copyTextureToBuffer({ texture: t, mipLevel: m, origin: [0, y * x.w, z], aspect: x.aspect ?? 'all' }, { buffer: b, offset: off, bytesPerRow: bpr, rowsPerImage: r }, [ww, hh, n])); parts.push({ ...at, mip: m, z, n, y: y * x.w, w: ww, h: hh, bpr, rows: r }); total += size; y += r; } z += n; } }
          files[i] = parts; };
      const readBuffer = async (i) => { const b = bufs.get(i); if (!b) { skipped.push([i, defs[i].label, 'buffer gone or mappable']); return; } const parts = []; for (let from = 0; from < b.size; from += PACK) { const n = Math.min(PACK, b.size - from) & ~3; if (n === 0) break; const p = await pack.add(n, (e, d, off) => e.copyBufferToBuffer(b, from, d, off, n)); parts.push({ ...p, at: from, n }); total += n; } files[i] = parts; };
      const during = ops.length;
      for (const i of A.b) await readBuffer(i); for (const i of A.t) await readTexture(i); await pack.end();
      const drift = ops.length - during; const pre = ops.length;
      objects.length = 0; objIds.clear(); cams.length = 0; camIds.clear(); await wholeFrame(); const frame = ops; ops = null; const U = used(frame);
      const missing = [...U.b, ...U.t].filter((i) => !(i in files) && !defs[i].canvas).map((i) => [i, defs[i].k, defs[i].label, defs[i].size]);
      for (const l of [A.o]) for (const i of l) U.o.add(i);
      const R = window.__tlVoxelPlay.renderer(); let scene = null; for (const o of objIds.keys()) { let p = o; while (p.parent) p = p.parent; if (p.isScene && (!scene || p.children.length > scene.children.length)) scene = p; }
      const drawn = objects.length; if (scene) scene.traverseVisible((o) => { if (o.isMesh || o.isPoints || o.isLine || o.isSprite) sceneObj(o, {}); });
      
      const outDefs = {}; for (const i of U.o) if (i >= 0) outDefs[i] = defs[i];
      await post(dir + '/blob', new Blob(blobs)); await post(dir + '/capture.json', JSON.stringify({ needs: window.__recNeeds, defs: outDefs, files, frame, pre, drift, objects, drawn, missing, skipped, errors, cams }));
      this.release(); return { mb: Math.round(total / 1e6), ops: frame.length, pre, drift, defs: U.o.size, missing: missing.slice(0, 20), nmissing: missing.length, skipped: skipped.slice(0, 20), drawn, objects: objects.length, errors: errors.slice(0, 5) };
    },
  };
})();
