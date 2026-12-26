/**
 * The fluids' engine effects, chosen on the simulation thread from what the
 * simulation knows and handed to the renderer as effect requests (source
 * `fluid`; presentation only: nothing the simulation computes reads them
 * back, as every effect request):
 *
 * - **A splash** once for each object that goes into a fluid falling
 *   faster than {@link SPLASH_MIN_SPEED_MS} (the fluid events' `speed`, its
 *   downward share: wading in down a bank throws none), at its point on the
 *   surface; the request carries its strength, which the renderer's ripple
 *   field stamps as a ring.
 * - **A wake** behind each followed object and loose body in a fluid that
 *   moves through it (its speed against the fluid's flow, so what a river
 *   carries along leaves none) faster than {@link WAKE_MIN_SPEED_MS}: a puff
 *   every {@link WAKE_INTERVAL_S} of moving, counted in steps; none while
 *   still, and none by what goes deeper than {@link WAKE_DEPTH_M} (a stone
 *   that sinks). Of the loose bodies only the {@link WAKE_MAX_ADRIFT} nearest
 *   to the camera: a harbour full of barrels in a storm would have a puff in
 *   every step otherwise.
 * - **Mist** at the fall points near the camera (the voxel worlds'
 *   `fallsIn`, one row of cells a step over a box round it, so no step reads
 *   the whole box, and of a row only the chunks that hold liquid), the
 *   nearest {@link MIST_MAX_PLAYS} that drop at least {@link MIST_MIN_DROP_M}
 *   onto ground found under them: a looping play at each fall's foot,
 *   stopped when it leaves the chosen set.
 *
 * The choices are the simulation's (its events, its positions, its cells, in
 * a fixed order), so a replay asks for the same effects. The effects are the
 * Basic Kit's ids (project-model `FLUID_EFFECT_IDS`); a fluid's block has no
 * field to turn one off or name another yet, so every fluid plays them.
 */
import { FLUID_EFFECT_IDS, type FluidEffectKind } from '@thirdlight/project-model';
import { FALL_SEARCH_CELLS, VOXEL_SIZE_M, type CellBox, type FallPoint } from '@thirdlight/voxel';

import type { Adrift } from './floating';
import type { EffectRequest } from './types-behavior';
import type { FluidEventRecord, WaterAt } from './water-api';

/** Metres a second downward an object must go into a fluid at for a splash (a step off a half-metre bank is about 4). */
export const SPLASH_MIN_SPEED_MS = 3;
/** The downward speed a splash is at its strongest from (its strength grows to 1 up to it). */
export const SPLASH_FULL_SPEED_MS = 12;
/** Metres a second against the fluid's flow a mover in it must go at to leave a wake. */
export const WAKE_MIN_SPEED_MS = 0.5;
/** Metres its middle may be under the surface for a mover to leave a wake on it. */
export const WAKE_DEPTH_M = 1.5;
/** Seconds of moving between a wake's puffs. */
export const WAKE_INTERVAL_S = 0.25;
/** Loose bodies that leave a wake at once (the nearest). */
export const WAKE_MAX_ADRIFT = 16;
/** How far behind the mover (metres, against its motion) a wake's puff is laid. */
const WAKE_BEHIND_M = 0.3;
/** Metres round the camera (across and up or down) fall points are looked for. */
export const MIST_RADIUS_M = 24;
export const MIST_HEIGHT_M = 12;
/** Falls throwing mist at once (the nearest). */
export const MIST_MAX_PLAYS = 6;
/** A fall must drop at least this far (metres) to throw mist. */
export const MIST_MIN_DROP_M = 1;
/** How far out from its lip (metres) a fall's mist rises: about where the sheet lands. */
const MIST_OUT_M = 0.5;

/** What the effects read of the simulation. */
export interface FluidEffectsSource {
  /** The fluid events of the step just run. */
  events(): readonly FluidEventRecord[];
  /** The followed objects in a fluid now (id → its material), in the order they went in. */
  inside(): ReadonlyMap<string, number>;
  /** The loose bodies that moved in a fluid in the step just run, with the fluid round each. */
  adrift(): readonly Adrift[];
  positionOf(id: string): readonly number[] | undefined;
  velocityOf(id: string): readonly number[] | undefined;
  /** The fluid at a point (its surface and flow). */
  at(x: number, y: number, z: number): WaterAt | null;
  /** Where the camera looks (null: none). */
  camera(): readonly number[] | null;
  /** The loaded worlds' fall points in a box of cells. */
  fallsIn(box: CellBox): readonly FallPoint[];
}

