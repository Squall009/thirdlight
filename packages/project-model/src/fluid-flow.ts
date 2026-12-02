/**
 * A world's flow records as the flow function reads them (`@thirdlight/voxel`
 * water/flow.ts): the flow guides of the scene's splines and each liquid's
 * speed scale, made the same by the editor, the backend and the runtime (from
 * the shipped scene and materials), so the flow is answered alike wherever
 * it is asked.
 *
 * A spline is a guide when it has a `flow` section, or writes a river (a
 * river's flow follows its course by default): its curve sampled where it
 * stands, every {@link SPLINE_VOXEL_STEP} as the spline writer samples it,
 * across the guide's width (absent: the spline's width at each point), at its
 * speed and falloff (absent: the defaults). Guides keep the scene's entity
 * order. A liquid's scale is its fluid block's `flow.speedScale` (absent:
 * {@link FLUID_DEFAULTS}).
 *
 * Pure.
 */
import { courseSegments, flowGuide, type CourseSegments, type FlowField, type FlowGuide } from '@thirdlight/voxel';
import { materialProfilesOf } from './material-profiles';
import type { WaterBodyComponent } from './water-body';
import { SPLINE_FALLOFF_DEFAULT, SPLINE_WATER_FLOW_DEFAULT, canonicalSpline, type SplineComponent } from './spline';
import { SplineCurve } from './spline-curve';
import { SPLINE_VOXEL_STEP } from './spline-voxels';
import { FLUID_DEFAULTS, resolveVoxelFluid, type ResolvedVoxelFluid, type VoxelFluid } from './voxel-fluid';
import type { FluidWaves } from './fluid-waves';

/** A spline's flow guide where it stands (null: it is none: no `flow` section and no river). */
export function splineFlowGuide(c: SplineComponent, position: readonly number[]): FlowGuide | null {
  const flow = c.flow ?? (c.voxels?.kind === 'river' ? {} : null);
  if (flow === null || !Array.isArray(c.points) || c.points.length < 2) return null;
  const curve = SplineCurve.of(c, position);
  const frames = curve.frames(SPLINE_VOXEL_STEP);
  if (curve.closed && frames.length > 1) frames.pop();
  const samples: number[] = [];
  for (const f of frames) samples.push(f.x, f.y, f.z, flow.width ?? f.width);
  return flowGuide(samples, curve.closed, flow.speed ?? SPLINE_WATER_FLOW_DEFAULT, flow.falloff ?? SPLINE_FALLOFF_DEFAULT);
}

/** The flow guides of a scene's objects (a spline with a transform's position), in their order. */
export function sceneFlowGuides(entities: readonly unknown[]): FlowGuide[] {
  const out: FlowGuide[] = [];
  for (const e of entities) {
    const comps = (e as { components?: Record<string, unknown> } | null)?.components;
    const c = comps?.['spline'] as SplineComponent | undefined;
    if (c === undefined || (c.flow === undefined && c.voxels?.kind !== 'river')) continue;
    const p = (comps?.['transform'] as { position?: unknown } | undefined)?.position;
    if (!Array.isArray(p) || p.length < 3 || !p.slice(0, 3).every((v) => typeof v === 'number')) continue;
    const g = splineFlowGuide(canonicalSpline(c), p as number[]);
    if (g !== null) out.push(g);
  }
  return out;
}

/** What of a material the speed scales read: its voxel id, use and fluid block. */
export interface FlowMaterial {
  readonly voxel?: { readonly id?: number; readonly use?: string; readonly fluid?: VoxelFluid };
}

/** Each liquid's speed scale where it is not the default (voxel id, scale, pairs, by id), and the default. */
export function flowScales(materials: readonly FlowMaterial[]): { scales: number[]; defaultScale: number } {
  const defaultScale = FLUID_DEFAULTS.flow.speedScale;
  const by = new Map<number, number>();
  for (const m of materials) {
    const v = m.voxel;
    if (v?.use !== 'liquid' || typeof v.id !== 'number' || by.has(v.id)) continue;
    by.set(v.id, resolveVoxelFluid(v.fluid).flow.speedScale ?? defaultScale);
  }
  const scales: number[] = [];
  for (const id of [...by.keys()].sort((a, b) => a - b)) if (by.get(id) !== defaultScale) scales.push(id, by.get(id)!);
  return { scales, defaultScale };
}

