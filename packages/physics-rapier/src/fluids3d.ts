/**
 * What a fluid does to a loose body in it, worked out before the world steps:
 *
 * - It lifts the body by the weight of what the body pushes aside, at the
 *   middle of that part: a light one floats as deep as its weight asks for and
 *   turns until it lies steadily, a heavy one sinks.
 * - It holds the body back as it moves through it, and so takes it along where
 *   it flows: more the broader the side the body goes with, and never past the
 *   fluid's own speed (the hold is worked out for the end of the step, from
 *   what the body did in the last one: what a load on it or the bed under it
 *   keeps from moving is not held a second time).
 * - Bobbing makes waves, and those take the bobbing with them.
 * - Waves move the water itself, less the deeper it is, and the water takes what
 *   is in it along: a heavy one that a crest goes over is carried up with it, and
 *   one on the bed of deep water lies still.
 * - Some of it has to move whenever the body does (`added`). A box ten times
 *   lighter than water would otherwise shoot up out of it at nine times
 *   gravity; so would the step's lift throw it about. The world's own solver
 *   has to know that weight too, or what lies on a raft would sink it, so it
 *   is given to the body for as long as it is in the fluid (it weighs nothing:
 *   the fluid carries it).
 *
 * All of it is a force the solver spreads over the step, as it does gravity:
 * given at once, a body that floats still would be thrown up at the start of
 * each step and fall back by its end. It goes into what the loose bodies expect
 * of the body after the step (`free`), so none of it counts as a knock.
 */
import type { FluidRound3D, LooseBodySpec3D, PhysicsVec3 } from '@thirdlight/runtime';
import * as RAPIER from '@dimforge/rapier3d-compat';

import { FLUID_ADDED_SHARE, FLUID_ADDED_STEP, FLUID_ROUND_DRAG, FLUID_STILL_DRAG, FLUID_STREAM, FLUID_SWELL } from './constants';
import { nothingUnder, turned, underOf, wetShapeOf, type WetShape } from './wet-shape3d';

/** What a fluid needs of a loose body. */
export interface FluidBody {
  readonly body: RAPIER.RigidBody;
  readonly spec: LooseBodySpec3D;
  readonly colliders: readonly RAPIER.Collider[];
  /** kg: its own. */
  readonly mass: number;
  /** kg of fluid that moves with it. */
  added: number;
  /** m/s: the speed it is expected to have when it touches nothing. */
  readonly free: PhysicsVec3;
  /** Its shape, once a fluid was near it. */
  wet: WetShape | null;
  /** It was made or put somewhere since a fluid last acted on it: the fluid round it did not have to be moved out of its way. */
  placed: boolean;
  /** Forces of this step are on it, to be taken off after. */
  pressed: boolean;
  /** After the last step (null: no fluid acted on it, or it was put where it is since): the speed and the spin the fluid alone would have left it with, and how fast the waves moved the fluid round it up or down (null: not known yet). */
  planned: { readonly v: PhysicsVec3; readonly w: PhysicsVec3; readonly heaves: number | null } | null;
}

const AXES = ['x', 'y', 'z'] as const;
const cross = (a: Readonly<PhysicsVec3>, b: Readonly<PhysicsVec3>): PhysicsVec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const dot = (a: Readonly<PhysicsVec3>, b: Readonly<PhysicsVec3>): number => a.x * b.x + a.y * b.y + a.z * b.z;
const conjugate = (q: Readonly<RAPIER.Rotation>): RAPIER.Rotation => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });
/** A length to divide by (m): what is thinner counts as this thick. */
const across = (m: number): number => Math.max(m, 0.01);
/** How much of a push is held, going by what else changed the body's speed in the last step (`met`): a load holds what lifts the raft under it. */
const heldBack = (push: number, met: number): number => (push * met < 0 ? Math.sign(push) * Math.min(Math.abs(push), Math.abs(met)) : 0);
/** A symmetric matrix on a vector. */
const times = (I: RAPIER.SdpMatrix3, t: Readonly<PhysicsVec3>): PhysicsVec3 => ({ x: I.m11 * t.x + I.m12 * t.y + I.m13 * t.z, y: I.m12 * t.x + I.m22 * t.y + I.m23 * t.z, z: I.m13 * t.x + I.m23 * t.y + I.m33 * t.z });

export class Fluids3D {
  private readonly dt: number;
  private readonly under = nothingUnder();

  constructor(private readonly solver: { readonly hz: number; readonly gravityY: number }) {
    this.dt = 1 / solver.hz;
  }

  /** The body's shape as a fluid sees it. */
  shapeOf(l: FluidBody): WetShape {
    return (l.wet ??= wetShapeOf(l.body, l.colliders));
  }

