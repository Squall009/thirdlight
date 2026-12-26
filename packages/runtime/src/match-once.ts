/**
 * Moves a character makes once, matched: a jump, a vault, a climb up, a leap
 * from hold to hold. Among the pieces of clips made for such a move the one is
 * taken that begins nearest to the pose the body is in and goes the way the
 * move goes; from there on the game says how far it is, never the clock.
 *
 * - **In the air** a piece is as far as the flight: by how much of the speed it
 *   took off with is left, so a high jump and a low one both land as the clip
 *   does. Off an edge the flight starts at its highest point.
 * - **Onto a top and over an obstacle** a clip that goes the way itself is
 *   where the body is: at the same height under the edge, as far behind it.
 *   The hands stay on the edge at any height and speed, and a climb onto
 *   something low starts part of the way up.
 * - **Everything else**, and a clip made in place, goes evenly with the move.
 *
 * Where the object is in the clip's own space is worked out with it (`at`): the
 * body is drawn about that, so what a hand holds in the clip it holds in the
 * game.
 *
 * Pure and deterministic.
 */
import type { ParkourWay } from './character-parkour';
import { AHEAD_SIZE, BODY_SIZE, bodyMeasure, counted, HANDS_AT } from './frame-search';
import type { Use } from './motion-clips';
import type { MatchPiece, MotionFrames } from './motion-frames';
import type { PathPoint } from './path-point';

/** What a way that differs by this much (of the legs' length; radians) counts 1, and how much a clip counts that has to play e times as fast. */
const WAY = 0.4;
const TURN = 0.5;
const HURRY = 1;
/** The same of a jump's path over the ground (of the legs' length) and of the speed it takes off with (of that a second). */
const PATH = 0.3;
const LEAPT = 1.5;
/** A clip that goes less far than this (of the legs' length) and turns less (radians) is made in place. */
const IN_PLACE = 0.2;
const NO_TURN = 0.2;

/** A flight that begins without a jump begins at its highest point. */
const FALLS_FROM = 0.5;

/** s: how soon a clip is where the body is, when the way of the move bends elsewhere than its own: there the nearest place in it leaps on. */
const CATCHES_UP = 0.05;

/** What a move is looked for by. */
export interface OnceWanted {
  /** The body as it is (null: any). */
  readonly body: Float64Array | null;
  /** In the air: the path ahead over the ground, and how fast it left that (the model's units a second; null: it falls). */
  readonly ahead?: Float64Array;
  readonly leapt?: number | null;
  /** Else: the way of the move, and the metres of the world in a unit of the model. */
  readonly way?: ParkourWay | null;
  readonly scale: number;
  /** Only clips that go round: a long fall has nothing else left. */
  readonly loops?: boolean;
}

const square = (v: number): number => v * v;

/** Where the object is in a piece's space at its start: it does not face the way it will yet. */
const startOf = (piece: MatchPiece, air: boolean): PathPoint | null => (air ? null : { x: 0, y: 0, z: 0, yaw: -piece.way.yaw });

/** The piece that fits best, or null: there is none. */
export function fittest(frames: MotionFrames, use: Use, wanted: OnceWanted): MatchPiece | null {
  const pieces = frames.once(use).filter((p) => wanted.loops !== true || frames.clips[p.clip]!.loops);
  const measure = bodyMeasure(frames.legs);
  const numbers = frames.hasHands ? BODY_SIZE : HANDS_AT;
  const { legs } = frames;
  const body = new Float64Array(BODY_SIZE);
  const air = use === 'air';
  const far = (piece: MatchPiece): number => {
    let sum = 0;
    const { leapt } = wanted;
    const long = Math.max(1e-3, piece.to - piece.from);
    const time = piece.from + (leapt === null && wanted.loops !== true ? FALLS_FROM : 0) * long;
    if (wanted.ahead !== undefined) {
      const ahead = frames.aheadAt(piece.clip, time);
      // Where it goes, and the way it faces there.
      for (let k = 0; k < AHEAD_SIZE; k += 1) sum += square((ahead[k]! - wanted.ahead[k]!) / (k < AHEAD_SIZE / 2 ? PATH * legs : TURN));
      // Something thrown so high in that time left the ground at this speed.
      if (typeof leapt === 'number') sum += square(((4 * piece.top) / long - leapt) / (LEAPT * legs));
    }
    if (wanted.way !== undefined && wanted.way !== null) {
      const { whole, top, seconds } = wanted.way;
      const s = wanted.scale;
      sum += (square(piece.way.x - whole.x / s) + square(piece.top - top / s) + square(piece.way.y - whole.y / s) + square(piece.way.z - whole.z / s)) / square(WAY * legs);
      sum += square((piece.way.yaw - whole.yaw) / TURN) + HURRY * square(Math.log(long / Math.max(1e-3, seconds)));
    }
    if (wanted.body === null) return sum;
    frames.bodyAt(piece.clip, time, startOf(piece, air), body);
    let apart = 0;
    for (let k = 0; k < numbers; k += 1) apart += square((body[k]! - wanted.body[k]!) * measure[k]!);
    return sum + counted(apart);
  };
  let best: MatchPiece | null = null;
  let least = Infinity;
  for (const piece of pieces) {
    const d = far(piece);
    if (best === null || d < least) [best, least] = [piece, d];
  }
  return best;
}