/** A world's flow records: the guides of `entities` (its scene's objects) and the liquids of `materials`. */
export function flowFieldOf(entities: readonly unknown[], materials: readonly FlowMaterial[]): FlowField {
  return { guides: sceneFlowGuides(entities), ...flowScales(materials) };
}

/** What of a material the settle's rates read: its voxel id, use and fluid block, and its physics. */
export interface SettleMaterial extends FlowMaterial {
  readonly physical?: { readonly profile?: string; readonly flowRate?: number };
}

/**
 * Each liquid's flow rate for the run-time settle, by voxel id: its fluid block's `flow.flowRate`, else its own
 * physics' (its number, else its profile's among the engine's), else water's. A liquid not listed moves as water.
 */
export function fluidSettleRates(materials: readonly SettleMaterial[]): Map<number, number> {
  const profiles = materialProfilesOf(undefined);
  const out = new Map<number, number>();
  for (const m of materials) {
    const v = m.voxel;
    if (v?.use !== 'liquid' || typeof v.id !== 'number' || out.has(v.id)) continue;
    const own = m.physical?.flowRate ?? (m.physical?.profile !== undefined ? profiles.get(m.physical.profile)?.flowRate : undefined);
    out.set(v.id, resolveVoxelFluid(v.fluid, own).flow.flowRate!);
  }
  return out;
}

/** A river's course where it stands (its own width, never its guide's), for the settle's sources (null: no river). */
export function riverCourse(c: SplineComponent, position: readonly number[]): { readonly course: CourseSegments; readonly material: number } | null {
  if (c.voxels?.kind !== 'river' || !Array.isArray(c.points) || c.points.length < 2) return null;
  const curve = SplineCurve.of(c, position);
  const frames = curve.frames(SPLINE_VOXEL_STEP);
  if (curve.closed && frames.length > 1) frames.pop();
  const samples: number[] = [];
  for (const f of frames) samples.push(f.x, f.y, f.z, f.width);
  return { course: courseSegments(samples, curve.closed), material: c.voxels.material };
}

/** A water body marked `source` as the settle reads it (metres: its seed, level and reach). */
export interface SourceBodyMetres {
  readonly world: string;
  readonly seed: readonly [number, number, number];
  readonly level: number;
  readonly material: number;
  readonly reach: number;
}

/** The water bodies marked `source` among a scene's objects (a `waterBody` with a transform's position), in their order. */
export function sourceWaterBodies(entities: readonly unknown[]): SourceBodyMetres[] {
  const out: SourceBodyMetres[] = [];
  for (const e of entities) {
    const comps = (e as { components?: Record<string, unknown> } | null)?.components;
    const b = comps?.['waterBody'] as WaterBodyComponent | undefined;
    if (b === undefined || b.source !== true) continue;
    const p = (comps?.['transform'] as { position?: unknown } | undefined)?.position;
    if (!Array.isArray(p) || p.length < 3 || !p.slice(0, 3).every((v) => typeof v === 'number')) continue;
    out.push({ world: b.world, seed: [p[0] as number, p[1] as number, p[2] as number], level: b.level, material: b.material, reach: b.reach });
  }
  return out;
}

/** Each liquid's waves by voxel id (its fluid block's `waves`, defaults filled): what `ctx.water` lays on the cells' level. */
export function fluidWavesById(materials: readonly FlowMaterial[]): Map<number, FluidWaves> {
  const out = new Map<number, FluidWaves>();
  for (const m of materials) {
    const v = m.voxel;
    if (v?.use !== 'liquid' || typeof v.id !== 'number' || out.has(v.id)) continue;
    out.set(v.id, resolveVoxelFluid(v.fluid).waves as FluidWaves);
  }
  return out;
}

/** Each liquid's ambient sound set by voxel id (its fluid block's `sound`: still, flowing, falling asset ids; a liquid naming none is absent). */
export function fluidSoundsById(materials: readonly FlowMaterial[]): Map<number, ResolvedVoxelFluid['sound']> {
  const out = new Map<number, ResolvedVoxelFluid['sound']>();
  for (const m of materials) {
    const v = m.voxel;
    if (v?.use !== 'liquid' || typeof v.id !== 'number' || out.has(v.id)) continue;
    const sound = resolveVoxelFluid(v.fluid).sound;
    if (sound.still !== undefined || sound.flowing !== undefined || sound.falling !== undefined) out.set(v.id, sound);
  }
  return out;
}
