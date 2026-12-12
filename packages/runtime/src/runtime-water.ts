/**
 * `ctx.water`: the fluids of the loaded voxel worlds as the simulation reads
 * them. One path under every answer: a world host's liquid column at a point
 * (`@thirdlight/voxel` `liquidColumnAt`: the cells' level, the bed and the
 * flow the liquid part carries) with the fluid's waves laid on the level by
 * the wave function in the wind there (`RuntimeVoxels.wavesAt`, the waves
 * the fluid draws). A ray marches that answer; the controller's swim state
 * and the enter and leave events read it too.
 *
 * The events follow the objects the engine moves (the player characters
 * and the gravity bodies) by their lowest point, and the other objects with
 * an `interactor` (what scripts move) by their origin, after the step's physics:
 * in once it is {@link FLUID_EVENT_BAND_M} under the cells' level, out once
 * it is that far over it. The level without waves, so a body bobbing at the
 * surface in a swell does not go in and out. Nothing is saved: after a load
 * an object already in a fluid is reported going in at the first step.
 */
import { flatWave, type FluidWaves, type WaveAnswer } from '@thirdlight/project-model';
import type { LiquidColumnAnswer } from '@thirdlight/voxel';
import type { BehaviorWater, FluidEventRecord, WaterAt, WaterHit } from './water-api';

/** Metres under (in) or over (out) the cells' level an object's lowest point crosses for a fluid event. */
export const FLUID_EVENT_BAND_M = 0.1;

/**
 * Metres over its lowest point a body's fluid is read at: a body resting on a fluid's bed has its underside on the
 * boundary of the ground's cell, which reads as ground.
 */
export const WATER_FOOT_LIFT_M = 0.01;

/** The longest ray `ctx.water.raycast` marches (metres). */
export const WATER_RAY_MAX_M = 256;

/** Metres between a ray's samples (half a voxel: a surface is found within one, then refined). */
const RAY_STEP_M = 0.25;
/** Halvings that place a crossing found between two samples (0.25 m / 2¹² ≈ 0.06 mm). */
const RAY_REFINE = 12;

/** What the water reads of the runtime's worlds. */
export interface WaterSource {
  /** The loaded worlds' liquid at a point, in their order (the first that holds one answers). */
  liquidAt(x: number, y: number, z: number): LiquidColumnAnswer | null;
  /** A liquid's waves by voxel id (undefined: a flat surface). */
  wavesOf(material: number): FluidWaves | undefined;
  /** A liquid's density (kg/m³). */
  densityOf(material: number): number;
  /** The waves at (x, z) now, in the wind there. */
  wavesAt(waves: FluidWaves, x: number, z: number, out: WaveAnswer): WaveAnswer;
  /** An object's position and its velocity over the last step (undefined: not loaded). */
  positionOf(id: string): readonly number[] | undefined;
  velocityOf(id: string): readonly number[] | undefined;
}

const UP = Object.freeze([0, 1, 0]) as unknown as readonly [number, number, number];

export class RuntimeWater {
  /** The objects followed: id → metres from its origin down to its lowest point. */
  private readonly tracked = new Map<string, number>();
  /** The followed objects in a fluid now: id → its material. */
  private readonly inside = new Map<string, number>();
  private last: readonly FluidEventRecord[] = Object.freeze([]);
  private merged: { prims: readonly unknown[]; fluid: readonly FluidEventRecord[]; list: readonly unknown[] } | null = null;
  private readonly wave: WaveAnswer = flatWave();
  readonly api: BehaviorWater;

  constructor(private readonly src: WaterSource) {
    this.api = Object.freeze({
      at: (x: number, y: number, z: number) => this.at(x, y, z),
      raycast: (origin: readonly [number, number, number], direction: readonly [number, number, number], maxDistance: number) => this.raycast(origin, direction, maxDistance),
      events: () => this.last,
    });
  }

  /** The fluid at a point (null: none near, or not loaded). */
  at(x: number, y: number, z: number): WaterAt | null {
    if (![x, y, z].every(Number.isFinite)) return null;
    const c = this.src.liquidAt(x, y, z);
    if (c === null) return null;
    const waves = this.src.wavesOf(c.material);
    const w = waves === undefined ? null : this.src.wavesAt(waves, x, z, this.wave);
    const surfaceY = c.surface + (w?.height ?? 0);
    const [fx, fy, fz] = c.flow;
    return Object.freeze({
      inFluid: y < surfaceY,
      material: c.material,
      surfaceY,
      stillY: c.surface,
      depth: surfaceY - y,
      bedY: c.bed,
      flow: Object.freeze([fx + 0, fy + 0, fz + 0]) as unknown as readonly [number, number, number],
      speed: Math.hypot(fx, fy, fz),
      normal: w === null ? UP : (Object.freeze([w.nx, w.ny, w.nz]) as unknown as readonly [number, number, number]),
      density: this.src.densityOf(c.material),
    });
  }

