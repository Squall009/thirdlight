/**
 * The engine's frame statistics, measured on the page: the time from one
 * frame to the next, the page thread's work per frame, the GPU's time where
 * timestamp queries exist (null otherwise: "not measured", never estimated),
 * each as the average and the worst frame over a window (`STATS_WINDOW_MS`),
 * with the last frame's draw calls and triangles, the resident texture and
 * geometry bytes against the texture budget, the objects, the quality
 * level, the frame-rate cap and what occlusion culling left out. One snapshot per window feeds `ctx.stats`, `$flow.stats`, the stats
 * overlay and Play diagnostics, so they all read the same numbers.
 *
 * The lighting drawn (its tier, live, settled, settled round the camera) rides in the same snapshot,
 * but a change of it is reported at the frame it happens, not at the
 * window's end: `ctx.lighting.justSettled` is then the step after the light
 * settled.
 */
import { pageProfile } from './page-profile';
import { ENGINE_STATS_NONE, STATS_WINDOW_MS, type BehaviorStats, type BehaviorStatsAudio, type BehaviorStatsLighting, type BehaviorStatsOcclusion, type BehaviorStatsTime, type ProgramsState } from '@thirdlight/runtime';

import { NO_GRAPHICS_CHOICES, type GraphicsChoices, type VoxelWorldBudgets } from '@thirdlight/project-model';

/** What one window's snapshot is made from, read when the window ends. */
export interface FrameStatsSources {
  /** The last frame's draw calls and triangles (absent: no frame drawn yet). */
  readonly frame: () => { drawCalls: number; triangles: number } | undefined;
  /** GPU time measured since the last call; null where the renderer measures none. */
  readonly gpu: () => { ms: number; frames: number; worst: number } | null;
  /** Resident texture bytes and the budget (absent: no texture streamer). */
  readonly textures: () => { residentBytes: number; budgetBytes: number } | undefined;
  /** Geometry bytes of the loaded models. */
  readonly geometryBytes: () => number;
  readonly entities: () => number;
  readonly quality: () => string;
  /**
   * What the page holds the voxel worlds to on its machine at that level (absent or null: none told, the tier's
   * floor): carried beside the quality id for the simulation's worlds, never into scripts' stats.
   */
  readonly worldBudgets?: () => VoxelWorldBudgets | null;
  /** What the player chose by themselves over that level (absent or empty: nothing): carried the same way, for the simulation's worlds. */
  readonly graphics?: () => GraphicsChoices;
  /** The frame-rate cap the page draws under (null: none). */
  readonly frameRateCap: () => number | null;
  /** Occlusion culling in the last frame (absent: none, on no path). */
  readonly occlusion?: () => BehaviorStatsOcclusion | undefined;
  /** The lighting drawn (absent: none reported). */
  readonly lighting?: () => BehaviorStatsLighting | undefined;
  /** The programs built ahead, of those asked for (absent: none are). */
  readonly prepared?: () => BehaviorStats['prepared'] | undefined;
  /** How far the compile of the game's shaders is (absent: none is asked for). */
  readonly shaders?: () => BehaviorStats['shaders'] | undefined;
  /** Whether the page's sound is on (absent: nothing said, locked). */
  readonly audio?: () => BehaviorStatsAudio;
}

export interface FrameStats {
  /**
   * One frame: `cpuMs` of page work, ended at `now` (performance.now ms).
   * True when this frame ended a window (a new snapshot).
   */
  frame(cpuMs: number, now: number): boolean;
  /** The last window's snapshot (null before the first window ends). */
  snapshot(): FrameStatsReport | null;
  /**
   * The lighting or the sound changed between windows: the last snapshot with them (a snapshot of nothing measured
   * before the first window).
   */
  amend(part: Partial<Pick<BehaviorStats, 'lighting' | 'audio'>>): FrameStatsReport;
}