/** A piece at play: how far it is in its clip (seconds), and where the object is there (null: on the clip's path). */
export interface OncePlay {
  readonly piece: MatchPiece;
  readonly time: number;
  readonly at: PathPoint | null;
}

/** A flight. */
export class InTheAir implements OncePlay {
  readonly at = null;
  /** How much of it is over (0–1; a clip that goes round: how often it has). */
  private share: number;

  /** `leapt`: the speed it left the ground with (m/s; null: it fell off an edge, or falls on). `loops`: the piece is a clip that goes round. */
  constructor(readonly piece: MatchPiece, private readonly leapt: number | null, private readonly loops: boolean) {
    this.share = leapt === null && !loops ? FALLS_FROM : 0;
  }

  get time(): number {
    return this.piece.from + (this.loops ? this.share % 1 : this.share) * (this.piece.to - this.piece.from);
  }

  /** The piece is over, and the character still falls. */
  get spent(): boolean {
    return !this.loops && this.share >= 1;
  }

  /** It rises at `vy` now; `dt` seconds on. */
  step(vy: number, dt: number): void {
    const on = this.share + dt / Math.max(1e-3, this.piece.to - this.piece.from);
    if (this.loops) this.share = on;
    else this.share = Math.min(1, Math.max(this.share, this.leapt === null ? on : (1 - vy / this.leapt) / 2));
  }
}

/** The nearest place to (y, z) on a straight piece of a track, as a share of it, and how far that is (squared). */
function nearestOn(ay: number, az: number, by: number, bz: number, y: number, z: number): [number, number] {
  const [dy, dz] = [by - ay, bz - az];
  const long = dy * dy + dz * dz;
  const k = long > 1e-12 ? Math.max(0, Math.min(1, ((y - ay) * dy + (z - az) * dz) / long)) : 0;
  return [k, square(ay + dy * k - y) + square(az + dz * k - z)];
}

/** A move along a way the game has laid out. */
export class AlongWay implements OncePlay {
  readonly at: PathPoint;
  private frame = 0;
  /** While it follows a track: the frame that is nearest to the body, and how many a second it plays (null: it has not begun). */
  private nearest = 0;
  private pace: number | null = null;
  /** The highest it was, and whether it comes down from there. */
  private high = 0;
  private comesDown = false;
  /** How the clip follows the move: where the body is over what it climbs (null: evenly), by its own height and depth. */
  private readonly track: Float64Array | null;
  private readonly inPlace: boolean;
  private readonly out = [0, 0, 0, 0, 0, 0, 0];

  constructor(private readonly frames: MotionFrames, readonly piece: MatchPiece, use: Use) {
    const { way, top } = piece;
    const long = Math.max(Math.hypot(way.x, way.y, way.z), top);
    this.inPlace = long < IN_PLACE * frames.legs && Math.abs(way.yaw) < NO_TURN;
    this.at = { x: 0, y: 0, z: 0, yaw: -way.yaw };
    this.track = (use === 'climbUp' || use === 'vault') && !this.inPlace ? this.trackOf() : null;
  }

  get time(): number {
    const { clip } = this.piece;
    return this.frame * this.frames.clips[clip]!.step;
  }

