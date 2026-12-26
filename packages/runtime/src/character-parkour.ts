/**
 * A character's ledges, walls and obstacles, the same in both movement
 * profiles, free or locked to a plane: it grabs an edge in the air and hangs
 * from it, moves along it and round its corners, pulls itself up, drops or
 * leaps to the next one; it jumps up a wall to an edge over it, climbs a
 * wall that may be climbed, and passes over a low obstacle or onto it.
 *
 * A profile asks it once a step, before swimming, climb volumes and its own
 * motion. It answers with the whole of the step's move while the character
 * holds something or a move is under way, with the velocity it goes on with
 * where it let go, and with nothing otherwise.
 *
 * A hang and a climb look again each step at what they hold (climb-probe.ts),
 * so they follow an uneven or moving edge and end where it is gone. The other
 * moves are laid out whole when they start (parkour-routes.ts) and followed a
 * place a step, carried along by what they go by. Every value is the step's,
 * so a run replays alike.
 */
import { controllerCapsuleOf, controllerCapsuleOffsetZ, controllerParkourOf, type ControllerParkourSettings, type ParkourTake } from '@thirdlight/project-model';

import { angleDelta, turnToward } from './character-moves';
import { ClimbProbe, rightOf, type Allows, type Ledge, type WallHold } from './climb-probe';
import { ParkourHolds, type Along } from './parkour-holds';
import { eased, hop, isFree, lengthOf, ontoTop, overObstacle, routeLength, shareDone, timed, type ParkourBody, type Route } from './parkour-routes';
import { seen, type PathPoint } from './path-point';

import type { JumpPhase } from './actions';
import type { ClimbPart, GroundDir } from './climb-marks';
import type { CharacterParkourState, ParkourMove, PhysicsPlane, PhysicsVec3 } from './ports';
import type { Character3DQueries, ClimbQuery, ModuleConfig } from './types-simulation';

/** What a profile tells it each step. */
export interface ParkourInput {
  /** Its origin. */
  readonly o: PhysicsVec3;
  /** The move input as a world direction (length up to 1; on a plane only the part along it). */
  readonly dx: number;
  readonly dz: number;
  /** The same input as it is given: to the right and up (or forward), before the view turns it. */
  readonly inputX: number;
  readonly inputY: number;
  /** The climb input (−1 … 1) where it says up and down by itself: on a plane, or with a climb action; else 0. */
  readonly rise: number;
  readonly jump: JumpPhase;
  /** A jump pressed now, or a little before it landed. */
  readonly wantsJump: boolean;
  readonly letGo: boolean;
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly yaw: number;
  /** It stands on ground it can walk on. */
  readonly grounded: boolean;
  /** It swims, holds a climb volume, or is not standing at its full height: it takes hold of nothing. */
  readonly busy: boolean;
  readonly plane: PhysicsPlane | null;
}

/** The step's answer. */
export interface ParkourStep {
  /** True: `dx`, `dy`, `dz` (m) are the step's whole move. False: it let go and moves on by itself with this velocity. */
  readonly holds: boolean;
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  /** The velocity it goes on with (m/s; 0 while it holds). */
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly yaw: number;
}

/** The controller's tuning the moves need. */
export interface ParkourTuning {
  readonly hz: number;
  /** m/s² downward (positive). */
  readonly gravity: number;
  readonly stepHeight: number;
  readonly climbSpeed: number;
  /** m/s away from the wall and up when it leaps off. */
  readonly leapAway: number;
  readonly leapUp: number;
  /** The most it turns in a step (rad). */
  readonly turnStep: number;
}

/**
 * The way of a move under way as it was laid out, for an animation that goes
 * along it: metres and radians, as seen by somebody at its start who faces
 * the way it does at its end (x to their left, y up, z ahead).
 */
export interface ParkourWay {
  /** Another number, another move. */
  readonly nr: number;
  /** The whole way and how far it turns on it, the highest it gets over its start, and how long it takes (s). */
  readonly whole: PathPoint;
  readonly top: number;
  readonly seconds: number;
  /** The way so far. */
  readonly gone: PathPoint;
}

/** How far off the wall it holds on beyond its skin (m): it hangs free of it, it does not scrape along it. */
const HOLD_OFF_M = 0.02;

/** A move under way. */
interface Plan {
  readonly nr: number;
  readonly move: ParkourMove;
  readonly object: string;
  /** Its places, one a step, as if what it goes by stood still. */
  readonly path: Route;
  /** How much of it is done at each of them (absent: evenly over its steps). */
  readonly done?: readonly number[];
  /** The way it faces at the start, and how far it turns. */
  readonly yaw: number;
  readonly turn: number;
  /** What it holds at the end (neither: it is free, with this velocity). */
  readonly ledge?: Ledge;
  readonly wall?: WallHold;
  readonly velocity?: PhysicsVec3;
  step: number;
  /** How far what it goes by has moved since. */
  drift: PhysicsVec3;
}

