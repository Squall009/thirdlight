/**
 * The settle: liquid moving at run time, a bounded cellular step over the
 * cells a change woke, on the level fill's cells (whole fill steps, 0–15 a
 * cell).
 *
 * Only an **active set** moves: the cells an edit touched or stood beside, and
 * the cells beside every cell the settle itself changed. A world at rest when
 * it loads never moves on its own. Each tick takes the active cells in key
 * order (row, then z, then x, ascending), from where the last tick stopped
 * when there were more than it may take, and lets each one that can move do
 * so, one after another (a cell later in the order reads what the earlier
 * ones wrote):
 *
 * - **A source** below its value fills to it first: the sea and a body marked
 *   `source` (their cells as shipped refill to what the world ships there), a
 *   river (its shipped cells along its course), and the water table (a cell
 *   the world ships as ground that is open now, below the table's level, fills
 *   with the table's liquid to the level: it seeps in).
 * - **Down first**: as much fill as the cell under it takes.
 * - **Then sideways**, when nothing more goes down: toward each of the four
 *   neighbours whose fill lies two steps or more under its own, a share of the
 *   difference each (at least one step), the lowest neighbour first. A cell
 *   with no such neighbour but one a step under it searches its surface (the
 *   cells of its row and liquid at most a step under it, joined side by side,
 *   {@link SETTLE_LEVEL_SEARCH_CELLS} at most) for a place two steps under it
 *   or one that falls, and one step goes there: a surface comes level within a
 *   step, never to a slope of a step a cell. A liquid's flow rate sets how
 *   often it moves sideways: each look at a cell waiting to move sideways
 *   adds its rate to the cell's own share, and it moves when the share
 *   makes a whole (a rate of 1 every look, 0.05 every twentieth; never off
 *   time). The share stays with the cell while it waits, so a cell the bound
 *   carries to later ticks keeps its phase and a slow liquid moves however
 *   large its active set; a rate of 0 never moves sideways (its cells only
 *   fall, and sleep). A cell that sleeps a step
 *   under a neighbour wakes that neighbour (its low place may now lie past
 *   it), so a surface a drain left as a staircase comes level.
 *
 * A liquid enters air, a gas (it takes the cell) and liquid of its own
 * material; ground, built cells, another liquid, a structure's cell and the
 * world's edge stop it. Fill moves, it is never made or lost: only sources add, and nothing
 * takes fill away but an edit. A cell that cannot move sleeps (leaves the
 * set) until a change beside it wakes it again; a cell whose move needs a
 * cell of a chunk that is not resident sleeps parked on that chunk and wakes
 * when the chunk arrives. The ground beside a surface the settle wrote is
 * wetted by the bank's rule (bank.ts), only ever wetter.
 *
 * Deterministic: the same cells, active set, carried position and waiting
 * cells' shares give the same writes, whatever the chunks' load order, the
 * workers or the frame rate. Its only state besides the cells is the active
 * set, the carried position and the shares; none of it is saved: a restore
 * wakes the cells its save changed.
 *
 * Pure: the world is read through the caller's reader; each tick's writes are
 * returned, never made.
 */
import { VOXEL_SIZE_M } from '../coords';
import { courseNearest, type CourseIndex, type CourseNear } from '../structures/course';
import { MATERIAL_ID_MAX, SHAPE_FULL, valueRole, valueShape, valueWetness } from '../record';
import { isGasRole, isLiquidRole, isMediumRole } from '../role-traits';
import type { CellBox } from '../stroke';
import { bankWetness, wetsAsBank, withWetness } from './bank';
import type { CellWrites } from './body';
import { fillShapeAt, FILL_OUTSIDE, liquidValue, withinReach } from './level-fill';

/**
 * Cells that may move in one tick (a count, the same on every machine and tier). With {@link SETTLE_LOOKS_PER_TICK}
 * and {@link SETTLE_SEARCH_CELLS_PER_TICK} it bounds a tick's work: at most that many looks, the looks' level searches
 * reading at most {@link SETTLE_SEARCH_CELLS_PER_TICK} cells and the two searches of the look that crosses it (a
 * search reads {@link SETTLE_LEVEL_SEARCH_CELLS} and its last cell's neighbours at most), and each moving cell's step
 * at most its two searches again.
 */