  /** The height and the depth of the bone that carries the clip, by frame, from where it starts. */
  private trackOf(): Float64Array {
    const { count, step } = this.frames.clips[this.piece.clip]!;
    const track = new Float64Array(count * 2);
    for (let f = 0; f < count; f += 1) {
      this.frames.rootAt(this.piece.clip, f * step, this.out);
      track.set([this.out[1]!, this.out[2]!], f * 2);
    }
    const [y, z] = [track[0]!, track[1]!];
    return track.map((v, k) => v - (k % 2 === 0 ? y : z));
  }

  /** The move is `progress` (0–1) done, on its way, `dt` seconds on. */
  step(progress: number, way: ParkourWay | null, scale: number, dt: number): void {
    const { piece, at, frames } = this;
    const { count } = frames.clips[piece.clip]!;
    at.yaw = piece.way.yaw * (progress - 1);
    if (this.track !== null && way !== null) {
      // Metres still to go up and in: as many in the clip, or as large a part of its own when it has fewer. Down behind the top both end together.
      const [up, deep] = [Math.min(1, (piece.top * scale) / Math.max(1e-6, way.top)), Math.min(1, (piece.way.z * scale) / Math.max(1e-6, way.whole.z))];
      const { y } = way.gone;
      this.comesDown ||= y < this.high - 1e-6 && this.high > way.top / 2;
      this.high = Math.max(this.high, y);
      at.y = this.comesDown ? piece.top - ((piece.top - piece.way.y) * (way.top - y)) / Math.max(1e-6, way.top - way.whole.y) : piece.top - ((way.top - y) / scale) * up;
      at.z = piece.way.z - ((way.whole.z - way.gone.z) / scale) * Math.max(0, deep);
      at.x = piece.way.x * progress + (way.gone.x - way.whole.x * progress) / scale;
      this.nearest = this.nearestFrame(this.track, at.y, at.z);
      this.follow((count - 1) / Math.max(1e-3, way.seconds), dt);
      return;
    }
    this.frame = Math.max(this.frame, progress * (count - 1));
    if (this.inPlace && frames.hipsCarry) return;
    if (frames.hipsCarry || way === null) {
      // What the hips do beyond the way is how the body holds itself.
      const by = (k: 'x' | 'y' | 'z'): number => piece.way[k] * progress + (way === null ? 0 : (way.gone[k] - way.whole[k] * progress) / scale);
      [at.x, at.y, at.z] = [by('x'), by('y'), by('z')];
      return;
    }
    // The object is where the clip's root bone is.
    const { step } = frames.clips[piece.clip]!;
    frames.rootAt(piece.clip, 0, this.out);
    const [x, y, z] = this.out as [number, number, number];
    frames.rootAt(piece.clip, this.frame * step, this.out);
    [at.x, at.y, at.z] = [this.out[0]! - x, this.out[1]! - y, this.out[2]! - z];
  }

  /** Play on to the nearest frame: smoothly where that leaps, and without a delay where it goes evenly. `usual`: frames a second. */
  private follow(usual: number, dt: number): void {
    if (this.pace === null) {
      [this.frame, this.pace] = [this.nearest, usual];
      return;
    }
    const next = this.frame + this.pace * dt;
    const left = this.nearest - next;
    const k = 1 - Math.exp(-dt / CATCHES_UP);
    this.pace = Math.max(0, this.pace + ((2 - k - 2 * Math.sqrt(1 - k)) * left) / dt);
    this.frame = Math.min(this.frames.clips[this.piece.clip]!.count - 1, Math.max(this.frame, next + k * left));
  }

  /** The place of the clip's track nearest to a height and a depth, from the last one on. */
  private nearestFrame(track: Float64Array, y: number, z: number): number {
    let [best, found] = [Infinity, this.nearest];
    for (let f = Math.floor(this.nearest); f < track.length / 2 - 1; f += 1) {
      const [k, d] = nearestOn(track[f * 2]!, track[f * 2 + 1]!, track[f * 2 + 2]!, track[f * 2 + 3]!, y, z);
      if (d < best - 1e-9) [best, found] = [d, f + k];
    }
    return Math.max(this.nearest, found);
  }
}