/** How hard the input is pushed to count as a wish (a stick's drift does not), to move along, and to be let go again. */
const PUSH = 0.5;
const PUSH_ALONG = 0.2;
const PUSH_OFF = 0.3;
/** In the air it takes hold of what it moves toward: with the input at least this far that way, or at this speed (m/s). */
const TOWARD_INPUT = 0.3;
const TOWARD_SPEED = 0.5;
/** How far before its body it takes hold of something (m): in the air, and from the ground with a jump, there plus what it runs in this time (s). */
const AIR_REACH_M = 0.35;
const GROUND_REACH_M = 0.5;
const GROUND_REACH_S = 0.25;
/** It hangs from an edge this much over its hands to this much under them (m); a lower one it climbs straight onto. */
const HANDS_OVER_M = 0.15;
const HANDS_UNDER_M = 0.55;
/** Rising faster than this (m/s) it waits before it climbs onto a low edge or takes hold of a wall: the jump may carry it higher. */
const RISING = 0.5;
/** How long it lets things be after it let go, and after it leapt off or a move could not start (s). */
const WAIT_DROP_S = 0.3;
const WAIT_LEAP_S = 0.1;
const WAIT_RETRY_S = 0.05;
/** A catch: how fast it closes in at least (m/s), and its shortest and longest time (s). */
const CATCH_SPEED = 3;
const CATCH_MIN_S = 0.06;
const CATCH_MAX_S = 0.25;
/** How fast it closes the gap to where it should hang (m/s): an uneven wall, a hold that moved. */
const FOLLOW_SPEED = 3;
/** An edge not found again is held on to for this long (s): a ray along a round side misses now and then. */
const HOLD_ON_S = 0.05;
/** Farther than this off a move's place, or off the height it should hang at (m), something is in its way: it lets go. */
const LOST_M = 0.35;
/** It stands again once the ground holds it this much over where it should hang (m). */
const SET_DOWN_M = 0.02;
/** The shortest a pull-up may be made for a low edge, as a share of the whole one. */
const PULL_UP_MIN = 0.4;
/** The least speed over an obstacle (m/s): from a stand too it goes over at a jog. */
const VAULT_SPEED = 3.5;
/** An inner corner is a turn in place (s). */
const INNER_TURN_S = 0.25;
/**
 * It takes hold of a wall it stands before once it pushes into it this long
 * (s), at most about 40° off straight into it, from at most this far (m).
 * It starts on it the least of these heights over where it stood (m), from a
 * jump over the first: a cliff's rounded foot keeps it off the wall below.
 */
const LEAN_S = 0.15;
const LEAN_FACING = 0.75;
const LEAN_REACH_M = 0.25;
const WALL_STARTS_M = [0.12, 0.4, 0.6] as const;
/** Where its hands, chest and feet are on a wall it climbs (shares of its height from the feet up). */
const WALL_HANDS = 0.85;
const WALL_CHEST = 0.55;
const WALL_FEET = 0.15;
/** How far ahead of its hands and chest the wall must go on for it to climb on (m). */
const WALL_AHEAD_M = 0.05;

const STILL: PhysicsVec3 = Object.freeze({ x: 0, y: 0, z: 0 });

/** Whether a character that takes `take` may do `part` with what a mark says: `marked` needs it said, `any` only not forbidden. */
const allows = (take: ParkourTake, part: ClimbPart): Allows => (said) => take !== 'off' && (said === null ? take === 'any' : said[part]);

/** What the input asks of a hold: along it (to the right positive) and up it (toward the wall). */
interface Ask {
  readonly side: number;
  readonly rise: number;
}

export class CharacterParkour {
  private plan: Plan | null = null;
  /** Moves made so far. */
  private moves = 0;
  private ledge: Ledge | null = null;
  private wall: WallHold | null = null;
  /** Steps the edge it holds was not found, and how far that moved in the last step (m). */
  private missed = 0;
  private moved: readonly [number, number, number] = [0, 0, 0];
  /** Steps before it takes hold again. */
  private wait = 0;
  /** The input was let go since it took hold: a push toward the wall, or away from it, is a new one. */
  private newRise = false;
  private newDrop = false;
  /** Steps it has pushed into a wall it could climb. */
  private leaning = 0;
  /** The height it last stood at (null: not since it was placed): how high an obstacle is, is said of that. */
  private stood: number | null = null;
  /** From the input's own direction to what it asks of the hold (rad), settled when it is given; null: nothing is pushed. */
  private meaning: number | null = null;
  /** How fast it moves along and up what it holds (m/s). */
  private along = 0;
  private up = 0;
  private holds: { readonly climb: ClimbQuery | undefined; readonly at: ParkourHolds } | null = null;
  private readonly ledgeOk: Allows;
  private readonly wallOk: Allows;
  private readonly vaultOk: Allows;

  constructor(
    private readonly s: ControllerParkourSettings,
    private readonly b: ParkourBody,
    private readonly t: ParkourTuning,
    private readonly queries: Character3DQueries | undefined,
    /** Whether an object is a player character. */
    private readonly isPlayer: (entityId: string) => boolean,
  ) {
    this.ledgeOk = allows(s.ledgeGrab, 'ledges');
    this.wallOk = allows(s.wallClimb, 'walls');
    this.vaultOk = allows(s.vault, 'vault');
  }