/** An effect request as the fluid effects make it (the presentation queue adds its step and handle). */
export type FluidEffectRequest = Omit<EffectRequest, 'stepIndex' | 'handle'> & { handle?: number };

/** A fall throwing mist now. */
interface MistPlay {
  readonly handle: number;
  readonly at: readonly [number, number, number];
}

/** What moves through a fluid in this step. */
interface Mover {
  /** Where its next puff goes, on the surface behind it. */
  readonly at: readonly [number, number, number];
  readonly strength: number;
  /** The puff is due in this step. */
  readonly due: boolean;
}

const distance2 = (a: readonly number[], b: readonly number[]): number => (a[0]! - b[0]!) ** 2 + (a[1]! - b[1]!) ** 2 + (a[2]! - b[2]!) ** 2;
const key = (p: readonly number[]): string => `${Math.round(p[0]! * 100)},${Math.round(p[1]! * 100)},${Math.round(p[2]! * 100)}`;

export class FluidEffects {
  /** Each mover's seconds of moving since its last wake puff, and the step it moved in last. */
  private readonly movers = new Map<string, { since: number; step: number }>();
  private steps = 0;
  /** The falls throwing mist (by their foot's place). */
  private readonly mist = new Map<string, MistPlay>();
  /** The sweep over the box round the camera: its box, the next row, and the falls found so far. */
  private sweep: { box: CellBox; row: number; found: FallPoint[] } | null = null;

  constructor(private readonly src: FluidEffectsSource) {}

  /** After a step's fluid events: the step's splashes, wakes and mist changes, pushed in that order (`hz`: steps a second). */
  step(hz: number, push: (r: FluidEffectRequest) => number): void {
    this.splashes(push);
    this.wakes(1 / hz, push);
    this.mistStep(push);
  }

  /** The falls throwing mist now (diagnostics, tests). */
  mistPoints(): readonly (readonly [number, number, number])[] {
    return [...this.mist.values()].map((m) => m.at);
  }

  /** A new run: nothing moving, no mist (the run's restart stopped every play). */
  reset(): void {
    this.movers.clear();
    this.mist.clear();
    this.sweep = null;
  }

  private play(push: (r: FluidEffectRequest) => number, kind: FluidEffectKind, at: readonly number[], strength: number): number {
    return push({ op: 'play', effectId: FLUID_EFFECT_IDS[kind], entityId: null, position: [at[0]!, at[1]!, at[2]!], params: null, source: 'fluid', fluid: { kind, strength } });
  }

  private splashes(push: (r: FluidEffectRequest) => number): void {
    for (const e of this.src.events()) {
      const down = -e.speed;
      if (e.type !== 'fluidEnter' || !(down >= SPLASH_MIN_SPEED_MS)) continue;
      this.play(push, 'splash', e.point, Math.min(1, down / SPLASH_FULL_SPEED_MS));
    }
  }

  private wakes(dt: number, push: (r: FluidEffectRequest) => number): void {
    this.steps += 1;
    const puff = (m: Mover): void => void this.play(push, 'wake', m.at, m.strength);
    for (const id of this.src.inside().keys()) {
      const p = this.src.positionOf(id);
      const a = p === undefined ? null : this.src.at(p[0]!, p[1]!, p[2]!);
      const m = a === null ? null : this.moves(id, a, dt);
      if (m?.due === true) puff(m);
    }
    const adrift: Mover[] = [];
    for (const a of this.src.adrift()) {
      const m = this.moves(a.id, a, dt);
      if (m !== null) adrift.push(m);
    }
    for (const m of adrift) if (m.due && this.nearest(m, adrift)) puff(m);
    // What stands still in the fluid or left it begins anew.
    for (const [id, m] of this.movers) if (m.step !== this.steps) this.movers.delete(id);
  }

