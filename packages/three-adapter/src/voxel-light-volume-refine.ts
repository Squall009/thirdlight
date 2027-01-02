/**
 * The refining of the light volume (voxel-light-volume.ts; {@link VolumeRefiner}): while nothing is stale, or the stale
 * work leaves room, the update keeps taking settled bricks short of their history (the tier's `historyUpdates`), so the
 * light keeps converging while the view stands still and stops once every brick has had its history. The fewest updates
 * first, a brick farther from the eye waiting for more of them and one behind the camera longer, so the view round the
 * eye converges first and the rest in turn.
 *
 * Several players look at one volume: what goes by the eye here and in the other orders goes by the eye nearest to a
 * brick ({@link nearestEye}). Eyes and the ways they look are lists of three numbers an eye.
 */
import { frameTurns } from '@thirdlight/shared';

import { volumeCellM } from './voxel-light-volume-layout';

/** A brick as the refining reads it. */
export interface RefineBrick {
  readonly level: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly slot: number;
  readonly updates: number;
}

/**
 * Updates more a brick waits for in the refining's order for each level-0 brick (2 m) it lies from the eye: the view
 * round the eye is refined well ahead (one 8 m off waits for 8 more, one at the window's edge for its whole history).
 */
const REFINE_UPDATES_A_BRICK = 2;
/** Updates more a brick behind the camera waits for. */
const REFINE_BEHIND_UPDATES = 16;
/**
 * Up to this place in the order (a brick's updates and what it waits for) bricks are refined at the refining's whole
 * share of a frame. The noise left falls with the root of a brick's updates, each does less than the one before, and
 * past this the share falls as they do.
 */
const REFINE_WHOLE_SHARE_UPDATES = 32;
/**
 * Frames' worth of bricks the refining orders at a time (for each frame a turn has: an order is no older on a fast
 * display). Every kept brick is looked at for an order, a few thousand of them: in parts, over the frames of the one before.
 */
const REFINE_LOOKAHEAD = 4;

/** Metres a level-0 brick spans. */
const BRICK_M = volumeCellM(0) * 4;

/** A brick's distance from the eye's level-0 brick `(ex, ey, ez)`, in level-0 bricks (the largest of the axes' gaps). */
export function brickGap3(b: Pick<RefineBrick, 'level' | 'bx' | 'by' | 'bz'>, ex: number, ey: number, ez: number): number {
  const n = 1 << b.level;
  const lx = b.bx * n;
  const ly = b.by * n;
  const lz = b.bz * n;
  const gx = ex < lx ? lx - ex : ex >= lx + n ? ex - lx - n + 1 : 0;
  const gy = ey < ly ? ly - ey : ey >= ly + n ? ey - ly - n + 1 : 0;
  const gz = ez < lz ? lz - ez : ez >= lz + n ? ez - lz - n + 1 : 0;
  return Math.max(gx, gy, gz);
}

/** The level-0 bricks that eyes at `eyes` (metres) are in. */
export function eyeBricks(eyes: readonly number[]): number[] {
  return eyes.map((v) => Math.floor(v / BRICK_M));
}

/** The eye nearest to a brick: where its three numbers start in `e` (the eyes' level-0 bricks). */
export function nearestEye(b: Pick<RefineBrick, 'level' | 'bx' | 'by' | 'bz'>, e: readonly number[]): number {
  let nearest = 0;
  if (e.length === 3) return nearest;
  let least = Infinity;
  for (let k = 0; k < e.length; k += 3) {
    const gap = brickGap3(b, e[k]!, e[k + 1]!, e[k + 2]!);
    if (gap >= least) continue;
    least = gap;
    nearest = k;
  }
  return nearest;
}

/** Whether a brick lies behind eye `k` of `e`, which looks along the numbers from `k` on of `forwards`: its centre more than its own size behind it. */
export function behindEye(b: Pick<RefineBrick, 'level' | 'bx' | 'by' | 'bz'>, e: readonly number[], forwards: readonly number[], k: number): boolean {
  const n = 1 << b.level;
  return ((b.bx + 0.5) * n - e[k]! - 0.5) * forwards[k]! + ((b.by + 0.5) * n - e[k + 1]! - 0.5) * forwards[k + 1]! + ((b.bz + 0.5) * n - e[k + 2]! - 0.5) * forwards[k + 2]! < -n;
}

/** Which settled bricks the update refines next, and whether every one is refined. */
export class VolumeRefiner<B extends RefineBrick> {
  /** Bricks made stale so far (a count: whether anything changed since the refining last ran out). */
  private changes = 0;
  private refinedAt = -1;
  private queue: B[] = [];
  private at = 0;
  /** How many times more the bricks ordered last are gone through before they are ordered anew. */
  private again = 0;
  /** Where the first of the bricks ordered last stood in the order (its updates and what it waits for). */
  private first = 0;
  /** Frames' worth of the idle share saved toward a dispatch of its own. */
  private saved = 0;
  /** The bricks looked at for the next order, by their place in it. */
  private readonly buckets: B[][] = [];
  /** How far the next order is made (null: not begun): the bricks still to look at, how many were, and the last place taken. */
  private pass: { readonly left: Iterator<B>; looked: number; most: number } | null = null;
  /** How many bricks the last order looked at. */
  private all = 0;

  /** A brick was made stale (nothing is refined while it waits; the refining starts again after). */
  changed(): void {
    this.changes++;
  }

