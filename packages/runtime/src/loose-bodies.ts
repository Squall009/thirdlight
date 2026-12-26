/**
 * The loose bodies of the running game (objects with a `physicsBody`): what
 * passes between the physics port, which moves them, and the game, which
 * shows, hears and pushes them.
 *
 * - **Each step.** Before its sweep a player character meets the bodies round
 *   it (`meet`). After the world's step every body that moved is written to
 *   its object's transform, and what knocked it becomes an `impact` event,
 *   for the body and for what it met (a wall has no body to say so itself).
 * - **Under a parent.** A body moves in the world, never with its parent. Its
 *   object's transform is local, so it is worked out anew from where the body
 *   is whenever the parent moved (`settle`).
 * - **Over ground that is not loaded** a body stands still with the motion it
 *   had, like every body the engine moves (`body-suspension.ts`); a body
 *   lying across a border waits for the ground under all of it.
 * - **A run starts** with each body where its object is, at rest.
 * - **A save** keeps the bodies physics has moved: where each is, how it lies
 *   and how it moves. Loading one puts the others back where they started; a
 *   body whose object is not in the game yet (its scene loads, a copy is
 *   spawned) takes its place once it is.
 *
 * Which bodies are loose at a time is the collider system's to say
 * (`ColliderSystem.loose`): one a script or a timeline moves is not.
 */
import { composeMat4, invertMat4, isPlainObject, mat4, mulMat4, quatMultiply, type Mat4 } from '@thirdlight/shared';

import type { SuspensionCandidates } from './body-suspension';
import { finiteVec, xyz, xyzw, type V3 } from './geometry3';
import type { PhysicsPort3D, PhysicsQuat, PhysicsVec3 } from './ports';
import type { BodyMeeting3D, CharacterPush3D, LooseBodies3D, LooseBodyState3D } from './ports-bodies';
import type { ImpactEventRecord } from './types-behavior';
import type { TransformState } from './types-simulation';
import { worldTransformOf } from './world-transform';

/** What the loose bodies read from the runtime and tell it. */
export interface LooseBodyHost {
  readonly physics3d: PhysicsPort3D | undefined;
  /** The live transforms (the runtime may swap the map). */
  curr(): ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | null | undefined;
  /** The bodies nothing but physics moves now, by id. */
  loose(): readonly string[];
  /** How far a body reaches from its position (m), and the box round it lying as `rotation` says. */
  reachOf(id: string): number;
  boxOf(id: string, rotation: readonly number[]): { readonly min: readonly number[] } | null;
  suspended(id: string): boolean;
  /** Whether a body lies as it was placed until something touches it. */
  startsAsleep(id: string): boolean;
  /** The first player's object: the port's character without a name. */
  firstPlayer(): string | undefined;
  stepIndex(): number;
  /** The impacts of a step, in the order the bodies stand in. */
  impacts(list: readonly ImpactEventRecord[]): void;
}

/** A body as a save keeps it (world; the motion absent: it lies still). */
export interface SavedBody {
  readonly position: readonly number[];
  readonly rotation: readonly number[];
  readonly velocity?: readonly number[];
  readonly spin?: readonly number[];
}
export type BodiesSave = Readonly<Record<string, SavedBody>>;

/** A parent's place in the world, and the way from the world into it. */
interface ParentFrame {
  readonly world: Mat4;
  readonly inverse: Mat4;
  rotation: readonly number[];
}

export class LooseBodySystem {
  /** The parents' places the bodies' transforms were last worked out from, by body. */
  private readonly frames = new Map<string, ParentFrame>();
  /** Bodies that wait for their ground. */
  private readonly waiting = new Set<string>();
  /** The bodies physics has moved since the run began, and where each was before (what a save keeps, and what loading one puts back). */
  private readonly starts = new Map<string, LooseBodyState3D>();
  /** A loaded save's bodies that are not in the game yet. */
  private readonly awaited = new Map<string, SavedBody>();
  private readonly at = mat4();
  private readonly up = mat4();
  private readonly tmp = mat4();

  constructor(private readonly host: LooseBodyHost) {}

  private get bodies(): LooseBodies3D | undefined {
    return this.host.physics3d?.bodies;
  }

  // ---- the step ---------------------------------------------------------------------------

