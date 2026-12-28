/**
 * The settle: liquid moving at run time, near whoever plays, with momentum.
 *
 * What moves is **spans**: a cell column's open run of cells from its floor (ground, a built cell, another liquid) to
 * its roof, holding a depth of one liquid. Two spans side by side that open onto each other share a **pipe** through
 * the rows both have open. A tick speeds each pipe's water up by the difference of the two surfaces, slows it by
 * friction, and moves what it carries: water surges through a breach, runs up a far wall, sloshes and comes to rest
 * (the "virtual pipes" form of the shallow water equations). Within a span water stands on the floor, so what pours
 * off an edge is at its foot in the same tick.
 *
 * **What it costs is bounded three ways**, each a count, never a time, so the water goes the same way on every machine:
 *
 * - *Only what moves*: spans are kept in tiles of {@link SETTLE_TILE_CELLS} cells a side; a tile whose water rests
 *   sleeps, and costs nothing until water comes over its border or an edit wakes it. A world at rest never moves.
 * - *Only what is near*: `near` says how close a tile is to whoever plays. Near ones run at the full rate, those a
 *   little further (and near ones that hardly move) at one tick in {@link SETTLE_FAR_EVERY}, and water beyond is **frozen**: its cells are written as it
 *   stands, its spans are let go, and it moves on when somebody comes near.
 * - *Only so much a tick*: at most {@link SETTLE_SPANS_PER_TICK} spans move, {@link SETTLE_READS_PER_TICK} cells are
 *   read and {@link SETTLE_CHUNK_WRITES_PER_TICK} chunk columns are written; the tiles that wait have their turn next,
 *   so more water than that moves slower, never dearer.
 *
 * **Cells and what is held.** Depths are whole units ({@link SETTLE_STEP_UNITS} a fill step) and a move takes from one
 * span what it gives the other, so nothing is made or lost but by sources. The world's cells hold whole fill steps:
 * they are written from the depths, a chunk column at most every {@link SETTLE_WRITE_EVERY} ticks (each write derives
 * its chunks again), and stand within a step of them; `levelAt` answers what is held, for who needs it now.
 *
 * - **A source's span** stands at its level: the sea, a body marked `source` and a river as the world ships them, and
 *   the water table (ground the world ships that is open now, under the table's level, seeps full). It gives and takes.
 * - **A flow rate** under 1 slows a liquid and takes its momentum (lava creeps); at 0 it only falls.
 * - A liquid enters air, a gas (it takes the cell) and liquid of its own material; ground, built cells, another liquid,
 *   a structure's cell and the world's edge stop it. A film under a step stays where it is, so a puddle ends.
 * - A roofed span that is full is under pressure (a little more than it holds), so water rises on the other side of a
 *   wall it passes under.
 * - A cell of a chunk that is not resident is a wall until the chunk arrives.
 * - The ground beside a surface it wrote is wetted by the bank's rule (bank.ts), only ever wetter.
 *
 * Deterministic: the same cells, edits and places give the same writes. None of its state is saved: a restore wakes the
 * cells its save changed. Pure: the world is read through the caller's reader; writes are returned, never made.
 */
import { VOXEL_SIZE_M } from '../coords';
import { courseNearest, type CourseIndex, type CourseNear } from '../structures/course';
import { MATERIAL_ID_MAX, SHAPE_FULL, valueRole, valueShape, valueWetness } from '../record';
import { isGasRole, isLiquidRole, isMediumRole } from '../role-traits';
import type { CellBox } from '../stroke';
import { bankWetness, wetsAsBank, withWetness } from './bank';
import type { CellWrites } from './body';
import { fillShapeAt, FILL_OUTSIDE, liquidValue, withinReach } from './level-fill';

/** Ticks a second of game time: the settle steps on the fixed simulation step at this rate. */
export const SETTLE_TICK_HZ = 20;
/** Cells a side of a tile: what wakes, sleeps and is counted as one (4 m). */
export const SETTLE_TILE_CELLS = 8;
/** Spans that may move in one tick (a count, the same on every machine and tier). */
export const SETTLE_SPANS_PER_TICK = 5120;
/** Cells one tick may read to find where water can go (what is not reached is looked at in the next ticks). */
export const SETTLE_READS_PER_TICK = 16384;
/** Chunk columns one tick may write (each is derived and drawn again). */
export const SETTLE_CHUNK_WRITES_PER_TICK = 2;
/** Ticks at least between two writes of one chunk column. */
export const SETTLE_WRITE_EVERY = 4;
/** Metres round whoever plays in which water moves at the full rate, and out to where it moves at all. */
export const SETTLE_NEAR_M = 48;
export const SETTLE_REACH_M = 96;
/** A tile past {@link SETTLE_NEAR_M} moves one tick in this many. */
export const SETTLE_FAR_EVERY = 4;
/** Numbers {@link FluidSettle.takeSurfaces} hands over a tile: its corner's cell (x, z), then a height a column (rows along z). */
export const SETTLE_SURFACE_FLOATS = 2 + SETTLE_TILE_CELLS * SETTLE_TILE_CELLS;
/** Units a fill step is held in. */
export const SETTLE_STEP_UNITS = 256;

/** How close a place is to whoever plays: at the full rate, at the slow one, or not at all. */
export const enum SettleNear {
  Near,
  Far,
  Frozen,
}

const CELL = SETTLE_STEP_UNITS * SHAPE_FULL;
const DT = 1 / SETTLE_TICK_HZ;
/** Gravity in cells/s². */
const G = 9.81 / VOXEL_SIZE_M;
/** The most of a pipe's opening that speeds its water up (cells): what keeps a tick of this length stable in deep water. */
const PIPE_MAX = 4;
/** Friction: a share a second, and by the speed over the depth (shallow water drags on its floor). */
const DRAG = 0.5;
const DRAG_FLOOR = 0.04;
/** The fastest a pipe runs (cells/s). */
const SPEED_MAX = 14;
/** How much head a cell's worth of water over what a roofed span holds makes (cells), and the opening it moves through. */
const PRESS = 32;
const PRESS_OPEN = 0.12;
/** Turns a tick the pipes under pressure take. */
const PRESS_TURNS = 8;
/** The film that stays where it is. */
const FILM = SETTLE_STEP_UNITS;
/** A move under this leaves a tile as at rest; a move over it into a sleeping tile wakes it. */
const STILL = 16;
/** A tile whose moves all stay under this is calm: it takes a turn as seldom as a far one, so its room goes to what runs. */
const CALM = 64;
/** Turns a tile rests before it sleeps. */
const REST_TICKS = 6;
/** A cell's written fill follows the depth once they are this far apart (units): over half a step, so it does not flicker. */
const FOLLOWS = Math.round(0.6 * SETTLE_STEP_UNITS);
/** A resting column takes a resting neighbour's written surface when its own is this near (units), so rest is flat. */
const LEVELS = Math.round(0.8 * SETTLE_STEP_UNITS);
/**
 * No tile's key. Not a whole number: a field that holds one first and a key past 2^30 later changes its kind in the
 * engine, which then throws away every loop it compiled for the settle (16 ms in the middle of a flood).
 */
