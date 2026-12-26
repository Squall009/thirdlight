/**
 * The surface cache's change tracking in a browser page (bundled by
 * relight-run.ts): the product's host (`SurfaceCacheHost`: residency, stale
 * marks, the per-frame budget) and its direct-light pass on a fresh WebGPU
 * device with the default limits, one update a frame at the display's cap.
 * The scene is made here from engine data (opaque cells the tracer reads but no
 * cache texels cover, placed models' distance-field files); a light change or a sun step is
 * timed until the cache is settled again. The GPU resolve is held to its
 * CPU twin on the same hits.
 */
import { PROBE_VALIDITY_THRESHOLD } from '@thirdlight/project-model';

import { probeUpdateCpu } from '../../packages/three-adapter/src/surface-probe-cpu';
import { PROBE_FLOATS } from '../../packages/three-adapter/src/surface-probes';
import { SURFACE_PAGE_TEXELS } from '../../packages/three-adapter/src/surface-cache-atlas';

import { SurfaceCacheHost } from '../../packages/three-adapter/src/surface-cache-host';
import type { SurfaceHostModel } from '../../packages/three-adapter/src/surface-models';
import { sunLight, type CacheLight } from '../../packages/three-adapter/src/surface-changes';
import { SHADOW_TRACE, lightFrameOf } from '../../packages/three-adapter/src/surface-light-pass';
import { SurfaceLightRuntime } from '../../packages/three-adapter/src/surface-light-runtime';
import { lightFrameCpu } from '../../packages/three-adapter/src/surface-light-cpu';
import { SURFACE_TEXEL_LIT } from '../../packages/three-adapter/src/surface-light-wgsl';
import { splitLightFrame } from '../../packages/three-adapter/src/surface-light-frame';
import { SurfaceScene } from '../../packages/three-adapter/src/surface-cache-scene';
import { packResolveTable, resolveHitCpu } from '../../packages/three-adapter/src/surface-resolve';
import type { TracerDevice } from '../../packages/three-adapter/src/tracer-gpu';
import { RAY_FLOATS, packTraceScene } from '../../packages/three-adapter/src/tracer-scene';
import { CellGrid, traceCells } from '../../packages/three-adapter/src/trace-cells-fixture';

type V3 = [number, number, number];

export interface RelightInput {
  scene: 'door' | 'village';
  /** Block fills [x0, y0, z0, x1, y1, z1] (max exclusive) and the block. */
  fills: { box: number[]; block: string }[];
  grid: { min: V3; max: V3; cellSize: V3; origin: V3 };
  /** Placed static models: the file by asset and the world matrix (column-major). */
  models: { assetId: string; world: number[] }[];
  files: Record<string, string>;
  eye: V3;
  /** The lights at the start; the `lamp` and `sun` events change them. */
  lights: CacheLight[];
  /** What a round changes. `props`: a fifth of the models are there at first; the rest come, then some move, then some leave. */
  event: 'lamp' | 'sun' | 'props';
  rounds: number;
  budgetMs: number;
  cacheMiB: number;
  /** A box whose texels the change is about (the lamp's room): when they are lit, apart from the rest (null: none). */
  room: { min: V3; max: V3 } | null;
  /** GPU time (ms) a stand-in frame takes before each update (0: none): a game's frame holds the GPU's clock up. */
  loadMs: number;
}

