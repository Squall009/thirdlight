/**
 * The surface cache's light on the page's own GPU device (WebGPU; the
 * medium and high tiers): each frame the host's planned texels
 * (`SurfaceCacheHost.slicesThisFrame`) are lit by the light pass and
 * written into the cache's textures, where materials will read them:
 *
 * - the atlas: a 2D array of `SURFACE_PAGE_TEXELS`² rgba16float pages, as
 *   many as the quality level's budget holds (block, architecture and model
 *   charts);
 * - the rings: a 2D array of `TERRAIN_RING_TEXELS`² rgba16float layers,
 *   `TERRAIN_RINGS_MAX` per terrain holding rings.
 *
 * A texel's light is its irradiance (rgb, the light's colour × intensity
 * as three counts it; a pixel's diffuse light is albedo × it / π), but for
 * the suns materials draw per pixel, of which it holds a share in its alpha
 * (`sunHeld`).
 *
 * The scene the shadow rays trace, and the tables that say where a hit's
 * light is, are kept up with the host's tiles a part a frame
 * (`surface-scene-gpu.ts`); stale texels and probes wait while what came is
 * not all there. The page says where each texel to light is in the world, so
 * a frame lights as many as the frame arbiter's `surfaceTexels` slice has
 * time for, however fast its GPU.
 *
 * The textures are made by whoever draws them (`SurfaceTextureSource`: the
 * page's renderer, so materials sample them), else here; a block of the
 * atlas newly handed to a tile is cleared before its light is written (its
 * texels read as not lit until then, never as another tile's light).
 *
 * After the texels, the host's stale probes (`LiveProbes`) are updated by
 * the probe pass (`surface-probe-pass.ts`), which reads these textures at
 * its rays' hits through the resolve tables. A look at the cache
 * (`setView`) keeps a copy of every texel's point and light on the CPU, read
 * back a frame late, for a debug drawing.
 */
import { FrameSpending, grownCapacity } from '@thirdlight/shared';
import { compileCompute, type ComputePipeline } from './compute-pipelines';
import { SURFACE_PAGE_TEXELS, SURFACE_TEXEL_BYTES, SURFACE_TEXEL_METRES } from './surface-cache-atlas';
import { markTexturesLost, type SurfaceCacheHost } from './surface-cache-host';
import { sunLight, type CacheLight } from './surface-changes';
import { cacheSuns, lightFrameOf, sliceRays, splitLightFrame } from './surface-light-frame';
import { cutSlices } from './surface-relight';
import { SurfaceLightPass } from './surface-light-pass';
import { RESOLVE_PAGE, RESOLVE_RING } from './surface-resolve';
import { TEXEL_POINT_FLOATS, tileTexelAddresses } from './surface-texels';
import { GPU_BUFFER_USAGE as USAGE, GPU_TEXTURE_USAGE as TEXTURE, RAY_COST_WEIGHT, grownGpuBuffer, type GpuBuffer, type GpuTexture, type TracerDevice } from './tracer-gpu';
import { SurfaceClearPass } from './surface-clear-pass';
import { savedBlock } from './surface-seed';
import { SurfaceProbePass } from './surface-probe-pass';
import { SurfaceReflectionPass } from './surface-reflection-pass';
import { SurfaceSceneGpu } from './surface-scene-gpu';
import { ALBEDO_CELLS, albedoWords } from './surface-cache-lookup';
import { TERRAIN_RINGS_MAX, TERRAIN_RING_TEXELS } from './surface-cache-atlas';

/**
 * Rays one run of the pass takes at most: its ray and hit buffers (32 B a
 * ray each) stay within the default storage binding size (128 MiB), so a
 * texel reached by many lights never needs a device asked for more.
 */
export const MAX_PASS_RAYS = 1 << 21;
/**
 * Rays a frame's run takes at least, whatever the budget says: on an
 * integrated GPU a smaller run costs about as much (it is bound by one
 * ray's latency, not by the count; 8 k and 64 k rays both took about 2 ms
 * on the Iris Xe at its floor clock), so fewer would only slow the light.
 */