const TOOK_ALL = -0.5;
/** Ticks a tile's surface is still shown as held once it rests: its cells are written and drawn by then. */
const SHOWN_TICKS = 2 * SETTLE_TICK_HZ;
/** Frozen tiles looked at a tick (somebody may have come near). */
const THAWS_PER_TICK = 64;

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
  /** Spans that took a turn, all ticks, and the most in one tick. */
  moved: number;
  movedMax: number;
  /** Units added by sources, less what they took back. */
  added: number;
  /** Bank cells wetted. */
  banks: number;
  /** Ticks that left tiles, reads or writes for the next (a bound held them). */
  carried: number;
  /** Cells read to find where water can go, all ticks, and the most in one tick. */
  reads: number;
  readsMax: number;
  /** Chunk columns written, and the most in one tick. */
  writes: number;
  writesMax: number;
  /** Tiles frozen because nobody was near, and thawed again. */
  frozen: number;
  thawed: number;
}

/** A surface held at a point: its height (cells) and the water's speed (cells/s). */
export interface HeldSurface {
  readonly material: number;
  readonly level: number;
  readonly u: number;
  readonly w: number;
}

const OFF = 32768;
const SPAN = 65536;
/** A column's key; a tile's and a chunk column's are made the same way of their own coordinates. */
const colOf = (x: number, z: number): number => (z + OFF) * SPAN + (x + OFF);
const xOf = (k: number): number => (k % SPAN) - OFF;
const zOf = (k: number): number => Math.floor(k / SPAN) - OFF;

const SIDES: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const isAir = (v: number): boolean => (v & MATERIAL_ID_MAX) === 0;
const isLiquid = (v: number): boolean => v > 0 && !isAir(v) && isLiquidRole(valueRole(v));
/** Whether a cell is open in the sense of the water table: air or a medium (never ground). */
const isOpen = (v: number): boolean => isAir(v) || isMediumRole(valueRole(v));

/** A column's open run (rows are cells). What a tick's moves read of it lies in {@link Numbers}, at `id`. */
interface Span {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  readonly tile: Tile;
  /** The first open row, and the first row past those known to be open; `roofed`: something closes that row. */
  readonly bed: number;
  open: number;
  roofed: boolean;
  /** The row past the highest that held liquid when read or written. */
  top: number;
  /** The rows of each side looked through for neighbours, up to (not with) this. */
  readonly seen: [number, number, number, number];
  readonly pipes: number[];
  /** The fill steps it is to be written at (-1: its depth's nearest). */
  restAt: number;
  /** Let go while it waited to be written. */
  gone: boolean;
}

interface Tile {
  readonly id: number;
  readonly key: number;
  readonly spans: Span[];
  /** The pipes with an end here (null: to be gathered again). */
  pipes: Int32Array | null;
  /** Woken or moving: it takes turns. */
  awake: boolean;
  calm: boolean;
  still: number;
}

/** Rows of numbers that grow together, their free places used again: what a tick reads for every span or pipe. */
class Places {
  private readonly free: number[] = [];
  private used = 0;
  constructor(
    private readonly grow: (size: number) => void,
    private size: number,
  ) {
    grow(size);
  }
  take(): number {
    const at = this.free.pop();
    if (at !== undefined) return at;
    if (this.used === this.size) this.grow((this.size *= 2));
    return this.used++;
  }
  give(at: number): void {
    this.free.push(at);
  }
}

const grownI = (a: Int32Array, n: number): Int32Array<ArrayBuffer> => {
  const b = new Int32Array(n);
  b.set(a);
  return b;
};
const grownF = (a: Float64Array, n: number): Float64Array<ArrayBuffer> => {
  const b = new Float64Array(n);
  b.set(a);
  return b;
};

/** Spans there is room for from the start: about what lies within reach, as growing makes the engine compile its loops again. */
const SPANS_START = 32768;

/** The roof of a span that has none (cells): over anything. */
const SKY = 1 << 24;

/** Every span's and pipe's numbers, side by side: a tick goes through thousands of them. */
class Numbers {
  /** A span: units over its floor; its floor; its roof ({@link SKY}: none); a source's units (0: none); its liquid. */
  depth = new Int32Array(0);
  bed = new Int32Array(0);
  roof = new Int32Array(0);
  source = new Int32Array(0);
  material = new Int32Array(0);
  /** The fill steps its cells were written to (-1: they are not one column on its floor, so they are written whole). */
  written = new Int32Array(0);
  /** Whether it waits to be written, and its tile's id. */
  dirty = new Int32Array(0);
  tile = new Int32Array(0);
  /** The depth its neighbours were looked for up to (units): under it there is nothing new to find. */
  looked = new Int32Array(0);
  readonly spans = new Places((n) => {
    for (const k of ['depth', 'bed', 'roof', 'source', 'material', 'written', 'dirty', 'tile', 'looked'] as const) this[k] = grownI(this[k], n);
  }, SPANS_START);
  /** A pipe: its two spans, its lowest row, the speed from a to b (cells/s), the tick it moved last, 1 along x. */
  a = new Int32Array(0);
  b = new Int32Array(0);
  lo = new Int32Array(0);
  turn = new Int32Array(0);
  alongX = new Int32Array(0);
  u = new Float64Array(0);
  readonly pipes = new Places((n) => {
    for (const k of ['a', 'b', 'lo', 'turn', 'alongX'] as const) this[k] = grownI(this[k], n);
    this.u = grownF(this.u, n);
  }, 2 * SPANS_START);

  /** A span's surface as the pipes feel it (cells): over a roof it is full to, the pressure. */
  head(i: number): number {
    const h = this.bed[i]! + this.depth[i]! / CELL;
    const roof = this.roof[i]!;
    return h > roof ? roof + (h - roof) * PRESS : h;
  }