/** A window's report: the stats scripts read, and the voxel worlds' budgets (absent: the floor) and the player's own choices (absent: none) beside the quality id. */
export type FrameStatsReport = BehaviorStats & { readonly worldBudgets?: VoxelWorldBudgets; readonly graphics?: GraphicsChoices };

const round = (v: number): number => Math.round(v * 100) / 100;
const time = (sum: number, n: number, worst: number): BehaviorStatsTime => ({ avg: n > 0 ? round(sum / n) : 0, worst: round(worst) });

export function createFrameStats(sources: FrameStatsSources, windowMs: number = STATS_WINDOW_MS): FrameStats {
  let windowStart: number | null = null;
  let lastFrameAt: number | null = null;
  let frames = 0;
  let intervals = 0;
  let intervalSum = 0;
  let intervalWorst = 0;
  let cpuSum = 0;
  let cpuWorst = 0;
  let current: FrameStatsReport | null = null;
  return {
    frame(cpuMs, now) {
      if (windowStart === null) windowStart = now;
      if (lastFrameAt !== null) {
        const dt = Math.max(0, now - lastFrameAt);
        intervals += 1;
        intervalSum += dt;
        intervalWorst = Math.max(intervalWorst, dt);
      }
      lastFrameAt = now;
      frames += 1;
      cpuSum += Math.max(0, cpuMs);
      cpuWorst = Math.max(cpuWorst, cpuMs);
      const elapsed = now - windowStart;
      if (elapsed < windowMs) return false;
      const gpu = sources.gpu();
      const tex = sources.textures();
      const f = sources.frame();
      const budgets = sources.worldBudgets?.() ?? null;
      const graphics = sources.graphics?.() ?? NO_GRAPHICS_CHOICES;
      current = {
        fps: round((intervals * 1000) / Math.max(1, intervalSum)),
        frameMs: time(intervalSum, intervals, intervalWorst),
        cpuMs: time(cpuSum, frames, cpuWorst),
        gpuMs: gpu === null ? null : time(gpu.ms, gpu.frames, gpu.worst),
        drawCalls: f?.drawCalls ?? 0,
        triangles: f?.triangles ?? 0,
        textureBytes: tex?.residentBytes ?? 0,
        textureBudgetBytes: tex?.budgetBytes ?? 0,
        geometryBytes: Math.max(0, sources.geometryBytes()),
        entities: sources.entities(),
        quality: sources.quality(),
        frameRateCap: sources.frameRateCap(),
        occlusion: sources.occlusion?.() ?? ENGINE_STATS_NONE.occlusion,
        lighting: sources.lighting?.() ?? ENGINE_STATS_NONE.lighting,
        prepared: sources.prepared?.() ?? ENGINE_STATS_NONE.prepared,
        shaders: sources.shaders?.() ?? ENGINE_STATS_NONE.shaders,
        windowMs: round(elapsed),
        audio: sources.audio?.() ?? ENGINE_STATS_NONE.audio,
        // The connections' counters are the simulation's (joined where scripts read ctx.stats).
        net: ENGINE_STATS_NONE.net,
        ...(budgets !== null ? { worldBudgets: budgets } : {}),
        ...(Object.keys(graphics).length > 0 ? { graphics } : {}),
      };
      windowStart = now;
      frames = 0;
      intervals = 0;
      intervalSum = 0;
      intervalWorst = 0;
      cpuSum = 0;
      cpuWorst = 0;
      return true;
    },
    snapshot: () => current,
    amend(part) {
      current = { ...(current ?? { ...ENGINE_STATS_NONE, quality: sources.quality(), frameRateCap: sources.frameRateCap() }), ...part };
      return current;
    },
  };
}

