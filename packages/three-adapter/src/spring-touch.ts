/**
 * Cloth that gives way to whoever walks into it (the `touch` of a file's spring joints, spring-bones.ts).
 *
 * - A body is an upright capsule from its feet to its top, as wide as the body itself; one that is not round (a crate, a
 *   cow) has a flat middle that it reaches past on every side. It goes along its path since the last step in strides of at
 *   most half of the way to its middle, so whoever runs, or drives, never skips through.
 * - Each stride the cloth's points, the middles of its joints and the flat pieces between two strips are put out of the
 *   bodies the shortest way, and what hangs together is drawn back together: lengths, neighbours, no point further from
 *   its rail than the cloth is long. The pulls go both ways, so a strip that a body holds in front of itself comes tight
 *   over its shoulders and head and slides off behind it. A strip that hangs alone slides round a body; one of a ring is
 *   held in front by its neighbours, and stays so far off that the flat piece beside it clears the body too.
 * - A body that is suddenly in the middle of the cloth (set down there, or the cloth was not looked at when it came)
 *   comes in from the side it stands on, else the strips of a sheet would go out of it on both sides. What hangs from a
 *   place inside the body (a giant under a low rail) cannot get out of it, and hangs there as if nobody were near.
 *
 * It only places points; their speeds, joints' turns and largest angles are the springs' own.
 */
import * as THREE from 'three';

/** Somebody or something cloth gives way to. */
export interface TouchBody {
  /** The same from frame to frame. */
  readonly id: string;
  /** The middle of its feet (m) a frame ago, and now. */
  readonly from: THREE.Vector3;
  readonly to: THREE.Vector3;
  readonly radius: number;
  readonly height: number;
  /** What is not round has a flat middle, which it reaches its radius past on every side (absent: it is an upright capsule). */
  readonly flat?: TouchFlat;
}

/** The flat middle of a body: half its size (m), and how it is turned. */
export interface TouchFlat {
  readonly side: number;
  readonly along: number;
  /** The way it is `along`, as an angle about up from +Z (radians), a frame ago and now. */
  readonly was: number;
  readonly now: number;
}

/** One chain that can be touched, its points in the springs' array from `at` (the first is its fixed end). */
export interface TouchStrip {
  readonly at: number;
  /** Its joints' lengths in the world. */
  readonly length: Float64Array;
  /** How thick it is (m, in the model's units). */
  readonly thick: number;
}

/** Two points held at about their distance (in the model's units). */
export interface TouchLink {
  readonly a: number;
  readonly b: number;
  readonly rest: number;
}

/** How far a body goes in one stride, as a share of the way to its middle: no point can be on its other side before it is met. */
const STRIDE = 0.5;
/** Strides a step at most: past that a body is a shot, and may skip. */
const STRIDES_MOST = 16;
/** Rounds after the last stride: with one more for each joint of the longest strip a pull has come from its end to its rail. */
const ROUNDS = 4;
/** Rounds while nobody is near: nothing pulls it far from how it hangs together. */
const ALONE_ROUNDS = 2;
/** Neighbours of a ring come no closer and get no further apart than this, in their distances at rest (as the springs hold them). */
const LINK_LEAST = 0.6;
const LINK_MOST = 1.2;
/** Along the rail a strip keeps this share of the way to its neighbour: two people who pass each other in a sheet do not wring it round. */
const LINK_ALONG = 0.5;
/** How tall the round top of a body is at most, as a share of its height: that of a person is half a ball, a crate's is flat. */
const DOME_MOST = 0.25;
/** Bodies are taken this share of the way to their middle to one side of their way: one that goes exactly along a sheet passes it on one side, not every strip on another. */
const ASIDE = 0.01;
/** How soon the cloth goes along with a body it lies on (1/s). */
const RUB = 8;
/** What would slide over a body from rest slower than this (m/s²) lies still on it: cloth leaning on somebody who stands comes to rest. */
const RUB_HOLDS = 2;
/** What a body moved goes on this much faster than the body at most (m/s). */
const THROW = 1;
/** A joint met this near to its start (as a share of it) is moved by the joint above; further on it is turned out of a body bit by bit up to twice that. */
const JOINT_START = 0.05;
/** Looks for the way out of a body along one direction at most: each goes as far as the nearest side is. */
const LOOKS = 8;