export const MIN_PASS_RAYS = 1 << 16;

const WORKGROUP = 64;
/** A sky that gives no light. */
const NO_SKY = new Float32Array(12);

const SCATTER_WGSL = /* wgsl */ `
@group(0) @binding(0) var<uniform> N: vec4u;
@group(0) @binding(1) var<storage, read> A: array<u32>;
@group(0) @binding(2) var<storage, read> E: array<vec4f>;
@group(0) @binding(3) var atlas: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(4) var rings: texture_storage_2d_array<rgba16float, write>;

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= N.x) { return; }
  let a = A[g.x * 2u];
  let b = A[g.x * 2u + 1u];
  let xy = vec2u(b & 0xffffu, b >> 16u);
  let kind = a >> 30u;
  if (kind == ${RESOLVE_PAGE}u) { textureStore(atlas, xy, a & 0x3fffffffu, E[g.x]); }
  else if (kind == ${RESOLVE_RING}u) { textureStore(rings, xy, ((a >> 3u) & 0x7ffffffu) * ${TERRAIN_RINGS_MAX}u + (a & 7u), E[g.x]); }
}
`;

/** What the debug look at the cache holds: each lit texel's point, normal and light (four floats, as the cache's texel holds it), by unit, with the unit's texel size (m). */
export interface SurfaceCacheView {
  /** Bumped when a unit's texels changed. */
  readonly version: number;
  /** Read-backs of lit texels still on their way. */
  readonly viewReading: number;
  forEach(cb: (points: Float32Array, light: Float32Array, texels: number, size: number) => void): void;
}

/** Which of the cache's light textures. */
export type SurfaceTextureKind = 'atlas' | 'rings';
/**
 * The cache's GPU resources made by whoever draws them: the light
 * textures, `layers` deep (made again when the count grows), and the
 * surfaces' colours (`albedoWords`, made once for the budget's pages and
 * ring layers, the rings' words from `ringsAt`).
 */
export interface SurfaceTextureSource {
  texture(which: SurfaceTextureKind, layers: number): GpuTexture;
  /** The colours' buffer (null until whoever draws them made it). */
  albedo(): { readonly buffer: GpuBuffer; readonly pages: number; readonly ringsAt: number } | null;
}

export class SurfaceLightRuntime implements SurfaceCacheView {
  private atlas: GpuTexture | null = null;
  private rings: GpuTexture | null = null;
  private albedo: { readonly buffer: GpuBuffer; readonly pages: number; readonly ringsAt: number } | null = null;
  private atlasLayers = 0;
  private ringLayers = 0;
  private addrBuf: GpuBuffer | null = null;
  private readonly countBuf: GpuBuffer;
  private points: Float32Array<ArrayBuffer> | null = null;
  /** The page's time to say where a frame's texels are. */
  private readonly time = new FrameSpending('surfaceTexels');
  private addresses = new Uint32Array(0);
  /** A saved block's rows put together (the largest that is no whole page). */
  private readonly rows = new Uint16Array((SURFACE_PAGE_TEXELS / 2) ** 2 * 4);
  /** GPU ms a ray of the pass costs (an average over the timed runs; null until the first). */
  private msPerRay: number | null = null;
  /** The scene the passes trace and the tables of its light. */
  readonly scene: SurfaceSceneGpu;
  private viewOn = false;
  /**
   * The sky the probes see where nothing is hit (radiance SH: `SkyProbe`'s). Null: it is not known yet, and no probe
   * is lit before it is (`AdapterLiveProbes.giveSky`).
   */
  sky: Float32Array | null = new Float32Array(12);
  /** The suns' colour of the moment that texels hold only their share of (`sunLight`): the probes and the reflections add it. */
  sun: readonly number[] = [0, 0, 0];
  /** Hears each timed probe update (GPU ms, probes, the parts: rays, trace, resolve, gather). */
  onProbeTimed: ((ms: number, probes: number, passes: readonly number[]) => void) | null = null;
  private readonly viewUnits = new Map<string, { points: Float32Array; light: Float32Array; texels: number; size: number }>();
  version = 0;
  viewReading = 0;

