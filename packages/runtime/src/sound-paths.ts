/**
 * What a place does to sound: how muffled a sound is on its way to an ear,
 * and what the room round an ear answers with.
 *
 * **The way.** A sound goes straight through what is in between, and loses
 * something in every cell of a wall and in every object it passes; or it
 * comes round, through an opening near the straight line (a doorway, a
 * window, a hole that was just blown) or past the end of a wall, and loses
 * the more the longer the way round is. The better of the two is heard. The
 * openings are looked for with a few rays at the first and the last thing in
 * between; one that was found is tried again for every sound after it, so
 * what is heard through a hole stays heard through it.
 *
 * **The room.** Rays from the ear to all sides say how enclosed it is, how
 * far the walls are and how hard: that alone, not whether a room is closed,
 * so one with a hole in its wall sounds like the room it still is. The echo
 * lasts as long as a room of that size with such walls rings (Sabine).
 *
 * Nothing here changes the simulation: it is asked for what is played.
 */

export type SoundPoint = readonly [number, number, number];

/** What a ray meets first. */
export interface SoundHit {
  /** Metres from the ray's start. */
  readonly distance: number;
  /** Metres the ray is inside it. */
  readonly depth: number;
  /** The share of a sound it takes away, 0 (nothing) to 1. */
  readonly muffle: number;
  /** How well it throws sound back, 0 (snow) to 1 (tiles). */
  readonly echo: number;
}

/** What sound meets: a world as rays see it (`along` is a unit vector). */
export interface SoundWorld {
  /** The first cell of a wall or of the ground. */
  cell(from: SoundPoint, along: SoundPoint, far: number): SoundHit | null;
  /** The first object past those in `past`, which it is put into (`of`: the object that sounds, which is not in its own way). */
  object(from: SoundPoint, along: SoundPoint, far: number, past: Set<string>, of?: string): SoundHit | null;
}

/** The echo of the place an ear is in. */
export interface RoomEcho {
  /** Seconds until it is gone (60 dB down). */
  readonly seconds: number;
  /** How loud it is beside the sound itself, 0–1. */
  readonly level: number;
  /** How enclosed the place is: 0 an open field, 1 a closed room. */
  readonly enclosed: number;
  /** How hard what is round it is: 0 snow (a dull echo) to 1 tiles (a bright one). */
  readonly hard: number;
}

/** A sound nothing of which gets through is no longer worth another ray. */
const GONE = 0.02;
/** What is left where nothing at all is in between. */
const FREE = 0.9999;
/** So many cells and objects a way is followed through: any more and nothing is left. */
const MOST_CELLS = 12;
const MOST_OBJECTS = 4;
/** m: what is so near to a sound is what it comes from: the wall that is hit, the floor under a foot. */
const NEXT_TO = 0.35;
/** m past a cell's far side. */
const PAST = 0.01;
/** m: two adjacent object hits within this distance along one ray (e.g. both leaves of a closed double door across a seam) count once. */
const SAME_SURFACE = 0.02;
/** Where openings are looked for: m from the straight line, near ones first. */
const BENDS = [0.7, 1.2, 1.8, 2.5, 3.2, 4] as const;
/** Turns from one place looked at to the next (the golden angle: no two in a line). */
const TURN = Math.PI * (3 - Math.sqrt(5));
/** Doors and windows are beside a line rather than over it. */
const FLATTER = 0.6;
/** m a bend is behind the face it goes past: in the thickness of a wall. */
const INTO = 0.25;
/** What a way round keeps per metre it is longer: about half of it two metres on. */
const DETOUR = 0.5;
/** Openings remembered, and how near (m) two are one. */
const OPENINGS = 64;
const SAME_OPENING = 0.8;
/** m: a sound this near to one an opening was found for is most likely heard through it too. */
const SAME_SOUND = 2;
/** Of those, so many are tried for a sound. */
const TRIED = 3;
/** Places looked for a new opening at: all of them, for a sound that starts (what it is told then is all that is heard of its attack). */
export const SEARCH_ALL = BENDS.length;

/** Directions looked in round an ear: to all sides and up, not at the floor (there is always one). */
export const ROOM_RAYS = 24;
/** m: a wall farther away than this throws nothing back that is heard as this place's. */
const ROOM_FAR = 40;
/** m: at this distance a wall encloses half as much as one close by. */
const ROOM_HALF = 25;
/** m: an ear that moved this far at once is somewhere else (a door it was put behind, a new view). */
const ELSEWHERE = 3;
/** The echo of a wall as its share of sound swallowed: tiles a twentieth, a brick wall (with what stands before it) a fifth, snow half. */
const swallowed = (echo: number): number => 0.04 + 0.5 * (1 - echo) ** 1.3;
/** Sabine: seconds = 0.161 · volume / (surface · swallowed), and 4 · volume / surface is 4/3 of a room's radius. */
const SABINE = (0.161 / 4) * (4 / 3);
/** s: the shortest and longest echo. */
export const ECHO_SECONDS = { min: 0.15, max: 5 } as const;
/** The loudest echo beside its sound. */
const ECHO_MOST = 1;

