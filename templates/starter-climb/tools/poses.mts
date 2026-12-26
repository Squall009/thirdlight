/**
 * What clips of a posed body are written with: a clip, a body whose parts each
 * follow a track of their own, the same clip with left and right changed, and
 * the waves an idle body moves in.
 */
import type { Body, Foot, Hand } from './body.mts';
import { still, type Track } from './keys.mts';
import type { Vec3 } from '../../starter-motion/tools/math.mts';

/** A clip as an animator would set it: `at` is its time from 0 to 1. */
export interface PosedClip {
  readonly name: string;
  readonly seconds: number;
  /** Where the character's object is. */
  readonly origin: Track<Vec3>;
  readonly body: Track<Body>;
}

/** A body whose parts each follow a track of their own (absent: they keep straight). */
export interface Parts {
  readonly hips: Track<Vec3>;
  readonly pelvis?: Track<Vec3>;
  readonly back?: Track<Vec3>;
  readonly head?: Track<Vec3>;
  readonly hands: readonly [Track<Hand>, Track<Hand>];
  readonly feet: readonly [Track<Foot>, Track<Foot>];
}

const NONE: Track<Vec3> = still([0, 0, 0]);
export const bodyOf = (r: Parts): Track<Body> => (t) => ({
  hips: r.hips(t),
  pelvis: (r.pelvis ?? NONE)(t),
  back: (r.back ?? NONE)(t),
  head: (r.head ?? NONE)(t),
  hands: [r.hands[0](t), r.hands[1](t)],
  feet: [r.feet[0](t), r.feet[1](t)],
});

export const mirrored = ([x, y, z]: Vec3): Vec3 => [-x, y, z];
/** `v` on the left side (0), or mirrored to the right one (1). */
export const side = (s: 0 | 1, v: Vec3): Vec3 => (s === 0 ? v : mirrored(v));

/** The same clip with left and right changed. */
export function flipped<C extends PosedClip>(c: C, name: string): C {
  const turn = ([nod, yaw, lean]: Vec3): Vec3 => [nod, -yaw, -lean];
  const hand = (h: Hand): Hand => ({ at: mirrored(h.at), fingers: mirrored(h.fingers), palm: mirrored(h.palm), elbow: mirrored(h.elbow) });
  const foot = (f: Foot): Foot => ({ at: mirrored(f.at), turn: turn(f.turn), toes: f.toes, knee: mirrored(f.knee) });
  return {
    ...c,
    name,
    origin: (t) => mirrored(c.origin(t)),
    body: (t) => {
      const b = c.body(t);
      return { hips: mirrored(b.hips), pelvis: turn(b.pelvis), back: turn(b.back), head: turn(b.head), hands: [hand(b.hands[1]), hand(b.hands[0])], feet: [foot(b.feet[1]), foot(b.feet[0])] };
    },
  };
}

/** A wave that comes round once a clip, `by` of a round earlier. */
export const wave = (t: number, by = 0): number => Math.sin(2 * Math.PI * (t + by));
/** From 0 to 1, slow at both ends. */
export const eased = (u: number): number => u * u * (3 - 2 * u);
export const wrap = (t: number): number => t - Math.floor(t);
