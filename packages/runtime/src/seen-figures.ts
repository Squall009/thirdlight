/**
 * How those stand who may be seen (`senses.ts`), and the points of them that
 * are looked for: spread over the body, so that somebody whose head shows
 * over a wall is seen, and less of them than of one who stands in the open.
 *
 * A player is as big as their capsule is now, a person or an animal as their
 * body, any other object as its collider; one that has none is a point.
 */
import type { CharacterBodySystem } from './character-bodies';
import { planShape, type PlanShape } from './plan-shapes';
import type { PhysicsVec3 } from './ports';
import type { TransformState } from './types-simulation';
import { worldTransformOf } from './world-transform';

export interface Figure {
  readonly id: string;
  /** Where it stands and how big it is, as it is kept up for somebody else: read, never written. */
  readonly shape: PlanShape;
}

/** The points of a body that are looked for, the ones one aims at first; and in which order they have their turn. */
export const SPOTS = 6;
export const SPOT_ORDER: readonly number[] = [0, 4, 2, 3, 1, 5];

/** How high the points of somebody upright are (shares of their height): the chest, the hips, both shoulders, the eyes, the knees. */
const UPRIGHT: readonly number[] = [0.7, 0.45, 0.75, 0.75, 0.92, 0.15];
/** The points of something long: how far from its middle to its front (1) or back (−1), and how high. */
const LONG: readonly (readonly [number, number])[] = [[0, 0.75], [0, 0.4], [1, 0.75], [-1, 0.75], [1, 0.4], [-1, 0.4]];
/** Shares of the half width: how far to the side the shoulders are, and how far past the end of its line something long is looked at. */
const SHOULDERS = 0.8;
const ENDS = 0.6;

/** Whether a figure is as good as a point: one look is all there is. */
export const isPoint = (s: PlanShape): boolean => s.radius === 0;

/** Where the `spot`-th point of a body is that is `tall` metres high just now, for somebody who looks from (x, z). */
export function spotOf(s: PlanShape, tall: number, spot: number, x: number, z: number, out: PhysicsVec3): PhysicsVec3 {
  out.x = s.x;
  out.y = s.low;
  out.z = s.z;
  if (isPoint(s)) return out;
  if (s.half > 0) {
    const [end, up] = LONG[spot]!;
    const far = end * (s.half + ENDS * s.radius);
    out.x += far * s.ax;
    out.z += far * s.az;
    out.y += up * tall;
    return out;
  }
  out.y += UPRIGHT[spot]! * tall;
  if (spot !== 2 && spot !== 3) return out;
  const away = Math.hypot(s.x - x, s.z - z);
  if (away === 0) return out;
  const side = ((spot === 2 ? 1 : -1) * SHOULDERS * s.radius) / away;
  out.x -= (s.z - z) * side;
  out.z += (s.x - x) * side;
  return out;
}

export interface FiguresHost {
  readonly people: Pick<CharacterBodySystem, 'playersNow' | 'of'>;
  curr(): ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | null | undefined;
  /** The box round an object's collider when it is turned so, from where the object is (null: it has none). */
  boxOf(id: string, rotation: readonly number[]): { readonly min: readonly number[]; readonly max: readonly number[] } | null;
}

/** An object that is nobody's body, with the box it was taken for and how it was turned then. */
interface Thing {
  readonly shape: PlanShape;
  box: ReturnType<FiguresHost['boxOf']>;
  readonly turned: number[];
}

export class Figures {
  /** Those asked for in this step. */
  private readonly now = new Map<string, Figure | null>();
  private players: readonly Figure[] | null = null;
  private readonly things = new Map<string, Thing>();

  constructor(private readonly host: FiguresHost) {}

  /** A new step: everybody may be somewhere else. */
  next(): void {
    if (this.now.size > 0) this.now.clear();
    this.players = null;
  }

  forget(id: string): void {
    this.now.delete(id);
    this.things.delete(id);
  }

  /** The players' characters in the game. */
  playersNow(): readonly Figure[] {
    return (this.players ??= this.host.people.playersNow());
  }

  /** One of them, or any object of the game (null: it is not in the game, or switched off). */
  of(id: string): Figure | null {
    let f = this.now.get(id);
    if (f === undefined) {
      f = this.playersNow().find((p) => p.id === id) ?? this.host.people.of(id) ?? this.thing(id);
      this.now.set(id, f);
    }
    return f;
  }

  private thing(id: string): Figure | null {
    const t = worldTransformOf(id, this.host.curr(), (x) => this.host.parentOf(x));
    if (t === undefined) return null;
    let thing = this.things.get(id);
    if (thing === undefined || thing.turned.some((n, k) => n !== t.rotation[k])) {
      thing = { shape: thing?.shape ?? planShape(), box: this.host.boxOf(id, t.rotation), turned: [...t.rotation] };
      this.things.set(id, thing);
    }
    const { shape: s, box } = thing;
    const [x, y, z] = t.position;
    s.x = x;
    s.z = z;
    s.low = s.high = y;
    if (box === null) return { id, shape: s };
    const { min, max } = box;
    s.x += (min[0]! + max[0]!) / 2;
    s.z += (min[2]! + max[2]!) / 2;
    s.low += min[1]!;
    s.high += max[1]!;
    const [wide, deep] = [(max[0]! - min[0]!) / 2, (max[2]! - min[2]!) / 2];
    s.radius = Math.min(wide, deep);
    s.half = Math.abs(wide - deep);
    [s.ax, s.az] = wide > deep ? [1, 0] : [0, 1];
    return { id, shape: s };
  }
}