  pressed(i: number): boolean {
    return this.roof[i] !== SKY && this.depth[i]! > (this.roof[i]! - this.bed[i]!) * CELL;
  }

  /** The fill steps a span has room for (a roofed one: up to its roof). */
  room(i: number): number {
    return (this.roof[i]! - this.bed[i]!) * SHAPE_FULL;
  }
}

export class FluidSettle {
  private n = new Numbers();
  /** The spans by their id. */
  private readonly byId: (Span | null)[] = [];
  /** Each tile's most carried over in the tick, by its id; the tiles by their id. */
  private most = new Int32Array(0);
  private readonly tileById: (Tile | null)[] = [];
  private readonly tileIds = new Places((n) => {
    this.most = grownI(this.most, n);
  }, 1024);
  /** Each liquid's flow rate as asked for in this tick (-1: not yet). */
  private readonly rates = new Float64Array(MATERIAL_ID_MAX + 1);
  private readonly columns = new Map<number, Span[]>();
  private readonly tiles = new Map<number, Tile>();
  private awake = new Set<Tile>();
  /** Cells to look at at the next tick: column, then rows. */
  private readonly woken = new Map<number, Set<number>>();
  /** Tiles let go because nobody was near: the cells that wake them. */
  private readonly frozen = new Map<number, { x: number; y: number; z: number }[]>();
  /** The frozen tile looked at last. */
  private thawAt = 0;
  /** Spans whose neighbours wait for a chunk, by the chunk's key. */
  private readonly parked = new Map<string, Set<number>>();
  /** Chunk columns to write: the spans whose cells no longer show them, and the tick from which it may be written. */
  private readonly dirty = new Map<number, Span[]>();
  private readonly writtenAt = new Map<number, number>();
  /** Where the last tick stopped among the tiles ({@link TOOK_ALL}: it took them all). */
  private cursor = TOOK_ALL;
  private readsLeft = 0;
  /** Tiles whose surface the picture has not been told of yet, and those at rest it is told to let go of, from that tick on. */
  private readonly moved = new Set<number>();
  private readonly leaving = new Map<number, number>();
  private readonly nearest: CourseNear = { d: 0, y: 0, half: 0, tx: 0, tz: 0 };
  readonly stats: SettleStats = { ticks: 0, moved: 0, movedMax: 0, added: 0, banks: 0, carried: 0, reads: 0, readsMax: 0, writes: 0, writesMax: 0, frozen: 0, thawed: 0 };

  constructor(
    private readonly world: SettleWorld,
    /** The world grid's chunk shift (cells to chunks). */
    private readonly shift: number,
    /** A liquid's flow rate (voxel id → rate; 1 water). */
    private readonly rateOf: (material: number) => number,
    private sources: SettleSources = NO_SETTLE_SOURCES,
    /** How close a cell column is to whoever plays (absent: everything is near). */
    private readonly near: (x: number, z: number) => SettleNear = () => SettleNear.Near,
  ) {}

  setSources(s: SettleSources): void {
    this.sources = s;
  }

  /** Tiles that move, cells waiting to be looked at and chunk columns waiting to be written. */
  get activeCount(): number {
    return this.awake.size + this.woken.size + this.dirty.size;
  }

  /** Spans that wait for a chunk that is not resident. */
  get parkedCount(): number {
    let n = 0;
    for (const s of this.parked.values()) n += s.size;
    return n;
  }

  /** Tiles frozen until somebody comes near. */
  get frozenCount(): number {
    return this.frozen.size;
  }

  /** Spans held (moving, or at rest beside what moved). */
  get heldCount(): number {
    let n = 0;
    for (const t of this.tiles.values()) n += t.spans.length;
    return n;
  }

  /** Whether nothing moves and nothing waits to be written (water frozen far away or parked may move later). */
  get asleep(): boolean {
    return this.activeCount === 0;
  }

  /** Whether a tick has anything to do: asleep, only frozen water and what is shown of water at rest are looked after. */
  get idle(): boolean {
    return this.asleep && this.frozen.size === 0 && this.leaving.size === 0;
  }

  /** Units of a material held, less what the cells show of it: what the world's cells are short of. */
  heldOver(material: number): number {
    let n = 0;
    for (const t of this.tiles.values()) for (const { id } of t.spans) if (this.n.material[id] === material) n += this.n.depth[id]! - Math.max(0, this.n.written[id]!) * SETTLE_STEP_UNITS;
    return n;
  }

  /** What is held at a point (cells) of a span that moves: null where the cells say all there is to say. */
  levelAt(x: number, y: number, z: number): HeldSurface | null {
    const s = this.spanAt(x, y, z);
    const { n } = this;
    if (s === null || !s.tile.awake || n.depth[s.id]! <= 0) return null;
    let u = 0;
    let w = 0;
    for (const p of s.pipes) {
      if (n.alongX[p] === 1) u += n.u[p]! / 2;
      else w += n.u[p]! / 2;
    }
    return { material: n.material[s.id]!, level: Math.min(s.bed + n.depth[s.id]! / CELL, n.roof[s.id]!), u, w };
  }

  /**
   * The surfaces of the tiles that moved since the last call, for the picture ({@link SETTLE_SURFACE_FLOATS} each,
   * heights in cells; NaN: no water held there; null: none moved). A tile that came to rest is handed over once more as
   * it rests, and a while later as nothing, when its cells show it.
   */
  takeSurfaces(): Float32Array<ArrayBuffer> | null {
    const now = this.stats.ticks;
    for (const [key, until] of this.leaving) {
      if (now < until) continue;
      this.leaving.delete(key);
      if (this.tiles.get(key)?.awake !== true) this.moved.add(key);
    }
    if (this.moved.size === 0) return null;
    const out = new Float32Array(this.moved.size * SETTLE_SURFACE_FLOATS).fill(NaN);
    const { depth, bed, roof, written } = this.n;
    let at = 0;
    for (const key of this.moved) {
      const x0 = xOf(key) * SETTLE_TILE_CELLS;
      const z0 = zOf(key) * SETTLE_TILE_CELLS;
      out[at] = x0;
      out[at + 1] = z0;
      const t = this.tiles.get(key);
      if (t !== undefined && (t.awake || this.leaving.has(key))) {
        for (const s of t.spans) {
          const i = s.id;
          const steps = t.awake ? depth[i]! / SETTLE_STEP_UNITS : s.restAt >= 0 ? s.restAt : written[i]!;
          if (steps <= 0) continue;
          const h = Math.min(bed[i]! + steps / SHAPE_FULL, roof[i]!);
          const k = at + 2 + (s.z - z0) * SETTLE_TILE_CELLS + (s.x - x0);
          // Of water over water, the uppermost.
          if (!(out[k]! >= h)) out[k] = h;
        }
      }
      at += SETTLE_SURFACE_FLOATS;
    }
    this.moved.clear();
    return out;
  }