/** A body as it stands in this stride. */
interface Placed {
  /** Whether it is round: it has no flat middle. */
  round: boolean;
  x: number;
  z: number;
  feet: number;
  /** Where its rounded top begins. */
  neck: number;
  radius: number;
  dome: number;
  /** Half of its flat middle (0: it is round), and that one's turn. */
  side: number;
  along: number;
  cos: number;
  sin: number;
  /** How far its middle is from its nearest side. */
  deep: number;
  /** The way it goes over the ground (0, 0: it stands), and how far it goes in the whole step. */
  wayX: number;
  wayZ: number;
  readonly step: THREE.Vector3;
  /** How far from its path it starts, when it comes in from the side. */
  offX: number;
  offZ: number;
  /** Per strip: whether it hangs from a place in this body (1). */
  readonly held: Uint8Array;
  /** Per joint, by the point at its end: how far off this body it stays, to its side and over its round top. */
  readonly wide: Float64Array;
  readonly tall: Float64Array;
}

export class SpringTouch {
  private readonly longest: number;
  private readonly bodies: Placed[] = [];
  /** Per point: the body that moved it last in this step, by index (-1: none). */
  private readonly hit: Int16Array;
  private by = -1;
  /** Per point: half of how far its neighbours can be from it (in the model's units), and its strip, by index. */
  private readonly gap: Float64Array;
  private readonly strip: Int16Array;
  /** Per link: the way along the rail from its one strip to the other. */
  private readonly rail: Float64Array;
  /** The thickest strip, and the longest way between two neighbours (in the model's units). */
  private readonly thick: number;
  private readonly widest: number;
  private scale = 1;
  /** How far off a body the cloth asked about stays: to its side, and over its round top. */
  private wide = 0;
  private tall = 0;
  /** The way out that the last question found, how far in it was, and how far (squared) over the ground from the flat middle. */
  private goX = 0;
  private goY = 0;
  private goZ = 0;
  private sunk = 0;
  private level = 0;
  /**
   * The piece of cloth asked about, from a body's middle and in its own directions: where it begins, how it goes, and the
   * part of it that is asked about, as shares of it. (In an array, and points by where they are in one: a number given to
   * a function costs more than what it does with it.)
   */
  private readonly piece = new Float64Array(8);
  /** The place on it nearest so far to the body's middle, as a share of it, and how far (squared) it is. */
  private best = 0;
  private least = 0;
  private readonly cuts = new Float64Array(5);
  private readonly place3 = new Float64Array(3);
  private readonly middle = new Float64Array(6);

  /** How far the cloth reaches past its points (in the model's units): its thickness, and half of the way to a neighbour. */
  readonly beside: number;

  /** `x`: the springs' points. */
  constructor(
    private readonly x: Float64Array,
    private readonly strips: readonly TouchStrip[],
    private readonly links: readonly TouchLink[],
  ) {
    this.longest = Math.max(0, ...strips.map((s) => s.length.length));
    this.hit = new Int16Array(x.length / 3);
    this.gap = new Float64Array(x.length / 3);
    this.strip = new Int16Array(x.length / 3);
    this.rail = new Float64Array(links.length * 3);
    strips.forEach((s, i) => this.strip.fill(i, s.at, s.at + s.length.length + 1));
    for (const l of links) for (const p of [l.a, l.b]) this.gap[p] = Math.max(this.gap[p]!, (l.rest * LINK_MOST) / 2);
    this.thick = Math.max(0, ...strips.map((s) => s.thick));
    this.widest = links.reduce((most, l) => Math.max(most, l.rest * LINK_MOST), 0);
    this.beside = this.thick + this.gap.reduce((most, g) => Math.max(most, g), 0);
  }

