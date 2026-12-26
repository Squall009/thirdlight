/**
 * How somebody who is on their way walks among others: a little to the side
 * in good time, slower where there is no way round, and never into anybody.
 *
 * Ways to go on are tried out, from straight on to right round and from full
 * pace to standing still; what counts against one is how far it is from where
 * they want to go, how much it changes what they do, and how soon they would
 * run into somebody that way. Who looks out for others too does half of it,
 * and both turn to the same hand, so two who meet pass each other instead of
 * dodging into each other's way.
 *
 * Nothing is left to chance: the same crowd walks the same way every time.
 */
import { flat } from './plan';

/** Somebody else, as far as one minds them. */
export interface Other {
  readonly x: number;
  readonly z: number;
  readonly vx: number;
  readonly vz: number;
  readonly radius: number;
  /** Whether they look out as well. */
  readonly minds: boolean;
}

export interface Walking {
  readonly x: number;
  readonly z: number;
  /** m/s, now. */
  readonly vx: number;
  readonly vz: number;
  readonly radius: number;
}

/** They look so far ahead (s). */
export const AHEAD = 3;
/** What they leave between them (m), where they can. */
const APART = 0.06;
/** Two who meet both turn to their right: the left counts this much more. */
const LEFT = 0.05;
/** The turns that are tried, to either hand (cosine and sine, and what the hand counts), and the paces. */
const TURNS = [0, 14, 28, 45, 65, 90, 125].flatMap((a) => (a === 0 ? [0] : [a, -a])).map((a) => [Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180), a < 0 ? LEFT : 0] as const);
const PACES = [1, 0.6, 0.25] as const;
/** What counts: a second's warning, a change of what they do, and standing still where one could walk. */
const SOON = 0.9;
const CHANGE = 0.25;
const STANDS = 0.15;
/** So many ways are looked at for a wall in the next so many seconds before they stand still. */
const LOOKS = 6;
const NEXT = 0.6;

const costs = new Float64Array(TURNS.length * PACES.length + 1);

/** s: when somebody going at (x, z) m/s, as seen from the other, touches them (Infinity: never; 0: they do already and come nearer). `px`, `pz`: where the other one is from them. */
export function touches(px: number, pz: number, x: number, z: number, both: number): number {
  const toward = px * x + pz * z;
  if (toward <= 0) return Infinity;
  const gap = px * px + pz * pz - both * both;
  if (gap <= 0) return 0;
  const speed = x * x + z * z;
  const inside = toward * toward - speed * gap;
  return inside < 0 ? Infinity : gap / (toward + Math.sqrt(inside));
}

/**
 * The velocity to go on with for `me`, who wants to go along the unit vector
 * (wx, wz) at `fast` m/s: into `out`. `care` (0 to 1): how much they mind
 * running into somebody. `free` says whether nothing solid is in the way of
 * the next (dx, dz) metres.
 */
export function among(me: Walking, others: readonly Other[], wx: number, wz: number, fast: number, care: number, free: (dx: number, dz: number) => boolean, out: { x: number; z: number }): void {
  out.x = wx * fast;
  out.z = wz * fast;
  // With nobody in the way nothing else can count less: every other way is one from where they want to go.
  if (warning(me, others, out.x, out.z) === AHEAD && free(out.x * NEXT, out.z * NEXT)) return;
  let n = 0;
  for (const pace of PACES) {
    for (const [c, s, left] of TURNS) {
      const v = fast * pace;
      costs[n] = left + cost(me, others, (wx * c - wz * s) * v, (wx * s + wz * c) * v, wx * fast, wz * fast, fast, care);
      n += 1;
    }
  }
  costs[n] = cost(me, others, 0, 0, wx * fast, wz * fast, fast, care) + STANDS;
  for (let look = 0; look < LOOKS; look += 1) {
    let best = 0;
    for (let i = 1; i <= n; i += 1) if (costs[i]! < costs[best]! - 1e-9) best = i;
    if (best === n) break;
    const v = fast * PACES[Math.floor(best / TURNS.length)]!;
    const [c, s] = TURNS[best % TURNS.length]!;
    out.x = (wx * c - wz * s) * v;
    out.z = (wx * s + wz * c) * v;
    if (free(out.x * NEXT, out.z * NEXT)) return;
    costs[best] = Infinity;
  }
  out.x = out.z = 0;
}

function cost(me: Walking, others: readonly Other[], x: number, z: number, toX: number, toZ: number, fast: number, care: number): number {
  const sum = (flat(x - toX, z - toZ) + CHANGE * flat(x - me.vx, z - me.vz)) / fast;
  const soonest = warning(me, others, x, z);
  return soonest < AHEAD ? sum + care * SOON * (1 / Math.max(0.1, soonest) - 1 / AHEAD) : sum;
}

/** s: how soon `me` would run into any of them, going at (x, z) m/s (AHEAD: not as far as they look). */
function warning(me: Walking, others: readonly Other[], x: number, z: number): number {
  let soonest = AHEAD;
  for (const o of others) {
    // Who minds us does their half: seen from them, we change twice as much as we do.
    const [rx, rz] = o.minds ? [2 * x - me.vx - o.vx, 2 * z - me.vz - o.vz] : [x - o.vx, z - o.vz];
    soonest = Math.min(soonest, touches(o.x - me.x, o.z - me.z, rx, rz, me.radius + o.radius + APART));
  }
  return soonest;
}