  /** A run starts (before the physics world is made anew): each body where its object is, at rest. */
  startRun(): void {
    this.frames.clear();
    this.waiting.clear();
    this.starts.clear();
    this.awaited.clear();
    const bodies = this.bodies;
    if (bodies === undefined) return;
    for (const id of this.host.loose()) {
      const w = worldTransformOf(id, this.host.curr(), (x) => this.host.parentOf(x));
      if (w !== undefined) bodies.startAt(id, xyz(w.position), xyzw(w.rotation));
    }
  }

  /** Objects left the game. */
  forget(ids: Iterable<string>): void {
    for (const id of ids) {
      this.frames.delete(id);
      this.waiting.delete(id);
      this.starts.delete(id);
    }
  }

  /** The points each body needs loaded ground under: its own and, for one across a border, the corners round it. */
  suspensionPoints(test: Parameters<SuspensionCandidates>[0]): void {
    for (const id of this.host.loose()) {
      const s = this.bodies?.state(id);
      if (s === undefined) continue;
      const { x, y, z } = s.position;
      const r = this.host.reachOf(id);
      test(id, x, z, y);
      for (const [dx, dz] of CORNERS) test(id, x + dx * r, z + dz * r, y);
    }
  }

  /**
   * The step boundary, once it is known which bodies wait for their ground:
   * they are held or let go. `riseAt`: where the fine ground that replaced a
   * coarse floor in this step puts a body with its lowest point there (null:
   * it stays).
   */
  beginStep(anyWaits: boolean, riseAt: ((x: number, y: number, z: number) => number | null) | null): void {
    const bodies = this.bodies;
    if (bodies === undefined || bodies.count === 0) return;
    if (this.awaited.size > 0) this.takePlaces();
    if (anyWaits || this.waiting.size > 0) {
      for (const id of this.host.loose()) {
        const waits = this.host.suspended(id);
        if (waits === this.waiting.has(id)) continue;
        bodies.suspend(id, waits);
        if (waits) this.waiting.add(id);
        else this.waiting.delete(id);
      }
    }
    if (riseAt !== null) for (const id of this.host.loose()) this.rise(bodies, id, riseAt);
    this.noteParents();
  }

  /** Bodies were made anew (their parts changed, a timeline let one go): one that waits for its ground still does. */
  remade(): void {
    this.noteParents();
    if (this.waiting.size === 0) return;
    const loose = new Set(this.host.loose());
    for (const id of this.waiting) {
      if (loose.has(id)) this.bodies?.suspend(id, true);
      else this.waiting.delete(id);
    }
  }

  /** Where each body's parent is before anything in this step moves it. */
  private noteParents(): void {
    for (const id of this.host.loose()) if (!this.frames.has(id)) this.frameOf(id);
  }

  private rise(bodies: LooseBodies3D, id: string, riseAt: (x: number, y: number, z: number) => number | null): void {
    const s = bodies.state(id);
    const low = s === undefined ? undefined : this.host.boxOf(id, [s.rotation.x, s.rotation.y, s.rotation.z, s.rotation.w])?.min[1];
    if (s === undefined || low === undefined) return;
    const top = riseAt(s.position.x, s.position.y + low, s.position.z);
    if (top !== null) bodies.restore(id, { ...s, position: { x: s.position.x, y: top - low, z: s.position.z }, asleep: false });
  }

  /** A character is about to make `move`: what the bodies round it do to it (null: the game has none). */
  meet(move: Readonly<PhysicsVec3>, push: CharacterPush3D, portId: string | undefined): BodyMeeting3D | null {
    const bodies = this.bodies;
    return bodies === undefined || bodies.count === 0 ? null : bodies.meet(move, push, portId);
  }

  /** The physics world stepped: the bodies that moved are written to their objects, their knocks told. */
  afterPhysics(): void {
    const bodies = this.bodies;
    if (bodies === undefined || bodies.count === 0) return;
    const knocks = bodies.afterStep(this.moved);
    if (knocks.length === 0) return;
    const list: ImpactEventRecord[] = [];
    const stepIndex = this.host.stepIndex();
    for (const k of knocks) {
      const other = k.other ?? (k.character ? (this.host.firstPlayer() ?? '') : '');
      const n = k.normal;
      const e = { type: 'impact' as const, speed: k.speed, point: Object.freeze([k.point.x, k.point.y, k.point.z] as const), stepIndex };
      list.push({ ...e, entity: k.entityId, other, normal: Object.freeze([n.x, n.y, n.z] as const) });
      // Another body tells of its own knock; anything else hears of this one.
      if (this.host.curr().has(other) && bodies.mass(other) === undefined) list.push({ ...e, entity: other, other: k.entityId, normal: Object.freeze([-n.x, -n.y, -n.z] as const) });
    }
    this.host.impacts(list);
  }