  /** Hears each timed run of the pass (GPU ms, texels, and its three passes' ms): the measurements read it. */
  onTimed: ((ms: number, texels: number, passes: readonly number[]) => void) | null = null;

  private noAlbedo: GpuBuffer | null = null;

  private constructor(private readonly device: TracerDevice, private readonly host: SurfaceCacheHost, readonly pass: SurfaceLightPass, private readonly scatter: ComputePipeline, private readonly clear: SurfaceClearPass, readonly probePass: SurfaceProbePass, readonly reflectionPass: SurfaceReflectionPass, private readonly source: SurfaceTextureSource | null) {
    this.countBuf = device.createBuffer({ size: 16, usage: USAGE.UNIFORM | USAGE.COPY_DST, label: 'surface scatter count' });
    this.scene = new SurfaceSceneGpu(device, host, pass.tracer, probePass.resolve);
  }

  static async create(device: TracerDevice, host: SurfaceCacheHost, source: SurfaceTextureSource | null = null): Promise<SurfaceLightRuntime> {
    const pass = await SurfaceLightPass.create(device);
    const [scatter, clear, probes, reflections] = await Promise.all([compileCompute(device, SCATTER_WGSL, 'surface scatter'), SurfaceClearPass.create(device), SurfaceProbePass.create(device, pass.tracer), SurfaceReflectionPass.create(device, pass.tracer)]);
    return new SurfaceLightRuntime(device, host, pass, scatter, clear, probes, reflections, source);
  }

  /** The atlas and ring textures (null until the first frame made them; they can be copied out: a bake saves them, a check reads them). */
  get textures(): { atlas: GpuTexture | null; rings: GpuTexture | null; albedo: { readonly buffer: GpuBuffer; readonly ringsAt: number } | null } {
    return { atlas: this.atlas, rings: this.rings, albedo: this.albedo };
  }

  /** Keep a CPU copy of the lit texels for a debug drawing (off: dropped). */
  setView(on: boolean): void {
    this.viewOn = on;
    if (!on) this.viewUnits.clear();
  }

  forEach(cb: (points: Float32Array, light: Float32Array, texels: number, size: number) => void): void {
    for (const u of this.viewUnits.values()) cb(u.points, u.light, u.texels, u.size);
  }

  /** Textures sized to the cache's budget and its ring terrains (made again when they no longer fit). */
  private ensureTextures(): void {
    const pageBytes = SURFACE_PAGE_TEXELS * SURFACE_PAGE_TEXELS * SURFACE_TEXEL_BYTES;
    const pages = Math.max(1, Math.ceil(this.host.cache.budgetBytes / pageBytes));
    // A texture made again starts empty: what was lit into the old one is lit again.
    if (this.atlas === null || this.atlasLayers < pages) {
      const had = this.atlas !== null;
      this.atlasLayers = pages;
      this.atlas = this.make('atlas', this.atlas, SURFACE_PAGE_TEXELS, pages);
      if (had) markTexturesLost(this.host);
    }
    // The terrain ring texture keeps its layout (the shaders bind it), fed nothing: heightfield terrain retired.
    if (this.rings === null) {
      this.ringLayers = TERRAIN_RINGS_MAX;
      this.rings = this.make('rings', this.rings, TERRAIN_RING_TEXELS, TERRAIN_RINGS_MAX);
    }
    if (this.source !== null) this.albedo = this.source.albedo();
    else if (this.albedo === null) this.albedo = this.ownAlbedo(pages);
  }