  /** The input action that lets go of what it holds (null: none). */
  get letGoAction(): string | null {
    return this.s.letGoAction;
  }

  /** Whether it holds something or a move is under way. */
  get active(): boolean {
    return this.plan !== null || this.ledge !== null || this.wall !== null;
  }

  /** The object it holds or passes: it moves with it as with its ground. Null: none. */
  get object(): string | null {
    return this.plan?.object ?? this.ledge?.id ?? this.wall?.id ?? null;
  }

  state(): CharacterParkourState | null {
    const object = this.object;
    if (object === null) return null;
    const p = this.plan;
    if (p === null) return { move: this.ledge !== null ? 'hang' : 'wall', object, progress: 1, along: this.along, up: this.up };
    const share = p.step / (p.path.length - 1);
    const from = p.path[Math.max(0, p.step - 1)]!;
    const to = p.path[p.step]!;
    // To its right as it faces now.
    const yaw = p.yaw + p.turn * share;
    return { move: p.move, object, progress: p.done?.[p.step] ?? share, along: ((to.z - from.z) * Math.sin(yaw) - (to.x - from.x) * Math.cos(yaw)) * this.t.hz, up: (to.y - from.y) * this.t.hz };
  }

  /** The way of the move under way (null: none is). */
  way(): ParkourWay | null {
    const p = this.plan;
    if (p === null) return null;
    const from = p.path[0]!;
    const steps = p.path.length - 1;
    const at = (step: number): PathPoint => {
      const to = p.path[step]!;
      const [x, z] = seen(p.yaw + p.turn, to.x - from.x, to.z - from.z);
      return { x, y: to.y - from.y, z, yaw: (p.turn * step) / steps };
    };
    return { nr: p.nr, whole: at(steps), top: Math.max(...p.path.map((o) => o.y - from.y)), seconds: steps / this.t.hz, gone: at(p.step) };
  }

  /** It holds nothing and remembers nothing (a placement, a restart, switched off). */
  reset(): void {
    this.plan = null;
    this.ledge = null;
    this.wall = null;
    this.wait = 0;
    this.leaning = 0;
    this.stood = null;
    this.meaning = null;
    this.fresh();
  }

  step(climb: ClimbQuery | undefined, i: ParkourInput): ParkourStep | null {
    if (this.queries === undefined) return null;
    if (this.holds === null || this.holds.climb !== climb) this.holds = { climb, at: new ParkourHolds(new ClimbProbe(this.queries, climb, this.isPlayer), this.queries, this.b, this.ledgeOk, this.wallOk) };
    const h = this.holds.at;
    if (i.grounded) this.stood = i.o.y - this.b.feetBelowOrigin;
    if (this.wait > 0) this.wait -= 1;
    this.along = 0;
    this.up = 0;
    if (this.plan !== null) return this.follow(h, i, this.plan);
    if (this.ledge !== null) return this.hang(h, i, this.ledge);
    if (this.wall !== null) return this.climb(h, i, this.wall);
    // It lets things be for a moment after it let go, but a jump from the ground is a new wish.
    const jumps = i.grounded && i.wantsJump;
    if (i.busy || (this.wait > 0 && !jumps)) return null;
    // Where nothing is marked, a character that takes only what is marked casts no ray.
    const may = (take: ParkourTake, part: ClimbPart): boolean => take === 'any' || (take === 'marked' && climb?.marks?.any(part) === true);
    const ledges = may(this.s.ledgeGrab, 'ledges');
    const walls = may(this.s.wallClimb, 'walls');
    const vault = may(this.s.vault, 'vault');
    if (!i.grounded) {
      this.leaning = 0;
      return ledges || walls || vault ? this.fromAir(h, i, ledges, walls, vault) : null;
    }
    if (jumps) return ledges || walls || vault ? this.fromGround(h, i, ledges, walls, vault) : null;
    return walls ? this.lean(h, i) : null;
  }

  // ---- taking hold -----------------------------------------------------------------------

  /** In the air: the edge or wall it moves toward, within reach of its hands; over what comes at its legs and is too thin to stand on. */
  private fromAir(h: ParkourHolds, i: ParkourInput, ledges: boolean, walls: boolean, vault: boolean): ParkourStep | null {
    const dir = headingOf(i);
    if (dir === null) return null;
    const b = this.b;
    const c = h.centre(i.o);
    const feet = i.o.y - b.feetBelowOrigin;
    const hands = i.o.y + b.handsAbove;
    // As high as its feet still go by themselves: what that clears needs no hands.
    const clears = feet + (i.vy > 0 ? (i.vy * i.vy) / (2 * this.t.gravity) : 0);
    const reach = b.radius + b.skin + AIR_REACH_M;
    if (ledges || vault) {
      const overs = Math.min(feet, this.stood ?? feet) + this.s.vaultHeight;
      const top = ledges ? hands + HANDS_OVER_M : overs;
      for (const e of h.probe.ledges({ ...c, dir, top, bottom: feet + this.t.stepHeight, reach }, this.edgeOk(ledges, vault))) {
        if (e.at.y <= clears) continue;
        const high = e.at.y >= hands - HANDS_UNDER_M;
        if (!high && i.vy > RISING) continue;
        let m: ParkourStep | null = null;
        if (vault && !high && e.at.y <= overs && this.vaultOk(e.said)) m = this.vault(h, i, e, dir, Math.min(this.s.vaultDepth, 2 * b.radius), !ledges || !this.ledgeOk(e.said));
        if (m === null && ledges && this.ledgeOk(e.said)) m = (high ? this.grab(h, i, h.still(c, e) ?? e) : null) ?? this.pullUp(h, i, e);
        if (m !== null) return m;
        this.wait = this.steps(WAIT_RETRY_S);
      }
    }
    if (!walls || i.vy > RISING) return null;
    return this.takeWall(h, i, dir, reach, [0], 'wall');
  }