  private readonly moved = (id: string, position: Readonly<PhysicsVec3>, rotation: Readonly<PhysicsQuat>): void => {
    if (!this.starts.has(id)) {
      // Its object still is where it started.
      const w = worldTransformOf(id, this.host.curr(), (x) => this.host.parentOf(x));
      if (w !== undefined) this.starts.set(id, { position: xyz(w.position), rotation: xyzw(w.rotation), velocity: xyz(ZERO), spin: xyz(ZERO), asleep: this.host.startsAsleep(id) });
    }
    this.write(id, position, rotation);
  };

  /** The end of a step: a body whose parent moved stays where it is in the world. */
  settle(mirror?: ReadonlyMap<string, TransformState> | null): void {
    if (this.frames.size === 0) return;
    for (const [id, f] of this.frames) {
      const parent = this.host.parentOf(id);
      if (parent === null || parent === undefined || !this.place(parent, this.at) || same(this.at, f.world)) continue;
      const s = this.bodies?.state(id);
      if (s === undefined) continue;
      this.setFrame(f, this.at, parent);
      this.write(id, s.position, s.rotation);
      const own = this.host.curr().get(id);
      const kept = mirror?.get(id);
      if (own === undefined || kept === undefined) continue;
      for (let k = 0; k < 3; k += 1) kept.position[k] = own.position[k]!;
      for (let k = 0; k < 4; k += 1) kept.rotation[k] = own.rotation[k]!;
    }
  }

  // ---- transforms --------------------------------------------------------------------------

  /** Where a body is, as its object's transform. */
  private write(id: string, p: Readonly<PhysicsVec3>, q: Readonly<PhysicsQuat>): void {
    const t = this.host.curr().get(id);
    if (t === undefined) return;
    const f = this.frames.get(id) ?? this.frameOf(id);
    if (f === null) {
      t.position[0] = p.x;
      t.position[1] = p.y;
      t.position[2] = p.z;
      t.rotation[0] = q.x;
      t.rotation[1] = q.y;
      t.rotation[2] = q.z;
      t.rotation[3] = q.w;
      return;
    }
    const m = f.inverse;
    for (let k = 0; k < 3; k += 1) t.position[k] = m[k]! * p.x + m[k + 4]! * p.y + m[k + 8]! * p.z + m[k + 12]!;
    const r = quatMultiply([-f.rotation[0]!, -f.rotation[1]!, -f.rotation[2]!, f.rotation[3]!], [q.x, q.y, q.z, q.w]);
    for (let k = 0; k < 4; k += 1) t.rotation[k] = r[k]!;
  }

  /** The place of a body's parent now, kept from here on (null: it has none). */
  private frameOf(id: string): ParentFrame | null {
    const parent = this.host.parentOf(id);
    if (parent === null || parent === undefined || !this.place(parent, this.at)) return null;
    const f: ParentFrame = { world: mat4(), inverse: mat4(), rotation: [0, 0, 0, 1] };
    this.setFrame(f, this.at, parent);
    this.frames.set(id, f);
    return f;
  }

  private setFrame(f: ParentFrame, world: Mat4, parent: string): void {
    f.world.set(world);
    invertMat4(f.inverse, world);
    f.rotation = worldTransformOf(parent, this.host.curr(), (x) => this.host.parentOf(x))?.rotation ?? [0, 0, 0, 1];
  }

  /** An object's world matrix into `out` (false: it is not loaded). */
  private place(id: string, out: Mat4): boolean {
    const curr = this.host.curr();
    const own = curr.get(id);
    if (own === undefined) return false;
    composeMat4(out, own.position, own.rotation, own.scale);
    let up = this.host.parentOf(id);
    for (let depth = 0; up !== null && up !== undefined && depth < curr.size; depth += 1) {
      const t = curr.get(up);
      if (t === undefined) break;
      composeMat4(this.up, t.position, t.rotation, t.scale);
      mulMat4(this.tmp, this.up, out);
      out.set(this.tmp);
      up = this.host.parentOf(up);
    }
    return true;
  }

  // ---- what scripts and saves do with a body --------------------------------------------------

  /** Where a body is and how it moves (undefined: no loose body). */
  state(id: string): LooseBodyState3D | undefined {
    return this.bodies?.state(id);
  }