/** A stand-in for a game's frame on the GPU: an ALU loop sized to take about `ms` (calibrated by timestamps as the clock settles). */
async function frameLoad(device: any, ms: number): Promise<{ run(): void; ms: number[] } | null> {
  if (ms <= 0) return null;
  const code = `@group(0) @binding(0) var<storage, read_write> O: array<f32>;
@group(0) @binding(1) var<uniform> N: vec4u;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  var x = f32(g.x) * 1e-6;
  for (var i = 0u; i < N.x; i++) { x = fract(x * 1.0001 + 0.3183); }
  if (x > 2.0) { O[g.x] = x; }
}`;
  const pipe = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
  const out = device.createBuffer({ size: 4 * 65536 * 4, usage: 0x80 });
  const uni = device.createBuffer({ size: 16, usage: 0x40 | 0x8 });
  const bind = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: out } }, { binding: 1, resource: { buffer: uni } }] });
  const qs = device.createQuerySet({ type: 'timestamp', count: 2 });
  const res = device.createBuffer({ size: 16, usage: 0x200 | 0x4 });
  let iters = 256;
  const took: number[] = [];
  let reading = false;
  const run = (): void => {
    device.queue.writeBuffer(uni, 0, new Uint32Array([iters, 0, 0, 0]));
    const enc = device.createCommandEncoder();
    const p = enc.beginComputePass(reading ? {} : { timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } });
    p.setPipeline(pipe);
    p.setBindGroup(0, bind);
    p.dispatchWorkgroups(4096);
    p.end();
    let read: any = null;
    if (!reading) {
      read = device.createBuffer({ size: 16, usage: 0x1 | 0x8 });
      enc.resolveQuerySet(qs, 0, 2, res, 0);
      enc.copyBufferToBuffer(res, 0, read, 0, 16);
    }
    device.queue.submit([enc.finish()]);
    if (read !== null) {
      reading = true;
      void read.mapAsync(0x1).then(() => {
        const t = new BigUint64Array(read.getMappedRange().slice(0));
        read.unmap();
        read.destroy();
        reading = false;
        const got = Number(t[1]! - t[0]!) / 1e6;
        took.push(got);
        // Toward the target as the clock moves.
        if (got > 0) iters = Math.max(16, Math.min(1 << 20, Math.round(iters * (0.5 + (0.5 * ms) / got))));
      });
    }
  };
  // Settle the size and the clock before measuring.
  for (let i = 0; i < 90; i += 1) {
    run();
    await frame();
  }
  took.length = 0;
  return { run, ms: took };
}

const bytesOf = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const frame = (): Promise<number> => new Promise((ok) => requestAnimationFrame(ok));