  /** A jump on the ground: over an obstacle, onto a ledge, up to one, or onto a wall to climb; the lowest that can be done. */
  private fromGround(h: ParkourHolds, i: ParkourInput, ledges: boolean, walls: boolean, vault: boolean): ParkourStep | null {
    const b = this.b;
    const dir = Math.hypot(i.dx, i.dz) >= TOWARD_INPUT ? unit(i.dx, i.dz) : { x: Math.sin(i.yaw), z: Math.cos(i.yaw) };
    const speed = Math.max(0, i.vx * dir.x + i.vz * dir.z);
    const feet = i.o.y - b.feetBelowOrigin;
    const hands = b.handsAbove + b.feetBelowOrigin;
    const reach = b.radius + b.skin + GROUND_REACH_M + speed * GROUND_REACH_S;
    const highest = Math.max(vault ? this.s.vaultHeight : 0, ledges ? Math.max(hands, this.s.ledgeJump) : 0);
    const edges = highest > 0 ? h.probe.ledges({ ...h.centre(i.o), dir, top: feet + highest + HANDS_OVER_M, bottom: feet + this.t.stepHeight, reach }, this.edgeOk(ledges, vault)) : [];
    for (const e of edges.reverse()) {
      const height = e.at.y - feet;
      if (height <= this.t.stepHeight || height > highest) continue;
      let m: ParkourStep | null = null;
      if (vault && height <= this.s.vaultHeight && this.vaultOk(e.said)) m = this.vault(h, i, e, dir, this.s.vaultDepth, true);
      if (m === null && ledges && this.ledgeOk(e.said)) m = height < hands - HANDS_OVER_M ? this.pullUp(h, i, e) : height <= this.s.ledgeJump ? this.jumpTo(h, i, e, 'jumpUp') : null;
      if (m !== null) return m;
    }
    return walls ? this.takeWall(h, i, dir, reach, WALL_STARTS_M.slice(1), 'jumpUp') : null;
  }

  /** The edges it looks for: those to hold, those to pass over, or both. */
  private edgeOk(ledges: boolean, vault: boolean): Allows {
    return (said) => (ledges && this.ledgeOk(said)) || (vault && this.vaultOk(said));
  }

  /** On the ground: it takes hold of a wall it pushes into for a moment. */
  private lean(h: ParkourHolds, i: ParkourInput): ParkourStep | null {
    const dir = Math.hypot(i.dx, i.dz) >= PUSH ? unit(i.dx, i.dz) : null;
    const reach = this.b.radius + this.b.skin + LEAN_REACH_M;
    const w = dir === null ? null : this.wallBefore(h, i, dir, reach);
    if (dir === null || w === null || -(w.out.x * dir.x + w.out.z * dir.z) < LEAN_FACING) {
      this.leaning = 0;
      return null;
    }
    this.leaning += 1;
    if (this.leaning < this.steps(LEAN_S)) return null;
    this.leaning = 0;
    return this.takeWall(h, i, dir, reach, WALL_STARTS_M, 'wall');
  }

  /** The wall straight before its chest, with its hands on it too. */
  private wallBefore(h: ParkourHolds, i: ParkourInput, dir: GroundDir, reach: number): WallHold | null {
    const c = h.centre(i.o);
    const hands = h.probe.wall({ x: c.x, y: this.heightAt(i.o, WALL_HANDS), z: c.z }, dir, reach, this.wallOk);
    return hands === null ? null : h.probe.wall({ x: c.x, y: this.heightAt(i.o, WALL_CHEST), z: c.z }, dir, reach, this.wallOk);
  }

  /** Onto the wall before it, the least of `starts` (m) over where it is. */
  private takeWall(h: ParkourHolds, i: ParkourInput, dir: GroundDir, reach: number, starts: readonly number[], move: 'wall' | 'jumpUp'): ParkourStep | null {
    const w = this.wallBefore(h, i, dir, reach);
    if (w === null) return null;
    for (const up of starts) {
      const at = h.beside(w, i.o.y + up);
      const path = move === 'wall' ? this.closeIn(h, i, at, CATCH_MAX_S) : hop(i.o, at, this.t.gravity, this.t.hz);
      if (path !== null && (move === 'wall' || isFree(h.queries, this.b.id, path))) return this.begin(h, i, move, w.id, path, inward(w.out), { wall: w });
    }
    return null;
  }