/** What the host gives its stats: the adapter, the runtime and the page's resource views, read when a window ends. */
export interface HostStatsDeps {
  readonly adapter: () => {
    frameStats?(): { readonly frame?: { readonly drawCalls: number; readonly triangles: number }; readonly occlusion?: { readonly path: BehaviorStatsOcclusion['path']; readonly tested: number; readonly culled: number } };
    diagnostics?(): { ok: true; diagnostics: { frame?: { drawCalls: number; triangles: number }; occlusion?: { path: BehaviorStatsOcclusion['path']; tested: number; culled: number } } } | { ok: false };
    takeGpuTime?(): { ms: number; frames: number; worst: number } | null;
    qualityLevel?(): string;
    worldBudgets?(): VoxelWorldBudgets;
    graphicsChoices?(): GraphicsChoices;
    prepared?(): { readonly done: number; readonly total: number };
    shadersCompiled?(): BehaviorStats['shaders'];
    lightingState?(): Omit<BehaviorStatsLighting, 'nearSettled'> & { readonly nearSettled?: boolean; readonly programs?: ProgramsState };
  } | null;
  readonly entities: () => number;
  /** The texture streamer's observation (resident and budget bytes). */
  readonly textureStreaming?: () => object;
  /** The page's resources (geometry bytes: the models' resident bytes without the images inside them). */
  readonly resources?: { observe(): { resident: Readonly<Record<string, { bytes: number; textures?: { bytes: number } } | undefined>> } };
  /** The simulation is in a worker: the page's work for a frame starts when its frame arrives. */
  readonly worker: boolean;
  /** The frame-rate cap the page draws under (null: none). */
  readonly frameRateCap: () => number | null;
  /** The time between drawn frames as they are paced on this display (ms; null: not known yet). */
  readonly pacedMs?: () => number | null;
  /** What one of them is to take of it (ms; absent, null: all of it). */
  readonly aimMs?: () => number | null;
  /** Whether the page's sound is on (absent: no sound owner, locked). */
  readonly audio?: () => BehaviorStatsAudio;
  /** A new window's stats (to the simulation, the overlay). */
  readonly published: (stats: BehaviorStats) => void;
}

export interface HostStats {
  /** The host's frame begins (its per-frame work, after the simulation's steps on the page). */
  begin(): void;
  /** The frame's draw calls were submitted. */
  end(): void;
  snapshot(): BehaviorStats | null;
}

/** Geometry bytes over the model kinds' resident resources (their own bytes without the images inside them). */
export function geometryBytesOf(resident: Readonly<Record<string, { bytes: number; textures?: { bytes: number } } | undefined>>): number {
  let n = 0;
  for (const kind of ['model', 'effect-model']) {
    const r = resident[kind];
    if (r !== undefined) n += r.bytes - (r.textures?.bytes ?? 0);
  }
  return n;
}

/** The objects in the simulation, from its diagnostics (0 while it has none). */
export function entityCountOf(d: { ok: true; diagnostics: { entityCount: number } } | { ok: false } | undefined): number {
  return d?.ok === true ? d.diagnostics.entityCount : 0;
}