  /** The surfaces' colours for the probe pass: the drawn ones, else an empty buffer (every hit bounces the default). */
  private albedoForProbes(): { buffer: GpuBuffer; ringsAt: number } {
    if (this.albedo !== null) return this.albedo;
    this.noAlbedo ??= this.device.createBuffer({ size: 16, usage: USAGE.STORAGE | USAGE.COPY_DST, label: 'surface cache no albedo' });
    return { buffer: this.noAlbedo, ringsAt: 0 };
  }

  /** The surfaces' colours when nobody draws them (no material writes: every hit bounces the default). */
  private ownAlbedo(pages: number): { buffer: GpuBuffer; pages: number; ringsAt: number } {
    const buffer = this.device.createBuffer({ size: albedoWords(pages, TERRAIN_RINGS_MAX) * 4, usage: USAGE.STORAGE | USAGE.COPY_DST, label: 'surface cache albedo' });
    return { buffer, pages, ringsAt: pages * ALBEDO_CELLS };
  }

  /** One of the textures, `layers` deep: the source's, else made here (the old one let go). */
  private make(which: SurfaceTextureKind, old: GpuTexture | null, side: number, layers: number): GpuTexture {
    if (this.source !== null) return this.source.texture(which, layers);
    old?.destroy();
    return this.device.createTexture({ size: [side, side, layers], format: 'rgba16float', usage: TEXTURE.TEXTURE_BINDING | TEXTURE.STORAGE_BINDING | TEXTURE.COPY_DST | TEXTURE.COPY_SRC, label: `surface cache ${which}` });
  }

  /**
   * The atlas blocks newly handed to tiles are cleared, and their colours
   * (a new texture is cleared already); then the tiles whose turn it is are
   * given the light a bake saved for them (`SurfaceSeeding`).
   */
  private clearFresh(): void {
    const { clear, copies } = this.host.seeding.take();
    const { atlas, atlasLayers } = this;
    if (atlas === null) return;
    // Cleared first: a block handed out and given its light in one frame keeps it.
    this.clear.run(clear.filter((b) => b.page < atlasLayers), atlas, this.albedoForProbes().buffer);
    for (const c of copies) {
      const { page, x, y, side } = c.to;
      if (page >= atlasLayers) continue;
      this.device.queue.writeTexture({ texture: atlas, origin: [x, y, page] }, savedBlock(c, this.rows), { bytesPerRow: side * SURFACE_TEXEL_BYTES, rowsPerImage: side }, [side, side, 1]);
    }
  }

  /** Ids of the suns materials draw per pixel (absent: every sun): a texel's alpha holds its share of them. */
  drawnSuns: ReadonlySet<string> | undefined = undefined;

  /** One frame (after the host's `update`): light its planned texels, write them into the textures, then update stale probes. */
  frame(lights: readonly CacheLight[], now = performance.now()): void {
    const { apart } = sunLight(cacheSuns(lights), this.drawnSuns);
    // The debug look shows it on the texels read back so far.
    if (this.viewOn && apart.some((v, k) => v !== this.sun[k])) this.version += 1;
    this.sun = apart;
    this.arrive(now);
    const waits = this.scene.waits(now);
    if (waits) this.host.relight.giveBack(this.host.slicesThisFrame());
    else this.lightTexels(lights);
    this.updateProbes(now, waits);
  }

  /** A frame that lights nothing yet: what came in is brought to the GPU (behind a loading screen, all of it). */
  arrive(now = performance.now()): void {
    this.ensureTextures();
    this.host.time.spend(() => this.clearFresh());
    this.scene.frame(now);
  }