  /** The height of the body's lowest point (world). */
  lowest(l: FluidBody): number {
    const shape = this.shapeOf(l);
    const up = turned(conjugate(l.body.rotation()), { x: 0, y: 1, z: 0 });
    let low = Infinity;
    for (const b of shape.balls) low = Math.min(low, up.x * b.at.x + up.y * b.at.y + up.z * b.at.z - b.radius);
    for (const { corners: p } of shape.skins) for (let i = 0; i + 2 < p.length; i += 3) low = Math.min(low, up.x * p[i]! + up.y * p[i + 1]! + up.z * p[i + 2]!);
    return l.body.worldCom().y + low;
  }

  /** No fluid is round the body (any more). */
  leave(l: FluidBody): void {
    this.moveWith(l, 0);
    l.planned = null;
  }

  /** One step of the fluid round the body: `f` is its surface over (or under) the body's centre of mass. */
  act(l: FluidBody, f: FluidRound3D): void {
    const { body, spec } = l;
    const { dt } = this;
    const shape = this.shapeOf(l);
    const q = body.rotation();
    const back = conjugate(q);
    const n = turned(back, f.normal);
    const level = (f.surfaceY - body.worldCom().y) * f.normal.y;
    const under = underOf(shape, n, level, this.under);
    const displaced = f.density * under.volume;
    if (!(displaced > 0)) return this.leave(l);
    this.moveWith(l, displaced * FLUID_ADDED_SHARE, f.flow);
    const mass = l.mass + l.added;
    const had = body.linvel();
    const spin = body.angvel();

    // Along each axis of the body, against the fluid: its speed, with what pulls and lifts it, then held back.
    const weight = this.solver.gravityY * spec.gravityScale;
    const pull = Math.abs(this.solver.gravityY) * Math.max(0, spec.gravityScale) * spec.buoyancy;
    // A body so light that one step's lift would throw it clear of the surface gets as much of it as brings it there.
    const lift = (displaced * pull) / Math.max(1, (f.density * under.cut * pull * dt * dt) / mass);
    // What the waves do to the fluid where the body is: they lean on it down their slopes and move it up and down.
    const stirred = f.stirs > 0 ? Math.exp(-Math.max(0, level - dot(n, under.at)) / f.stirs) : 0;
    const lean = Math.hypot(f.normal.x * stirred, f.normal.y, f.normal.z * stirred);
    const lifts = { x: (f.normal.x * stirred) / lean, y: f.normal.y / lean, z: (f.normal.z * stirred) / lean };
    // (How fast the surface rises is told by where it was a step ago: of one that was put here since, that says nothing.)
    const planned = l.planned ?? { v: had, w: spin, heaves: null };
    const rises = l.planned === null ? 0 : f.rise;
    const heaves = l.planned === null ? 0 : f.heave * stirred;
    // N: as the fluid gains speed it takes the body along, by what the body pushes aside.
    const gain = planned.heaves === null ? 0 : (heaves - planned.heaves) / dt;
    const along = displaced * spec.buoyancy * gain;
    const swept = l.added * Math.min(1, spec.fluidDrag) * gain;
    const past = { x: had.x - f.flow.x, y: had.y - f.flow.y - heaves, z: had.z - f.flow.z };
    const rushes = Math.hypot(past.x, past.y, past.z);
    const up = { x: (lift * lifts.x * dt) / mass, y: ((lift * lifts.y + along + swept + l.mass * weight) * dt) / mass, z: (lift * lifts.z * dt) / mass };
    const kept = { x: heldBack(up.x, had.x - planned.v.x), y: heldBack(up.y, had.y - planned.v.y), z: heldBack(up.z, had.z - planned.v.z) };
    const go = turned(back, { x: past.x + up.x - kept.x, y: past.y + up.y - kept.y, z: past.z + up.z - kept.z });
    const share = (dt * displaced * spec.fluidDrag) / mass;
    const held = { x: 0, y: 0, z: 0 };
    for (const k of AXES) held[k] = go[k] / (1 + share * (FLUID_STILL_DRAG * f.thickness + (0.5 * rushes) / across(shape.size[k])));
    const v = turned(q, held);
    v.x += f.flow.x + kept.x;
    v.y += f.flow.y + heaves;
    v.z += f.flow.z + kept.z;
    // kg/s: the waves its bobbing makes; it comes to rest on the surface, wherever that goes.
    const swell = f.density * under.cut * FLUID_SWELL * Math.sqrt(Math.abs(this.solver.gravityY) * Math.cbrt(shape.volume));
    const calmed = (dt * swell) / mass;
    v.y += ((rises - v.y) * calmed) / (1 + calmed) + kept.y;
    // The world's step adds the pull of gravity, on what moves with it too.
    const gains = { x: v.x - had.x, y: v.y - had.y - weight * dt, z: v.z - had.z };
    body.addForce({ x: (gains.x * mass) / dt, y: (gains.y * mass) / dt, z: (gains.z * mass) / dt }, false);
    const free = body.effectiveInvMass();
    if (free.x > 0) l.free.x += gains.x;
    if (free.y > 0) l.free.y += gains.y;
    if (free.z > 0) l.free.z += gains.z;

    // The lift and the hold act on the part that is under. Round about an axis, the body is pushed straight at that axis.
    const push = turned(back, { x: lift * lifts.x, y: lift * lifts.y + along, z: lift * lifts.z });
    for (const k of AXES) push[k] += ((held[k] - go[k]) * mass) / dt;
    const twist = cross(under.at, push);
    for (const k of AXES) if (shape.round[k]) twist[k] = 0;
    const I = body.effectiveWorldInvInertia();
    const turns = turned(back, times(I, turned(q, twist)));
    const w = turned(back, spin);
    const met = turned(back, { x: spin.x - planned.w.x, y: spin.y - planned.w.y, z: spin.z - planned.w.z });
    const whirls = Math.hypot(spin.x, spin.y, spin.z);
    for (const k of AXES) {
      const [a, b] = AXES.filter((o) => o !== k).map((o) => across(shape.size[o])) as [number, number];
      // How far from the axis, on the whole, what it moves aside is (squared).
      const arm = (a * a + b * b) / 12;
      const e = turned(q, { x: k === 'x' ? 1 : 0, y: k === 'y' ? 1 : 0, z: k === 'z' ? 1 : 0 });
      const easy = dot(e, times(I, e));
      const still = FLUID_STILL_DRAG * f.thickness;
      const hold = shape.round[k]
        ? displaced * arm * spec.fluidDrag * still * FLUID_ROUND_DRAG
        : displaced * arm * spec.fluidDrag * (still + (0.5 * whirls * Math.sqrt(arm)) / Math.min(a, b)) + (swell * under.cut * (1 - n[k] * n[k])) / 12;
      const turn = turns[k] * dt;
      twist[k] -= (hold * (w[k] + turn - heldBack(turn, met[k]))) / (1 + dt * hold * easy);
    }
    const torque = turned(q, twist);
    const gained = times(I, torque);
    l.planned = { v, w: { x: spin.x + gained.x * dt, y: spin.y + gained.y * dt, z: spin.z + gained.z * dt }, heaves: l.planned === null ? null : heaves };
    body.addTorque(torque, false);
    l.pressed = true;
    // The solver lets what is slow come to rest where it is: in a fluid that would be before it has found its level.
    const moves = (u: Readonly<PhysicsVec3>): boolean => Math.hypot(u.x, u.y, u.z) > FLUID_STREAM;
    const lifted = under.cut > 0 && Math.abs(f.rise) > FLUID_STREAM;
    if (lifted || moves(f.flow) || moves(had) || moves(spin)) body.wakeUp();
  }