  /** It catches an edge near its hands. */
  private grab(h: ParkourHolds, i: ParkourInput, e: Ledge): ParkourStep | null {
    const at = h.hang(e);
    const path = at === null ? null : this.closeIn(h, i, at, CATCH_MAX_S);
    return path === null ? null : this.begin(h, i, 'grab', e.id, path, inward(e.out), { ledge: e });
  }

  /** The short way to a hold: straight, or along the ground and up, or up and across, where that is free. */
  private closeIn(h: ParkourHolds, i: ParkourInput, at: PhysicsVec3, most: number): Route | null {
    const o = i.o;
    const ways: Route[] = [[o, at], [o, { x: at.x, y: o.y, z: at.z }, at], [o, { x: o.x, y: at.y, z: o.z }, at]];
    const way = ways.find((r) => isFree(h.queries, this.b.id, r));
    if (way === undefined) return null;
    const seconds = Math.min(most, Math.max(CATCH_MIN_S, routeLength(way) / Math.max(CATCH_SPEED, Math.hypot(i.vx, i.vy, i.vz))));
    return timed(way, this.steps(seconds));
  }

  // ---- the moves --------------------------------------------------------------------------

  /** Onto the top behind an edge. */
  private pullUp(h: ParkourHolds, i: ParkourInput, e: Ledge): ParkourStep | null {
    const route = ontoTop(h.queries, this.b, i.o, e);
    if (route === null) return null;
    // From a hang it takes the whole time; a lower edge is quicker.
    const whole = this.b.handsAbove + this.b.feetBelowOrigin + this.b.gap + this.b.radius;
    const seconds = this.s.climbUpTime * Math.min(1, Math.max(PULL_UP_MIN, routeLength(route) / whole));
    return this.begin(h, i, 'climbUp', e.id, timed(route, this.steps(seconds), eased), inward(e.out), {}, { edge: e, depth: null });
  }

  /** Over an obstacle at most `depth` deep that it moves toward along `dir`, or `onto` it. It goes on as fast as it came. */
  private vault(h: ParkourHolds, i: ParkourInput, e: Ledge, dir: GroundDir, depth: number, onto: boolean): ParkourStep | null {
    const speed = Math.max(0, i.vx * dir.x + i.vz * dir.z);
    const into = inward(e.out);
    const right = rightOf(e.out);
    const slant = (dir.x * right.x + dir.z * right.z) / (dir.x * into.x + dir.z * into.z);
    const over = depth > 0 ? overObstacle(h.queries, this.b, i.o, e, depth, slant) : null;
    const route = over?.route ?? (onto ? ontoTop(h.queries, this.b, i.o, e, slant) : null);
    if (route === null) return null;
    const fast = Math.max(VAULT_SPEED, speed);
    // Where there is no floor behind it, it flies on the way it came down.
    const last = route[route.length - 1]!;
    const before = route[route.length - 2]!;
    const flat = Math.max(1e-6, Math.hypot(last.x - before.x, last.z - before.z));
    const down = over !== null && !over.lands ? ((last.y - before.y) / flat) * speed : 0;
    const path = timed(route, this.steps(routeLength(route) / fast));
    return this.begin(h, i, over !== null ? 'vault' : 'climbUp', e.id, path, dir, { velocity: { x: dir.x * speed, y: down, z: dir.z * speed } }, { edge: e, depth: over?.depth ?? null });
  }

  /** Through the air to hang from an edge. */
  private jumpTo(h: ParkourHolds, i: ParkourInput, e: Ledge, move: 'jumpUp' | 'leap'): ParkourStep | null {
    const at = h.hang(e);
    if (at === null) return null;
    const path = hop(i.o, at, this.t.gravity, this.t.hz);
    return isFree(h.queries, this.b.id, path) ? this.begin(h, i, move, e.id, path, inward(e.out), { ledge: e }) : null;
  }

  private begin(h: ParkourHolds, i: ParkourInput, move: ParkourMove, object: string, path: Route, face: GroundDir, end: Pick<Plan, 'ledge' | 'wall' | 'velocity'>, over?: { readonly edge: Ledge; readonly depth: number | null }): ParkourStep {
    this.ledge = null;
    this.wall = null;
    this.leaning = 0;
    // On a plane it stays on it: what it holds is where the plane crosses it.
    const plane = i.plane;
    const flat = plane === null ? path : path.map((p) => (plane.axis === 'x' ? { x: i.o.x, y: p.y, z: p.z } : { x: p.x, y: p.y, z: i.o.z }));
    this.moves += 1;
    const plan: Plan = { nr: this.moves, move, object, path: flat, yaw: i.yaw, turn: angleDelta(i.yaw, Math.atan2(face.x, face.z)), ...end, ...(over !== undefined ? { done: shareDone(this.b, flat, over.edge, over.depth) } : {}), step: 0, drift: STILL };
    this.plan = plan;
    return this.follow(h, i, plan);
  }