  /** How far a body goes in `seconds` at a place of the world, moving and turning as it does now (null: no loose body). */
  motionAt(id: string, at: V3, seconds: number): V3 | null {
    const s = this.state(id);
    if (s === undefined) return null;
    const [x, y, z] = [at[0] - s.position.x, at[1] - s.position.y, at[2] - s.position.z];
    const { velocity: v, spin: w } = s;
    return [(v.x + w.y * z - w.z * y) * seconds, (v.y + w.z * x - w.x * z) * seconds, (v.z + w.x * y - w.y * x) * seconds];
  }

  /** kg (undefined: no loose body). */
  weightOf(id: string): number | undefined {
    return this.bodies?.mass(id);
  }

  push(id: string, impulse: Readonly<PhysicsVec3>, at?: Readonly<PhysicsVec3>): boolean {
    return this.bodies?.push(id, impulse, at) === true;
  }

  setVelocity(id: string, velocity: Readonly<PhysicsVec3>, spin?: Readonly<PhysicsVec3>): boolean {
    return this.bodies?.setVelocity(id, velocity, spin) === true;
  }

  /** A body put into a state: its object is there at once. */
  restore(id: string, state: LooseBodyState3D): boolean {
    if (this.bodies?.restore(id, state) !== true) return false;
    // It is back in the world: whether it waits for its ground is found out at the next boundary.
    this.waiting.delete(id);
    // As the port has it (a body on a plane is put on it).
    const now = this.bodies.state(id)!;
    this.moved(id, now.position, now.rotation);
    return true;
  }

  /** The bodies physics has moved, for a save (null: none; those a loaded save named that are still to come included). */
  saveState(): BodiesSave | null {
    const loose = new Set(this.host.loose());
    const out: Record<string, SavedBody> = {};
    for (const id of [...new Set([...this.starts.keys(), ...this.awaited.keys()])].sort()) {
      const s = loose.has(id) ? this.bodies?.state(id) : undefined;
      if (s === undefined) {
        if (this.awaited.has(id)) out[id] = this.awaited.get(id)!;
        continue;
      }
      const { position: p, rotation: r, velocity: v, spin: w } = s;
      out[id] = { position: [p.x, p.y, p.z], rotation: [r.x, r.y, r.z, r.w], ...(s.asleep ? {} : { velocity: [v.x, v.y, v.z], spin: [w.x, w.y, w.z] }) };
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  /** A save's bodies take their places (checked with `bodiesSaveProblem`), every other one goes back to where it started. */
  restoreState(saved: BodiesSave | undefined): void {
    this.awaited.clear();
    for (const [id, s] of Object.entries(saved ?? {})) this.awaited.set(id, s);
    for (const [id, start] of [...this.starts]) if (!this.awaited.has(id)) this.restore(id, start);
    this.takePlaces();
  }

  private takePlaces(): void {
    const loose = new Set(this.host.loose());
    for (const [id, s] of this.awaited) {
      if (!loose.has(id)) continue;
      this.awaited.delete(id);
      const still = s.velocity === undefined;
      this.restore(id, { position: xyz(s.position), rotation: xyzw(s.rotation), velocity: xyz(s.velocity ?? ZERO), spin: xyz(s.spin ?? ZERO), asleep: still });
    }
  }
}

/** Why a save's bodies cannot be read (null: they can). */
export function bodiesSaveProblem(v: unknown): string | null {
  if (!isPlainObject(v)) return 'the bodies of a save map objects to where they are';
  for (const [id, b] of Object.entries(v)) {
    const at = `the body of "${id.slice(0, 64)}"`;
    if (!isPlainObject(b)) return `${at} is not an object`;
    if (!finiteVec(b['position'], 3)) return `${at}: position is [x, y, z]`;
    if (!finiteVec(b['rotation'], 4) || Math.abs(Math.hypot(...b['rotation']) - 1) > 1e-3) return `${at}: rotation is a quaternion [x, y, z, w]`;
    if (b['velocity'] !== undefined && !finiteVec(b['velocity'], 3)) return `${at}: velocity is [x, y, z]`;
    if (b['spin'] !== undefined && !finiteVec(b['spin'], 3)) return `${at}: spin is [x, y, z]`;
  }
  return null;
}

/** The corners round a body (each a unit of its reach away). */
const CORNERS: readonly (readonly [number, number])[] = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, z]) => [x! * Math.SQRT1_2, z! * Math.SQRT1_2] as const);

const ZERO: readonly number[] = Object.freeze([0, 0, 0]);

function same(a: Mat4, b: Mat4): boolean {
  for (let i = 0; i < 16; i += 1) if (a[i] !== b[i]) return false;
  return true;
}
