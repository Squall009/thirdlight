/**
 * The engine's frame statistics as the page reports them (`ctx.stats`,
 * `$flow.stats`): checked when they arrive, held for scripts to read.
 * Presentation, like the view size: the host reports them once per stats
 * window, outside the input frame, so they are never in the digest or a
 * save.
 */
import { frameRateCapOf, graphicsChoicesOf, LIGHTING_TIERS, NO_GRAPHICS_CHOICES, QUALITY_LEVEL_ID_RE, type GraphicsChoices, type VoxelWorldBudgets } from '@thirdlight/project-model';

import { occlusionPathFrom } from './occlusion';
import type { BehaviorLighting, BehaviorStats, BehaviorStatsAudio, BehaviorStatsLighting, BehaviorStatsOcclusion, BehaviorStatsPrepared, BehaviorStatsShaders, BehaviorStatsTime } from './types-behavior-world';

/**
 * The window the page measures frame times over (ms): the average and the
 * worst frame of the last half second, as a game's FPS counter shows them
 * (long enough to average, short enough to show a hitch). Also how often the
 * stats reach scripts and UI documents.
 */
export const STATS_WINDOW_MS = 500;

/** The states of the page's sound (`ctx.stats.audio`). */
export const BEHAVIOR_STATS_AUDIO: readonly BehaviorStatsAudio[] = Object.freeze(['locked', 'unlocked', 'blocked', 'unsupported']);

/** What `ctx.stats` reads before the first window ends. */
export const ENGINE_STATS_NONE: BehaviorStats = Object.freeze({
  fps: 0,
  frameMs: Object.freeze({ avg: 0, worst: 0 }),
  cpuMs: Object.freeze({ avg: 0, worst: 0 }),
  gpuMs: null,
  drawCalls: 0,
  triangles: 0,
  textureBytes: 0,
  textureBudgetBytes: 0,
  geometryBytes: 0,
  entities: 0,
  quality: 'high',
  frameRateCap: null,
  occlusion: Object.freeze({ path: 'off' as const, tested: 0, culled: 0 }),
  lighting: Object.freeze({ tier: 'medium' as const, live: false, settled: false, nearSettled: false }),
  prepared: Object.freeze({ done: 0, total: 0 }),
  shaders: Object.freeze({ done: 0, total: 0, ready: false }),
  windowMs: 0,
  audio: 'locked',
  net: Object.freeze([]),
});

/**
 * The lighting part of reported stats; absent reads as not settled (a host that draws no lighting reports none). A
 * report without `nearSettled` has nothing round the camera to settle (true).
 */
const lightingOf = (v: unknown): BehaviorStatsLighting | null => {
  if (v === undefined) return ENGINE_STATS_NONE.lighting;
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const tier = LIGHTING_TIERS.find((t) => t === o['tier']);
  const near = o['nearSettled'] ?? true;
  return tier !== undefined && typeof o['live'] === 'boolean' && typeof o['settled'] === 'boolean' && typeof near === 'boolean' ? Object.freeze({ tier, live: o['live'], settled: o['settled'], nearSettled: near }) : null;
};

/**
 * Where the programs the page will draw stand, as its reports say (the lighting part's `programs`, read here only,
 * never by scripts): none wanted and none building (`settled`), only far draws' still building (`far`), or some
 * waiting (`waiting`).
 */
export type ProgramsState = 'settled' | 'far' | 'waiting';

/** The program states a report may carry. */
export const PROGRAMS_STATES: readonly ProgramsState[] = Object.freeze(['settled', 'far', 'waiting']);

/** The programs' state a report carries (absent or not one: `settled`, a page that builds none ahead). */
export function programsStateOfReport(v: unknown): ProgramsState {
  const p = (v as { lighting?: { programs?: unknown } } | null)?.lighting?.programs;
  return PROGRAMS_STATES.find((s) => s === p) ?? 'settled';
}

/**
 * What the page holds the voxel worlds to on its machine (bytes), as its reports carry it beside the quality id
 * (`worldBudgets`, read here only, never by scripts): scaled by the machine figure only the page knows. Absent or not
 * two positive numbers: null (the tier's floor).
 */
export function worldBudgetsOfReport(v: unknown): VoxelWorldBudgets | null {
  const b = (v as { worldBudgets?: { farGpu?: unknown; stream?: unknown } | null } | null)?.worldBudgets;
  const bytes = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
  return bytes(b?.farGpu) && bytes(b.stream) ? { farGpu: b.farGpu, stream: b.stream } : null;
}

/**
 * What the player chose by themselves over the quality level, as the page's reports carry it beside the level's id
 * (`graphics`, read here only, never by scripts); absent: nothing.
 */