  /** The stale probes nearest the eye, within their share of the budget (one update on the GPU at a time). */
  private updateProbes(now: number, waits: boolean): void {
    const probes = this.host.probes;
    const { sky } = this;
    probes.tick(this.host.relight.isSettled);
    if (waits || sky === null || probes.count === 0 || this.probePass.busy) return;
    const slots = probes.plan(this.host.eye, now);
    if (slots.length === 0) return;
    const layout = probes.layout;
    this.probePass.run({ probes, slots, sky, sun: this.sun, rooms: null, atlas: this.atlas!, rings: this.rings!, albedo: this.albedoForProbes().buffer, albedoRingsAt: this.albedoForProbes().ringsAt }, (values, ms, passes) => {
      if (probes.layout !== layout) return;
      probes.accept(slots, values, this.host.relight.isSettled, performance.now());
      if (ms === null) return;
      probes.report(ms, slots.length);
      this.onProbeTimed?.(ms, slots.length, passes);
    });
  }

  /** What the passes read is up to date with the host, all of it (a check reads the light back). */
  finish(): void {
    this.ensureTextures();
    this.scene.finish();
  }

  /**
   * Trace `count` reflection rays (`rays`, `RAY_FLOATS` each, on this
   * device) and write each one's light at its hit into `out`
   * (`surface-reflection-pass.ts`). False: nothing to trace yet (no scene,
   * tables or textures).
   */
  traceReflections(rays: GpuBuffer, out: GpuBuffer, count: number): boolean {
    if (!this.scene.ready || this.atlas === null || this.rings === null) return false;
    const albedo = this.albedoForProbes();
    const probes = this.host.probes;
    this.reflectionPass.run({ rays, out, count, probes, records: this.probePass.recordsFor(probes), sky: this.sky ?? NO_SKY, sun: this.sun, rooms: null, atlas: this.atlas, rings: this.rings, albedo: albedo.buffer, albedoRingsAt: albedo.ringsAt, resolve: this.probePass.resolve });
    return true;
  }