const minus = (b: SoundPoint, a: SoundPoint): [number, number, number] => [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
const far = (a: SoundPoint, b: SoundPoint): number => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const along = (a: SoundPoint, u: SoundPoint, t: number): [number, number, number] => [a[0] + u[0] * t, a[1] + u[1] * t, a[2] + u[2] * t];
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** The directions a room is looked at in, spread evenly from the zenith to a little under the horizon. */
const LOOKS: readonly SoundPoint[] = Array.from({ length: ROOM_RAYS }, (_, i) => {
  // Not in order: the first few already look to all sides.
  const k = (i * 7) % ROOM_RAYS;
  const y = 1 - ((k + 0.5) / ROOM_RAYS) * 1.3;
  const r = Math.sqrt(1 - y * y);
  return [r * Math.cos(k * TURN), y, r * Math.sin(k * TURN)] as const;
});

interface Way {
  /** What is left of the sound, 0–1. */
  readonly left: number;
  /** m from the start to the first and the last thing in between (−1: nothing is). */
  readonly first: number;
  readonly last: number;
}

export class SoundPaths {
  /** Rays cast so far: who has only so many of them reads it before and after. */
  rays = 0;
  private readonly openings: { readonly over: SoundPoint; readonly sound: SoundPoint }[] = [];
  /** Goes on with every search, so that a sound asked for again and again is looked for in other places. */
  private turn = 0;
  private readonly rooms = new Map<string, { at: SoundPoint; next: number; readonly hits: (SoundHit | null)[] }>();

  constructor(private readonly world: SoundWorld) {}

  /**
   * How muffled a sound at `at` is for an ear: 0 (nothing in between) to 1
   * (nothing comes through). `of`: the object it comes from. `search`: at
   * how many distances from the line a new opening is looked for (0: only
   * those known are tried); the next call goes on with the next ones.
   */
  muffled(ear: SoundPoint, at: SoundPoint, of?: string, search: number = SEARCH_ALL): number {
    const d = minus(at, ear);
    const length = Math.hypot(d[0], d[1], d[2]);
    if (!(length > NEXT_TO)) return 0;
    const u: SoundPoint = [d[0] / length, d[1] / length, d[2] / length];
    const end = along(ear, u, length - NEXT_TO);
    const straight = this.way(ear, end, of);
    if (straight.first < 0) return 0;
    let best = straight.left;
    const round = (over: SoundPoint, wide: boolean): boolean => {
      const longer = far(ear, over) + far(over, end) - (length - NEXT_TO);
      const most = 1 / (1 + DETOUR * Math.max(0, longer));
      if (most <= best) return false;
      // What is looked for is an opening: the way to it (or on from it) has to be free.
      const near = this.way(ear, over, of, wide ? best / most : FREE);
      if (near.left * most <= best || (!wide && near.first >= 0)) return false;
      const on = this.way(over, end, of, near.first >= 0 ? FREE : best / most);
      if (near.first >= 0 && on.first >= 0) return false;
      const left = near.left * on.left * most;
      if (left <= best) return false;
      best = left;
      return true;
    };
    const direct = length - NEXT_TO;
    const known = this.openings
      .map(({ over, sound }) => ({ over, longer: far(ear, over) + far(over, end) - direct, own: far(sound, at) < SAME_SOUND }))
      .filter((o) => 1 / (1 + DETOUR * o.longer) > best)
      .sort((a, b) => Number(b.own) - Number(a.own) || a.longer - b.longer);
    for (const { over } of known.slice(0, TRIED)) round(over, true);
    if (search <= 0) return 1 - best;
    // Beside the first thing in between, and beside the last where that is another one.
    const places = straight.last - straight.first > 1 ? [straight.first, straight.last] : [straight.first];
    const side = Math.abs(u[1]) > 0.95 ? ([1, 0, 0] as const) : norm([-u[2], 0, u[0]]);
    const up: SoundPoint = [side[1] * u[2] - side[2] * u[1], side[2] * u[0] - side[0] * u[2], side[0] * u[1] - side[1] * u[0]];
    for (const [k, t] of places.entries()) {
      const mid = along(ear, u, t + INTO);
      for (let i = 0; i < search; i += 1) {
        const r = BENDS[this.turn % BENDS.length]!;
        for (const half of [0, Math.PI]) {
          const a = this.turn * TURN + half;
          const x = Math.cos(a) * r;
          const y = Math.sin(a) * r * FLATTER;
          const over: SoundPoint = [mid[0] + side[0] * x + up[0] * y, mid[1] + side[1] * x + up[1] * y, mid[2] + side[2] * x + up[2] * y];
          if (round(over, k > 0)) this.remember(over, at);
        }
        this.turn += 1;
      }
    }
    return 1 - best;
  }

  /** The place round an ear (`name`: whose), after `rays` more looks at it; all of it the first time, and when the ear is somewhere else. */
  room(name: string, ear: SoundPoint, rays: number): RoomEcho {
    let r = this.rooms.get(name);
    let looks = Math.min(ROOM_RAYS, rays);
    if (r === undefined || far(r.at, ear) > ELSEWHERE) {
      r = { at: ear, next: 0, hits: LOOKS.map(() => null) };
      this.rooms.set(name, r);
      looks = ROOM_RAYS;
    }
    r.at = ear;
    for (; looks > 0; looks -= 1) {
      const u = LOOKS[r.next]!;
      this.rays += 2;
      const cell = this.world.cell(ear, u, ROOM_FAR);
      const past = new Set<string>();
      const farCell = cell?.distance ?? ROOM_FAR;
      let object: SoundHit | null = null;
      for (let k = 0; k < MOST_OBJECTS; k += 1) {
        if (k > 0) this.rays += 1;
        const hit = this.world.object(ear, u, farCell, past);
        if (hit === null) break;
        if (hit.muffle > 0) {
          object = hit;
          break;
        }
      }
      r.hits[r.next] = object ?? cell;
      r.next = (r.next + 1) % ROOM_RAYS;
    }
    return echoOf(r.hits);
  }

  private remember(over: SoundPoint, sound: SoundPoint): void {
    const i = this.openings.findIndex((o) => far(o.over, over) < SAME_OPENING && far(o.sound, sound) < SAME_SOUND);
    if (i >= 0) this.openings.splice(i, 1);
    this.openings.push({ over, sound });
    if (this.openings.length > OPENINGS) this.openings.shift();
  }

  /** What is left of a sound that goes straight from `a` to `b`; no farther than to where no more than `least` is (it is of no use then). */
  private way(a: SoundPoint, b: SoundPoint, of?: string, least = GONE): Way {
    const length = far(a, b);
    if (!(length > 0)) return { left: 1, first: -1, last: -1 };
    const u: SoundPoint = [(b[0] - a[0]) / length, (b[1] - a[1]) / length, (b[2] - a[2]) / length];
    let left = 1;
    let first = Infinity;
    let last = -1;
    let t = 0;
    for (let k = 0; k < MOST_CELLS && t < length; k += 1) {
      this.rays += 1;
      const hit = this.world.cell(along(a, u, t), u, length - t);
      if (hit === null) break;
      const at = t + hit.distance;
      first = Math.min(first, at);
      last = Math.max(last, at);
      // `muffle` is what half a metre of it takes.
      left *= (1 - clamp(hit.muffle, 0, 1)) ** Math.min(1, hit.depth / 0.5);
      if (left <= least || k === MOST_CELLS - 1) return { left: 0, first, last };
      t = at + hit.depth + PAST;
    }
    const past = new Set<string>();
    let prev = -Infinity;
    for (let k = 0; k < MOST_OBJECTS; k += 1) {
      this.rays += 1;
      const hit = this.world.object(a, u, length, past, of);
      if (hit === null) break;
      if (hit.muffle <= 0 || hit.distance - prev < SAME_SURFACE) continue;
      prev = hit.distance;
      first = Math.min(first, hit.distance);
      last = Math.max(last, hit.distance);
      left *= 1 - clamp(hit.muffle, 0, 1);
      if (left <= least) return { left: 0, first, last };
    }
    return last < 0 ? { left: 1, first: -1, last: -1 } : { left, first, last };
  }
}

function norm(v: readonly [number, number, number]): SoundPoint {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** The echo of what was met in every direction (null: nothing near). */
export function echoOf(hits: readonly (SoundHit | null)[]): RoomEcho {
  let met = 0;
  let walls = 0;
  let distance = 0;
  let taken = 0;
  let hard = 0;
  for (const h of hits) {
    if (h === null) continue;
    met += 1;
    walls += 1 / (1 + (h.distance / ROOM_HALF) ** 2);
    distance += h.distance;
    const echo = clamp(h.echo, 0, 1);
    hard += echo;
    taken += swallowed(echo);
  }
  if (met === 0 || hits.length === 0) return { seconds: ECHO_SECONDS.min, level: 0, enclosed: 0, hard: 0 };
  const enclosed = walls / hits.length;
  // What goes out through an opening does not come back.
  const swallow = (taken + (hits.length - met)) / hits.length;
  const seconds = clamp((SABINE * (distance / met)) / swallow, ECHO_SECONDS.min, ECHO_SECONDS.max);
  // Hard walls answer louder; an open place hardly at all.
  const level = ECHO_MOST * enclosed ** 2 * (1 - swallow) ** 2;
  return { seconds, level, enclosed, hard: hard / met };
}
