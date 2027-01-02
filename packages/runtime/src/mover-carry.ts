/**
 * How what moves takes the player characters along. In a step movers advance
 * and colliders follow the objects that moved; each character then moves
 * with what it stands on or holds with its hands, and is pushed out of what
 * moves into it. A body that physics moves takes along what holds on to it
 * (what it does to a character that stands on it, or in its way, is between
 * the two in the physics port).
 */
import type { PhysicsPlane } from './ports';
import type { PlayerCapsule, TransformState } from './types';
import { sub3 } from './geometry3';
import { capsuleHalfTotal } from './scene-set';

type Vec3 = [number, number, number];

/** The margin a pushing mover keeps beyond the controller's skin (0.01 + 0.001 = a 0.011 m gap). */
const PUSH_MARGIN = 0.001;
/** Deeper than any scene nests objects: a parent chain longer than this loops. */
const MAX_DEPTH = 64;

/** A character's capsule box: its centre's offset from the character's position, half width and half height, and a pushing mover's gap. */
export interface CharacterBoxSpec {
  readonly id: string;
  readonly ox: number;
  readonly oy: number;
  readonly oz: number;
  readonly hw: number;
  readonly hh: number;
  readonly pushSkin: number;
}

/** What a capsule gives its character's box (a crouched character's capsule is lower). */
export const capsuleBoxOf = (c: PlayerCapsule): Pick<CharacterBoxSpec, 'ox' | 'oy' | 'hw' | 'hh'> => ({ ox: c.offset.x, oy: c.offset.y, hw: c.radius, hh: capsuleHalfTotal(c) });

export const boxSpecOf = (c: { readonly id: string; readonly capsule: PlayerCapsule; readonly offsetZ: number; readonly skin: number }): CharacterBoxSpec => ({ id: c.id, ...capsuleBoxOf(c.capsule), oz: c.offsetZ, pushSkin: c.skin + PUSH_MARGIN });

/** What was posed in this step: where it is and was, its box about its place, and the farthest it pushes in a step. */
export interface PosedBody {
  readonly id: string;
  readonly pos: Readonly<Vec3>;
  readonly before: Readonly<Vec3>;
  readonly aabb: { readonly min: Vec3; readonly max: Vec3 } | null;
  readonly pushStep: number;
}

export interface CarryHost {
  readonly curr: ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | undefined;
  /** The collider entity a player character stands on, or null. */
  groundEntityId(characterId: string): string | null;
  /** The object a player character holds on to with its hands, or null. */
  heldEntityId(characterId: string): string | null;
  /** The plane a player character is locked to now (null: free). */
  characterPlane(characterId: string): PhysicsPlane | null;
  /** How far a body physics moves goes in this step at a place of the world, or null: the object is none. */
  looseMotion(id: string, at: Readonly<Vec3>): Readonly<Vec3> | null;
}

const NO_CARRY: Readonly<Vec3> = Object.freeze([0, 0, 0]) as unknown as Readonly<Vec3>;
const NO_CARRIES: ReadonlyMap<string, Carried> = new Map();

/** What the movers do to a character in a step (m): how far the one it stands on or holds takes it along, and that with the pushes of the others. */
interface Carried {
  readonly ride: Readonly<Vec3>;
  readonly all: Readonly<Vec3>;
}

export class MoverCarry {
  /** What moved in this step and how far. */
  private readonly motions = new Map<string, Readonly<Vec3>>();
  /** Where each collider that follows an object was posed last. */
  private readonly followed = new Map<string, Readonly<Vec3>>();
  private carries: ReadonlyMap<string, Carried> = NO_CARRIES;

  constructor(private readonly host: CarryHost) {}

  /** A player character's carried motion (and a mover's push) this step, added to its move. */
  of(characterId: string): Readonly<Vec3> {
    return this.withHeld(characterId, this.carries.get(characterId)?.all ?? NO_CARRY);
  }

  /** The part of that by which what it stands on or holds with its hands takes it along: nothing that pushes it. (A body physics moves takes along who stands on it in the physics port.) */
  ride(characterId: string): Readonly<Vec3> {
    return this.withHeld(characterId, this.carries.get(characterId)?.ride ?? NO_CARRY);
  }

  /** `c`, and what a body physics moves adds whose part the character holds. */
  private withHeld(characterId: string, c: Readonly<Vec3>): Readonly<Vec3> {
    const held = this.host.heldEntityId(characterId);
    const at = held === null ? undefined : this.host.curr.get(characterId)?.position;
    const loose = at === undefined ? null : this.looseAt(held!, [at[0], at[1], at[2]]);
    return loose === null ? c : [c[0] + loose[0], c[1] + loose[1], c[2] + loose[2]];
  }

  /** How far what carries an object has moved in this step (a mover, a collider that follows one; its colliders come after it at the step's end). */
  motionOf(id: string): Readonly<Vec3> {
    const by = this.motions.size === 0 ? null : this.moverOf(id);
    return by === null ? NO_CARRY : this.motions.get(by)!;
  }

  /** How far what holds on to an object at a place of the world is taken along in this step: by what carries that, or by the body it is. */
  holdMotion(id: string, at: Readonly<Vec3>): Readonly<Vec3> {
    const by = this.motions.size === 0 ? null : this.moverOf(id);
    return by === null ? (this.looseAt(id, at) ?? NO_CARRY) : this.motions.get(by)!;
  }