  /** One that is in a fluid, as it moves through it (null: it hardly does, or too deep to be seen). */
  private moves(id: string, a: Pick<WaterAt, 'surfaceY' | 'depth'> & { readonly flow: readonly number[] }, dt: number): Mover | null {
    const p = this.src.positionOf(id);
    const v = this.src.velocityOf(id);
    if (p === undefined || v === undefined || a.depth > WAKE_DEPTH_M) return null;
    // Through the water, not over the ground: a swimmer carried along a river moves with it.
    const rx = v[0]! - a.flow[0]!;
    const rz = v[2]! - a.flow[2]!;
    const speed = Math.hypot(rx, rz);
    if (!(speed >= WAKE_MIN_SPEED_MS)) return null;
    // The first moving step lays a puff; then one every interval of moving.
    const since = (this.movers.get(id)?.since ?? WAKE_INTERVAL_S) + dt;
    const due = since + 1e-9 >= WAKE_INTERVAL_S;
    this.movers.set(id, { since: due ? since - WAKE_INTERVAL_S : since, step: this.steps });
    const back = WAKE_BEHIND_M / speed;
    return { at: [p[0]! - rx * back, a.surfaceY, p[2]! - rz * back], strength: Math.min(1, speed / (WAKE_MIN_SPEED_MS * 4)), due };
  }

  /** Whether one of them is among those nearest to the camera. */
  private nearest(m: Mover, all: readonly Mover[]): boolean {
    const c = all.length > WAKE_MAX_ADRIFT ? this.src.camera() : null;
    if (c === null) return true;
    const far = distance2(m.at, c);
    let nearer = 0;
    for (const o of all) if (distance2(o.at, c) < far) nearer += 1;
    return nearer < WAKE_MAX_ADRIFT;
  }

  /** One row of the sweep a step; at its end the chosen falls' mist started and the rest stopped. */
  private mistStep(push: (r: FluidEffectRequest) => number): void {
    if (this.sweep === null) {
      const c = this.src.camera();
      if (c === null) {
        this.choose([], push);
        return;
      }
      const m = VOXEL_SIZE_M;
      const box: CellBox = {
        minX: Math.floor((c[0]! - MIST_RADIUS_M) / m),
        maxX: Math.floor((c[0]! + MIST_RADIUS_M) / m),
        minY: Math.floor((c[1]! - MIST_HEIGHT_M) / m),
        maxY: Math.floor((c[1]! + MIST_HEIGHT_M) / m),
        minZ: Math.floor((c[2]! - MIST_RADIUS_M) / m),
        maxZ: Math.floor((c[2]! + MIST_RADIUS_M) / m),
      };
      this.sweep = { box, row: box.minY, found: [] };
    }
    const s = this.sweep;
    // A fall's lip lies in one row: a row at a time finds each whole.
    // A fall whose foot was not found within the search (off a world's edge, into a chasm) throws none: its mist is not near.
    for (const f of this.src.fallsIn({ ...s.box, minY: s.row, maxY: s.row })) if (f.height >= MIST_MIN_DROP_M && f.height < FALL_SEARCH_CELLS * VOXEL_SIZE_M) s.found.push(f);
    s.row += 1;
    if (s.row <= s.box.maxY) return;
    this.sweep = null;
    const c = this.src.camera();
    if (c === null) {
      this.choose([], push);
      return;
    }
    // The nearest first; ties keep the order the cells gave.
    const order = s.found.map((f, i) => ({ f, i, d: distance2(f.at, c) })).sort((a, b) => a.d - b.d || a.i - b.i);
    this.choose(
      order.slice(0, MIST_MAX_PLAYS).map(({ f }) => [f.at[0] + f.normal[0] * MIST_OUT_M, f.at[1] - f.height, f.at[2] + f.normal[1] * MIST_OUT_M] as const),
      push,
    );
  }

  /** The mist plays become `feet`: those no longer chosen stopped, the new ones started. */
  private choose(feet: readonly (readonly [number, number, number])[], push: (r: FluidEffectRequest) => number): void {
    const want = new Map(feet.map((p) => [key(p), p] as const));
    for (const [k, m] of this.mist) {
      if (want.has(k)) continue;
      push({ op: 'stop', effectId: '', handle: m.handle, entityId: null, position: [0, 0, 0], params: null, source: 'fluid' });
      this.mist.delete(k);
    }
    for (const [k, p] of want) if (!this.mist.has(k)) this.mist.set(k, { handle: this.play(push, 'mist', p, 1), at: p });
  }
}