  /** Put the strips out of the bodies' way over one step, which goes from the share `from` of the frame to `to`. */
  give(bodies: readonly TouchBody[], from: number, to: number, scale: number): void {
    this.scale = scale;
    this.hit.fill(-1);
    this.links.forEach((l, n) => {
      const a = this.strips[this.strip[l.a]!]!.at * 3, b = this.strips[this.strip[l.b]!]!.at * 3;
      for (let c = 0; c < 3; c += 1) this.rail[n * 3 + c] = this.x[b + c]! - this.x[a + c]!;
    });
    while (this.bodies.length < bodies.length) this.bodies.push(this.nobody());
    this.bodies.length = bodies.length;
    let far = 0;
    for (let i = 0; i < bodies.length; i += 1) {
      const b = bodies[i]!, at = this.bodies[i]!;
      this.shape(b, at);
      at.step.subVectors(b.to, b.from).multiplyScalar(to - from);
      this.enter(b, at, from);
      far = Math.max(far, (wayOf(b) * (to - from) + Math.hypot(at.offX, at.offZ)) / at.deep);
    }
    const strides = Math.max(1, Math.min(STRIDES_MOST, Math.ceil(far / STRIDE)));
    const rounds = bodies.length > 0 ? strides + ROUNDS + this.longest : ALONE_ROUNDS;
    for (let n = 1; n <= rounds; n += 1) {
      if (n <= strides) for (let i = 0; i < bodies.length; i += 1) this.place(bodies[i]!, this.bodies[i]!, from + ((to - from) * n) / strides, 1 - n / strides);
      this.out();
      this.hold();
    }
    this.out();
  }

  /** Where joint `k` of strip `s` still lies in a body, its end is moved out of it (its start stays); whether it did. */
  clear(s: number, k: number): boolean {
    const o = (this.strips[s]!.at + k) * 3;
    let moved = false;
    for (this.by = 0; this.by < this.bodies.length; this.by += 1) {
      const b = this.bodies[this.by]!;
      if (b.held[s] === 1) continue;
      this.keep(b, o + 3);
      const t = this.inside(b, this.x, o, o + 3);
      if (t < JOINT_START) continue;
      this.shift(o + 3, turns(t));
      moved = true;
    }
    return moved;
  }

  /** How far the fastest of `bodies` goes in this frame (m). */
  static furthest(bodies: readonly TouchBody[]): number {
    let far = 0;
    for (const b of bodies) far = Math.max(far, wayOf(b));
    return far;
  }