async function run(input: RelightInput): Promise<Record<string, unknown>> {
  const gpu = (navigator as unknown as { gpu?: { requestAdapter(o: unknown): Promise<any> } }).gpu;
  const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (adapter === undefined || adapter === null) return { error: 'no WebGPU adapter' };
  const device = await adapter.requestDevice({ requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [] });
  const g = input.grid;
  const grid = new CellGrid({ cellSize: g.cellSize, bounds: { min: g.min, max: g.max } });
  for (const f of input.fills) {
    const b = f.box;
    for (let y = b[1]!; y < b[4]!; y += 1) for (let z = b[2]!; z < b[5]!; z += 1) for (let x = b[0]!; x < b[3]!; x += 1) {
      grid.set(x, y, z, f.block === '' ? null : { block: f.block });
    }
  }
  const files = new Map(Object.entries(input.files).map(([k, v]) => [k, bytesOf(v)]));
  const models: SurfaceHostModel[] = input.models.map((m, i) => ({ id: `m${i}`, assetId: m.assetId, version: 1, piece: null, world: m.world }));
  let placed = input.event === 'props' ? models.slice(0, Math.ceil(models.length / 5)) : models;
  const budget = input.cacheMiB * 1024 * 1024;
  const host = new SurfaceCacheHost(
    {
      models: () => placed,
      bricks: (assetId) => Promise.resolve(files.get(assetId)!),
    },
    budget,
    input.budgetMs,
  );
  host.setLive(true);
  const load = await frameLoad(device, input.loadMs);
  const rt = await SurfaceLightRuntime.create(device as TracerDevice, host);
  const pass = rt.pass;
  let timed: ((ms: number, t: number, parts: readonly number[]) => void) | null = null;
  rt.onTimed = (ms, t, parts) => timed?.(ms, t, parts);
  let probeTimed: ((ms: number, passes: readonly number[]) => void) | null = null;
  rt.onProbeTimed = (ms, _n, passes) => probeTimed?.(ms, passes);
  let lights = input.lights;
  const loop = async (maxMs: number): Promise<Record<string, unknown>> => {
    const t0 = performance.now();
    const gpuMs: number[] = [];
    const cpuMs: number[] = [];
    const counts: number[] = [];
    const intervals: number[] = [];
    const passMs: number[][] = [];
    const perTexel: number[] = [];
    timed = (ms, t, parts) => {
      gpuMs.push(ms);
      passMs.push([...parts]);
      perTexel.push((ms * 1e6) / t);
    };
    const probeMs: number[] = [];
    const probePassMs: number[][] = [];
    probeTimed = (ms, passes) => {
      probeMs.push(ms);
      probePassMs.push([...passes]);
    };
    const updates0 = host.probes.diagnostics().updates;
    let probesMs: number | null = null;
    let directMs: number | null = null;
    let last = await frame();
    let frames = 0;
    let roomMs: number | null = null;
    let roomFrames: number | null = null;
    const roomStale = (): boolean => input.room !== null && host.relight.unitsIn(input.room.min, input.room.max).some((k) => host.relight.isStale(k));
    for (;;) {
      const ts = await frame();
      intervals.push(ts - last);
      last = ts;
      load?.run();
      const c0 = performance.now();
      host.setLights(lights);
      host.update(input.eye, c0);
      counts.push(host.slicesThisFrame().reduce((n, s) => n + s.to - s.from, 0));
      // The page's own runtime: the frame's rays held to the GPU budget, the light written into the cache's textures.
      rt.frame(lights, c0);
      cpuMs.push(performance.now() - c0);
      frames += 1;
      if (roomMs === null && input.room !== null && !roomStale()) {
        roomMs = performance.now() - t0;
        roomFrames = frames;
      }
      const d = host.diagnostics();
      const direct = d.preparing === 0 && d.reading === 0 && d.tiles.resident === d.tiles.offered && d.tiles.offered > 0 && d.relight.settled;
      if (direct && directMs === null) directMs = performance.now() - t0;
      if (direct && d.probes.settled) {
        probesMs = performance.now() - t0;
        break;
      }
      if (performance.now() - t0 > maxMs) break;
    }
    const wall = performance.now() - t0;
    // The last timestamps arrive after the last frame's work.
    for (let i = 0; i < 4; i += 1) await frame();
    const sorted = [...gpuMs].sort((a, b) => a - b);
    const d = host.diagnostics();
    return {
      frames,
      wallMs: wall,
      roomMs,
      roomFrames,
      loadMs: load === null ? null : [...load.ms].sort((a, b) => a - b)[Math.floor(load.ms.length / 2)] ?? null,
      settled: d.relight.settled,
      texels: counts.reduce((a, b) => a + b, 0),
      perFrame: counts,
      gpuMsMax: sorted.length > 0 ? sorted[sorted.length - 1] : null,
      gpuMsMedian: sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : null,
      gpuMs,
      probePassMsMedian: [0, 1, 2, 3].map((i) => [...probePassMs.map((p) => p[i]!)].sort((a, b) => a - b)[Math.floor(probePassMs.length / 2)] ?? null),
      passMsMedian: [0, 1, 2].map((i) => [...passMs.map((p) => p[i]!)].sort((a, b) => a - b)[Math.floor(passMs.length / 2)] ?? null),
      nsPerTexelMedian: [...perTexel].sort((a, b) => a - b)[Math.floor(perTexel.length / 2)] ?? null,
      cpuMsMax: Math.max(...cpuMs),
      cpuMsMedian: [...cpuMs].sort((a, b) => a - b)[Math.floor(cpuMs.length / 2)],
      missed: intervals.filter((v) => v > 1.5 * (1000 / 60)).length,
      relight: d.relight,
      cache: { usedBytes: d.usedBytes, resident: d.tiles.resident, offered: d.tiles.offered },
      probesMs,
      directMs,
      probeMsMedian: probeMs.length > 0 ? [...probeMs].sort((a, b) => a - b)[Math.floor(probeMs.length / 2)] : null,
      probeMsMax: probeMs.length > 0 ? Math.max(...probeMs) : null,
      probeUpdates: d.probes.updates - updates0,
      probeCount: d.probes.probes,
      probesPerUpdate: d.probes.perUpdate,
      probeLayout: { bricks: d.probes.bricks, lit: d.probes.lit, moved: d.probes.moved, grids: d.probes.grids, placeMs: d.probes.placeMs, placeFrameMs: d.probes.placeFrameMs ?? d.probes.placeMs },
    };
  };
  const cold = await loop(60000);
  // Settled and still: a frame costs nothing.
  const still = await (async () => {
    let work = 0;
    for (let i = 0; i < 30; i += 1) {
      await frame();
      host.setLights(lights);
      host.update(input.eye, performance.now());
      work += host.slicesThisFrame().length;
      load?.run();
    }
    return { framesWithWork: work };
  })();
  const events: Record<string, unknown>[] = [];
  for (let r = 0; r < input.rounds; r += 1) {
    if (input.event === 'lamp') {
      for (const on of [true, false]) {
        lights = lights.map((l) => (l.id === 'lamp' ? { ...l, on } : l));
        events.push({ change: on ? 'lamp on' : 'lamp off', ...(await loop(10000)) });
      }
    } else if (input.event === 'props') {
      const moved = (m: SurfaceHostModel, i: number): SurfaceHostModel => (i % 16 === 0 ? { ...m, world: Array.from(m.world, (v, k) => (k === 12 ? v + 0.5 * (r + 1) : v)) } : m);
      for (const [change, now] of [['the rest came', models], ['some moved', models.map(moved)], ['some left', models.filter((_, i) => i % 10 !== 3)]] as const) {
        placed = now;
        host.touch();
        events.push({ change, ...(await loop(60000)) });
      }
    } else {
      // One step of the sun: 1° about the axis across its path.
      const a = ((r + 1) * Math.PI) / 180;
      lights = lights.map((l) => {
        if (l.kind !== 'directional') return l;
        const d = input.lights.find((x) => x.id === l.id)!.direction;
        const c = Math.cos(a);
        const s = Math.sin(a);
        return { ...l, direction: [d[0]! * c - d[1]! * s, d[0]! * s + d[1]! * c, d[2]!] };
      });
      events.push({ change: `sun step ${r + 1}`, ...(await loop(20000)) });
    }
  }
  // The scene as the host's tiles make it, packed whole here; the GPU holds it as its runtime kept it up with them, a part a frame.
  rt.finish();
  const scene = new SurfaceScene({ modelTiles: [...host.tiles] });
  const hosted = packTraceScene(scene.traceSource());
  const trace = packTraceScene({ ...scene.traceSource(), blocks: [traceCells(grid, g.origin)] });
  // The GPU resolve against its CPU twin, on GPU hits of rays from round the eye.
  const table = packResolveTable(scene, host.cache, (t) => rt.scene.indexOf(t));
  const n = 65536;
  const rays = new Float32Array(n * RAY_FLOATS);
  let seed = 7;
  const rnd = (): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < n; i += 1) {
    const d = [rnd() * 2 - 1, rnd() * 2 - 1.2, rnd() * 2 - 1];
    const l = Math.hypot(d[0]!, d[1]!, d[2]!);
    rays.set([input.eye[0] + (rnd() - 0.5) * 6, input.eye[1], input.eye[2] + (rnd() - 0.5) * 6, 0, d[0]! / l, d[1]! / l, d[2]! / l, 200], i * RAY_FLOATS);
  }
  const hits = await pass.tracer.trace(rays);
  const texels = await rt.probePass.resolve.resolve(pass.tracer.hitsBuffer!, n);
  let resolved = 0;
  let mismatches = 0;
  const kinds: Record<number, number> = {};
  for (let i = 0; i < n; i += 1) {
    const want = resolveHitCpu(table.words, hits, i);
    if (want[0] !== 0) resolved += 1;
    const k = hits[i * 8 + 4]! & 255;
    kinds[k] = (kinds[k] ?? 0) + 1;
    if (want[0] !== texels[i * 2] || want[1] !== texels[i * 2 + 1]) mismatches += 1;
  }
  // The GPU's light against its CPU twin on the same texels, rays and random sequence.
  host.relight.markAll();
  host.update(input.eye, performance.now());
  const all = lightFrameOf(host, lights.map((l) => ({ ...l, on: true })));
  const part = splitLightFrame(all, 1 << 17)[0]!.frame;
  pass.run(part);
  const gpuSeed = pass.lastSeed;
  const nt = part.slices.reduce((k, s) => k + s.texels, 0);
  const rb = device.createBuffer({ size: nt * 16, usage: 0x1 | 0x8 });
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(pass.irradiance, 0, rb, 0, nt * 16);
  device.queue.submit([enc.finish()]);
  await rb.mapAsync(0x1);
  const gpuE = new Float32Array(rb.getMappedRange().slice(0));
  rb.unmap();
  const shares = new Float32Array(nt);
  const cpuE = lightFrameCpu(part, trace, gpuSeed, SHADOW_TRACE, shares);
  // The suns a texel holds only its share of, in their colour now.
  const suns = sunLight(part.suns).apart.reduce((t, v) => t + v, 0);
  let lit = 0;
  let close = 0;
  for (let i = 0; i < nt; i += 1) {
    const g = gpuE[i * 4]! + gpuE[i * 4 + 1]! + gpuE[i * 4 + 2]! + Math.max(0, gpuE[i * 4 + 3]! - SURFACE_TEXEL_LIT) * suns;
    const c = cpuE[i * 3]! + cpuE[i * 3 + 1]! + cpuE[i * 3 + 2]! + shares[i]! * suns;
    if (Math.max(g, c) <= 1e-6) continue;
    lit += 1;
    if (Math.abs(g - c) <= 0.02 * Math.max(g, c) + 1e-4) close += 1;
  }
  const probeTwin = await probesAgainstTwin(device, host, rt, hosted, packResolveTable(scene, host.cache).words);
  rt.dispose();
  device.destroy();
  return { adapter: adapter.info?.description ?? adapter.info?.vendor ?? '', timed: pass.timed, cold, still, events, resolve: { rays: n, resolved, mismatches, kinds, tableBytes: table.words.byteLength }, light: { texels: nt, lit, within2pc: close }, probeTwin };
}

