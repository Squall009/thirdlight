/**
 * `ctx.body` over the running game's loose bodies (`loose-bodies.ts`) and its
 * people and animals (`character-bodies.ts`): the script's arguments checked,
 * and the blast, which throws both and the player characters round a point by
 * one law.
 */
import type { CharacterBodySystem } from './character-bodies';
import { finiteVec, xyz } from './geometry3';
import type { LooseBodySystem } from './loose-bodies';
import type { PhysicsVec3 } from './ports';
import type { BehaviorBody, BodyMotion } from './types-behavior-world';
import type { TransformState } from './types-simulation';

/** What a blast's `speed` is the speed of (kg). */
const BLAST_WEIGHT = 100;
/** How much of a throw goes up when a script does not say. */
const BLAST_LIFT = 0.3;
/** A blast takes hold of a body this share of its reach nearer to its centre: what goes up on that side turns it over. */
const BLAST_GRIP = 0.3;

export interface BodyControlHost {
  readonly bodies: LooseBodySystem;
  readonly people: CharacterBodySystem;
  loose(): readonly string[];
  reachOf(id: string): number;
  boxOf(id: string, rotation: readonly number[]): { readonly min: readonly number[]; readonly max: readonly number[] } | null;
  /** The player characters in the game now, each with its weight (kg). */
  players(): readonly { readonly id: string; readonly weight: number }[];
  transform(id: string): TransformState | undefined;
  /** Add to a player character's velocity (m/s) at its next move. */
  throwPlayer(id: string, velocity: readonly [number, number, number]): void;
}

const triple = (v: Readonly<PhysicsVec3>): readonly [number, number, number] => Object.freeze([v.x, v.y, v.z] as const);
const NOTHING: readonly string[] = Object.freeze([]);
const STILL: readonly [number, number, number] = Object.freeze([0, 0, 0] as const);