  /** A cell is looked at in the next tick: its water moves if it can. */
  wake(x: number, y: number, z: number): void {
    const k = colOf(x, z);
    let rows = this.woken.get(k);
    if (rows === undefined) this.woken.set(k, (rows = new Set()));
    rows.add(y);
  }

  /** A cell was written by somebody else: what is held of its column and beside it is read again. */
  wakeAround(x: number, y: number, z: number): void {
    this.wakeBox({ minX: x, maxX: x, minY: y, maxY: y, minZ: z, maxZ: z });
  }

  /**
   * A change inside `box` (cells) by somebody else: the columns held there are read again, and the liquid within a cell
   * of it, and its cells a source would fill, wake.
   */
  wakeBox(box: CellBox): void {
    for (let z = box.minZ; z <= box.maxZ; z++) {
      for (let x = box.minX; x <= box.maxX; x++) for (const s of [...(this.columns.get(colOf(x, z)) ?? [])]) if (s.bed <= box.maxY + 1 && s.open >= box.minY) this.reread(s);
    }
    for (let z = box.minZ - 1; z <= box.maxZ + 1; z++) {
      for (let x = box.minX - 1; x <= box.maxX + 1; x++) {
        for (let y = box.minY - 1; y <= box.maxY + 1; y++) {
          const v = this.world.value(x, y, z);
          if (v !== FILL_OUTSIDE && (isLiquid(v) || this.target(x, y, z) !== 0)) this.wake(x, y, z);
        }
      }
    }
  }

  /** A chunk became resident: what waited for it looks again. */
  resident(cx: number, cy: number, cz: number): void {
    const k = `${cx},${cy},${cz}`;
    const p = this.parked.get(k);
    if (p === undefined) return;
    this.parked.delete(k);
    for (const c of p) for (const s of this.columns.get(c) ?? []) this.wakeTile(s.tile);
  }

  /** Everything forgotten (a new run): the cells stay as they are. */
  clear(): void {
    for (const t of this.tiles.values()) {
      for (const s of t.spans) this.letGo(s);
      this.dropTile(t);
    }
    this.columns.clear();
    this.tiles.clear();
    this.awake.clear();
    this.woken.clear();
    this.frozen.clear();
    this.parked.clear();
    this.dirty.clear();
    this.writtenAt.clear();
    this.carry.clear();
    // The picture lets go of what it was told of.
    for (const k of this.leaving.keys()) this.moved.add(k);
    this.leaving.clear();
    this.cursor = TOOK_ALL;
  }

  /** One tick; the cells it writes returned (sorted by chunk column, each cell once, only real changes). */
  tick(): CellWrites {
    this.stats.ticks++;
    this.readsLeft = SETTLE_READS_PER_TICK;
    this.rates.fill(-1);
    this.thaw();
    this.lookAtWoken();
    const { taken, waits } = this.take();
    let spans = 0;
    for (const t of taken) {
      spans += t.spans.length;
      this.moved.add(t.key);
      // Spans found meanwhile join at the tile's next turn.
      const { depth, looked } = this.n;
      for (let i = 0, n = t.spans.length; i < n; i++) if (depth[t.spans[i]!.id]! > looked[t.spans[i]!.id]!) this.explore(t.spans[i]!);
    }
    this.flow(taken);
    this.stats.moved += spans;
    this.stats.movedMax = Math.max(this.stats.movedMax, spans);
    const writes = this.write();
    const reads = SETTLE_READS_PER_TICK - this.readsLeft;
    this.stats.reads += reads;
    this.stats.readsMax = Math.max(this.stats.readsMax, reads);
    if (waits || this.readsLeft <= 0 || this.woken.size > 0) this.stats.carried++;
    return writes;
  }

  private rate(material: number): number {
    const r = this.rates[material]!;
    return r >= 0 ? r : (this.rates[material] = Math.max(0, Math.min(1, this.rateOf(material))));
  }

  // What is near, and whose turn it is.

  private dropTile(t: Tile): void {
    this.shownUntil(t);
    this.tiles.delete(t.key);
    this.tileById[t.id] = null;
    this.tileIds.give(t.id);
  }

  private wakeTile(t: Tile): void {
    t.still = 0;
    t.calm = false;
    if (t.awake) return;
    t.awake = true;
    this.awake.add(t);
  }

  /**
   * The awake tiles that move this tick (the slow ones all in the same ticks: neighbours that took turns would push each
   * other's waves up and never rest), from where the last one stopped; tiles nobody is near to are frozen.
   */
  private take(): { taken: Tile[]; waits: boolean } {
    const all: Tile[] = [];
    for (const t of [...this.awake]) {
      const x = xOf(t.key) * SETTLE_TILE_CELLS + SETTLE_TILE_CELLS / 2;
      const z = zOf(t.key) * SETTLE_TILE_CELLS + SETTLE_TILE_CELLS / 2;
      const near = this.near(x, z);
      if (near === SettleNear.Frozen) this.freeze(t);
      else if ((near === SettleNear.Near && !t.calm) || this.stats.ticks % SETTLE_FAR_EVERY === 0) all.push(t);
    }
    all.sort((a, b) => a.key - b.key);
    let start = this.cursor < 0 ? 0 : all.findIndex((t) => t.key > this.cursor);
    if (start < 0) start = 0;
    const taken: Tile[] = [];
    let spans = 0;
    for (let i = 0; i < all.length; i++) {
      const t = all[(start + i) % all.length]!;
      if (spans > 0 && spans + t.spans.length > SETTLE_SPANS_PER_TICK) break;
      spans += t.spans.length;
      taken.push(t);
    }
    const waits = taken.length < all.length;
    this.cursor = waits ? taken[taken.length - 1]!.key : TOOK_ALL;
    return { taken, waits };
  }

  /** A tile nobody is near to: its cells written as it stands, its spans let go, its wet cells kept to wake it by. */
  private freeze(t: Tile): void {
    const cells = this.frozen.get(t.key) ?? [];
    for (const s of t.spans) {
      if (this.n.depth[s.id]! > 0 && this.n.source[s.id] === 0) cells.push({ x: s.x, y: s.bed, z: s.z });
      this.letGo(s);
    }
    t.spans.length = 0;
    t.awake = false;
    this.awake.delete(t);
    this.dropTile(t);
    if (cells.length > 0) this.frozen.set(t.key, cells);
    this.stats.frozen++;
  }