/**
 * One probe update on the GPU against its CPU twin on the same probes and
 * seed, the twin reading the cache's light from the atlas read
 * back (the GPU's own texels at its hits).
 */
async function probesAgainstTwin(device: any, host: SurfaceCacheHost, rt: SurfaceLightRuntime, trace: ReturnType<typeof packTraceScene>, table: Uint32Array): Promise<Record<string, number>> {
  const probes = host.probes;
  const before = probes.state.slice();
  const slots = Uint32Array.from({ length: Math.min(probes.count, 256) }, (_, i) => Math.floor((i * probes.count) / Math.min(probes.count, 256)));
  const { atlas, rings } = rt.textures;
  if (atlas === null || rings === null || slots.length === 0) return { probes: 0, lit: 0, within5pc: 0, meanShare: 0 };
  // The textures read back: every page layer of the atlas and every ring layer.
  const readLayers = async (tex: any, side: number, layers: number): Promise<Float32Array[]> => {
    const out: Float32Array[] = [];
    for (let l = 0; l < layers; l += 1) {
      const buf = device.createBuffer({ size: side * side * 8, usage: 0x1 | 0x8 });
      const enc = device.createCommandEncoder();
      enc.copyTextureToBuffer({ texture: tex, origin: { x: 0, y: 0, z: l } }, { buffer: buf, bytesPerRow: side * 8, rowsPerImage: side }, { width: side, height: side, depthOrArrayLayers: 1 });
      device.queue.submit([enc.finish()]);
      await buf.mapAsync(0x1);
      const half = new Uint16Array(buf.getMappedRange().slice(0));
      buf.unmap();
      buf.destroy();
      const f = new Float32Array(half.length);
      for (let i = 0; i < half.length; i += 1) {
        const h = half[i]!;
        const e = (h >> 10) & 31;
        const m = h & 1023;
        f[i] = (h & 0x8000 ? -1 : 1) * (e === 0 ? m * 2 ** -24 : e === 31 ? Infinity : (1 + m / 1024) * 2 ** (e - 15));
      }
      out.push(f);
    }
    return out;
  };
  const pages = await readLayers(atlas, SURFACE_PAGE_TEXELS, Math.ceil(host.cache.budgetBytes / (SURFACE_PAGE_TEXELS * SURFACE_PAGE_TEXELS * 8)));
  // The hit's texel as the GPU's resolve finds it (its CPU twin over the same tables), its light from the textures read back.
  const one = new Uint32Array(8);
  const onef = new Float32Array(one.buffer);
  const direct = (_p: unknown, _n: unknown, hit: Parameters<Parameters<typeof probeUpdateCpu>[0]['direct']>[2]): [number, number, number] => {
    onef[0] = hit.t;
    onef.set(hit.normal, 1);
    one[4] = (hit.kind | (hit.face << 8)) >>> 0;
    one[5] = hit.object;
    one[6] = hit.a0;
    one[7] = hit.a1;
    const [a, b] = resolveHitCpu(table, one, 0);
    const x = b & 0xffff;
    const y = b >>> 16;
    if (a >>> 30 === 1) {
      const d = pages[a & 0x3fffffff]!;
      const at = (y * SURFACE_PAGE_TEXELS + x) * 4;
      const share = Math.max(0, d[at + 3]! - SURFACE_TEXEL_LIT);
      return [d[at]! + share * rt.sun[0]!, d[at + 1]! + share * rt.sun[1]!, d[at + 2]! + share * rt.sun[2]!];
    }
    return [0, 0, 0];
  };
  // Both from one state: the probes as the CPU holds them, and (first) all dark, so only the cache's light and the sky count.
  const sky = rt.sky ?? new Float32Array(12);
  const twin = async (dark: boolean): Promise<{ gpu: Float32Array; cpu: Float32Array }> => {
    if (dark) probes.state.fill(0);
    else probes.state.set(before);
    while (rt.probePass.busy) await frame();
    rt.probePass.reload();
    const start = probes.state.slice();
    const gpu = await new Promise<Float32Array>((resolve) => rt.probePass.run({ probes, slots, sky, sun: rt.sun, rooms: null, atlas, rings, albedo: rt.textures.albedo!.buffer, albedoRingsAt: rt.textures.albedo!.ringsAt }, (v) => resolve(v)));
    probes.state.set(start);
    const cpu = probeUpdateCpu({ probes, slots, sky, rooms: null, seed: rt.probePass.lastSeed, scene: trace, direct });
    return { gpu, cpu };
  };
  const darkRun = await twin(true);
  const compare = (g: Float32Array, c: Float32Array): { lit: number; close: number; share: number } => {
    let lit = 0;
    let close = 0;
    let share = 0;
    for (let s = 0; s < slots.length; s += 1) {
      const a = g[s * PROBE_FLOATS]! + g[s * PROBE_FLOATS + 1]! + g[s * PROBE_FLOATS + 2]!;
      const b = c[s * PROBE_FLOATS]! + c[s * PROBE_FLOATS + 1]! + c[s * PROBE_FLOATS + 2]!;
      // Probes inside geometry (in a wall) start their rays where the two tracers may part: only valid ones are held to the twin.
      if (Math.max(a, b) <= 1e-6 || g[s * PROBE_FLOATS + 12]! > PROBE_VALIDITY_THRESHOLD || c[s * PROBE_FLOATS + 12]! > PROBE_VALIDITY_THRESHOLD) continue;
      lit += 1;
      const sh = Math.abs(a - b) / Math.max(b, 1e-6);
      share += sh;
      if (sh <= 0.05) close += 1;
    }
    return { lit, close, share: lit > 0 ? share / lit : 0 };
  };
  const dark = compare(darkRun.gpu, darkRun.cpu);
  const { gpu, cpu } = await twin(false);
  probes.state.set(before);
  const { lit, close, share } = compare(gpu, cpu);
  return { probes: slots.length, lit, within5pc: close, meanShare: share, darkLit: dark.lit, darkWithin5pc: dark.close, darkMeanShare: dark.share };
}

(window as unknown as { __tlRelight: unknown }).__tlRelight = { run };
