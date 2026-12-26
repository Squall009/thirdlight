/**
 * Models that turn to where they go (`faceMovement`). A model looks at what it
 * follows (its parent, else itself): it turns to the way that goes along the
 * ground, as a yaw about +Y (0 faces +Z) plus its offset, by the shorter way at
 * its turn rate, and keeps its yaw while that stands.
 */
import type { EntityV3 } from '@thirdlight/project-model';

import { isUnder } from './parent-frame';
import type { TransformState } from './types-simulation';

export interface ModelFacerHost {
  /** The live transforms (the runtime may swap the map). */
  curr(): ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | undefined;
  /** An object's place in the world (null: it is not loaded). */
  worldOf(id: string): readonly [number, number, number] | null;
  /** How far an object went by itself, pushes left out (null: nobody pushes it). */
  walked(id: string): { readonly x: number; readonly z: number } | null;
}

interface Facer {
  /** rad about +Y, and what it is when a run starts. */
  yaw: number;
  readonly startYaw: number;
  /** rad; rad/s. */
  readonly offset: number;
  readonly rate: number;
  /** What it looks at, and where that was in the last step (null: it was put somewhere). */
  readonly follow: string;
  last: readonly [number, number] | null;
  /** What it follows said in this step which way to face. */
  led: boolean;
}

/** m in a step: slower than this, what a model follows stands. */
const STANDS = 1e-4;

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const radians = (degrees: number): number => (degrees * Math.PI) / 180;
const wrapped = (yaw: number): number => Math.atan2(Math.sin(yaw), Math.cos(yaw));

export class ModelFacers {
  private readonly facers = new Map<string, Facer>();
  /** Those that follow each object, by their ids (null: to be listed again). */
  private of: Map<string, string[]> | null = null;

  constructor(private readonly host: ModelFacerHost) {}

  get size(): number {
    return this.facers.size;
  }

  /** An object came into the game. */
  add(e: EntityV3): void {
    const face = (e.components as { faceMovement?: Record<string, unknown> }).faceMovement;
    if (face === undefined) return;
    // A two-sided model (no mode) reads as one that turns to its way: moving along +X it faces yawRight (the stored data is upgraded).
    const offset = face['mode'] === 'velocity' ? num(face['yawOffset'], 0) : num(face['yawRight'], 90) - 90;
    const turn = num(face['turnSeconds'], 0.12);
    const q = e.components.transform.rotation;
    const yaw = 2 * Math.atan2(q[1] ?? 0, q[3] ?? 1);
    this.facers.set(e.id, { yaw, startYaw: yaw, offset: radians(offset), rate: turn > 0 ? Math.PI / turn : Infinity, follow: e.parentId ?? e.id, last: null, led: false });
    this.of = null;
  }

  remove(id: string): void {
    if (this.facers.delete(id)) this.of = null;
  }

  /** A run starts: every model faces the way it was put. */
  resetRun(): void {
    for (const f of this.facers.values()) {
      f.yaw = f.startYaw;
      f.last = null;
      f.led = false;
    }
  }

  /** What is under `rootId` was placed: that is not read as a move, and its models keep their yaw. */
  placed(rootId: string): void {
    for (const [id, f] of this.facers) if (this.under(id, rootId)) f.last = null;
  }

  /** The models under `rootId` face `yaw` (rad about +Y) at once, plus their offset, as if it had just moved that way. */
  face(rootId: string, yaw: number): void {
    for (const [id, f] of this.facers) {
      if (!this.under(id, rootId)) continue;
      f.yaw = yaw + f.offset;
      f.last = null;
      this.turned(id, f);
    }
  }

  /** rad about +Y: the way the model faces that turns to where an object goes (its own or one under it; null: none does). */
  facingOf(id: string): number | null {
    const first = this.followers(id)?.[0];
    if (first === undefined) return null;
    const f = this.facers.get(first)!;
    return f.yaw - f.offset;
  }

  /** An object knows which way it faces (rad about +Y): the models that turn to where it goes face that way in this step. False: there are none. */
  lead(id: string, yaw: number): boolean {
    const models = this.followers(id);
    if (models === undefined) return false;
    for (const model of models) {
      const f = this.facers.get(model)!;
      f.yaw = yaw + f.offset;
      f.led = true;
      this.turned(model, f);
    }
    return true;
  }

  /** The models that turn to where an object goes. */
  private followers(id: string): readonly string[] | undefined {
    if (this.facers.size === 0) return undefined;
    if (this.of === null) {
      this.of = new Map();
      for (const [model, f] of this.facers) {
        const same = this.of.get(f.follow);
        if (same === undefined) this.of.set(f.follow, [model]);
        else same.push(model);
      }
    }
    return this.of.get(id);
  }

  /** A step of `dt` s: each but those switched off turns to where what it follows went. */
  step(dt: number, inactive: ReadonlySet<string>): void {
    for (const [id, f] of this.facers) if (!inactive.has(id)) this.turn(id, f, dt);
  }

  private turn(id: string, f: Facer, dt: number): void {
    const at = this.feetOf(f.follow);
    if (at === null) return;
    const { last } = f;
    f.last = at;
    if (f.led) {
      f.led = false;
      return;
    }
    const [dx, dz] = last === null ? [0, 0] : [at[0] - last[0], at[1] - last[1]];
    if (Math.hypot(dx, dz) > STANDS) {
      const left = wrapped(Math.atan2(dx, dz) + f.offset - f.yaw);
      const most = f.rate * dt;
      f.yaw = wrapped(Math.abs(left) <= most ? f.yaw + left : f.yaw + Math.sign(left) * most);
    }
    this.turned(id, f);
  }

  /** Where an object's own feet took it (x, z): nobody turns to the side they are pushed to. */
  private feetOf(id: string): readonly [number, number] | null {
    const at = this.host.worldOf(id);
    if (at === null) return null;
    const walked = this.host.walked(id);
    const own = this.host.curr().get(id)?.position;
    return walked === null || own === undefined ? [at[0], at[2]] : [at[0] + walked.x - own[0], at[2] + walked.z - own[2]];
  }

  private turned(id: string, f: Facer): void {
    const t = this.host.curr().get(id);
    if (t === undefined) return;
    t.rotation[0] = 0;
    t.rotation[1] = Math.sin(f.yaw / 2);
    t.rotation[2] = 0;
    t.rotation[3] = Math.cos(f.yaw / 2);
  }

  /** Whether a model is somewhere under an object (not the object itself). */
  private under(id: string, rootId: string): boolean {
    return id !== rootId && isUnder(id, rootId, (x) => this.host.parentOf(x));
  }
}