export function graphicsOfReport(v: unknown): GraphicsChoices {
  const g = (v as { graphics?: unknown } | null)?.graphics;
  return g === undefined ? NO_GRAPHICS_CHOICES : graphicsChoicesOf(g);
}

/**
 * Reported stats as they go to a simulation in a worker: checked, with what only the runtime reads kept beside what
 * scripts read: the voxel worlds' budgets and the player's own graphics choices beside the quality id, and the
 * programs' state in the lighting part (a scene's ready waits for it there as on the page).
 */
export type EngineStatsReport = Omit<BehaviorStats, 'lighting'> & {
  readonly lighting: BehaviorStatsLighting & { readonly programs?: ProgramsState };
  readonly worldBudgets?: VoxelWorldBudgets;
  readonly graphics?: GraphicsChoices;
};

/** Reported stats checked for a simulation in a worker ({@link engineStatsOf}), the worlds' budgets, choices and programs kept (null: not stats). */
export function engineStatsReportOf(v: unknown): EngineStatsReport | null {
  const s = engineStatsOf(v);
  if (s === null) return null;
  const budgets = worldBudgetsOfReport(v);
  const p = (v as { lighting?: { programs?: unknown } }).lighting?.programs;
  const programs = PROGRAMS_STATES.find((x) => x === p);
  const graphics = (v as { graphics?: unknown }).graphics;
  if (budgets === null && programs === undefined && graphics === undefined) return s;
  return Object.freeze({
    ...s,
    ...(programs !== undefined ? { lighting: Object.freeze({ ...s.lighting, programs }) } : {}),
    ...(budgets !== null ? { worldBudgets: budgets } : {}),
    ...(graphics !== undefined ? { graphics: graphicsChoicesOf(graphics) } : {}),
  });
}

/** What `scene_ready_timeout` names when the programs were the last wait. */
export const PROGRAMS_WAIT = 'programs';

/**
 * Whether a scene's readiness still waits for the page's programs: some wanted or building, or only far draws' when no
 * named world's far field is being built (a build takes minutes and the scene is ready without it).
 */
export function programsWait(light: NearLightReport, farBuilding: boolean): boolean {
  const p = light.programs ?? 'settled';
  return p === 'waiting' || (p === 'far' && !farBuilding);
}

/** What a scene's readiness reads of the page's reports: how many arrived, and the light and programs in the last. */
export interface NearLightReport {
  /** Stats reports taken so far (one more for each). */
  readonly reports: number;
  readonly nearSettled: boolean;
  /** The programs in the last report (absent: settled). */
  readonly programs?: ProgramsState;
}

/** The occlusion part of reported stats; absent reads as none culled on no path (a host without culling). */
const occlusionOf = (v: unknown): BehaviorStatsOcclusion | null => {
  if (v === undefined) return ENGINE_STATS_NONE.occlusion;
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const path = occlusionPathFrom(o['path']);
  return path !== null && count(o['tested']) && count(o['culled']) ? Object.freeze({ path, tested: o['tested'], culled: o['culled'] }) : null;
};

const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const timeOf = (v: unknown): BehaviorStatsTime | null => {
  if (typeof v !== 'object' || v === null) return null;
  const t = v as Record<string, unknown>;
  return count(t['avg']) && count(t['worst']) ? Object.freeze({ avg: t['avg'], worst: t['worst'] }) : null;
};

/** The prepared part of reported stats; absent reads as nothing asked for (a host that builds nothing ahead). */
const preparedOf = (v: unknown): BehaviorStatsPrepared | null => {
  if (v === undefined) return ENGINE_STATS_NONE.prepared;
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  return count(o['done']) && count(o['total']) && o['done'] <= o['total'] ? Object.freeze({ done: o['done'], total: o['total'] }) : null;
};

/** The shaders part of reported stats; absent reads as not asked for (a host that compiles none ahead). */
const shadersOf = (v: unknown): BehaviorStatsShaders | null => {
  if (v === undefined) return ENGINE_STATS_NONE.shaders;
  const counts = preparedOf(v);
  const ready = (v as { ready?: unknown } | null)?.ready;
  return counts !== null && typeof ready === 'boolean' ? Object.freeze({ ...counts, ready }) : null;
};