export const SETTLE_CELLS_PER_TICK = 2048;

/** Active cells one tick may look at (moving or not): those it does not reach wait, in order, for the next tick. */
export const SETTLE_LOOKS_PER_TICK = 4 * SETTLE_CELLS_PER_TICK;

/**
 * Cells a level search walks at most: how far (in cells of one surface) a step of fill finds the low place a surface
 * one step higher than its neighbours drains toward, so a surface comes level, not to a slope of a step a cell.
 */
export const SETTLE_LEVEL_SEARCH_CELLS = 1024;

/**
 * Cells the looks' level searches of one tick read at most: once a tick's searches have read this many, it looks at
 * no more cells (the rest wait, in order, for the next tick), so a wide surface a step off level costs a bounded
 * read a tick and comes level over more ticks.
 */
export const SETTLE_SEARCH_CELLS_PER_TICK = 64 * SETTLE_LEVEL_SEARCH_CELLS;

/** Ticks a second of game time: the settle steps on the fixed simulation step at this rate. */
export const SETTLE_TICK_HZ = 20;

/** A flow rate's steps (thousandths): a waiting cell's share grows by its rate in these at each look, and a whole is this. */
const RATE_STEPS = 1000;

/** How far above or below a river's course its shipped cells count as its own (metres). */
export const SETTLE_RIVER_DEPTH_M = 4;

/** A level and a liquid (cells, voxel id): the sea's or the water table's. */
export interface SettleLevel {
  /** The surface's height in cells. */
  readonly level: number;
  readonly material: number;
}

/** A water body marked `source`, in cells (its seed, level and reach as the level fill reads them). */
export interface SettleBody {
  readonly seed: readonly [number, number, number];
  readonly level: number;
  readonly material: number;
  readonly reach: number;
}

/** A river: its course (metres, indexed) and its liquid. */
export interface SettleRiver {
  readonly course: CourseIndex;
  readonly material: number;
}

/** What refills: the sea, the water table, source bodies and rivers. */
export interface SettleSources {
  readonly sea: SettleLevel | null;
  readonly table: SettleLevel | null;
  readonly bodies: readonly SettleBody[];
  readonly rivers: readonly SettleRiver[];
}

export const NO_SETTLE_SOURCES: SettleSources = Object.freeze({ sea: null, table: null, bodies: Object.freeze([]), rivers: Object.freeze([]) });

/** What the settle reads of a world. */
export interface SettleWorld {
  /** A cell's value as it is now, or {@link FILL_OUTSIDE} (its chunk is not resident). */
  value(x: number, y: number, z: number): number;
  /** A cell's value as the world ships it (the sea composed), or {@link FILL_OUTSIDE}. */
  base(x: number, y: number, z: number): number;
  /** Whether something beside the cell's own voxel closes it (a structure's cell over it). */
  stops?(x: number, y: number, z: number): boolean;
  /**
   * Whether the cell lies outside the world (past its edge): a wall to the liquid, never waited for (absent: the world
   * has no edge). Without it, liquid at the edge pours into the air past it, and a source there refills without end.
   */
  outside?(x: number, y: number, z: number): boolean;
}

/** Counts since the settle began (never times). */
export interface SettleStats {
  ticks: number;
  /** Cells that moved (or refilled), all ticks. */
  moved: number;
  /** The most cells moved in one tick. */
  movedMax: number;
  /** Fill steps moved from one cell to another, and added by sources. */
  steps: number;
  added: number;
  /** Bank cells wetted. */
  banks: number;
  /** Ticks that left active cells for the next (the bound held them). */
  carried: number;
  /** Cells the level searches read, all ticks (looks and steps), and the most the looks' searches read in one tick. */
  searched: number;
  searchedMax: number;
}

const OFF = 32768;
const SPAN = 65536;
const keyOf = (x: number, y: number, z: number): number => ((y + OFF) * SPAN + (z + OFF)) * SPAN + (x + OFF);