  /** The next step of a move under way. */
  private follow(h: ParkourHolds, i: ParkourInput, p: Plan): ParkourStep {
    const from = p.path[p.step]!;
    p.step += 1;
    const to = p.path[p.step]!;
    const off = { x: from.x + p.drift.x - i.o.x, y: from.y + p.drift.y - i.o.y, z: from.z + p.drift.z - i.o.z };
    const far = lengthOf(off);
    if (far > LOST_M) return this.release(i, STILL, WAIT_DROP_S);
    const back = far > 1e-9 ? Math.min(1, FOLLOW_SPEED / this.t.hz / far) : 0;
    const m = h.probe.carry(p.object, i.o);
    p.drift = { x: p.drift.x + m[0], y: p.drift.y + m[1], z: p.drift.z + m[2] };
    const steps = p.path.length - 1;
    if (p.step >= steps) {
      const moved = (v: PhysicsVec3): PhysicsVec3 => ({ x: v.x + p.drift.x, y: v.y + p.drift.y, z: v.z + p.drift.z });
      this.plan = null;
      this.ledge = p.ledge === undefined ? null : { ...p.ledge, at: moved(p.ledge.at) };
      this.wall = p.wall === undefined ? null : { ...p.wall, at: moved(p.wall.at) };
      if (p.move !== 'corner') {
        this.fresh();
        this.meaning = null;
      }
    }
    const v = this.active ? STILL : (p.velocity ?? STILL);
    return { holds: true, dx: to.x - from.x + off.x * back, dy: to.y - from.y + off.y * back, dz: to.z - from.z + off.z * back, vx: v.x, vy: v.y, vz: v.z, yaw: angleDelta(0, p.yaw + p.turn * (p.step / steps)) };
  }

  /** It lets go and moves on by itself with this velocity. */
  private release(i: ParkourInput, v: PhysicsVec3, seconds: number): ParkourStep {
    this.reset();
    this.wait = this.steps(seconds);
    return { holds: false, dx: 0, dy: 0, dz: 0, vx: v.x, vy: v.y, vz: v.z, yaw: i.yaw };
  }

  /** Off what it holds: away from it and up. */
  private leapOff(i: ParkourInput, out: GroundDir): ParkourStep {
    return this.release(i, { x: out.x * this.t.leapAway, y: this.t.leapUp, z: out.z * this.t.leapAway }, WAIT_LEAP_S);
  }

  // ---- holding on ------------------------------------------------------------------------

  /** Hanging from an edge. */
  private hang(h: ParkourHolds, i: ParkourInput, held: Ledge): ParkourStep {
    const c = h.centre(i.o);
    const found = h.still(c, held);
    this.missed = found === null ? this.missed + 1 : 0;
    if (this.missed > this.steps(HOLD_ON_S) || i.letGo) return this.release(i, STILL, WAIT_DROP_S);
    const [mx, my, mz] = this.moved;
    const e = found ?? { ...held, at: { x: held.at.x + mx, y: held.at.y + my, z: held.at.z + mz } };
    this.moved = h.probe.carry(e.id, i.o);
    // What it holds may turn in this step: the next one looks for the edge the way it faces then.
    const past = h.probe.carry(e.id, { x: i.o.x + e.out.x, y: i.o.y, z: i.o.z + e.out.z });
    this.ledge = { ...e, out: unit(e.out.x + past[0] - this.moved[0], e.out.z + past[2] - this.moved[2]) };
    const a = this.ask(i, e.out);
    const sideways = Math.abs(a.side) >= PUSH && Math.abs(a.side) > Math.abs(a.rise);
    if (i.jump === 'pressed') {
      if (a.rise <= -PUSH) return this.leapOff(i, e.out);
      const next = sideways ? h.across(i.o, e, a.side > 0 ? 1 : -1, this.s.ledgeLeap) : null;
      const m = sideways ? (next === null ? null : this.jumpTo(h, i, next, 'leap')) : (this.pullUp(h, i, e) ?? this.leapUp(h, i, e));
      if (m !== null) return m;
    } else if (this.newRise && a.rise >= PUSH && !sideways) {
      const m = this.pullUp(h, i, e);
      if (m !== null) return m;
      // Asked again with a new push.
      this.newRise = false;
    } else if (this.newDrop && a.rise <= -PUSH && !sideways) {
      // Down onto the wall under the edge where that can be climbed, else it drops.
      const w = h.wallAt(c, inward(e.out), this.heightAt(i.o, WALL_CHEST));
      if (w === null) return this.release(i, STILL, WAIT_DROP_S);
      this.ledge = null;
      this.fresh();
      return this.climb(h, i, w);
    }
    const at = h.under(e);
    // Set down on the ground by an edge that goes down, or held back from where that goes.
    if ((i.grounded && at.y < i.o.y - SET_DOWN_M) || Math.abs(at.y - i.o.y) > LOST_M) return this.release(i, STILL, WAIT_DROP_S);
    const right = rightOf(e.out);
    let along = Math.abs(a.side) >= PUSH_ALONG ? Math.max(-1, Math.min(1, a.side)) * this.s.ledgeSpeed : 0;
    if (along !== 0) {
      const next = h.ledgeAlong(i.o, e, along > 0 ? 1 : -1);
      const m = this.round(h, i, next, this.s.ledgeSpeed, (to) => ({ ledge: to }));
      if (m !== null) return m;
      if (next === 'end') along = 0;
    }
    this.along = along;
    const k = along / this.t.hz;
    const slope = e.along.y / Math.max(1e-6, Math.hypot(e.along.x, e.along.z));
    return this.keep(h, i, e.out, { x: at.x - i.o.x, y: at.y - i.o.y, z: at.z - i.o.z }, { x: right.x * k, y: slope * k, z: right.z * k });
  }