  /**
   * So much fluid moves with the body from now on (left as it is when it hardly
   * changed: telling the solver costs more than the difference). More of it than
   * before has to be brought to the body's speed, and takes that from it (less
   * from a body the fluid is to hold less).
   */
  private moveWith(l: FluidBody, kg: number, flow?: Readonly<PhysicsVec3>): void {
    const before = l.mass + l.added;
    const placed = l.placed;
    l.placed = false;
    if (kg === l.added || (kg !== 0 && Math.abs(kg - l.added) <= FLUID_ADDED_STEP * before)) return;
    l.added = kg;
    l.body.setAdditionalMass(kg, false);
    l.body.recomputeMassPropertiesFromColliders();
    const kept = 1 - (1 - before / (l.mass + kg)) * Math.min(1, l.spec.fluidDrag);
    if (flow === undefined || placed || kept >= 1) return;
    const v = l.body.linvel();
    const w = l.body.angvel();
    const now = { x: flow.x + (v.x - flow.x) * kept, y: flow.y + (v.y - flow.y) * kept, z: flow.z + (v.z - flow.z) * kept };
    const free = l.body.effectiveInvMass();
    if (!(free.x > 0)) now.x = v.x;
    if (!(free.y > 0)) now.y = v.y;
    if (!(free.z > 0)) now.z = v.z;
    l.body.setLinvel(now, false);
    l.body.setAngvel({ x: w.x * kept, y: w.y * kept, z: w.z * kept }, false);
    l.free.x += now.x - v.x;
    l.free.y += now.y - v.y;
    l.free.z += now.z - v.z;
  }
}