export function bodyControlOf(h: BodyControlHost): BehaviorBody {
  const { bodies, people } = h;
  /** The throw of a thing of `weight` kg at `at` (m/s; null: out of the blast's reach). */
  const thrown = (center: readonly number[], radius: number, speed: number, lift: number, at: readonly number[], weight: number): [number, number, number] | null => {
    const d = [at[0]! - center[0]!, at[1]! - center[1]!, at[2]! - center[2]!];
    const far = Math.hypot(d[0]!, d[1]!, d[2]!);
    if (far >= radius) return null;
    // What a blast gives a thing goes with its face, what holds it still with its weight: twice as wide, half as fast.
    const v = speed * (1 - far / radius) * Math.cbrt(BLAST_WEIGHT / weight);
    const away = far > 0 ? d.map((x) => x / far) : [0, 1, 0];
    const way = [away[0]! * (1 - lift), away[1]! * (1 - lift) + lift, away[2]! * (1 - lift)];
    const size = Math.hypot(way[0]!, way[1]!, way[2]!);
    return size > 0 ? [(way[0]! / size) * v, (way[1]! / size) * v, (way[2]! / size) * v] : [0, v, 0];
  };
  const throwBody = (id: string, center: readonly number[], radius: number, speed: number, lift: number): boolean => {
    const s = bodies.state(id);
    const weight = bodies.weightOf(id);
    if (s === undefined || weight === undefined) return false;
    const reach = h.reachOf(id);
    if (Math.hypot(s.position.x - center[0]!, s.position.y - center[1]!, s.position.z - center[2]!) > radius + reach) return false;
    const box = h.boxOf(id, [s.rotation.x, s.rotation.y, s.rotation.z, s.rotation.w]);
    const middle = [s.position.x, s.position.y, s.position.z].map((x, k) => x + (box === null ? 0 : (box.min[k]! + box.max[k]!) / 2));
    const v = thrown(center, radius, speed, lift, middle, weight);
    if (v === null) return false;
    const d = middle.map((x, k) => center[k]! - x);
    const far = Math.max(Math.hypot(d[0]!, d[1]!, d[2]!), 1e-9);
    const grip = Math.min(1, (BLAST_GRIP * reach) / far);
    return bodies.push(id, xyz(v.map((x) => x * weight)), xyz(middle.map((x, k) => x + d[k]! * grip)));
  };
  /** How somebody who can be bumped into moves (null: it is none). */
  const personMotion = (id: string): BodyMotion | null => {
    const b = people.motionOf(id);
    return b === undefined ? null : Object.freeze({ velocity: Object.freeze(b.velocity), spin: STILL, weight: b.settings.weight, asleep: !b.awake });
  };
  const pushPerson = (id: string, impulse: readonly number[]): boolean => {
    const weight = people.motionOf(id)?.settings.weight;
    return weight !== undefined && people.throw(id, impulse[0]! / weight, impulse[1]! / weight, impulse[2]! / weight);
  };
  return Object.freeze({
    get: (entityId: string): BodyMotion | null => {
      const s = typeof entityId === 'string' ? bodies.state(entityId) : undefined;
      return s === undefined ? personMotion(entityId) : Object.freeze({ velocity: triple(s.velocity), spin: triple(s.spin), weight: bodies.weightOf(entityId) ?? 0, asleep: s.asleep });
    },
    push: (entityId: string, impulse: readonly number[], at?: readonly number[]): boolean => {
      if (typeof entityId !== 'string' || !finiteVec(impulse, 3) || (at !== undefined && at !== null && !finiteVec(at, 3))) return false;
      return bodies.push(entityId, xyz(impulse), at === undefined || at === null ? undefined : xyz(at)) || pushPerson(entityId, impulse);
    },
    setVelocity: (entityId: string, velocity: readonly number[], spin?: readonly number[]): boolean => typeof entityId === 'string' && finiteVec(velocity, 3) && (spin === undefined || spin === null || finiteVec(spin, 3)) && bodies.setVelocity(entityId, xyz(velocity), spin === undefined || spin === null ? undefined : xyz(spin)),
    place: (entityId: string, position: readonly number[], rotation?: readonly number[]): boolean => {
      if (typeof entityId !== 'string' || !finiteVec(position, 3)) return false;
      const turned = rotation !== undefined && rotation !== null;
      const size = turned && finiteVec(rotation, 4) ? Math.hypot(...rotation) : 0;
      if (turned && !(size > 0)) return false;
      const s = bodies.state(entityId);
      return s !== undefined && bodies.restore(entityId, { position: xyz(position), rotation: turned ? { x: rotation[0]! / size, y: rotation[1]! / size, z: rotation[2]! / size, w: rotation[3]! / size } : s.rotation, velocity: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 }, asleep: false });
    },
    blast: (center: readonly number[], radius: number, speed: number, lift?: number): readonly string[] => {
      if (!finiteVec(center, 3) || !(typeof radius === 'number' && radius > 0 && Number.isFinite(radius)) || !(typeof speed === 'number' && speed > 0 && Number.isFinite(speed))) return NOTHING;
      const up = typeof lift === 'number' && Number.isFinite(lift) ? Math.min(1, Math.max(0, lift)) : BLAST_LIFT;
      const out = h.loose().filter((id) => throwBody(id, center, radius, speed, up));
      for (const b of people.all()) {
        const v = thrown(center, radius, speed, up, [b.shape.x, (b.shape.low + b.shape.high) / 2, b.shape.z], b.settings.weight);
        if (v !== null && people.throw(b.id, v[0], v[1], v[2])) out.push(b.id);
      }
      for (const p of h.players()) {
        const at = h.transform(p.id)?.position;
        const v = at === undefined ? null : thrown(center, radius, speed, up, at, p.weight);
        if (v === null) continue;
        h.throwPlayer(p.id, v);
        out.push(p.id);
      }
      return Object.freeze(out.sort());
    },
    setActive: (entityId: string, active: boolean): boolean => typeof entityId === 'string' && people.setActive(entityId, active === true),
  });
}