  /** Climbing a wall. */
  private climb(h: ParkourHolds, i: ParkourInput, held: WallHold): ParkourStep {
    const c = h.centre(i.o);
    const seen = [WALL_CHEST, WALL_HANDS, WALL_FEET].map((share) => h.wallAt(c, inward(held.out), this.heightAt(i.o, share)));
    const w = seen[0] ?? seen[1] ?? null;
    if (w === null || i.letGo) return this.release(i, STILL, WAIT_DROP_S);
    // It faces what it sees of the wall as a whole: rough ground turns this way and that under its hands.
    const sum = seen.reduce((s, x) => (x === null ? s : { x: s.x + x.out.x, z: s.z + x.out.z }), { x: 0, z: 0 });
    const out = unit(sum.x, sum.z);
    this.wall = { ...w, out };
    const a = this.ask(i, out);
    const sideways = Math.abs(a.side) >= PUSH && Math.abs(a.side) > Math.abs(a.rise);
    if (i.jump === 'pressed') {
      if (!sideways && a.rise < PUSH) return this.leapOff(i, out);
      const next = sideways ? h.across(i.o, this.wall, a.side > 0 ? 1 : -1, this.s.ledgeLeap) : null;
      const m = sideways ? (next === null ? null : this.jumpTo(h, i, next, 'leap')) : this.leapUp(h, i, this.wall);
      if (m !== null) return m;
    }
    let side = Math.abs(a.side) >= PUSH_ALONG ? a.side : 0;
    let up = Math.abs(a.rise) >= PUSH_ALONG ? a.rise : 0;
    const len = Math.hypot(side, up);
    if (len > 1) {
      side /= len;
      up /= len;
    }
    // Down to the ground it stands on it again.
    if (up < 0 && i.grounded) return this.release(i, STILL, WAIT_DROP_S);
    if (up > 0) {
      const m = this.overTop(h, i, out);
      if (m !== null) return m;
      if (h.wallAt(c, inward(out), this.heightAt(i.o, WALL_HANDS) + WALL_AHEAD_M) === null) up = 0;
    } else if (up < 0 && h.wallAt(c, inward(out), this.heightAt(i.o, WALL_CHEST) - WALL_AHEAD_M) === null) up = 0;
    if (side !== 0) {
      const next = h.wallAlong(i.o, this.wall, side > 0 ? 1 : -1);
      const m = this.round(h, i, next, this.t.climbSpeed, (to) => ({ wall: to }));
      if (m !== null) return m;
      if (next === 'end') side = 0;
    }
    this.along = side * this.t.climbSpeed;
    this.up = up * this.t.climbSpeed;
    // Up along the wall's own slope.
    const n = w.normal;
    const rise = { x: -n.x * n.y, y: 1 - n.y * n.y, z: -n.z * n.y };
    const k = this.up / this.t.hz / lengthOf(rise);
    const s = this.along / this.t.hz;
    const right = rightOf(out);
    const near = Math.min(...seen.map((x) => (x === null ? Infinity : x.distance))) - this.b.gap;
    return this.keep(h, i, out, { x: -out.x * near, y: 0, z: -out.z * near }, { x: right.x * s + rise.x * k, y: rise.y * k, z: right.z * s + rise.z * k });
  }

  /** At the top of a wall it climbs: over the edge its hands reach, or hanging from it. */
  private overTop(h: ParkourHolds, i: ParkourInput, out: GroundDir): ParkourStep | null {
    const c = { ...h.centre(i.o), dir: inward(out), top: i.o.y + this.b.handsAbove, bottom: this.heightAt(i.o, WALL_CHEST), reach: this.b.gap + AIR_REACH_M };
    const e = h.probe.ledges(c, (said) => this.ledgeOk(said) || this.wallOk(said))[0];
    if (e === undefined) return null;
    return this.pullUp(h, i, e) ?? (this.ledgeOk(e.said) ? this.grab(h, i, e) : null);
  }

  /** To the nearest edge over what it holds. */
  private leapUp(h: ParkourHolds, i: ParkourInput, from: Ledge | WallHold): ParkourStep | null {
    for (const e of h.above(i.o, from, this.s.ledgeLeap)) {
      const m = this.jumpTo(h, i, e, 'leap');
      if (m !== null) return m;
    }
    return null;
  }

  /** Round the corner that comes next, or null: none does. */
  private round<T extends Ledge | WallHold>(h: ParkourHolds, i: ParkourInput, next: Along<T>, speed: number, end: (to: T) => Pick<Plan, 'ledge' | 'wall'>): ParkourStep | null {
    if (typeof next === 'string') return null;
    const seconds = next.inner ? INNER_TURN_S : routeLength(next.route) / speed;
    return this.begin(h, i, 'corner', next.to.id, timed(next.route, this.steps(seconds)), inward(next.to.out), end(next.to));
  }