  /** The first fluid surface a ray crosses (marched by half voxels, the crossing refined by halving). */
  raycast(origin: readonly [number, number, number], direction: readonly [number, number, number], maxDistance: number): WaterHit | null {
    const len = Math.hypot(direction[0], direction[1], direction[2]);
    if (![...origin, ...direction, maxDistance].every(Number.isFinite) || !(len > 0) || !(maxDistance > 0)) return null;
    const d = [direction[0] / len, direction[1] / len, direction[2] / len] as const;
    const far = Math.min(maxDistance, WATER_RAY_MAX_M);
    const depthAt = (t: number): { depth: number; material: number } | null => {
      const a = this.at(origin[0] + d[0] * t, origin[1] + d[1] * t, origin[2] + d[2] * t);
      return a === null ? null : { depth: a.depth, material: a.material };
    };
    let prev = depthAt(0);
    let pt = 0;
    const steps = Math.ceil(far / RAY_STEP_M);
    for (let i = 1; i <= steps; i++) {
      const t = Math.min(far, i * RAY_STEP_M);
      const now = depthAt(t);
      if (prev !== null && now !== null && (prev.depth > 0) !== (now.depth > 0)) {
        const below = prev.depth > 0;
        let lo = pt;
        let hi = t;
        for (let k = 0; k < RAY_REFINE; k++) {
          const mid = (lo + hi) / 2;
          const m = depthAt(mid);
          if (m !== null && (m.depth > 0) === below) lo = mid;
          else hi = mid;
        }
        const p = [origin[0] + d[0] * hi, origin[1] + d[1] * hi, origin[2] + d[2] * hi] as const;
        const a = this.at(p[0], p[1], p[2]);
        if (a === null) return null;
        return Object.freeze({ point: Object.freeze([p[0], a.surfaceY, p[2]]) as unknown as readonly [number, number, number], normal: a.normal, distance: hi, material: a.material, fromBelow: below });
      }
      prev = now;
      pt = t;
    }
    return null;
  }

  /** Follow an object (a character, a gravity body): `bottom` metres from its origin down to its lowest point. */
  track(id: string, bottom: number): void {
    this.tracked.set(id, bottom);
  }

  /** Objects left. */
  untrack(ids: ReadonlySet<string>): void {
    for (const id of ids) {
      this.tracked.delete(id);
      this.inside.delete(id);
    }
  }

  /** After a step's physics: the followed objects that went in or came out (the next step's `events()`). */
  step(stepIndex: number): void {
    let out: FluidEventRecord[] | null = null;
    for (const [id, bottom] of this.tracked) {
      const p = this.src.positionOf(id);
      if (p === undefined) continue;
      const y = p[1]! - bottom;
      const a = this.at(p[0]!, y + WATER_FOOT_LIFT_M, p[2]!);
      const was = this.inside.get(id);
      const level = a === null ? null : a.stillY - y;
      let type: FluidEventRecord['type'] | null = null;
      if (was === undefined && a !== null && level! >= FLUID_EVENT_BAND_M) {
        this.inside.set(id, a.material);
        type = 'fluidEnter';
      } else if (was !== undefined && (level === null || level <= -FLUID_EVENT_BAND_M)) {
        this.inside.delete(id);
        type = 'fluidLeave';
      }
      if (type === null) continue;
      const v = this.src.velocityOf(id);
      (out ??= []).push(Object.freeze({ type, entity: id, material: a?.material ?? was!, point: Object.freeze([p[0]! + 0, a?.surfaceY ?? y, p[2]! + 0]) as unknown as readonly [number, number, number], speed: (v?.[1] ?? 0) + 0, stepIndex }));
    }
    this.last = out === null ? EMPTY : Object.freeze(out);
  }

  /**
   * The primitives' events of the previous step with the fluid events after them (what the behavior host hands each
   * script of the objects it owns): the same list while neither changed.
   */
  withEvents<E>(prims: readonly E[]): readonly (E | FluidEventRecord)[] {
    if (this.last.length === 0) return prims;
    if (this.merged !== null && this.merged.prims === prims && this.merged.fluid === this.last) return this.merged.list as readonly (E | FluidEventRecord)[];
    const list = Object.freeze([...prims, ...this.last]);
    this.merged = { prims, fluid: this.last, list };
    return list;
  }

  /** The followed objects in a fluid now (id → its material), in the order they went in. */
  insideNow(): ReadonlyMap<string, number> {
    return this.inside;
  }

  /** Every object's fluid events of the previous step. */
  events(): readonly FluidEventRecord[] {
    return this.last;
  }

  /** A new run: nothing is in a fluid until a step finds it there. */
  reset(): void {
    this.inside.clear();
    this.last = EMPTY;
  }
}

const EMPTY: readonly FluidEventRecord[] = Object.freeze([]);