/** Reported stats, checked (null: not stats — a field missing, negative or not a number). */
export function engineStatsOf(v: unknown): BehaviorStats | null {
  if (typeof v !== 'object' || v === null) return null;
  const s = v as Record<string, unknown>;
  const frameMs = timeOf(s['frameMs']);
  const cpuMs = timeOf(s['cpuMs']);
  const gpuMs = s['gpuMs'] === null ? null : timeOf(s['gpuMs']);
  if (frameMs === null || cpuMs === null || (s['gpuMs'] !== null && gpuMs === null)) return null;
  const n = ['fps', 'drawCalls', 'triangles', 'textureBytes', 'textureBudgetBytes', 'geometryBytes', 'entities', 'windowMs'] as const;
  for (const k of n) if (!count(s[k])) return null;
  if (typeof s['quality'] !== 'string' || !QUALITY_LEVEL_ID_RE.test(s['quality'])) return null;
  // The cap: 30, 60 or 120, or null or absent (none).
  const cap = s['frameRateCap'];
  const frameRateCap = cap === null || cap === undefined ? null : typeof cap === 'number' && cap > 0 ? frameRateCapOf(cap) : undefined;
  if (frameRateCap === undefined) return null;
  const occlusion = occlusionOf(s['occlusion']);
  if (occlusion === null) return null;
  const lighting = lightingOf(s['lighting']);
  if (lighting === null) return null;
  const prepared = preparedOf(s['prepared']);
  if (prepared === null) return null;
  const shaders = shadersOf(s['shaders']);
  if (shaders === null) return null;
  // The sound's state; absent: nothing said yet (locked).
  const audio = s['audio'] === undefined ? ENGINE_STATS_NONE.audio : BEHAVIOR_STATS_AUDIO.find((a) => a === s['audio']);
  if (audio === undefined) return null;
  return Object.freeze({
    fps: s['fps'] as number,
    frameMs,
    cpuMs,
    gpuMs,
    drawCalls: s['drawCalls'] as number,
    triangles: s['triangles'] as number,
    textureBytes: s['textureBytes'] as number,
    textureBudgetBytes: s['textureBudgetBytes'] as number,
    geometryBytes: s['geometryBytes'] as number,
    entities: s['entities'] as number,
    quality: s['quality'],
    frameRateCap,
    occlusion,
    lighting,
    prepared,
    shaders,
    windowMs: s['windowMs'] as number,
    audio,
    // The connections' counters are the simulation's, joined where scripts read them.
    net: ENGINE_STATS_NONE.net,
  });
}

/**
 * The last stats the page reported (`ctx.stats`) and the lighting read from
 * them (`ctx.lighting`). The page reports again as soon as the lighting
 * changes, between steps, so the step after a report that the lighting
 * settled is the one whose `justSettled` is true.
 */
export class EngineStatsHolder {
  private current: BehaviorStats = ENGINE_STATS_NONE;
  /** The step index during the step that sees the lighting just settled (null: none waiting). */
  private settledAt: number | null = null;
  private reports = 0;
  private programs: ProgramsState = 'settled';
  private budgets: VoxelWorldBudgets | null = null;
  private chosen: { readonly key: string; readonly graphics: GraphicsChoices } = { key: '{}', graphics: NO_GRAPHICS_CHOICES };
  readonly lighting: BehaviorLighting;
  /** The reports so far and the light round the camera in the last ({@link NearLightReport}). */
  readonly nearLight: NearLightReport;

  /** `stepIndex`: the simulation's last finished step (what a running step reads). */
  constructor(private readonly stepIndex: () => number) {
    const now = (): BehaviorStatsLighting => this.current.lighting;
    const justSettled = (): boolean => this.current.lighting.settled && this.settledAt === this.stepIndex();
    this.lighting = Object.freeze({
      get tier() {
        return now().tier;
      },
      get live() {
        return now().live;
      },
      get settled() {
        return now().settled;
      },
      get justSettled() {
        return justSettled();
      },
    });
    const reports = (): number => this.reports;
    const programs = (): ProgramsState => this.programs;
    this.nearLight = Object.freeze({
      get reports() {
        return reports();
      },
      get nearSettled() {
        return now().nearSettled;
      },
      get programs() {
        return programs();
      },
    });
  }

  /** Take reported stats (false: not stats; the last ones stay). */
  set(v: unknown): boolean {
    const s = engineStatsOf(v);
    if (s === null) return false;
    if (s.lighting.settled && !this.current.lighting.settled) this.settledAt = this.stepIndex();
    this.current = s;
    this.programs = programsStateOfReport(v);
    const budgets = worldBudgetsOfReport(v);
    if (budgets?.farGpu !== this.budgets?.farGpu || budgets?.stream !== this.budgets?.stream) this.budgets = budgets;
    const graphics = graphicsOfReport(v);
    const key = JSON.stringify(graphics);
    if (key !== this.chosen.key) this.chosen = { key, graphics };
    this.reports++;
    return true;
  }

  now(): BehaviorStats {
    return this.current;
  }

  /** The voxel worlds' budgets the last report carried (null: none, the tier's floor; the same record while they read the same). */
  worldBudgets(): VoxelWorldBudgets | null {
    return this.budgets;
  }

  /** What the player chose over the quality level in the last report (the same record while it reads the same). */
  graphics(): GraphicsChoices {
    return this.chosen.graphics;
  }
}