  /** A step of holding on: `off` to where it should be, closed a little at a time and never into the wall, and `by` along it. */
  private keep(h: ParkourHolds, i: ParkourInput, out: GroundDir, off: PhysicsVec3, by: PhysicsVec3): ParkourStep {
    const most = FOLLOW_SPEED / this.t.hz;
    const len = lengthOf(off);
    const k = len > most ? most / len : 1;
    let x = off.x * k;
    let z = off.z * k;
    const into = -(x * out.x + z * out.z);
    if (into > 1e-4) {
      // Toward the wall only as far as its body has room: the wall under an edge may come forward.
      const back = into * (1 - h.queries.sweep(i.o, { x: -out.x * into, y: 0, z: -out.z * into }, this.b.id));
      x += out.x * back;
      z += out.z * back;
    }
    const plane = i.plane;
    return {
      holds: true,
      dx: plane?.axis === 'x' ? 0 : x + by.x,
      dy: off.y * k + by.y,
      dz: plane?.axis === 'z' ? 0 : z + by.z,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: turnToward(i.yaw, Math.atan2(-out.x, -out.z), this.t.turnStep),
    };
  }

  // ---- the input -------------------------------------------------------------------------

  /** A new hold: a push counts once the input was let go. */
  private fresh(): void {
    this.newRise = false;
    this.newDrop = false;
    this.missed = 0;
  }

  /**
   * What the input asks of a hold whose way out is `out`: along it and up it.
   * A push keeps the meaning it had when it was given for as long as it is
   * held, however the wall and the view turn under it: held to the right, a
   * character goes on to the right round a tower and round a corner.
   */
  private ask(i: ParkourInput, out: GroundDir): Ask {
    const right = rightOf(out);
    const push = Math.hypot(i.dx, i.dz);
    let side = i.dx * right.x + i.dz * right.z;
    let toward = -(i.dx * out.x + i.dz * out.z);
    if (push < PUSH_ALONG || i.plane !== null) this.meaning = null;
    else {
      const given = Math.atan2(i.inputY, i.inputX);
      this.meaning ??= Math.atan2(toward, side) - given;
      side = push * Math.cos(given + this.meaning);
      toward = push * Math.sin(given + this.meaning);
    }
    const rise = Math.abs(i.rise) > Math.abs(toward) ? i.rise : toward;
    if (rise < PUSH_OFF) this.newRise = true;
    if (rise > -PUSH_OFF) this.newDrop = true;
    return { side, rise };
  }

  private heightAt(o: PhysicsVec3, share: number): number {
    return o.y - this.b.feetBelowOrigin + share * this.b.height;
  }

  /** A time as whole steps (at least one). */
  private steps(seconds: number): number {
    return Math.max(1, Math.round(seconds * this.t.hz));
  }
}

const unit = (x: number, z: number): GroundDir => {
  const h = Math.hypot(x, z);
  return h > 1e-9 ? { x: x / h, z: z / h } : { x: 0, z: 1 };
};
const inward = (out: GroundDir): GroundDir => ({ x: -out.x, z: -out.z });

/** The way a character in the air wants to go: its input's, else the way it flies; null: neither. */
function headingOf(i: ParkourInput): GroundDir | null {
  if (Math.hypot(i.dx, i.dz) >= TOWARD_INPUT) return unit(i.dx, i.dz);
  return Math.hypot(i.vx, i.vz) >= TOWARD_SPEED ? unit(i.vx, i.vz) : null;
}

/** A player controller's parkour, from its data and its profile's tuning. */
export function parkourOf(
  id: string,
  controller: unknown,
  cfg: ModuleConfig,
  t: Omit<ParkourTuning, 'hz'> & { readonly skin: number; readonly slopeLimit: number },
  isPlayer: (entityId: string) => boolean,
): CharacterParkour {
  const s = controllerParkourOf(controller);
  const capsule = controllerCapsuleOf(controller);
  const { radius } = capsule;
  const height = Math.max(capsule.height, 2 * radius);
  const feetBelowOrigin = height / 2 - capsule.offset[1];
  const body: ParkourBody = {
    id,
    radius,
    height,
    skin: t.skin,
    offset: { x: capsule.offset[0], y: capsule.offset[1], z: controllerCapsuleOffsetZ(controller) },
    feetBelowOrigin,
    handsAbove: height - feetBelowOrigin + s.ledgeReach,
    gap: radius + t.skin + HOLD_OFF_M,
    floorMinY: Math.cos((t.slopeLimit * Math.PI) / 180) - 1e-6,
  };
  return new CharacterParkour(s, body, { hz: cfg.fixedStepHz, gravity: t.gravity, stepHeight: t.stepHeight, climbSpeed: t.climbSpeed, leapAway: t.leapAway, leapUp: t.leapUp, turnStep: t.turnStep }, cfg.character3D, isPlayer);
}