export function createHostStats(deps: HostStatsDeps): HostStats {
  let lastOcclusion: { path: BehaviorStatsOcclusion['path']; tested: number; culled: number } | undefined;
  /** The lighting last reported, and the sound's state. */
  // `programs` rides the report for the scenes' readiness only (scripts' stats drop it).
  let lit: (BehaviorStatsLighting & { readonly programs?: ProgramsState }) | undefined;
  let heard: BehaviorStatsAudio | undefined;
  const stats = createFrameStats({
    frame: () => {
      const a = deps.adapter();
      if (a?.frameStats !== undefined) {
        const fs = a.frameStats();
        lastOcclusion = fs.occlusion;
        return fs.frame;
      }
      const d = a?.diagnostics?.();
      lastOcclusion = d !== undefined && d.ok ? d.diagnostics.occlusion : undefined;
      return d !== undefined && d.ok ? d.diagnostics.frame : undefined;
    },
    // Read with the frame's counts above (one diagnostics read a window).
    occlusion: () => (lastOcclusion !== undefined ? { path: lastOcclusion.path, tested: lastOcclusion.tested, culled: lastOcclusion.culled } : undefined),
    gpu: () => deps.adapter()?.takeGpuTime?.() ?? null,
    textures: () => {
      const t = deps.textureStreaming?.() as { residentBytes?: unknown; budgetBytes?: unknown } | undefined;
      return t !== undefined && typeof t.residentBytes === 'number' && typeof t.budgetBytes === 'number' ? { residentBytes: t.residentBytes, budgetBytes: t.budgetBytes } : undefined;
    },
    geometryBytes: () => (deps.resources !== undefined ? geometryBytesOf(deps.resources.observe().resident) : 0),
    entities: deps.entities,
    quality: () => deps.adapter()?.qualityLevel?.() ?? 'high',
    worldBudgets: () => deps.adapter()?.worldBudgets?.() ?? null,
    graphics: () => deps.adapter()?.graphicsChoices?.() ?? NO_GRAPHICS_CHOICES,
    frameRateCap: deps.frameRateCap,
    lighting: () => lit,
    prepared: () => deps.adapter()?.prepared?.(),
    shaders: () => deps.adapter()?.shadersCompiled?.(),
    audio: () => heard ?? ENGINE_STATS_NONE.audio,
  });
  let start = 0;
  return {
    begin() {
      const now = performance.now();
      // On the page thread the frame began with its steps, at the animation frame's time.
      const frameTime = (globalThis as { document?: { timeline?: { currentTime?: unknown } } }).document?.timeline?.currentTime;
      const animationFrame = typeof frameTime === 'number' && frameTime <= now ? frameTime : now;
      start = !deps.worker ? animationFrame : now;
      // The profile's page frame starts at the animation frame in both modes (a worker's frame is applied before the host's work).
      pageProfile.frameStart(performance.timeOrigin + animationFrame);
    },
    end() {
      const now = performance.now();
      const l = deps.adapter()?.lightingState?.();
      // An adapter that lights nothing round the camera that settles (no light volume) has none to wait for.
      const near = l?.nearSettled ?? true;
      const relit = l !== undefined && (lit === undefined || l.tier !== lit.tier || l.live !== lit.live || l.settled !== lit.settled || near !== lit.nearSettled || l.programs !== lit.programs);
      if (relit) lit = { tier: l.tier, live: l.live, settled: l.settled, nearSettled: near, ...(l.programs !== undefined ? { programs: l.programs } : {}) };
      // The sound turning on (or refused) is reported at its frame too: a title's "press any key" follows it.
      const a = deps.audio?.();
      const reheard = a !== undefined && a !== heard;
      if (reheard) heard = a;
      const published = stats.frame(now - start, now) ? stats.snapshot()! : relit || reheard ? stats.amend({ ...(relit ? { lighting: lit! } : {}), ...(reheard ? { audio: heard! } : {}) }) : null;
      if (published === null) return;
      deps.published(published);
      // The profile judges frames at the cap and tier drawn (told with each window, as the simulation is).
      pageProfile.follow(published.frameRateCap, published.lighting.tier, deps.pacedMs?.() ?? null, deps.aimMs?.() ?? null);
    },
    snapshot: () => stats.snapshot(),
  };
}

/**
 * An adapter with the light and textures round the camera in its lighting state: the voxel worlds' light volume and
 * material pool are held by the page's draws, not the scene adapter, and a scene's readiness reads them from the stats
 * the page reports. A frame the adapter skipped (the renderer starting, a precompile holding the present) showed the
 * player nothing new, so it never reads as settled: a scene is ready only after a presented frame drew its worlds, and
 * after what `ahead` waits for behind a loading screen (`ahead-wait.ts`; absent: nothing).
 */
export function withNearLight<A extends { lightingState?(): object; frameSkipped?(): boolean }>(a: A, draws: { nearSettled(): boolean } | null, ahead?: { over(): boolean }): A {
  const own = a.lightingState?.bind(a);
  if (draws === null || own === undefined) return a;
  (a as { lightingState?: () => object }).lightingState = () => ({ ...own(), nearSettled: draws.nearSettled() && a.frameSkipped?.() !== true && ahead?.over() !== false });
  return a;
}