  /** Frozen tiles somebody has come near to wake (a few are looked at a tick), and resting ones nobody is near to go. */
  private thaw(): void {
    if (this.frozen.size > 0) {
      let i = 0;
      const from = this.thawAt % this.frozen.size;
      for (const [k, cells] of [...this.frozen]) {
        if (i >= from && i < from + THAWS_PER_TICK && this.near(xOf(k) * SETTLE_TILE_CELLS, zOf(k) * SETTLE_TILE_CELLS) !== SettleNear.Frozen) {
          this.frozen.delete(k);
          this.stats.thawed++;
          for (const c of cells) this.wake(c.x, c.y, c.z);
        }
        i++;
      }
      this.thawAt = from + THAWS_PER_TICK >= i ? 0 : from + THAWS_PER_TICK;
    }
    if (this.stats.ticks % SETTLE_TICK_HZ !== 0) return;
    for (const t of [...this.tiles.values()]) {
      if (t.awake || this.near(xOf(t.key) * SETTLE_TILE_CELLS, zOf(t.key) * SETTLE_TILE_CELLS) !== SettleNear.Frozen) continue;
      for (const s of t.spans) this.letGo(s);
      this.dropTile(t);
    }
  }

  // Finding where water is and can go.

  private read(x: number, y: number, z: number): number {
    this.readsLeft--;
    return this.world.value(x, y, z);
  }

  /** Whether liquid of `material` may enter a cell holding `v`. */
  private accepts(v: number, material: number, x: number, y: number, z: number): boolean {
    if (v === FILL_OUTSIDE || this.world.outside?.(x, y, z) === true) return false;
    if (!(isAir(v) || isGasRole(valueRole(v)) || (isLiquid(v) && (v & MATERIAL_ID_MAX) === material))) return false;
    return this.world.stops?.(x, y, z) !== true;
  }

  private spanAt(x: number, y: number, z: number): Span | null {
    const held = this.columns.get(colOf(x, z));
    if (held !== undefined) for (const s of held) if (y >= s.bed && y < s.open) return s;
    return null;
  }

  /** The span held at a cell, its open rows followed up to it where they are not known that far yet. */
  private reachUp(x: number, y: number, z: number): Span | null {
    const held = this.columns.get(colOf(x, z));
    if (held === undefined) return null;
    let under: Span | null = null;
    for (const s of held) {
      if (y >= s.bed && y < s.open) return s;
      if (s.bed <= y && !s.roofed && (under === null || s.bed > under.bed)) under = s;
    }
    if (under === null) return null;
    this.rise(under, y);
    return y < under.open ? under : null;
  }

  private lookAtWoken(): void {
    for (const k of [...this.woken.keys()].sort((a, b) => a - b)) {
      if (this.readsLeft <= 0) return;
      const rows = [...this.woken.get(k)!].sort((a, b) => a - b);
      this.woken.delete(k);
      const x = xOf(k);
      const z = zOf(k);
      for (const y of rows) {
        const held = this.reachUp(x, y, z);
        if (held !== null) {
          this.wakeTile(held.tile);
          continue;
        }
        if (this.world.outside?.(x, y, z) === true) continue;
        const v = this.read(x, y, z);
        if (v === FILL_OUTSIDE) {
          this.park(x, y, z, k);
          continue;
        }
        const t = this.target(x, y, z);
        const material = isLiquid(v) ? v & MATERIAL_ID_MAX : t & MATERIAL_ID_MAX;
        if (material === 0 || !this.accepts(v, material, x, y, z)) continue;
        const s = this.open(x, y, z, material);
        if (s !== null) this.wakeTile(s.tile);
      }
    }
  }

  private park(x: number, y: number, z: number, col: number): void {
    const s = this.shift;
    const k = `${x >> s},${y >> s},${z >> s}`;
    let set = this.parked.get(k);
    if (set === undefined) this.parked.set(k, (set = new Set()));
    set.add(col);
  }

  /** The span of an open cell, read from the world: down to its floor, up through its liquid (null: its floor is not known yet). */
  private open(x: number, y: number, z: number, material: number): Span | null {
    let bed = y;
    for (;;) {
      const v = this.read(x, bed - 1, z);
      if (v === FILL_OUTSIDE && this.world.outside?.(x, bed - 1, z) !== true) {
        this.park(x, bed - 1, z, colOf(x, z));
        this.wake(x, y, z);
        return null;
      }
      if (!this.accepts(v, material, x, bed - 1, z)) break;
      bed--;
    }
    const tk = colOf(Math.floor(x / SETTLE_TILE_CELLS), Math.floor(z / SETTLE_TILE_CELLS));
    let tile = this.tiles.get(tk);
    if (tile === undefined) {
      tile = { id: this.tileIds.take(), key: tk, spans: [], pipes: null, awake: false, calm: false, still: 0 };
      this.tiles.set(tk, tile);
      this.tileById[tile.id] = tile;
    }
    const { n } = this;
    const id = n.spans.take();
    const s: Span = { id, x, z, tile, bed, open: bed, roofed: false, top: bed, seen: [bed, bed, bed, bed], pipes: [], restAt: -1, gone: false };
    this.byId[id] = s;
    n.depth[id] = n.source[id] = n.written[id] = n.dirty[id] = n.looked[id] = 0;
    n.bed[id] = bed;
    n.roof[id] = SKY;
    n.material[id] = material;
    n.tile[id] = tile.id;
    this.rise(s, y);
    const col = colOf(x, z);
    const held = this.columns.get(col);
    if (held === undefined) this.columns.set(col, [s]);
    else held.push(s);
    tile.spans.push(s);
    // What it held of its column before an edit had it read again, beyond what its cells showed.
    const more = this.carry.get(col);
    if (more !== undefined && more.material === material) {
      this.carry.delete(col);
      n.depth[id] = Math.max(0, n.depth[id]! + more.units);
    }
    if (n.source[id]! > 0) this.hold(id);
    if (n.written[id]! < 0 || n.depth[id] !== n.written[id]! * SETTLE_STEP_UNITS) this.mark(s);
    return s;
  }