  /** The part of refining's share of a frame that the bricks next in turn are worth: all of it, or less the more light they have had. */
  get worth(): number {
    return Math.min(1, REFINE_WHOLE_SHARE_UPDATES / Math.max(1, this.first));
  }

  /** Every brick has had its history since the last change. */
  get refined(): boolean {
    return this.refinedAt === this.changes;
  }

  /**
   * How many bricks refining adds to a frame's update of `listed` others (call once a frame), of which `live` is the
   * most it takes. `own`: what refining's own share of a frame holds; it is filled every frame, beside the others or
   * without any, so one frame takes as long as the next. Null: a dispatch's fixed time is a good part of that share,
   * and refining goes with the live light instead: it takes the dispatch the others need anyway, for as many as its
   * share holds with that time paid by them (`beside`), and without any it takes one of the live light's size on a share
   * of the frames (`idleShare` of the live light's). (Filling the others' dispatch, it took the live light's whole share
   * in every frame of a walk: round a moving eye a few new bricks always wait.)
   */
  room(listed: number, live: number, own: number | null, beside: number, idleShare: number): number {
    if (this.refined) return 0;
    if (own !== null) return Math.max(0, Math.min(live, own) - listed);
    if (listed > 0) return Math.max(0, Math.min(live - listed, beside));
    return this.idleFrame(idleShare) ? live : 0;
  }

  /** Whether a frame with nothing else to update has a dispatch of its own (see {@link room}). */
  private idleFrame(idleShare: number): boolean {
    this.saved = Math.min(1, this.saved + idleShare);
    if (this.saved < 1) return false;
    this.saved -= 1;
    return true;
  }

  /** Bricks ordered and not taken yet. */
  get ordered(): number {
    return this.queue.length - this.at;
  }

  /**
   * Up to `count` bricks to refine into `list`: of `bricks`, those `idle` says may be (settled, with a slot, short of
   * their history), in the refining's order round `eyes` looking along `forwards`. Finding none left records that every
   * brick is refined.
   */
  take(bricks: () => Iterable<B>, idle: (b: B) => boolean, eyes: readonly number[], forwards: readonly number[], count: number, list: B[], history: number): void {
    if (this.refined) return;
    const from = list.length;
    // A brick once a call: the order gone through again, or made again, may hold one that this call has already.
    let taken: ReadonlySet<B> | null = null;
    let left = count;
    const look = (most: number): void => this.look(bricks, idle, eyes, forwards, history, most);
    const next = (): void => {
      while (this.at < this.queue.length && left > 0) {
        const b = this.queue[this.at++]!;
        if (!idle(b) || taken?.has(b) === true) continue;
        list.push(b);
        left--;
      }
    };
    next();
    if (left > 0) {
      if (this.again > 0) this.again--;
      else {
        const frames = REFINE_LOOKAHEAD * frameTurns.of;
        const want = frames * count;
        const ahead = this.pass !== null;
        look(Infinity);
        this.queue = this.sorted(want);
        // (What was looked at ahead may have found none, and another be short of its history since.)
        if (ahead && this.queue.length === 0) {
          look(Infinity);
          this.queue = this.sorted(want);
        }
        const found = this.queue.length;
        if (found === 0) this.refinedAt = this.changes;
        // They were all there are: the same ones again, for the frames an order is made for. (Finding them looks at every brick.)
        this.again = found > 0 && found < want ? frames - 1 : 0;
      }
      this.at = 0;
      if (list.length > from) taken = new Set(list.slice(from));
      next();
    }
    // The next order is made in even parts in the frames this one holds for, the last of them being this.
    if (!this.refined) look(Math.ceil((this.all - (this.pass?.looked ?? 0)) / ((this.again > 0 ? this.again : Math.floor(this.ordered / count)) + 1)));
  }

  /**
   * Looks at up to `most` more bricks for the next order, each one's place in it being its updates, plus
   * {@link REFINE_UPDATES_A_BRICK} for every level-0 brick from the eye, plus {@link REFINE_BEHIND_UPDATES} behind the
   * camera.
   */
  private look(bricks: () => Iterable<B>, idle: (b: B) => boolean, eyes: readonly number[], forwards: readonly number[], history: number, most: number): void {
    const pass = (this.pass ??= { left: bricks()[Symbol.iterator](), looked: 0, most: -1 });
    const e = eyeBricks(eyes);
    const { buckets } = this;
    for (let n = 0; n < most; n++) {
      const { done, value: b } = pass.left.next();
      if (done === true) return;
      pass.looked++;
      if (!idle(b)) continue;
      const k = nearestEye(b, e);
      const key = Math.min(b.updates, history) + REFINE_UPDATES_A_BRICK * brickGap3(b, e[k]!, e[k + 1]!, e[k + 2]!) + (behindEye(b, e, forwards, k) ? REFINE_BEHIND_UPDATES : 0);
      if (key > pass.most) pass.most = key;
      (buckets[key] ??= []).push(b);
    }
  }

  /** Up to `want` of the bricks looked at, in order: the next look begins with the first brick again. */
  private sorted(want: number): B[] {
    const { buckets, pass } = this;
    const out: B[] = [];
    for (let k = 0; k <= pass!.most; k++) {
      const bucket = buckets[k];
      if (bucket === undefined || bucket.length === 0) continue;
      if (out.length === 0) this.first = k;
      for (let i = 0; i < bucket.length && out.length < want; i++) out.push(bucket[i]!);
      bucket.length = 0;
    }
    this.all = pass!.looked;
    this.pass = null;
    return out;
  }
}