  private lightTexels(lights: readonly CacheLight[]): void {
    const planned = this.host.slicesThisFrame();
    if (planned.length === 0) return;
    // As many as the frame's GPU time allows (the rays a texel casts change with the lights reaching it; the planned
    // count of texels cannot know), and as the page has time to say where they are; a bake's are all lit.
    const budget = this.msPerRay === null ? Infinity : Math.max(MIN_PASS_RAYS, this.host.relightBudgetMs / this.msPerRay);
    const { time } = this;
    time.open(this.host.seeding.holds);
    const f = time.spend((more) => lightFrameOf(this.host, lights, this.points, this.host.cache.rayScale, this.drawnSuns, { rays: budget, more }));
    this.points = f.points;
    const texels = f.slices.reduce((n, s) => n + s.texels, 0);
    const { slices, left } = cutSlices(planned, texels);
    this.host.relight.giveBack(left);
    if (this.addresses.length < texels * 2) this.addresses = new Uint32Array(grownCapacity(this.addresses.length, texels * 2, 256));
    const lit: { key: string; from: number; to: number; total: number; size: number }[] = [];
    time.spend(() => {
      let at = 0;
      for (const { unit, from, to } of slices) {
        const src = this.host.texelsOf(unit.key);
        lit.push({ key: unit.key, from, to, total: unit.texels, size: src === null ? 0 : SURFACE_TEXEL_METRES * 2 ** src.level });
        if (src === null) this.addresses.fill(0, at * 2, (at + to - from) * 2);
        else tileTexelAddresses(src, from, to, this.addresses, at * 2);
        at += to - from;
      }
    });
    time.close();
    const d = this.device;
    const read = this.viewOn ? d.createBuffer({ size: texels * 16, usage: USAGE.MAP_READ | USAGE.COPY_DST, label: 'surface cache view read' }) : null;
    // In parts no larger than a binding holds: each is lit, then written into the textures.
    for (const part of splitLightFrame(f, MAX_PASS_RAYS)) {
      const partRays = part.frame.slices.reduce((k, sl) => k + sl.texels * sliceRays(part.frame, sl), 0);
      const n = part.frame.slices.reduce((k, s) => k + s.texels, 0);
      this.addrBuf = grownGpuBuffer(d, this.addrBuf, n * 8, USAGE.STORAGE | USAGE.COPY_DST, 'surface scatter addresses');
      d.queue.writeBuffer(this.addrBuf, 0, this.addresses.subarray(part.first * 2, (part.first + n) * 2));
      d.queue.writeBuffer(this.countBuf, 0, new Uint32Array([n, 0, 0, 0]));
      this.pass.run(part.frame, (ms, t, passes) => {
        this.host.relight.report(ms, t);
        this.onTimed?.(ms, t, passes);
        const per = ms / Math.max(1, partRays);
        this.msPerRay = this.msPerRay === null ? per : this.msPerRay + (per - this.msPerRay) * RAY_COST_WEIGHT;
      });
      const out = this.pass.irradiance;
      if (out === null) continue;
      const enc = d.createCommandEncoder();
      const p = enc.beginComputePass();
      p.setPipeline(this.scatter);
      p.setBindGroup(
        0,
        d.createBindGroup({
          layout: this.scatter.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.countBuf } },
            { binding: 1, resource: { buffer: this.addrBuf } },
            { binding: 2, resource: { buffer: out } },
            { binding: 3, resource: this.atlas!.createView({ dimension: '2d-array' }) },
            { binding: 4, resource: this.rings!.createView({ dimension: '2d-array' }) },
          ],
        }),
      );
      p.dispatchWorkgroups(Math.ceil(n / WORKGROUP));
      p.end();
      if (read !== null) enc.copyBufferToBuffer(out, 0, read, part.first * 16, n * 16);
      d.queue.submit([enc.finish()]);
    }
    if (read !== null) this.keepView(read, lit, f.points.slice(0, texels * TEXEL_POINT_FLOATS));
  }

  private keepView(read: GpuBuffer, slices: readonly { key: string; from: number; to: number; total: number; size: number }[], points: Float32Array): void {
    this.viewReading += 1;
    read.mapAsync(USAGE.MAP_READ).then(
      () => {
        this.viewReading -= 1;
        const e = new Float32Array(read.getMappedRange().slice(0));
        read.unmap();
        read.destroy();
        if (!this.viewOn) return;
        let at = 0;
        for (const s of slices) {
          let u = this.viewUnits.get(s.key);
          if (u === undefined || u.texels !== s.total) this.viewUnits.set(s.key, (u = { points: new Float32Array(s.total * TEXEL_POINT_FLOATS), light: new Float32Array(s.total * 4), texels: s.total, size: s.size }));
          u.size = s.size;
          for (let i = s.from; i < s.to; i += 1, at += 1) {
            u.points.set(points.subarray(at * TEXEL_POINT_FLOATS, at * TEXEL_POINT_FLOATS + TEXEL_POINT_FLOATS), i * TEXEL_POINT_FLOATS);
            // A texel with no place on a surface is left out of the drawing.
            const none = points[at * TEXEL_POINT_FLOATS + 3] === 0 && points[at * TEXEL_POINT_FLOATS + 4] === 0 && points[at * TEXEL_POINT_FLOATS + 5] === 0;
            u.light.set(none ? [-1, -1, -1, 0] : e.subarray(at * 4, at * 4 + 4), i * 4);
          }
        }
        this.version += 1;
      },
      () => {
        this.viewReading -= 1;
        read.destroy();
      },
    );
  }

  dispose(): void {
    if (this.source === null) {
      for (const t of [this.atlas, this.rings]) t?.destroy();
      this.albedo?.buffer.destroy();
    }
    this.noAlbedo?.destroy();
    this.addrBuf?.destroy();
    this.countBuf.destroy();
    this.clear.dispose();
    this.probePass.dispose();
    this.reflectionPass.dispose();
    this.scene.dispose();
    this.pass.dispose();
    this.atlas = this.rings = this.addrBuf = null;
    this.albedo = null;
  }
}