  /** The rows known to be open, up to `y` and on through the liquid over it: what they hold joins the span's depth. */
  private rise(s: Span, y: number): void {
    const { n } = this;
    const { id } = s;
    const material = n.material[id]!;
    let last = SHAPE_FULL;
    while (!s.roofed) {
      const r = s.open;
      const v = this.read(s.x, r, s.z);
      if (v === FILL_OUTSIDE && this.world.outside?.(s.x, r, s.z) !== true) {
        // Sky past what is loaded: open enough for now, looked at again when it is needed.
        this.park(s.x, r, s.z, colOf(s.x, s.z));
        if (r <= y) s.open = y + 1;
        return;
      }
      if (!this.accepts(v, material, s.x, r, s.z)) {
        s.roofed = true;
        n.roof[id] = r;
        return;
      }
      const fill = isLiquid(v) ? valueShape(v) : 0;
      if (r > y && fill === 0) return;
      s.open = r + 1;
      if (fill > 0) {
        // Liquid over a cell that is not full is not a column on its floor: it is written as one.
        if (last < SHAPE_FULL) n.written[id] = -1;
        if (n.written[id]! >= 0) n.written[id]! += fill;
        n.depth[id]! += fill * SETTLE_STEP_UNITS;
        s.top = r + 1;
      }
      last = fill;
      const t = this.target(s.x, r, s.z);
      if (t !== 0 && (t & MATERIAL_ID_MAX) === material) n.source[id] = Math.max(n.source[id]!, (r - s.bed) * CELL + valueShape(t) * SETTLE_STEP_UNITS);
    }
  }

  /** What a source gives a span, or takes from it. */
  private hold(i: number): void {
    const { depth, source } = this.n;
    if (depth[i] === source[i]) return;
    this.stats.added += source[i]! - depth[i]!;
    depth[i] = source[i]!;
    this.changed(i);
  }

  /** The neighbours a span's water reaches now: looked for in the rows it stands in that were not looked through yet. */
  private explore(s: Span): void {
    const depth = this.n.depth[s.id]!;
    const material = this.n.material[s.id]!;
    if (depth <= 0 || this.readsLeft <= 0 || this.rate(material) <= 0) return;
    const rows = Math.floor(s.bed + depth / CELL) + 1;
    if (!s.roofed && rows >= s.open) this.rise(s, rows);
    const to = Math.min(rows, s.open);
    let whole = true;
    for (let i = 0; i < 4; i++) {
      const [dx, dz] = SIDES[i]!;
      const nx = s.x + dx;
      const nz = s.z + dz;
      for (let y = s.seen[i]!; y < to; ) {
        if (this.readsLeft <= 0) return;
        let n = this.reachUp(nx, y, nz);
        if (n === null) {
          const v = this.world.outside?.(nx, y, nz) === true ? 0 : this.read(nx, y, nz);
          if (v === FILL_OUTSIDE) {
            // The rows over it wait too: they are looked at when the chunk has come.
            this.park(nx, y, nz, colOf(s.x, s.z));
            whole = false;
            break;
          }
          if (this.accepts(v, material, nx, y, nz)) {
            n = this.open(nx, y, nz, material);
            if (n === null) {
              whole = false;
              break;
            }
          }
        }
        if (n !== null) this.join(s, n);
        y++;
        s.seen[i] = y;
      }
    }
    // A row's worth of depth is seen whole: up to its top there is nothing more to find.
    if (whole && to === rows) this.n.looked[s.id] = (rows - s.bed) * CELL - 1;
    else if (whole && s.roofed) this.n.looked[s.id] = SKY * 64;
  }

  private join(s: Span, o: Span): void {
    const { n } = this;
    for (const p of s.pipes) if (n.a[p] === o.id || n.b[p] === o.id) return;
    const first = o.x > s.x || o.z > s.z;
    const p = n.pipes.take();
    n.a[p] = first ? s.id : o.id;
    n.b[p] = first ? o.id : s.id;
    n.lo[p] = Math.max(s.bed, o.bed);
    n.turn[p] = -1;
    n.alongX[p] = o.x !== s.x ? 1 : 0;
    n.u[p] = 0;
    for (const e of [s, o]) {
      e.pipes.push(p);
      e.tile.pipes = null;
    }
  }

  /** A span given up. */
  private letGo(s: Span): void {
    const { n } = this;
    const col = colOf(s.x, s.z);
    const left = (this.columns.get(col) ?? []).filter((o) => o !== s);
    if (left.length === 0) this.columns.delete(col);
    else this.columns.set(col, left);
    for (const p of s.pipes) {
      const o = this.byId[n.a[p] === s.id ? n.b[p]! : n.a[p]!]!;
      o.pipes.splice(o.pipes.indexOf(p), 1);
      o.tile.pipes = null;
      // Its sides are looked through again when its water moves.
      o.seen.fill(o.bed);
      n.looked[o.id] = 0;
      n.pipes.give(p);
    }
    s.pipes.length = 0;
    s.tile.pipes = null;
    // One that waits to be written is written yet, as it stands: its place is kept until then.
    if (n.dirty[s.id] === 0) this.vacate(s);
    else s.gone = true;
  }

  private vacate(s: Span): void {
    this.byId[s.id] = null;
    this.n.spans.give(s.id);
  }

  /** What is held of columns read again after an edit, beyond what their cells showed (units). */
  private readonly carry = new Map<number, { material: number; units: number }>();

  private reread(s: Span): void {
    const { n } = this;
    const { id } = s;
    const units = n.depth[id]! - n.written[id]! * SETTLE_STEP_UNITS;
    if (n.written[id]! >= 0 && units !== 0 && n.source[id] === 0) this.carry.set(colOf(s.x, s.z), { material: n.material[id]!, units });
    if (n.dirty[id] === 1) {
      const k = colOf(s.x >> this.shift, s.z >> this.shift);
      const left = this.dirty.get(k)!.filter((o) => o !== s);
      if (left.length === 0) this.dirty.delete(k);
      else this.dirty.set(k, left);
      n.dirty[id] = 0;
    }
    this.wakeTile(s.tile);
    s.tile.spans.splice(s.tile.spans.indexOf(s), 1);
    this.letGo(s);
    this.wake(s.x, s.bed, s.z);
  }

  // Moving.

  /** The pipes with an end in a tile. */
  private pipesOf(t: Tile): Int32Array {
    if (t.pipes !== null) return t.pipes;
    const all = new Set<number>();
    for (const s of t.spans) for (const p of s.pipes) all.add(p);
    return (t.pipes = Int32Array.from(all));
  }