  /** A collider that follows an object is posed at `pos` (kept, not to be written again): where it was posed the step before, if that was elsewhere (null: it is new, or stands where it stood). */
  follow(id: string, pos: Readonly<Vec3>): Readonly<Vec3> | null {
    const was = this.followed.get(id);
    if (was === pos) return null;
    this.followed.set(id, pos);
    return was === undefined || (was[0] === pos[0] && was[1] === pos[1] && was[2] === pos[2]) ? null : was;
  }

  /** What moved in this step takes the characters along. */
  step(chars: readonly CharacterBoxSpec[], posed: readonly PosedBody[]): void {
    this.still();
    const moved = posed.filter((m) => m.pos.some((v, i) => v !== m.before[i]));
    if (moved.length === 0) return;
    for (const m of moved) this.motions.set(m.id, sub3(m.pos, m.before));
    this.carries = new Map(chars.map((c) => [c.id, this.carry(c, moved)]));
  }

  /** Nothing moves in this step. */
  still(): void {
    if (this.motions.size > 0) this.motions.clear();
    this.carries = NO_CARRIES;
  }

  forget(id: string): void {
    this.followed.delete(id);
  }

  /** The run starts over: what follows an object is new again. */
  reset(): void {
    this.still();
    this.followed.clear();
  }

  /** The nearest of an object and its parents that moved in this step (null: none did). */
  private moverOf(id: string): string | null {
    let at: string | undefined = id;
    for (let depth = 0; at !== undefined && depth < MAX_DEPTH; depth += 1) {
      if (this.motions.has(at)) return at;
      at = this.host.parentOf(at);
    }
    return null;
  }

  /** How far the body physics moves that an object is, or is a part of, goes in this step at a place (null: nothing it is a part of is one). */
  private looseAt(id: string, at: Readonly<Vec3>): Readonly<Vec3> | null {
    let of: string | undefined = id;
    for (let depth = 0; of !== undefined && depth < MAX_DEPTH; depth += 1) {
      const m = this.host.looseMotion(of, at);
      if (m !== null) return m;
      of = this.host.parentOf(of);
    }
    return null;
  }

  /** Whether two that moved in this step moved alike. */
  private movesAs(a: string, b: string): boolean {
    const p = this.motions.get(a);
    const q = this.motions.get(b);
    return p !== undefined && q !== undefined && p.every((v, i) => Math.abs(v - q[i]!) < 1e-9);
  }

  /**
   * One player character's carry: the motion of what it stands on (a
   * mover, a collider a script drives) or holds with its hands, plus the pushes of those moving into
   * it — out along the axis of least overlap (a mover moving mostly upward
   * pushes a player beside or under it sideways, never up). A player locked
   * to a plane is pushed within it: its lock would drop a push along the
   * plane's normal, so a flat mover (1 m deep by default) whose shallowest
   * way out is that normal would not move it at all.
   */
  private carry(c: CharacterBoxSpec, moved: readonly PosedBody[]): Carried {
    const held = this.host.heldEntityId(c.id);
    // What it holds by its hands may be a part of what moves (a ledge on a lift).
    const ground = held !== null ? this.moverOf(held) : this.host.groundEntityId(c.id);
    let carried: Readonly<Vec3> = NO_CARRY;
    const pushed: Vec3 = [0, 0, 0];
    const t = this.host.curr.get(c.id);
    const player: Vec3 | null = t === undefined ? null : [t.position[0], t.position[1], t.position[2]];
    const capHalf: Vec3 = [c.hw, c.hh, c.hw];
    const plane = this.host.characterPlane(c.id);
    const locked = plane === null ? -1 : plane.axis === 'x' ? 0 : 2;
    const push = (m: PosedBody): void => {
      if (player === null || m.aabb === null) return;
      const box = m.aabb;
      const pc: Vec3 = [player[0] + c.ox + pushed[0], player[1] + c.oy + pushed[1], player[2] + c.oz + pushed[2]];
      const centre: Vec3 = [0, 1, 2].map((i) => m.pos[i]! + (box.min[i]! + box.max[i]!) / 2) as Vec3;
      const over: Vec3 = [0, 1, 2].map((i) => (box.max[i]! - box.min[i]!) / 2 + capHalf[i]! + c.pushSkin - Math.abs(pc[i]! - centre[i]!)) as Vec3;
      if (over[0] <= 0 || over[1] <= 0 || over[2] <= 0) return;
      const d = sub3(m.pos, m.before);
      const sideways = d[1] > 0 && d[1] >= Math.hypot(d[0], d[2]) && pc[1] < m.pos[1] + box.max[1];
      const across: 0 | 2 = locked === 0 ? 2 : locked === 2 ? 0 : over[0] <= over[2] ? 0 : 2;
      const axis: 0 | 1 | 2 = over[1] <= over[across] && (locked !== -1 || over[1] <= over[across === 0 ? 2 : 0]) && !sideways ? 1 : across;
      pushed[axis] = pushed[axis] + Math.min(m.pushStep, over[axis]) * (pc[axis] >= centre[axis] ? 1 : -1);
    };
    for (const m of moved) {
      if (m.id === ground) carried = this.motions.get(m.id)!;
      // What moves as one with what it holds (the rest of a lift, a wagon's other walls) keeps its place beside it.
      else if (held === null || ground === null || !this.movesAs(m.id, ground)) push(m);
    }
    return { ride: carried, all: [carried[0] + pushed[0], carried[1] + pushed[1], carried[2] + pushed[2]] };
  }
}
