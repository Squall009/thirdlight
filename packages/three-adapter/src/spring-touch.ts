/**
 * Cloth that gives way to whoever walks into it (the `touch` of a file's spring joints, spring-bones.ts).
 *
 * - A body is an upright capsule from its feet to its top, as wide as the body itself. It goes along its path since the
 *   last step in strides of at most half its radius, so whoever runs, or drives, never skips through.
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

/** How far a body goes in one stride, in its radii: no point can be on its other side before it is met. */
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
/** How tall the round top of a body is at most, as a share of its height: that of a person is half a ball, a crate's is flat. */
const DOME_MOST = 0.25;
/** Bodies are taken this share of their radius to one side of their way: one that goes exactly along a sheet passes it on one side, not every strip on another. */
const ASIDE = 0.01;
/** How soon the cloth goes along with a body it lies on (1/s). */
const RUB = 8;
/** What would slide over a body from rest slower than this (m/s²) lies still on it: cloth leaning on somebody who stands comes to rest. */
const RUB_HOLDS = 2;
/** What a body moved goes on this much faster than the body at most (m/s). */
const THROW = 1;
/** A joint met this near to its start (as a share of it) is moved by the joint above. */
const JOINT_START = 0.05;

/** A body as it stands in this stride. */
interface Placed {
  x: number;
  z: number;
  feet: number;
  /** Where its rounded top begins. */
  neck: number;
  radius: number;
  dome: number;
  /** The way it goes over the ground (0, 0: it stands), and how far it goes in the whole step. */
  wayX: number;
  wayZ: number;
  readonly step: THREE.Vector3;
  /** How far from its path it starts, when it comes in from the side. */
  offX: number;
  offZ: number;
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
  /** Per strip: whether it hangs from a place in the body asked about (1). */
  private readonly held: Uint8Array;
  /** The thickest strip (in the model's units). */
  private readonly thick: number;
  /** The middles of two neighbours' joints (scratch). */
  private readonly middle = new Float64Array(6);
  private scale = 1;
  /** How far off a body the strip asked about stays: to its side, and over its round top. */
  private wide = 0;
  private tall = 0;
  /** The way out that the last question found, and how far (squared) it was from the body's middle line. */
  private goX = 0;
  private goY = 0;
  private goZ = 0;
  private apart = 0;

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
    strips.forEach((s, i) => this.strip.fill(i, s.at, s.at + s.length.length + 1));
    this.held = new Uint8Array(strips.length);
    for (const l of links) for (const p of [l.a, l.b]) this.gap[p] = Math.max(this.gap[p]!, (l.rest * LINK_MOST) / 2);
    this.thick = Math.max(0, ...strips.map((s) => s.thick));
    this.beside = this.thick + this.gap.reduce((most, g) => Math.max(most, g), 0);
  }

  /** Put the strips out of the bodies' way over one step, which goes from the share `from` of the frame to `to`. */
  give(bodies: readonly TouchBody[], from: number, to: number, scale: number): void {
    this.scale = scale;
    this.hit.fill(-1);
    while (this.bodies.length < bodies.length) this.bodies.push({ x: 0, z: 0, feet: 0, neck: 0, radius: 0, dome: 0, wayX: 0, wayZ: 0, step: new THREE.Vector3(), offX: 0, offZ: 0 });
    this.bodies.length = bodies.length;
    let far = 0;
    for (let i = 0; i < bodies.length; i += 1) {
      const b = bodies[i]!, at = this.bodies[i]!;
      const wayX = b.to.x - b.from.x, wayZ = b.to.z - b.from.z;
      const way = Math.hypot(wayX, wayZ) || 1;
      at.radius = b.radius;
      at.dome = Math.min(b.radius, b.height * DOME_MOST);
      at.wayX = wayX / way;
      at.wayZ = wayZ / way;
      at.step.subVectors(b.to, b.from).multiplyScalar(to - from);
      this.enter(b, at, from);
      far = Math.max(far, (b.from.distanceTo(b.to) * (to - from) + Math.hypot(at.offX, at.offZ)) / b.radius);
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
    const strip = this.strips[s]!;
    const o = (strip.at + k) * 3;
    let moved = false;
    for (this.by = 0; this.by < this.bodies.length; this.by += 1) {
      const b = this.bodies[this.by]!;
      if (this.fixedIn(b, strip)) continue;
      this.keep(b, strip, k);
      const t = this.inside(b, o, o + 3);
      if (t < JOINT_START) continue;
      this.shift(o + 3, 1 / t);
      moved = true;
    }
    return moved;
  }

  /** How far the fastest of `bodies` goes in this frame (m). */
  static furthest(bodies: readonly TouchBody[]): number {
    let far = 0;
    for (const b of bodies) far = Math.max(far, b.from.distanceTo(b.to));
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
        const most = Math.max((b === null ? 0 : b.length()) + throws, Math.hypot(before[i]! - was[i]!, before[i + 1]! - was[i + 1]!, before[i + 2]! - was[i + 2]!));
        const less = Math.min(1, most / (Math.hypot(dx, dy, dz) || 1));
        was[i] = x[i]! - dx * less; was[i + 1] = x[i + 1]! - dy * less; was[i + 2] = x[i + 2]! - dz * less;
      }
    }
  }

  /** Body `b` as it stands at the share `t` of the frame, `off` of its way in from the side still before it. */
  private place(b: TouchBody, at: Placed, t: number, off: number): void {
    const aside = ASIDE * b.radius;
    at.x = b.from.x + (b.to.x - b.from.x) * t + at.offX * off - at.wayZ * aside;
    at.z = b.from.z + (b.to.z - b.from.z) * t + at.offZ * off + at.wayX * aside;
    at.feet = b.from.y + (b.to.y - b.from.y) * t;
    at.neck = at.feet + b.height - at.dome;
  }

  /** A body the cloth lies deep in already, as it never does behind one that walked in: it starts beside the cloth, on the side of it where its middle is. */
  private enter(b: TouchBody, at: Placed, t: number): void {
    at.offX = at.offZ = 0;
    this.place(b, at, t, 0);
    const { x } = this;
    let least = (STRIDE * at.radius) ** 2, dirX = 0, dirZ = 0, wide = 0;
    const near = (o: number, i: number): void => {
      const s = this.inside(at, o, i);
      if (s < 0 || this.apart >= least) return;
      least = this.apart;
      wide = this.wide;
      dirX = x[o]! + (x[i]! - x[o]!) * s - at.x;
      dirZ = x[o + 2]! + (x[i + 2]! - x[o + 2]!) * s - at.z;
      if (Math.hypot(dirX, dirZ) > 1e-3 * at.radius) return;
      // Its middle is right in the cloth: ahead of it, or square to what lies there.
      dirX = at.wayX !== 0 || at.wayZ !== 0 ? at.wayX : x[o + 2]! - x[i + 2]!;
      dirZ = at.wayX !== 0 || at.wayZ !== 0 ? at.wayZ : x[i]! - x[o]!;
    };
    for (const s of this.strips) {
      if (this.fixedIn(at, s)) continue;
      for (let k = 0; k < s.length.length; k += 1) {
        this.keep(at, s, k);
        near((s.at + k) * 3, (s.at + k + 1) * 3);
      }
    }
    this.wide = at.radius;
    this.tall = at.dome;
    for (const l of this.links) near(l.a * 3, l.b * 3);
    const level = Math.hypot(dirX, dirZ);
    if (level < 1e-9) return;
    const back = wide - Math.sqrt(least);
    at.offX = (-dirX / level) * back;
    at.offZ = (-dirZ / level) * back;
  }

  /** Whether the place a strip hangs on lies in the body itself (a giant under a low rail): nothing of it can get out, so it hangs where it would. */
  private fixedIn(at: Placed, s: TouchStrip): boolean {
    const { x } = this;
    const i = s.at * 3;
    this.wide = at.radius;
    this.tall = at.dome;
    return this.wayOut(at, x[i]! - at.x, x[i + 1]!, x[i + 2]! - at.z);
  }

  /** Joint `k` of a strip is what is asked about next: it stays off a body by its thickness, and so far that the flat cloth between it and its neighbours does not cut into the body. */
  private keep(at: Placed, s: TouchStrip, k: number): void {
    const gap = this.gap[s.at + k + 1]! * this.scale;
    const wide = at.radius + s.thick * this.scale, tall = at.dome + s.thick * this.scale;
    this.wide = Math.sqrt(wide * wide + gap * gap);
    this.tall = Math.sqrt(tall * tall + gap * gap);
  }

  /** Out of the bodies. */
  private out(): void {
    const { x } = this;
    for (this.by = 0; this.by < this.bodies.length; this.by += 1) {
      const b = this.bodies[this.by]!;
      for (let n = 0; n < this.strips.length; n += 1) {
        const s = this.strips[n]!;
        if ((this.held[n] = this.fixedIn(b, s) ? 1 : 0) === 1) continue;
        const first = s.at * 3;
        for (let k = 0; k < s.length.length; k += 1) {
          const i = first + (k + 1) * 3;
          this.keep(b, s, k);
          if (this.wayOut(b, x[i]! - b.x, x[i + 1]!, x[i + 2]! - b.z)) this.shift(i, 1);
        }
        for (let k = 0; k < s.length.length; k += 1) {
          const o = first + k * 3;
          this.keep(b, s, k);
          const t = this.inside(b, o, o + 3);
          if (t < JOINT_START) continue;
          if (k === 0) this.shift(o + 3, 1 / t);
          else this.lever(o, o + 3, t);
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
    for (const { a, b: other } of this.links) {
      const s = this.strip[a]!;
      if (this.held[s] === 1 || this.held[this.strip[other]!] === 1) continue;
      const o = a * 3, i = other * 3;
      const t = this.over(b, o, i, x);
      if (t >= 0) this.lever(o, i, t);
      for (let c = 0; c < 3; c += 1) {
        middle[c] = (x[o - 3 + c]! + x[o + c]!) / 2;
        middle[3 + c] = (x[i - 3 + c]! + x[i + c]!) / 2;
      }
      const half = this.over(b, 0, 3, middle);
      if (half < 0) continue;
      this.lever(o, i, half);
      if (a - 1 > this.strips[s]!.at) this.lever(o - 3, i - 3, half);
    }
  }

  /** As {@link inside}, with the way out over a body's top where that is nearer. */
  private over(b: Placed, o: number, i: number, x: Float64Array): number {
    const t = this.inside(b, o, i, x);
    if (t < 0) return t;
    const dx = x[o]! + (x[i]! - x[o]!) * t - b.x, y = x[o + 1]! + (x[i + 1]! - x[o + 1]!) * t, dz = x[o + 2]! + (x[i + 2]! - x[o + 2]!) * t - b.z;
    const up = b.neck + this.tall * Math.sqrt(Math.max(0, 1 - (dx * dx + dz * dz) / (this.wide * this.wide))) - y;
    if (up < Math.hypot(this.goX, this.goY, this.goZ)) {
      this.goX = this.goZ = 0;
      this.goY = up;
    }
    return t;
  }

  /** What hangs together drawn together again: neighbours at about their distance, joints at their length. */
  private hold(): void {
    const { x } = this;
    for (const l of this.links) {
      const a = l.a * 3, b = l.b * 3;
      const dx = x[b]! - x[a]!, dy = x[b + 1]! - x[a + 1]!, dz = x[b + 2]! - x[a + 2]!;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 1e-9) continue;
      const rest = l.rest * this.scale;
      const want = Math.min(rest * LINK_MOST, Math.max(rest * LINK_LEAST, d));
      if (want === d) continue;
      const go = (0.5 * (want - d)) / d;
      x[a]! -= dx * go; x[a + 1]! -= dy * go; x[a + 2]! -= dz * go;
      x[b]! += dx * go; x[b + 1]! += dy * go; x[b + 2]! += dz * go;
    }
    for (const s of this.strips) this.together(s);
  }

  /** A strip's points no further from its fixed end than it is long, and each joint at its length. */
  private together({ at, length }: TouchStrip): void {
    const { x } = this;
    const r = at * 3;
    let reach = 0;
    for (let k = 0; k < length.length; k += 1) {
      const i = r + (k + 1) * 3;
      reach += length[k]!;
      const dx = x[i]! - x[r]!, dy = x[i + 1]! - x[r + 1]!, dz = x[i + 2]! - x[r + 2]!;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d <= reach) continue;
      const less = reach / d;
      x[i] = x[r]! + dx * less; x[i + 1] = x[r + 1]! + dy * less; x[i + 2] = x[r + 2]! + dz * less;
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
   * Where the cloth from point `o` to point `i` lies in a body, as a share of the way (-1: it does not): the place on it
   * nearest to the body's middle line, which goes from its feet up to where its top is round. The way out is `go`.
   */
  private inside(at: Placed, o: number, i: number, x = this.x): number {
    const ax = x[o]! - at.x, ay = x[o + 1]!, az = x[o + 2]! - at.z;
    const ex = x[i]! - x[o]!, ey = x[i + 1]! - ay, ez = x[i + 2]! - x[o + 2]!;
    // What of it is above the feet, and of that what is beside the body and what is beside its round top.
    let lo = 0, hi = 1;
    if (ay < at.feet || ay + ey < at.feet) {
      if (Math.abs(ey) < 1e-9 || Math.max(ay, ay + ey) < at.feet) return -1;
      const cut = (at.feet - ay) / ey;
      if (ey < 0) hi = cut;
      else lo = cut;
    }
    const up = this.wide / this.tall;
    const flat = ex * ex + ez * ez, level = ax * ex + az * ez;
    const rises = ey > 0 || Math.abs(ey) < 1e-9;
    const neck = Math.abs(ey) < 1e-9 ? (ay <= at.neck ? 2 : -1) : (at.neck - ay) / ey;
    let best = 0, least = Number.POSITIVE_INFINITY;
    // Below the neck: before it on what rises, after it on what falls.
    const low = rises ? lo : Math.max(lo, neck), high = rises ? Math.min(hi, neck) : hi;
    if (low <= high) {
      const t = flat < 1e-9 ? (low + high) / 2 : Math.min(high, Math.max(low, -level / flat));
      const dx = ax + ex * t, dz = az + ez * t;
      least = dx * dx + dz * dz;
      best = t;
    }
    const from = rises ? Math.max(lo, neck) : lo, to = rises ? hi : Math.min(hi, neck);
    if (from < to) {
      const uy = (ay - at.neck) * up, vy = ey * up;
      const all = flat + vy * vy;
      const t = all < 1e-12 ? from : Math.min(to, Math.max(from, -(level + uy * vy) / all));
      const dx = ax + ex * t, dy = uy + vy * t, dz = az + ez * t;
      if (dx * dx + dy * dy + dz * dz < least) best = t;
    }
    return this.wayOut(at, ax + ex * best, ay + ey * best, az + ez * best) ? best : -1;
  }

  /** Whether cloth at (dx, y, dz) from a body's middle, y in the world, lies in it; the shortest way out is `go`. */
  private wayOut(at: Placed, dx: number, y: number, dz: number): boolean {
    if (y < at.feet) return false;
    const { wide } = this;
    const up = wide / this.tall;
    const high = Math.max(0, y - at.neck) * up;
    const apart = (this.apart = dx * dx + dz * dz + high * high);
    if (apart >= wide * wide) return false;
    const near = Math.sqrt(apart);
    if (near < 1e-3 * wide) {
      // Dead in the middle: ahead of the body, or anywhere.
      this.goX = (at.wayX !== 0 || at.wayZ !== 0 ? at.wayX : 1) * wide;
      this.goY = 0;
      this.goZ = at.wayZ * wide;
      return true;
    }
    const more = wide / near - 1;
    this.goX = dx * more;
    this.goY = (high * more) / up;
    this.goZ = dz * more;
    return true;
  }
}