  /** One tick of the pipes of the tiles whose turn it is: every speed first, then what each carries over. */
  private flow(taken: readonly Tile[]): void {
    const { n } = this;
    const now = this.stats.ticks;
    const under: number[] = [];
    this.most.fill(0);
    for (const t of taken) this.speeds(this.pipesOf(t), now, under);
    // A pipe two of the tiles share is carried over once: its turn is spent (made negative) by the first.
    for (const t of taken) this.carryOver(this.pipesOf(t), now);
    for (let i = 0; i < PRESS_TURNS; i++) for (const p of under) this.push(p);
    for (const t of taken) {
      let waits = false;
      for (const s of t.spans) {
        if (n.source[s.id]! > 0) this.hold(s.id);
        waits ||= this.readsLeft <= 0 && this.unseen(s);
      }
      t.calm = this.most[t.id]! < CALM && !waits;
      if (this.most[t.id]! > STILL || waits) t.still = 0;
      else if (++t.still >= REST_TICKS) this.rest(t);
    }
  }

  /** Whether a span's neighbours are still to be looked for (the reads of the tick were spent). */
  private unseen(s: Span): boolean {
    const { depth, material } = this.n;
    if (depth[s.id]! <= 0 || this.rate(material[s.id]!) <= 0) return false;
    const to = Math.min(Math.floor(s.bed + depth[s.id]! / CELL) + 1, s.open);
    return s.seen.some((y) => y < to);
  }

  /** Each pipe's speed for tick `now`; those under pressure go to `under` instead. */
  private speeds(pipes: Int32Array, now: number, under: number[]): void {
    const { a, b, lo, u, turn, depth, bed, roof, source, material } = this.n;
    for (let k = 0; k < pipes.length; k++) {
      const p = pipes[k]!;
      if (turn[p] === now) continue;
      turn[p] = now;
      const i = a[p]!;
      const j = b[p]!;
      const di = depth[i]!;
      const dj = depth[j]!;
      if ((di <= 0 && dj <= 0) || (source[i]! > 0 && source[j]! > 0) || (material[i] !== material[j] && di > 0 && dj > 0)) {
        u[p] = 0;
        continue;
      }
      const hi = bed[i]! + di / CELL;
      const hj = bed[j]! + dj / CELL;
      if (hi > roof[i]! || hj > roof[j]!) {
        u[p] = 0;
        turn[p] = -1 - now;
        under.push(p);
        continue;
      }
      const l = lo[p]!;
      const deep = Math.min(hi > hj ? hi : hj, roof[i]!, roof[j]!) - l;
      if (deep <= 0) {
        u[p] = 0;
        continue;
      }
      const rate = this.rate(material[di > 0 ? i : j]!);
      const v = u[p]!;
      const fall = (hi > l ? hi : l) - (hj > l ? hj : l);
      // A slow liquid keeps little of its speed, and is pulled less.
      const w = (v * rate + DT * G * fall * Math.min(1, 4 * rate)) / (1 + DT * (DRAG + (DRAG_FLOOR * Math.abs(v)) / Math.max(deep, 0.1)));
      u[p] = w > SPEED_MAX ? SPEED_MAX : w < -SPEED_MAX ? -SPEED_MAX : w;
    }
  }

  /** What each pipe carries over in tick `now`: a quarter of what its span can give at most. */
  private carryOver(pipes: Int32Array, now: number): void {
    const { a, b, lo, u, turn, depth, bed, roof } = this.n;
    for (let k = 0; k < pipes.length; k++) {
      const p = pipes[k]!;
      if (turn[p] !== now) continue;
      turn[p] = -1 - now;
      const v = u[p]!;
      if (v === 0) continue;
      const from = v > 0 ? a[p]! : b[p]!;
      const to = v > 0 ? b[p]! : a[p]!;
      const h = Math.min(bed[from]! + depth[from]! / CELL, roof[from]!, roof[to]!) - lo[p]!;
      // A film stays on a floor it cannot leave downward.
      const film = bed[to]! + depth[to]! / CELL < bed[from]! ? 0 : FILM;
      const free = Math.min(depth[from]! - film, Math.round(h * CELL));
      if (free <= 0) {
        u[p] = 0;
        continue;
      }
      this.give(from, to, Math.min(Math.ceil(free / 4), Math.round(Math.abs(v) * Math.min(h, PIPE_MAX) * DT * CELL)));
    }
  }

  /** One turn of a pipe under pressure: it moves toward even heads, without momentum. */
  private push(p: number): void {
    const { n } = this;
    const i = n.a[p]!;
    const j = n.b[p]!;
    const lo = n.lo[p]!;
    const hi = Math.max(n.head(i), lo);
    const hj = Math.max(n.head(j), lo);
    if (hi === hj) return;
    const from = hi > hj ? i : j;
    const to = hi > hj ? j : i;
    const units = Math.round((Math.abs(hi - hj) * 0.2 * CELL) / PRESS);
    n.u[p] = (hi > hj ? 1 : -1) * Math.min(SPEED_MAX, Math.abs(hi - hj));
    this.give(from, to, Math.min(units, Math.max(0, Math.floor(((n.bed[from]! - lo) * CELL + n.depth[from]!) / 4))), 4 * PRESS_TURNS);
  }

  private give(from: number, to: number, units: number, turns = 1): void {
    if (units <= 0) return;
    const { depth, material, tile } = this.n;
    if (depth[to]! <= 0) material[to] = material[from]!;
    depth[from]! -= units;
    depth[to]! += units;
    this.changed(from);
    this.changed(to);
    const { most } = this;
    const s = tile[from]!;
    const t = tile[to]!;
    const tick = units * turns;
    if (most[s]! < tick) most[s] = tick;
    if (most[t]! < tick) most[t] = tick;
    if (s !== t && units > STILL) {
      if (!this.tileById[s]!.awake) this.wakeTile(this.tileById[s]!);
      if (!this.tileById[t]!.awake) this.wakeTile(this.tileById[t]!);
    }
  }

