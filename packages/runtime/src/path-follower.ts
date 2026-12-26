/**
 * The one waypoint follower: a position along a path of points at a speed,
 * with a mode at its end (loop, back and forth, once), a wait at each point
 * and an easing along each stretch. Movers, waypoint patrols and networked
 * objects on a server's path all advance through it, so a path is walked
 * the same way whoever drives it.
 */

type Vec3 = [number, number, number];

/**
 * The points one advance may pass (a bound on its loop): a path of at most
 * this many points is crossed end to end in one advance, so a path timed by a
 * clock is never left short of where its time puts it.
 */
export const PATH_POINTS_PER_ADVANCE = 64;

/** A position along a waypoint path (a mover's or a waypoint patrol's). */
export interface PathState {
  points: Vec3[];
  lengths: number[];
  speed: number;
  mode: 'loop' | 'pingpong' | 'once';
  wait: number;
  /** How the position follows the distance along a stretch (was `smooth: boolean`). */
  easing: 'linear' | 'smooth' | 'gravity';
  segment: number;
  along: number;
  dir: 1 | -1;
  waiting: number;
  done: boolean;
  pos: Vec3;
}

/** The segment lengths of a path through `points` (a loop closes back to the start). */
export function pathLengths(points: readonly Vec3[], loop: boolean): number[] {
  const segs = loop ? points.length : points.length - 1;
  return Array.from({ length: segs }, (_, i) => {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  });
}

/** Advance along the path by one step of `dt` seconds (the mover rules). */
export function advancePath(m: PathState, dt: number): void {
  if (m.waiting > 0) {
    m.waiting = Math.max(0, m.waiting - dt);
    return;
  }
  let budget = m.speed * dt;
  for (let guard = 0; guard < PATH_POINTS_PER_ADVANCE && budget > 1e-12; guard++) {
    const len = m.lengths[m.segment] ?? 0;
    const remaining = m.dir === 1 ? len - m.along : m.along;
    if (budget < remaining) {
      m.along += m.dir * budget;
      budget = 0;
      break;
    }
    budget -= remaining;
    m.along = m.dir === 1 ? len : 0;
    // At a point: pick the next stretch, and wait.
    nextStretch(m);
    if (m.done) break;
    if (m.wait > 0) {
      m.waiting = m.wait;
      budget = 0;
    }
  }
  m.pos = pathPosition(m);
}

/** The end of a stretch is reached: the path goes on along the next one, back at an end, or it is over (`done`). */
export function nextStretch(m: PathState): void {
  const atEnd = m.dir === 1 ? m.segment === m.lengths.length - 1 : m.segment === 0;
  if (m.mode === 'loop') {
    // A reversed loop goes round the other way.
    m.segment = (m.segment + m.dir + m.lengths.length) % m.lengths.length;
  } else if (!atEnd) m.segment += m.dir;
  else {
    if (m.mode === 'once') m.done = true;
    else m.dir = m.dir === 1 ? -1 : 1;
    // Back along the same one, from the end it has reached.
    return;
  }
  m.along = m.dir === 1 ? 0 : m.lengths[m.segment] ?? 0;
}

/** The point the stretch a path is on leads to. */
export function nextPoint(m: PathState): Vec3 {
  return m.points[m.dir === 1 ? (m.segment + 1) % m.points.length : m.segment]!;
}

/**
 * The share of a stretch's length covered at share `f` of its
 * distance along it (`along / length`), for the path's easing and direction.
 * Gravity is constant acceleration from the stretch's start point (the one it
 * left: `a` going forward, `b` going back): the distance grows with the square
 * of the time, and `along` advances at `speed` as the time does.
 */
function eased(easing: PathState['easing'], dir: 1 | -1, f: number): number {
  if (easing === 'smooth') return f * f * (3 - 2 * f);
  if (easing === 'gravity') return dir === 1 ? f * f : 1 - (1 - f) * (1 - f);
  return f;
}

/** Where a path's state puts it. */
export function pathPosition(m: PathState): Vec3 {
  const len = m.lengths[m.segment] ?? 0;
  const a = m.points[m.segment]!;
  const b = m.points[(m.segment + 1) % m.points.length]!;
  const u = eased(m.easing, m.dir, len > 0 ? m.along / len : 0);
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

/**
 * Turn a path around where it is — back the way it came. A
 * finished `once` path moves again (back to its start). With gravity easing
 * the distance along the stretch is re-read for the new direction so the
 * position does not jump (the motion then carries on from that point of the
 * reversed stretch's curve).
 */
export function reversePath(m: PathState): void {
  const len = m.lengths[m.segment] ?? 0;
  if (m.easing === 'gravity' && len > 0) {
    const f = m.along / len;
    const u = eased('gravity', m.dir, f);
    // Solve eased(gravity, −dir, f') = u for f'.
    const f2 = m.dir === 1 ? 1 - Math.sqrt(Math.max(0, 1 - u)) : Math.sqrt(Math.max(0, u));
    m.along = f2 * len;
  }
  m.dir = m.dir === 1 ? -1 : 1;
  m.done = false;
}

/**
 * Stand a `once` path at `distance` along it from its start, given the
 * distance it stands at now (`at`): onward from where it is, or over again
 * from the start when the distance went back (a clock read that moved back).
 * A path timed by a clock rather than stepped by a rate is followed so. Returns
 * the distance it now stands at.
 */
export function seekPath(m: PathState, at: number, distance: number): number {
  if (distance < at) {
    m.segment = 0;
    m.along = 0;
    m.dir = 1;
    m.waiting = 0;
    m.done = false;
    m.pos = [...m.points[0]!];
    at = 0;
  }
  if (distance > at && m.speed > 0) advancePath(m, (distance - at) / m.speed);
  return distance;
}