const SIDES: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const NEIGHBOURS: ReadonlyArray<readonly [number, number, number]> = [
  [0, -1, 0],
  [0, 1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
];

const isAir = (v: number): boolean => (v & MATERIAL_ID_MAX) === 0;
const isLiquid = (v: number): boolean => v > 0 && !isAir(v) && isLiquidRole(valueRole(v));
/** A liquid's fill steps (0: air or a gas). */
const fillOf = (v: number): number => (isLiquid(v) ? valueShape(v) : 0);
/** Whether a cell is open in the sense of the water table: air or a medium (never ground). */
const isOpen = (v: number): boolean => isAir(v) || isMediumRole(valueRole(v));

const enum Look {
  Sleep,
  Wait,
  Move,
  Park,
}

export class FluidSettle {
  private readonly active = new Set<number>();
  /** Cells waiting for a chunk, by the chunk's key. */
  private readonly parked = new Map<string, Set<number>>();
  /** This tick's writes, by cell key (what reads see first). */
  private readonly pending = new Map<number, number>();
  /** Where the last tick stopped when it left cells for the next (-1: it took them all). */
  private cursor = -1;
  /** Each cell waiting on its liquid's rate to move sideways: its share so far (thousandths, under a whole). */
  private readonly shares = new Map<number, number>();
  /** The cells whose share made a whole at this tick's look (they may move sideways in its step). */
  private readonly due = new Set<number>();
  private parkAt = '';
  private readonly near: CourseNear = { d: 0, y: 0, half: 0, tx: 0, tz: 0 };
  readonly stats: SettleStats = { ticks: 0, moved: 0, movedMax: 0, steps: 0, added: 0, banks: 0, carried: 0, searched: 0, searchedMax: 0 };
  /** Cells this tick's searches have read so far. */
  private searchedNow = 0;

  constructor(
    private readonly world: SettleWorld,
    /** The world grid's chunk shift (cells to chunks). */
    private readonly shift: number,
    /** A liquid's flow rate (voxel id → rate; 1 water). */
    private readonly rateOf: (material: number) => number,
    private sources: SettleSources = NO_SETTLE_SOURCES,
  ) {}

  setSources(s: SettleSources): void {
    this.sources = s;
  }

  /** Active cells (waiting to be looked at). */
  get activeCount(): number {
    return this.active.size;
  }

  /** Cells parked on chunks that are not resident. */
  get parkedCount(): number {
    let n = 0;
    for (const s of this.parked.values()) n += s.size;
    return n;
  }

  /** Whether anything may still move (active or parked cells). */
  get asleep(): boolean {
    return this.active.size === 0;
  }

  /** A cell joins the active set. */
  wake(x: number, y: number, z: number): void {
    this.active.add(keyOf(x, y, z));
  }

  /** A cell and its six neighbours join the active set. */
  wakeAround(x: number, y: number, z: number): void {
    this.wake(x, y, z);
    for (const [dx, dy, dz] of NEIGHBOURS) this.wake(x + dx, y + dy, z + dz);
  }

  /**
   * A change inside `box` (cells): the liquid cells within a cell of it, and its cells a source would fill, join the
   * active set (a dig's own cells hold air and move nothing unless a source fills them).
   */
  wakeBox(box: CellBox): void {
    for (let y = box.minY - 1; y <= box.maxY + 1; y++) {
      for (let z = box.minZ - 1; z <= box.maxZ + 1; z++) {
        for (let x = box.minX - 1; x <= box.maxX + 1; x++) {
          const v = this.world.value(x, y, z);
          if (v === FILL_OUTSIDE) continue;
          if (isLiquid(v) || this.target(x, y, z) !== 0) this.wake(x, y, z);
        }
      }
    }
  }

  /** A chunk became resident: the cells parked on it wake. */
  resident(cx: number, cy: number, cz: number): void {
    const k = `${cx},${cy},${cz}`;
    const p = this.parked.get(k);
    if (p === undefined) return;
    this.parked.delete(k);
    for (const c of p) this.active.add(c);
  }

  /** Everything forgotten (a new run): the cells stay as they are. */
  clear(): void {
    this.active.clear();
    this.parked.clear();
    this.pending.clear();
    this.cursor = -1;
    this.shares.clear();
    this.due.clear();
  }

  /** One tick: the cells that move, moved; their writes returned (sorted by cell, each once, only real changes). */
  tick(): CellWrites {
    this.stats.ticks++;
    this.due.clear();
    this.searchedNow = 0;
    const keys = Float64Array.from(this.active).sort();
    const n = keys.length;
    let start = 0;
    if (this.cursor >= 0) {
      // The first key past where the last tick stopped.
      let lo = 0;
      let hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (keys[mid]! <= this.cursor) lo = mid + 1;
        else hi = mid;
      }
      start = lo === n ? 0 : lo;
    }
    const take: number[] = [];
    let looked = 0;
    for (; looked < n && looked < SETTLE_LOOKS_PER_TICK && take.length < SETTLE_CELLS_PER_TICK && this.searchedNow < SETTLE_SEARCH_CELLS_PER_TICK; looked++) {
      const k = keys[(start + looked) % n]!;
      const [x, y, z] = unkey(k);
      const l = this.look(x, y, z, k);
      if (l !== Look.Wait) this.shares.delete(k);
      if (l === Look.Move) take.push(k);
      else if (l === Look.Sleep) this.active.delete(k);
      else if (l === Look.Park) {
        this.active.delete(k);
        let set = this.parked.get(this.parkAt);
        if (set === undefined) this.parked.set(this.parkAt, (set = new Set()));
        set.add(k);
      }
    }
    this.stats.searchedMax = Math.max(this.stats.searchedMax, this.searchedNow);
    if (looked < n) {
      this.cursor = keys[(start + looked - 1) % n]!;
      this.stats.carried++;
    } else this.cursor = -1;
    let moved = 0;
    for (const k of take) {
      const [x, y, z] = unkey(k);
      if (this.step(x, y, z, this.due.has(k))) moved++;
      else this.active.delete(k);
    }
    this.stats.moved += moved;
    this.stats.movedMax = Math.max(this.stats.movedMax, moved);
    this.wetBanks();
    return this.flush();
  }

  /** A cell's value as this tick has it. */
  private get(x: number, y: number, z: number): number {
    const p = this.pending.get(keyOf(x, y, z));
    return p !== undefined ? p : this.world.value(x, y, z);
  }

  private put(x: number, y: number, z: number, v: number): void {
    this.pending.set(keyOf(x, y, z), v);
  }

  /** Whether liquid of `material` may enter a cell holding `v`. */
  private accepts(v: number, material: number, x: number, y: number, z: number): boolean {
    if (v === FILL_OUTSIDE || this.world.outside?.(x, y, z) === true) return false;
    if (!(isAir(v) || isGasRole(valueRole(v)) || (isLiquid(v) && (v & MATERIAL_ID_MAX) === material))) return false;
    return this.world.stops?.(x, y, z) !== true;
  }

  /** The value a source fills a cell to (0: no source there). */
  private target(x: number, y: number, z: number): number {
    const s = this.sources;
    if (s.sea !== null || s.bodies.length > 0 || s.rivers.length > 0) {
      const b = this.world.base(x, y, z);
      if (b !== FILL_OUTSIDE && isLiquid(b)) {
        const m = b & MATERIAL_ID_MAX;
        if (s.sea !== null && s.sea.material === m && y < s.sea.level) return b;
        for (const body of s.bodies) if (body.material === m && y < body.level && withinReach(body, x, z)) return b;
        const cm = VOXEL_SIZE_M;
        for (const r of s.rivers) {
          if (r.material !== m || !courseNearest(r.course, (x + 0.5) * cm, (z + 0.5) * cm, this.near)) continue;
          if (this.near.d <= this.near.half + cm && Math.abs((y + 0.5) * cm - this.near.y) <= SETTLE_RIVER_DEPTH_M) return b;
        }
      }
    }
    const t = s.table;
    if (t !== null && y < t.level) {
      const shape = fillShapeAt(t.level, y);
      if (shape > 0) {
        const b = this.world.base(x, y, z);
        if (b !== FILL_OUTSIDE && !isOpen(b)) return liquidValue(t.material, shape);
      }
    }
    return 0;
  }

  /** Whether a source's value would raise a cell holding `v`. */
  private refills(v: number, target: number, x: number, y: number, z: number): boolean {
    if (target === 0 || v === FILL_OUTSIDE) return false;
    return this.accepts(v, target & MATERIAL_ID_MAX, x, y, z) && fillOf(v) < valueShape(target);
  }

  /**
   * Whether cell `k`, waiting to move sideways, may do so at this look (its liquid's rate added to its share; a whole
   * spent). A rate of 1 or more always may; 0 never.
   */
  private sidewaysDue(k: number, material: number): boolean {
    const r = this.rateSteps(material);
    if (r >= RATE_STEPS) return true;
    const share = (this.shares.get(k) ?? 0) + r;
    if (share >= RATE_STEPS) {
      this.shares.delete(k);
      return true;
    }
    this.shares.set(k, share);
    return false;
  }

  /** A liquid's rate in thousandths ({@link RATE_STEPS} or more: it moves sideways at every look). */
  private rateSteps(material: number): number {
    return Math.round(Math.max(0, this.rateOf(material)) * RATE_STEPS);
  }

  private park(x: number, y: number, z: number): Look {
    const s = this.shift;
    this.parkAt = `${x >> s},${y >> s},${z >> s}`;
    return Look.Park;
  }

  /** What a cell (key `k`) would do now (nothing written but its share). */
  private look(x: number, y: number, z: number, k: number): Look {
    if (this.world.outside?.(x, y, z) === true) return Look.Sleep;
    const v = this.get(x, y, z);
    if (v === FILL_OUTSIDE) return this.park(x, y, z);
    if (this.refills(v, this.target(x, y, z), x, y, z)) return Look.Move;
    if (!isLiquid(v)) return Look.Sleep;
    const f = valueShape(v);
    const m = v & MATERIAL_ID_MAX;
    const b = this.get(x, y - 1, z);
    if (b === FILL_OUTSIDE) return this.park(x, y - 1, z);
    if (this.accepts(b, m, x, y - 1, z) && fillOf(b) < SHAPE_FULL) return Look.Move;
    if (this.rateSteps(m) === 0) return Look.Sleep;
    let side = false;
    let step = false;
    let higher = 0;
    for (const [dx, dz] of SIDES) {
      if (this.world.outside?.(x + dx, y, z + dz) === true) continue;
      const nv = this.get(x + dx, y, z + dz);
      if (nv === FILL_OUTSIDE) return this.park(x + dx, y, z + dz);
      if (!this.accepts(nv, m, x + dx, y, z + dz)) continue;
      const nf = fillOf(nv);
      if (nf <= f - 2) side = true;
      else if (nf === f - 1) step = true;
      else if (nf === f + 1) higher++;
    }
    if (!side && !(step && f > 1 && this.lowPlace(x, y, z, m, f) !== null) && !(higher > 0 && this.highPlace(x, y, z, m, f) !== null)) {
      // At rest a step under its neighbours: they may now reach a low place through it (each wake goes a step up, so
      // a staircase left by a drain comes level, and the waking ends).
      if (higher > 0) for (const [dx, dz] of SIDES) if (fillOf(this.get(x + dx, y, z + dz)) === f + 1 && isLiquid(this.get(x + dx, y, z + dz))) this.wake(x + dx, y, z + dz);
      return Look.Sleep;
    }
    if (!this.sidewaysDue(k, m)) return Look.Wait;
    this.due.add(k);
    return Look.Move;
  }

  /** A cell's move: refill, down, then sideways (`due`: its look found its share whole). False: nothing moved. */
  private step(x: number, y: number, z: number, due: boolean): boolean {
    let v = this.get(x, y, z);
    if (v === FILL_OUTSIDE) return false;
    let changed = false;
    const t = this.target(x, y, z);
    if (this.refills(v, t, x, y, z)) {
      this.stats.added += valueShape(t) - fillOf(v);
      v = t;
      this.put(x, y, z, v);
      changed = true;
    }
    if (!isLiquid(v)) {
      if (changed) this.wakeAround(x, y, z);
      return changed;
    }
    const m = v & MATERIAL_ID_MAX;
    let f = valueShape(v);
    const b = this.get(x, y - 1, z);
    let downOpen = this.accepts(b, m, x, y - 1, z) && fillOf(b) < SHAPE_FULL;
    if (downOpen) {
      const g = fillOf(b);
      const amt = Math.min(f, SHAPE_FULL - g);
      this.put(x, y - 1, z, liquidValue(m, g + amt));
      this.wakeAround(x, y - 1, z);
      f -= amt;
      this.stats.steps += amt;
      changed = true;
      downOpen = g + amt < SHAPE_FULL;
    }
    if (f > 0 && !downOpen && (due || this.rateSteps(m) >= RATE_STEPS)) {
      const f0 = f;
      const sides: { x: number; z: number; fill: number }[] = [];
      for (const [dx, dz] of SIDES) {
        const nv = this.get(x + dx, y, z + dz);
        if (this.accepts(nv, m, x + dx, y, z + dz) && fillOf(nv) <= f - 2) sides.push({ x: x + dx, z: z + dz, fill: fillOf(nv) });
      }
      // The lowest first (a stable sort keeps the fixed order among equals).
      sides.sort((a, c) => a.fill - c.fill);
      const k = sides.length;
      for (const s of sides) {
        const d = f - s.fill;
        if (d < 2) continue;
        const mv = Math.max(1, Math.floor(d / (k + 1)));
        f -= mv;
        this.put(s.x, y, s.z, liquidValue(m, s.fill + mv));
        this.wakeAround(s.x, y, s.z);
        this.stats.steps += mv;
        changed = true;
      }
      if (f === f0 && f > 1) {
        // A step a cell is not rest: one step to the low place the surface leads to.
        const low = this.lowPlace(x, y, z, m, f);
        if (low !== null) {
          const [lx, ly, lz] = low;
          this.put(lx, ly, lz, liquidValue(m, fillOf(this.get(lx, ly, lz)) + 1));
          this.wakeAround(lx, ly, lz);
          f -= 1;
          this.stats.steps += 1;
          changed = true;
        } else if (f < SHAPE_FULL - 1) {
          // Or a step under its surface: one step from the high place the surface leads to.
          const high = this.highPlace(x, y, z, m, f);
          if (high !== null) {
            const [hx, hy, hz] = high;
            const hf = fillOf(this.get(hx, hy, hz));
            this.put(hx, hy, hz, hf > 1 ? liquidValue(m, hf - 1) : 0);
            this.wakeAround(hx, hy, hz);
            f += 1;
            this.stats.steps += 1;
            changed = true;
          }
        }
      }
    }
    if (!changed) return false;
    this.put(x, y, z, f > 0 ? liquidValue(m, f) : 0);
    this.wakeAround(x, y, z);
    return true;
  }

  /**
   * The low place a surface standing at `f` in cell (x, y, z) leads to (null: none within the search): from the
   * cell, side by side through cells of its row holding its liquid at `f` − 1 or more over a cell that takes no more,
   * the first cell (in the walk's fixed order) that takes the liquid and holds `f` − 2 or less, or `f` − 1 or less with
   * a cell under it that takes more.
   */
  private lowPlace(x: number, y: number, z: number, m: number, f: number): [number, number, number] | null {
    const seen = new Set<number>([keyOf(x, y, z)]);
    const queue: number[] = [x, z];
    for (let q = 0; q < queue.length && seen.size <= SETTLE_LEVEL_SEARCH_CELLS; q += 2) {
      const cx = queue[q]!;
      const cz = queue[q + 1]!;
      for (const [dx, dz] of SIDES) {
        const nx = cx + dx;
        const nz = cz + dz;
        const k = keyOf(nx, y, nz);
        if (seen.has(k)) continue;
        seen.add(k);
        const nv = this.get(nx, y, nz);
        if (!this.accepts(nv, m, nx, y, nz)) continue;
        const nf = fillOf(nv);
        const under = this.get(nx, y - 1, nz);
        const falls = this.accepts(under, m, nx, y - 1, nz) && fillOf(under) < SHAPE_FULL;
        if (nf <= f - 2 || (falls && nf <= f - 1)) return this.searched(seen.size, [nx, y, nz]);
        if (nf >= f - 1) queue.push(nx, nz);
      }
    }
    return this.searched(seen.size, null);
  }

  /** A search's cells counted (this tick's and all ticks'); its answer passed on. */
  private searched<T>(cells: number, answer: T): T {
    this.searchedNow += cells;
    this.stats.searched += cells;
    return answer;
  }

  /**
   * The high place a surface standing at `f` in cell (x, y, z) is a step under (null: none within the search): from
   * the cell, side by side through cells of its row holding its liquid at `f` or `f` + 1, the first cell (in the
   * walk's fixed order) holding it at `f` + 2 or more. Both searches are needed: a drain leaves a staircase whose low
   * end wakes last.
   */
  private highPlace(x: number, y: number, z: number, m: number, f: number): [number, number, number] | null {
    const seen = new Set<number>([keyOf(x, y, z)]);
    const queue: number[] = [x, z];
    for (let q = 0; q < queue.length && seen.size <= SETTLE_LEVEL_SEARCH_CELLS; q += 2) {
      const cx = queue[q]!;
      const cz = queue[q + 1]!;
      for (const [dx, dz] of SIDES) {
        const nx = cx + dx;
        const nz = cz + dz;
        const k = keyOf(nx, y, nz);
        if (seen.has(k)) continue;
        seen.add(k);
        const nv = this.get(nx, y, nz);
        if (!isLiquid(nv) || (nv & MATERIAL_ID_MAX) !== m || this.world.stops?.(nx, y, nz) === true || this.world.outside?.(nx, y, nz) === true) continue;
        const nf = valueShape(nv);
        if (nf >= f + 2) return this.searched(seen.size, [nx, y, nz]);
        if (nf >= f) queue.push(nx, nz);
      }
    }
    return this.searched(seen.size, null);
  }

  /** The ground beside each surface this tick wrote, wetted by the bank's rule (never drier than it was). */
  private wetBanks(): void {
    const m = VOXEL_SIZE_M;
    const surfaces: number[] = [];
    for (const [k, v] of this.pending) if (isLiquid(v)) surfaces.push(k);
    for (const k of surfaces) {
      const [x, y, z] = unkey(k);
      const v = this.pending.get(k)!;
      const over = this.get(x, y + 1, z);
      if (isLiquid(over)) continue;
      const level = y + valueShape(v) / SHAPE_FULL;
      for (const [dx, dz] of SIDES) {
        for (let r = y; ; r++) {
          const w = bankWetness((r - level) * m);
          if (w === 0) break;
          const g = this.get(x + dx, r, z + dz);
          if (g === FILL_OUTSIDE || !wetsAsBank(g) || valueWetness(g) >= w) continue;
          this.put(x + dx, r, z + dz, withWetness(g, w));
          this.stats.banks++;
        }
      }
    }
  }

  /** The tick's writes, in key order, only where the world holds another value; the pending writes cleared. */
  private flush(): CellWrites {
    const keys = Float64Array.from(this.pending.keys()).sort();
    const cells: number[] = [];
    const values: number[] = [];
    for (const k of keys) {
      const [x, y, z] = unkey(k);
      const v = this.pending.get(k)!;
      if (this.world.value(x, y, z) === v) continue;
      cells.push(x, y, z);
      values.push(v);
    }
    this.pending.clear();
    return { cells: Int32Array.from(cells), values: Uint32Array.from(values) };
  }
}

function unkey(k: number): [number, number, number] {
  const x = (k % SPAN) - OFF;
  const t = Math.floor(k / SPAN);
  return [x, Math.floor(t / SPAN) - OFF, (t % SPAN) - OFF];
}