  /** A tile comes to rest: each column takes the written surface of a resting neighbour it is level with, so rest is flat. */
  private rest(t: Tile): void {
    const { n } = this;
    this.shownUntil(t);
    t.awake = false;
    this.awake.delete(t);
    const done = new Set<number>();
    for (const s of t.spans) {
      let to = Math.min(Math.round(n.depth[s.id]! / SETTLE_STEP_UNITS), n.room(s.id));
      for (const p of s.pipes) {
        n.u[p] = 0;
        const o = this.byId[n.a[p] === s.id ? n.b[p]! : n.a[p]!]!;
        const steps = o.restAt >= 0 ? o.restAt : n.written[o.id]!;
        if (steps <= 0 || (o.tile === t ? !done.has(o.id) : o.tile.awake)) continue;
        const surface = (o.bed - s.bed) * SHAPE_FULL + steps;
        if (surface > 0 && surface <= n.room(s.id) && Math.abs(surface * SETTLE_STEP_UNITS - n.depth[s.id]!) <= LEVELS) {
          to = surface;
          break;
        }
      }
      done.add(s.id);
      if (to !== n.written[s.id]) this.mark(s, to);
    }
  }

  /** A tile rests or is let go: the picture is told how it rests, and to let go of it once its cells show it. */
  private shownUntil(t: Tile): void {
    this.moved.add(t.key);
    this.leaving.set(t.key, this.stats.ticks + SHOWN_TICKS);
  }

  // Writing.

  /** A depth changed: its cells are to be written again once they are over half a step from it. */
  private changed(i: number): void {
    const { depth, written, dirty, roof, bed } = this.n;
    if (dirty[i] === 1) return;
    const w = written[i]!;
    const full = (roof[i]! - bed[i]!) * CELL;
    const d = Math.min(depth[i]!, full);
    if (w < 0 || Math.abs(d - w * SETTLE_STEP_UNITS) > FOLLOWS) this.mark(this.byId[i]!);
  }

  private mark(s: Span, at = -1): void {
    s.restAt = at;
    if (this.n.dirty[s.id] === 1) return;
    this.n.dirty[s.id] = 1;
    const k = colOf(s.x >> this.shift, s.z >> this.shift);
    const waiting = this.dirty.get(k);
    if (waiting === undefined) this.dirty.set(k, [s]);
    else waiting.push(s);
  }

  /** The chunk columns whose turn it is (those written longest ago first), written. */
  private write(): CellWrites {
    const now = this.stats.ticks;
    const cells: number[] = [];
    const values: number[] = [];
    let take = 0;
    if (this.dirty.size > 0) {
      const due = [...this.dirty.keys()].filter((k) => (this.writtenAt.get(k) ?? -SETTLE_WRITE_EVERY) + SETTLE_WRITE_EVERY <= now);
      due.sort((a, b) => (this.writtenAt.get(a) ?? -1) - (this.writtenAt.get(b) ?? -1) || a - b);
      for (const k of due) {
        if (take === SETTLE_CHUNK_WRITES_PER_TICK) break;
        take++;
        const spans = this.dirty.get(k)!;
        this.dirty.delete(k);
        this.writtenAt.set(k, now);
        spans.sort((a, b) => a.z - b.z || a.x - b.x || a.bed - b.bed);
        // The ground's wetness is written last: a wall between two surfaces takes the wetter of both.
        const banks = new Map<number, Map<number, number>>();
        for (const s of spans) this.writeSpan(s, cells, values, banks);
        for (const [col, rows] of banks) {
          for (const [y, v] of rows) {
            cells.push(xOf(col), y, zOf(col));
            values.push(v);
            this.stats.banks++;
          }
        }
      }
    } else if (this.awake.size === 0) this.writtenAt.clear();
    this.stats.writes += take;
    this.stats.writesMax = Math.max(this.stats.writesMax, take);
    return { cells: Int32Array.from(cells), values: Uint32Array.from(values) };
  }

  private writeSpan(s: Span, cells: number[], values: number[], banks: Map<number, Map<number, number>>): void {
    const { n } = this;
    const { id } = s;
    n.dirty[id] = 0;
    const material = n.material[id]!;
    const steps = Math.min(s.restAt >= 0 ? s.restAt : Math.round(n.depth[id]! / SETTLE_STEP_UNITS), n.room(id));
    s.restAt = -1;
    const top = s.bed + Math.ceil(steps / SHAPE_FULL);
    // Rows both the last write and this one fill are left alone.
    const from = s.bed + Math.floor(Math.min(steps, Math.max(0, n.written[id]!)) / SHAPE_FULL);
    for (let y = from; y < Math.max(top, s.top); y++) {
      const v = this.world.value(s.x, y, s.z);
      if (!this.accepts(v, material, s.x, y, s.z)) continue;
      const fill = Math.max(0, Math.min(SHAPE_FULL, steps - (y - s.bed) * SHAPE_FULL));
      const to = fill > 0 ? liquidValue(material, fill) : isLiquid(v) ? 0 : v;
      if (to === v) continue;
      cells.push(s.x, y, s.z);
      values.push(to);
    }
    const rose = steps > n.written[id]!;
    n.written[id] = steps;
    s.top = top;
    if (rose && steps > 0) this.wetBank(s, s.bed + steps / SHAPE_FULL, banks);
    if (s.gone) this.vacate(s);
  }

  /** The ground beside a surface, wetted by the bank's rule (never drier than it was). */
  private wetBank(s: Span, level: number, banks: Map<number, Map<number, number>>): void {
    const { n } = this;
    for (let i = 0; i < 4; i++) {
      const [dx, dz] = SIDES[i]!;
      const x = s.x + dx;
      const z = s.z + dz;
      const r0 = Math.ceil(level) - 1;
      // Open on this side at the surface: no bank there.
      let open = false;
      for (const p of s.pipes) {
        const o = this.byId[n.a[p] === s.id ? n.b[p]! : n.a[p]!]!;
        if (o.x === x && o.z === z && r0 >= o.bed && r0 < o.open) open = true;
      }
      if (open) continue;
      for (let r = r0; ; r++) {
        const w = bankWetness((r - level) * VOXEL_SIZE_M);
        if (w === 0) break;
        const k = colOf(x, z);
        const g = banks.get(k)?.get(r) ?? this.world.value(x, r, z);
        if (g === FILL_OUTSIDE || !wetsAsBank(g) || valueWetness(g) >= w) continue;
        let rows = banks.get(k);
        if (rows === undefined) banks.set(k, (rows = new Map()));
        rows.set(r, withWetness(g, w));
      }
    }
  }

  // Sources.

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
          if (r.material !== m || !courseNearest(r.course, (x + 0.5) * cm, (z + 0.5) * cm, this.nearest)) continue;
          if (this.nearest.d <= this.nearest.half + cm && Math.abs((y + 0.5) * cm - this.nearest.y) <= SETTLE_RIVER_DEPTH_M) return b;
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
}