  /**
   * The points' speeds after a step of `h` seconds, as their places at its start (`was`): what a body moved goes along with
   * it more than it slides over it, and goes on no faster than it already went (`before`: its places without the bodies)
   * or than the body by a little.
   */
  carry(was: Float64Array, before: Float64Array, h: number): void {
    const { x, hit } = this;
    const slides = Math.exp(-RUB * h);
    // Who stands throws nothing.
    let throws = 0;
    for (const b of this.bodies) throws = Math.max(throws, b.step.length());
    throws = Math.min(throws, THROW * h);
    for (const s of this.strips) {
      for (let k = s.at + 1; k <= s.at + s.length.length; k += 1) {
        const i = k * 3;
        const b = hit[k]! < 0 ? null : this.bodies[hit[k]!]!.step;
        let dx = x[i]! - was[i]!, dy = x[i + 1]! - was[i + 1]!, dz = x[i + 2]! - was[i + 2]!;
        if (b !== null) {
          dx -= b.x; dy -= b.y; dz -= b.z;
          if (Math.hypot(dx, dy, dz) < RUB_HOLDS * h * h) {
            x[i]! -= dx; x[i + 1]! -= dy; x[i + 2]! -= dz;
            dx = dy = dz = 0;
          }
          dx = b.x + dx * slides; dy = b.y + dy * slides; dz = b.z + dz * slides;
        }
        const fx = before[i]! - was[i]!, fy = before[i + 1]! - was[i + 1]!, fz = before[i + 2]! - was[i + 2]!;
        const most = Math.max((b === null ? 0 : b.length()) + throws, Math.sqrt(fx * fx + fy * fy + fz * fz));
        const less = Math.min(1, most / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1));
        was[i] = x[i]! - dx * less; was[i + 1] = x[i + 1]! - dy * less; was[i + 2] = x[i + 2]! - dz * less;
      }
    }
  }

  private nobody(): Placed {
    const points = this.x.length / 3;
    return { round: true, x: 0, z: 0, feet: 0, neck: 0, radius: 0, dome: 0, side: 0, along: 0, cos: 1, sin: 0, deep: 0, wayX: 0, wayZ: 0, step: new THREE.Vector3(), offX: 0, offZ: 0, held: new Uint8Array(this.strips.length), wide: new Float64Array(points), tall: new Float64Array(points) };
  }

  /** What stays the same of a body over a step. A joint stays off it by its thickness, and so far that the flat cloth between it and its neighbours does not cut into the body. */
  private shape(b: TouchBody, at: Placed): void {
    const wayX = b.to.x - b.from.x, wayZ = b.to.z - b.from.z;
    const way = Math.hypot(wayX, wayZ) || 1;
    at.wayX = wayX / way;
    at.wayZ = wayZ / way;
    at.radius = b.radius;
    at.dome = Math.min(b.radius, b.height * DOME_MOST);
    at.side = b.flat?.side ?? 0;
    at.along = b.flat?.along ?? 0;
    at.round = at.side === 0 && at.along === 0;
    at.deep = b.radius + Math.min(at.side, at.along);
    for (const s of this.strips) {
      const wide = at.radius + s.thick * this.scale, tall = at.dome + s.thick * this.scale;
      for (let i = s.at + 1; i <= s.at + s.length.length; i += 1) {
        const gap = this.gap[i]! * this.scale;
        at.wide[i] = Math.sqrt(wide * wide + gap * gap);
        at.tall[i] = Math.sqrt(tall * tall + gap * gap);
      }
    }
  }

  /** Body `b` as it stands at the share `t` of the frame, `off` of its way in from the side still before it. */
  private place(b: TouchBody, at: Placed, t: number, off: number): void {
    const aside = ASIDE * at.deep;
    at.x = b.from.x + (b.to.x - b.from.x) * t + at.offX * off - at.wayZ * aside;
    at.z = b.from.z + (b.to.z - b.from.z) * t + at.offZ * off + at.wayX * aside;
    at.feet = b.from.y + (b.to.y - b.from.y) * t;
    at.neck = at.feet + b.height - at.dome;
    if (!at.round) {
      const turn = b.flat!.was + (b.flat!.now - b.flat!.was) * t;
      at.cos = Math.cos(turn);
      at.sin = Math.sin(turn);
    }
    const { held, wide, tall } = at;
    for (let n = 0; n < this.strips.length; n += 1) {
      const s = this.strips[n]!, o = s.at * 3, i = s.at + 1;
      // A place in the body itself (a giant under a low rail): nothing that hangs from it can get out, so it hangs where it would.
      this.wide = at.radius;
      this.tall = at.dome;
      held[n] = this.wayOut(at, this.x, o) ? 1 : 0;
      // The first joint can stay no further off than the place it hangs on is.
      const gap = this.gap[i]! * this.scale;
      this.wide = Math.sqrt((at.radius + s.thick * this.scale) ** 2 + gap * gap);
      this.tall = Math.sqrt((at.dome + s.thick * this.scale) ** 2 + gap * gap);
      const less = this.wayOut(at, this.x, o) ? 1 - this.sunk / this.wide : 1;
      wide[i] = this.wide * less;
      tall[i] = this.tall * less;
    }
  }

  /** The joint with its end at `i` is what is asked about next. */
  private keep(at: Placed, i: number): void {
    this.wide = at.wide[i / 3]!;
    this.tall = at.tall[i / 3]!;
  }

  /** A body the cloth lies deep in already, as it never does behind one that walked in: it starts beside the cloth, on the side of it where its middle is. */
  private enter(b: TouchBody, at: Placed, t: number): void {
    at.offX = at.offZ = 0;
    this.place(b, at, t, 0);
    const { x, place3: p } = this;
    let least = Number.POSITIVE_INFINITY, inX = 0, inY = 0, inZ = 0, dirX = 0, dirZ = 0, wide = 0, tall = 0;
    const near = (o: number, i: number): void => {
      if (!this.stands(at, x, o, i)) return;
      this.nearest(at);
      for (let c = 0; c < 3; c += 1) p[c] = x[o + c]! + (x[i + c]! - x[o + c]!) * this.best;
      const px = p[0]! - at.x, pz = p[2]! - at.z;
      const far = px * px + pz * pz;
      if (far >= least || !this.wayOut(at, p, 0) || this.sunk <= this.wide - at.radius + (1 - STRIDE) * at.deep) return;
      least = far;
      ({ wide, tall } = this);
      inX = p[0]!;
      inY = p[1]!;
      inZ = p[2]!;
      dirX = px;
      dirZ = pz;
      if (Math.hypot(dirX, dirZ) > 1e-3 * at.deep) return;
      // Its middle is right in the cloth: ahead of it, or square to what lies there.
      dirX = at.wayX !== 0 || at.wayZ !== 0 ? at.wayX : x[o + 2]! - x[i + 2]!;
      dirZ = at.wayX !== 0 || at.wayZ !== 0 ? at.wayZ : x[i]! - x[o]!;
    };
    this.strips.forEach((s, n) => {
      if (at.held[n] === 1) return;
      for (let k = 0; k < s.length.length; k += 1) {
        const o = (s.at + k) * 3;
        this.keep(at, o + 3);
        near(o, o + 3);
      }
    });
    this.wide = at.radius;
    this.tall = at.dome;
    for (const l of this.links) if (this.free(at, l)) near(l.a * 3, l.b * 3);
    const level = Math.hypot(dirX, dirZ);
    if (level < 1e-9) return;
    dirX /= level;
    dirZ /= level;
    this.wide = wide;
    this.tall = tall;
    let back = 0;
    p[1] = inY;
    for (let n = 0; n < LOOKS; n += 1) {
      p[0] = inX + dirX * back;
      p[2] = inZ + dirZ * back;
      if (!this.wayOut(at, p, 0)) break;
      back += this.sunk;
    }
    at.offX = -dirX * back;
    at.offZ = -dirZ * back;
  }

  /** Whether neither of the strips a link is between is held. */
  private free(at: Placed, { a, b }: TouchLink): boolean {
    return at.held[this.strip[a]!] === 0 && at.held[this.strip[b]!] === 0;
  }

  /** Out of the bodies. */
  private out(): void {
    const { x } = this;
    for (this.by = 0; this.by < this.bodies.length; this.by += 1) {
      const b = this.bodies[this.by]!;
      for (let n = 0; n < this.strips.length; n += 1) {
        if (b.held[n] === 1) continue;
        const s = this.strips[n]!, first = s.at * 3, end = first + s.length.length * 3;
        for (let i = first + 3; i <= end; i += 3) {
          this.keep(b, i);
          if (this.wayOut(b, x, i)) this.shift(i, 1);
        }
        for (let i = first + 3; i <= end; i += 3) {
          this.keep(b, i);
          const t = this.inside(b, x, i - 3, i);
          if (t < JOINT_START) continue;
          if (i === first + 3) this.shift(i, turns(t));
          else this.lever(i - 3, i, t);
        }
      }
      this.whole(b);
    }
  }

  /**
   * The flat pieces between two strips go out of a body as well, at their joints and halfway up: a sheet that is pulled
   * tight over somebody's head does not part there, its strips each on another side of it.
   */
  private whole(b: Placed): void {
    const { x, middle } = this;
    this.wide = b.radius + this.thick * this.scale;
    this.tall = b.dome + this.thick * this.scale;
    // Further off than this none of a piece that begins here can be in it.
    const far = (this.wide + Math.hypot(b.side, b.along) + this.widest * this.scale) ** 2;
    for (const link of this.links) {
      const o = link.a * 3, i = link.b * 3;
      const ax = x[o]! - b.x, az = x[o + 2]! - b.z, ux = x[o - 3]! - b.x, uz = x[o - 1]! - b.z;
      if ((ax * ax + az * az > far && ux * ux + uz * uz > far) || !this.free(b, link)) continue;
      const t = this.over(b, x, o, i);
      if (t >= 0) this.lever(o, i, t);
      for (let c = 0; c < 3; c += 1) {
        middle[c] = (x[o - 3 + c]! + x[o + c]!) / 2;
        middle[3 + c] = (x[i - 3 + c]! + x[i + c]!) / 2;
      }
      const half = this.over(b, middle, 0, 3);
      if (half < 0) continue;
      this.lever(o, i, half);
      if (link.a - 1 > this.strips[this.strip[link.a]!]!.at) this.lever(o - 3, i - 3, half);
    }
  }

  /** As {@link inside}, with the way out over a body's top where that is nearer. */
  private over(b: Placed, x: Float64Array, o: number, i: number): number {
    const t = this.inside(b, x, o, i);
    if (t < 0) return t;
    const up = b.neck + this.tall * Math.sqrt(Math.max(0, 1 - this.level / (this.wide * this.wide))) - (x[o + 1]! + (x[i + 1]! - x[o + 1]!) * t);
    if (up < Math.hypot(this.goX, this.goY, this.goZ)) {
      this.goX = this.goZ = 0;
      this.goY = up;
    }
    return t;
  }

  /** What hangs together drawn together again: neighbours at about their distance and in their order, joints at their length. */
  private hold(): void {
    const { x, links, rail } = this;
    for (let n = 0; n < links.length; n += 1) {
      const l = links[n]!;
      const a = l.a * 3, b = l.b * 3;
      let dx = x[b]! - x[a]!, dy = x[b + 1]! - x[a + 1]!, dz = x[b + 2]! - x[a + 2]!;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < 1e-18) continue;
      const rest = l.rest * this.scale;
      const lo = rest * LINK_LEAST, hi = rest * LINK_MOST;
      if (d2 < lo * lo || d2 > hi * hi) {
        const d = Math.sqrt(d2);
        const want = d < lo ? lo : hi;
        const go = (0.5 * (want - d)) / d;
        x[a]! -= dx * go; x[a + 1]! -= dy * go; x[a + 2]! -= dz * go;
        x[b]! += dx * go; x[b + 1]! += dy * go; x[b + 2]! += dz * go;
        const k = want / d;
        dx *= k; dy *= k; dz *= k;
      }
      const rx = rail[n * 3]!, ry = rail[n * 3 + 1]!, rz = rail[n * 3 + 2]!;
      const apart = rx * rx + ry * ry + rz * rz, along = dx * rx + dy * ry + dz * rz;
      if (along >= apart * LINK_ALONG) continue;
      const more = 0.5 * (LINK_ALONG - along / apart);
      x[a]! -= rx * more; x[a + 1]! -= ry * more; x[a + 2]! -= rz * more;
      x[b]! += rx * more; x[b + 1]! += ry * more; x[b + 2]! += rz * more;
    }
    for (const s of this.strips) this.together(s);
  }

  /** A strip's points no further from its fixed end than it is long, and each joint at its length. */
  private together({ at, length }: TouchStrip): void {
    const { x } = this;
    const r = at * 3;
    const rx = x[r]!, ry = x[r + 1]!, rz = x[r + 2]!;
    let reach = 0;
    for (let k = 0; k < length.length; k += 1) {
      const i = r + (k + 1) * 3;
      reach += length[k]!;
      const dx = x[i]! - rx, dy = x[i + 1]! - ry, dz = x[i + 2]! - rz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= reach * reach) continue;
      const less = reach / Math.sqrt(d2);
      x[i] = rx + dx * less; x[i + 1] = ry + dy * less; x[i + 2] = rz + dz * less;
    }
    for (let k = 0; k < length.length; k += 1) {
      const o = r + k * 3, i = o + 3;
      const dx = x[i]! - x[o]!, dy = x[i + 1]! - x[o + 1]!, dz = x[i + 2]! - x[o + 2]!;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9;
      const more = (length[k]! - d) / d;
      const end = k === 0 ? more : more / 2;
      x[i]! += dx * end; x[i + 1]! += dy * end; x[i + 2]! += dz * end;
      if (k === 0) continue;
      x[o]! -= dx * end; x[o + 1]! -= dy * end; x[o + 2]! -= dz * end;
    }
  }

  private shift(i: number, by: number): void {
    const { x } = this;
    this.hit[i / 3] = this.by;
    x[i]! += this.goX * by;
    x[i + 1]! += this.goY * by;
    x[i + 2]! += this.goZ * by;
  }

  /** The place at the share `t` between two points goes the way out, each moved as much as it carries of it. */
  private lever(a: number, b: number, t: number): void {
    const whole = t * t + (1 - t) * (1 - t);
    this.shift(a, (1 - t) / whole);
    this.shift(b, t / whole);
  }

  /**
   * Where the cloth from the place `o` of `x` to the place `i` lies in a body, as a share of the way (-1: it does not): the
   * place on it nearest to the body's middle, which goes from its feet up to where its top is round. The way out is `go`.
   */
  private inside(at: Placed, x: Float64Array, o: number, i: number): number {
    if (!this.stands(at, x, o, i)) return -1;
    if (at.round) this.nearest(at);
    else this.past(at);
    if (this.least >= this.wide * this.wide) return -1;
    const { place3: p, best } = this;
    p[0] = x[o]! + (x[i]! - x[o]!) * best;
    p[1] = x[o + 1]! + (x[i + 1]! - x[o + 1]!) * best;
    p[2] = x[o + 2]! + (x[i + 2]! - x[o + 2]!) * best;
    return this.wayOut(at, p, 0) ? best : -1;
  }

  /** The cloth from `o` to `i` as a `piece` from a body's middle, what of it stands no lower than the body's feet; whether any does that is not over its top. */
  private stands(at: Placed, x: Float64Array, o: number, i: number): boolean {
    const { piece } = this;
    const y = x[o + 1]!, ey = x[i + 1]! - y, low = Math.min(y, y + ey);
    if (low >= at.neck + this.tall) return false;
    let lo = 0, hi = 1;
    if (low < at.feet) {
      if (Math.abs(ey) < 1e-9 || Math.max(y, y + ey) < at.feet) return false;
      if (ey < 0) hi = (at.feet - y) / ey;
      else lo = (at.feet - y) / ey;
    }
    piece[0] = x[o]! - at.x;
    piece[1] = y;
    piece[2] = x[o + 2]! - at.z;
    piece[3] = x[i]! - x[o]!;
    piece[4] = ey;
    piece[5] = x[i + 2]! - x[o + 2]!;
    piece[6] = lo;
    piece[7] = hi;
    this.least = Number.POSITIVE_INFINITY;
    return true;
  }

  /**
   * The place on the `piece` nearest to a flat middle. Beside that middle it is as far as from its edge, so from one of
   * the edges' lines to the next the piece goes past something round.
   */
  private past(at: Placed): void {
    const { cuts, piece } = this;
    const { cos, sin, side, along } = at;
    const u = piece[0]! * cos - piece[2]! * sin, v = piece[0]! * sin + piece[2]! * cos;
    const eu = piece[3]! * cos - piece[5]! * sin, ev = piece[3]! * sin + piece[5]! * cos;
    const lo = piece[6]!, hi = piece[7]!;
    // Where it crosses those lines, in order.
    let n = 0;
    for (let e = 0; e < 4; e += 1) {
      const edge = e < 2 ? side : along;
      if (edge === 0) continue;
      const t = ((e % 2 === 0 ? -edge : edge) - (e < 2 ? u : v)) / (e < 2 ? eu : ev);
      if (!(t > lo && t < hi)) continue;
      let k = n;
      for (; k > 0 && cuts[k - 1]! > t; k -= 1) cuts[k] = cuts[k - 1]!;
      cuts[k] = t;
      n += 1;
    }
    cuts[n] = hi;
    let from = lo;
    for (let k = 0; k <= n; k += 1) {
      const to = cuts[k]!, m = (from + to) / 2;
      const mu = u + eu * m, mv = v + ev * m;
      const besideU = Math.abs(mu) > side, besideV = Math.abs(mv) > along;
      piece[0] = besideU ? u - Math.sign(mu) * side : 0;
      piece[2] = besideV ? v - Math.sign(mv) * along : 0;
      piece[3] = besideU ? eu : 0;
      piece[5] = besideV ? ev : 0;
      piece[6] = from;
      piece[7] = to;
      this.nearest(at);
      from = to;
    }
  }

  /** The place on the `piece` nearest to a round body's middle line, if it is nearer than `least`. */
  private nearest(at: Placed): void {
    const { piece } = this;
    const ax = piece[0]!, ay = piece[1]!, az = piece[2]!, ex = piece[3]!, ey = piece[4]!, ez = piece[5]!, lo = piece[6]!, hi = piece[7]!;
    const flat = ex * ex + ez * ez, level = ax * ex + az * ez;
    const rises = ey > 0 || Math.abs(ey) < 1e-9;
    const neck = Math.abs(ey) < 1e-9 ? (ay <= at.neck ? 2 : -1) : (at.neck - ay) / ey;
    // Below the neck: before it on what rises, after it on what falls.
    const low = rises ? lo : Math.max(lo, neck), high = rises ? Math.min(hi, neck) : hi;
    if (low <= high) {
      const t = flat < 1e-9 ? (low + high) / 2 : Math.min(high, Math.max(low, -level / flat));
      const dx = ax + ex * t, dz = az + ez * t;
      const apart = dx * dx + dz * dz;
      if (apart < this.least) {
        this.least = apart;
        this.best = t;
      }
    }
    const from = rises ? Math.max(lo, neck) : lo, to = rises ? hi : Math.min(hi, neck);
    if (from >= to) return;
    // Beside its round top, which is as high as the body is wide when up and down are taken so much larger.
    const up = this.wide / this.tall;
    const uy = (ay - at.neck) * up, vy = ey * up;
    const all = flat + vy * vy;
    const t = all < 1e-12 ? from : Math.min(to, Math.max(from, -(level + uy * vy) / all));
    const dx = ax + ex * t, dy = uy + vy * t, dz = az + ez * t;
    const apart = dx * dx + dy * dy + dz * dz;
    if (apart >= this.least) return;
    this.least = apart;
    this.best = t;
  }

  /** Whether the place `i` of `x` lies in a body; the shortest way out is `go`. */
  private wayOut(at: Placed, x: Float64Array, i: number): boolean {
    const y = x[i + 1]!;
    if (y < at.feet) return false;
    const { wide, tall } = this;
    const dx = x[i]! - at.x, dz = x[i + 2]! - at.z;
    const up = wide / tall;
    const high = Math.max(0, y - at.neck) * up;
    if (!at.round) return this.wayOutOfFlat(at, dx, y, dz);
    const level = dx * dx + dz * dz, apart = level + high * high;
    if (apart >= wide * wide) return false;
    this.level = level;
    const near = Math.sqrt(apart);
    if (near < 1e-3 * wide) {
      // Dead in the middle: ahead of the body, or anywhere.
      this.sunk = wide;
      this.goX = (at.wayX !== 0 || at.wayZ !== 0 ? at.wayX : 1) * wide;
      this.goY = 0;
      this.goZ = at.wayZ * wide;
      return true;
    }
    const more = wide / near - 1;
    this.sunk = wide - near;
    this.goX = dx * more;
    this.goY = (high * more) / up;
    this.goZ = dz * more;
    return true;
  }

  /** The same for a body with a flat middle, the place at (dx, dz) from it and at the height y. */
  private wayOutOfFlat({ side, along, cos, sin, neck }: Placed, dx: number, y: number, dz: number): boolean {
    const { wide, tall } = this;
    const up = wide / tall;
    const high = Math.max(0, y - neck) * up;
    const u = dx * cos - dz * sin, v = dx * sin + dz * cos;
    const pu = Math.sign(u) * Math.max(0, Math.abs(u) - side), pv = Math.sign(v) * Math.max(0, Math.abs(v) - along);
    const level = pu * pu + pv * pv, apart = level + high * high;
    if (apart >= wide * wide) return false;
    this.level = level;
    const near = Math.sqrt(apart);
    if (near >= 1e-3 * wide) {
      const more = wide / near - 1;
      this.sunk = wide - near;
      this.goX = (pu * cos + pv * sin) * more;
      this.goY = (high * more) / up;
      this.goZ = (pv * cos - pu * sin) * more;
      return true;
    }
    // In its middle: out through the nearest side of it, or over it.
    const beside = side - Math.abs(u) + wide, ahead = along - Math.abs(v) + wide, over = neck - y + tall;
    this.sunk = Math.min(beside, ahead, over);
    this.goX = this.goY = this.goZ = 0;
    if (over <= this.sunk) {
      this.goY = over;
      return true;
    }
    const gu = beside <= ahead ? (u < 0 ? -beside : beside) : 0, gv = beside <= ahead ? 0 : v < 0 ? -ahead : ahead;
    this.goX = gu * cos + gv * sin;
    this.goZ = gv * cos - gu * sin;
    return true;
  }
}

/** How much further a joint's end goes than the place at the share `t` of it that is put out of a body. */
function turns(t: number): number {
  return Math.min(1, t / JOINT_START - 1) / t;
}

/** How far the part of a body that goes furthest goes in a frame (m): on its way, and as it turns. */
function wayOf({ from, to, flat }: TouchBody): number {
  return from.distanceTo(to) + (flat === undefined ? 0 : Math.abs(flat.now - flat.was) * Math.max(flat.side, flat.along));
}
