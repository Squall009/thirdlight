/**
 * The order the streamer reads chunks in, shaped for sources where every
 * request costs a round trip (HTTP range reads behind real latency):
 *
 * - **Whole columns.** Region files store a chunk column as one byte range
 *   and the columns of a region row next to each other, so the read list
 *   keeps a column's chunks together (nearest column first, then outward
 *   from the focus height inside it). A batch then asks for whole columns
 *   and the source joins them into a few ranges, instead of one request per
 *   one or two chunks taken shell by shell.
 * - **Prefetch along the motion.** The focus's velocity, smoothed over a
 *   fraction of a second, puts a lead point about a second ahead; chunks
 *   are wanted around the focus and around the lead point, read nearest the
 *   lead point first, and kept while either still holds them. A moving
 *   camera then finds the ground ahead already read. A jump (a teleport, a
 *   respawn, a test moving the focus) is not motion: it resets the velocity.
 */
import { chunkKeyOrNone, type ChunkGrid } from './coords';
import type { ChunkBox } from './grid-place';
import { ViewParts } from './view-parts';
import { chunkDistance2, DEFAULT_STREAM_RING, inLoadRing, inNearRing, pastUnloadRing, speedRing, STREAM_DETAIL_SPEED, type Focus, type StreamRing } from './stream-ring';

/** How far ahead of the focus's motion chunks are read (seconds of travel). */
export const STREAM_PREFETCH_SECONDS = 1;

/** Source reads in flight at once: enough batches to keep a browser's six connections a host busy behind latency. */
export const DEFAULT_STREAM_READS = 8;

/** Seconds over which the focus's velocity is smoothed (a frame's jitter is not a direction). */
const VELOCITY_SMOOTH_S = 0.25;
/** A focus that has not moved for this long has no velocity. */
const STILL_AFTER_MS = 500;
/**
 * A step this long (cells; 6 m) that is also this many times as long as the pace before it makes in a tick is a cut:
 * the view was put somewhere else (a player back at a start, another camera), which says nothing of how fast it goes.
 * Shorter ones are motion whatever came before: a 150 m/s flight that begins at once makes 5 m in a 30 Hz frame.
 */
const CUT_CELLS = 12;
const CUT_PACES = 4;
/** The least time (s) a step is measured by: ticks reach the streamer unevenly, so two may come a moment apart and hold a frame's way each. */
const LEAST_TICK_S = 0.1;

/**
 * A focus that has not moved for this long has stopped, for level 0's hold: its derives and its drawing come back at
 * once instead of after the velocity's own stillness and the ring's widening delay (a stop is not a dip in the speed;
 * steps reach the streamer in bursts a frame apart, so this is a few frames at the low tier's 30 Hz).
 */
export const STREAM_STOPPED_MS = 200;

/**
 * Half-width (cells; 32 m) of the way ahead read while the ring is narrowed
 * for speed: from the focus to its lead point, two chunks either side of the
 * line, so the chunks on it have their neighbours, diagonal ones included (a derive needs every
 * chunk round it) and nothing more. Ahead, a fast focus needs the ground it
 * will be over, not a whole ring round where it will be in a second: a disk
 * there swept twice the ground, and the gap between it and the focus's
 * unload bounds dropped chunks at the sides that were read again a moment
 * later. Slower, the lead's ring is the load ring's.
 */
export const STREAM_LEAD_CORRIDOR = 64;

/**
 * Where a chunk column lies against the way from the focus to its lead point:
 * the squared horizontal distance (cells²) from its centre to that segment and
 * how far along it (0 at the focus, 1 at the lead point).
 */
function alongWay(grid: ChunkGrid, focus: Focus, lead: Focus, cx: number, cz: number): { d2: number; t: number } {
  const h = grid.edge / 2;
  const px = (cx << grid.shift) + h - focus.x, pz = (cz << grid.shift) + h - focus.z;
  const sx = lead.x - focus.x, sz = lead.z - focus.z;
  const len2 = sx * sx + sz * sz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * sx + pz * sz) / len2));
  const ox = px - sx * t, oz = pz - sz * t;
  return { d2: ox * ox + oz * oz, t };
}

/** ms the focus's speed must stay down before a ring narrowed for it widens again. */
export const STREAM_WIDEN_AFTER_MS = 1000;

/** One chunk the streamer wants, with its squared distance to the focus (the budget's horizon key). */
export interface WantedChunk {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly d2: number;
  /** Column id inside the list: equal for the chunks of one (cx, cz) column, which sit next to each other. */
  readonly column: number;
}

/**
 * The focus's motion, for prefetch. `move` is called with each new focus
 * (cells) and the time; `lead` is where the focus will be `seconds` later,
 * capped at `maxCells` from it. A step that is no part of the way before it
 * ({@link CUT_CELLS}) is a cut and counts for nothing: read as speed, a
 * walker put 17 m away went 70 m/s, and all that is drawn in detail round
 * them was let go and built again. Two such steps in a row are travel that
 * begins at once, seen in few frames.
 */
export class FocusMotion {
  private vx = 0;
  private vy = 0;
  private vz = 0;
  private last: Focus | null = null;
  private lastAt = 0;
  private movedAt = 0;
  /** When the current run of steps began: motion is only what has lasted a smoothing window. */
  private since = 0;
  /** The last step was a cut. */
  private cut = false;

  /** `maxJump` (cells): a step longer than this is a jump and resets the velocity. */
  constructor(private readonly maxJump: number) {}

  move(f: Focus, now: number): void {
    const p = this.last;
    this.last = f;
    const dt = (now - this.lastAt) / 1000;
    this.lastAt = now;
    if (p === null) return;
    const dx = f.x - p.x;
    const dy = f.y - p.y;
    const dz = f.z - p.z;
    if (dx === 0 && dy === 0 && dz === 0) return;
    const dist = Math.hypot(dx, dy, dz);
    // By its length against the way before it, never by the speed of the one step: steps reach the streamer at the
    // simulation's ticks, not the frames that made them, so two can come a fraction of a millisecond apart (it reset a
    // 150 m/s flight's velocity several times a second, and the ring widened and refilled each time).
    const cut = !this.cut && dist > CUT_CELLS && dist > CUT_PACES * Math.hypot(this.vx, this.vy, this.vz) * Math.max(dt, LEAST_TICK_S);
    this.cut = cut;
    if (!(dt > 0) || dist > this.maxJump || cut) {
      this.vx = this.vy = this.vz = 0;
      this.movedAt = 0;
      return;
    }
    // A step after a pause starts a run with no velocity behind it (one placement is not a direction).
    if (this.movedAt === 0 || now - this.movedAt > STILL_AFTER_MS) {
      this.vx = this.vy = this.vz = 0;
      this.since = now;
    }
    const k = Math.min(1, dt / VELOCITY_SMOOTH_S);
    this.vx += (dx / dt - this.vx) * k;
    this.vy += (dy / dt - this.vy) * k;
    this.vz += (dz / dt - this.vz) * k;
    this.movedAt = now;
  }

  /**
   * Whether the focus is travelling: it moved lately, in a run of steps lasting at least the smoothing window (a
   * single step, a placement of the camera a little way off, is not travel and changes neither ring nor lead).
   */
  private moving(now: number): boolean {
    return this.movedAt !== 0 && now - this.movedAt <= STILL_AFTER_MS && this.movedAt - this.since >= VELOCITY_SMOOTH_S * 1000;
  }

  /** ms since the focus last moved (Infinity: never). */
  stillFor(now: number): number {
    return this.movedAt === 0 ? Infinity : now - this.movedAt;
  }

  /** The focus's smoothed speed (cells a second; 0 when still). */
  speed(now: number): number {
    return this.moving(now) ? Math.hypot(this.vx, this.vy, this.vz) : 0;
  }

  /** The lead point (the focus itself when still or prefetch is off). */
  lead(f: Focus, now: number, seconds: number, maxCells: number): Focus {
    if (!(seconds > 0) || !this.moving(now)) return f;
    let lx = this.vx * seconds;
    let ly = this.vy * seconds;
    let lz = this.vz * seconds;
    const len = Math.hypot(lx, ly, lz);
    if (len > maxCells) {
      const s = maxCells / len;
      lx *= s;
      ly *= s;
      lz *= s;
    }
    return { x: f.x + lx, y: f.y + ly, z: f.z + lz };
  }
}

/**
 * A chunk's place in the pool's queue while the focus moves (squared cells,
 * smaller first): its distance from the way between the focus and the lead
 * point, plus a quarter of how far along it lies (the ground under the focus
 * before the ground a second ahead), and four times its distance behind the
 * focus (ground left behind is wanted last). With no lead point, its
 * distance from the focus. Collision under and ahead of a fast camera then
 * comes before the sides of the ring.
 */
export function motionDistance2(grid: ChunkGrid, focus: Focus, lead: Focus, cx: number, cy: number, cz: number): number {
  const sx = lead.x - focus.x, sy = lead.y - focus.y, sz = lead.z - focus.z;
  const len2 = sx * sx + sy * sy + sz * sz;
  if (len2 === 0) return chunkDistance2(grid, focus, cx, cy, cz);
  const h = grid.edge / 2;
  const px = (cx << grid.shift) + h - focus.x, py = (cy << grid.shift) + h - focus.y, pz = (cz << grid.shift) + h - focus.z;
  const t = (px * sx + py * sy + pz * sz) / len2;
  if (t < 0) return 4 * (px * px + py * py + pz * pz);
  const k = Math.min(1, t);
  const ox = px - sx * k, oy = py - sy * k, oz = pz - sz * k;
  return ox * ox + oy * oy + oz * oz + (k * k * len2) / 4;
}

/** The chunk rows whose centre lies within the load height of a height `y` (cells): first and last. */
export function loadRows(grid: ChunkGrid, ring: StreamRing, y: number): [number, number] {
  const h = grid.edge / 2;
  return [Math.ceil((y - ring.loadHeight - h) / grid.edge), Math.floor((y + ring.loadHeight - h) / grid.edge)];
}

/** One view of the world as its reads are ordered: where it is, where it is heading (the place itself when still), and how far round both is read. */
export interface ReadView {
  readonly at: Focus;
  readonly lead: Focus;
  readonly ring: StreamRing;
  /** Half-width (cells) of the way to the lead point that is read. */
  readonly leadRadius: number;
}

/** A chunk column to read: how near it is to what wants it most, the height its chunks go out from, and the rows wanted of it. */
interface ReadColumn {
  readonly cx: number;
  readonly cz: number;
  h2: number;
  y: number;
  readonly rows: [number, number][];
}

/** The columns one view wants (see {@link readOrder}); `rows`: the chunk rows of the world within a ring's height of a height. */
function columnsOf(grid: ChunkGrid, v: ReadView, extent: ChunkBox | null, rows: (y: number, of: StreamRing) => [number, number]): ReadColumn[] {
  const { at: focus, lead, ring, leadRadius } = v;
  // At speed (the way read narrower than the ring) columns go by the pool's key instead (under the focus, then
  // along the way, the sides after): the way ahead was read as the lead point passed, so what is left unread is what
  // the focus has come to, and read last it held up the ground under the focus.
  const byWay = leadRadius < ring.loadRadius && lead !== focus;
  const e = grid.edge;
  const h = e / 2;
  const r2 = ring.loadRadius * ring.loadRadius;
  const l2 = leadRadius * leadRadius;
  const focusRows = rows(focus.y, ring);
  const reach = Math.max(ring.loadRadius, leadRadius);
  const x0 = Math.max(grid.chunkMinXZ, extent?.min[0] ?? -Infinity, Math.floor((Math.min(focus.x, lead.x) - reach) / e));
  const x1 = Math.min(grid.chunkMinXZ + grid.chunkSpanXZ - 1, extent?.max[0] ?? Infinity, Math.floor((Math.max(focus.x, lead.x) + reach) / e));
  const z0 = Math.max(grid.chunkMinXZ, extent?.min[2] ?? -Infinity, Math.floor((Math.min(focus.z, lead.z) - reach) / e));
  const z1 = Math.min(grid.chunkMinXZ + grid.chunkSpanXZ - 1, extent?.max[2] ?? Infinity, Math.floor((Math.max(focus.z, lead.z) + reach) / e));
  const out: ReadColumn[] = [];
  for (let cx = x0; cx <= x1; cx++) {
    const px = (cx << grid.shift) + h;
    for (let cz = z0; cz <= z1; cz++) {
      const pz = (cz << grid.shift) + h;
      const spans: [number, number][] = [];
      if ((px - focus.x) ** 2 + (pz - focus.z) ** 2 <= r2) spans.push(focusRows);
      if (lead !== focus) {
        const w = alongWay(grid, focus, lead, cx, cz);
        if (w.d2 <= l2) spans.push(rows(focus.y + (lead.y - focus.y) * w.t, ring));
      }
      if (spans.length === 0) continue;
      const h2 = byWay ? motionDistance2(grid, focus, { x: lead.x, y: focus.y, z: lead.z }, cx, Math.floor(focus.y) >> grid.shift, cz) : (px - lead.x) ** 2 + (pz - lead.z) ** 2;
      out.push({ cx, cz, h2, y: lead.y, rows: spans });
    }
  }
  return out;
}

/** Whether a chunk row is one of `rows` (spans, first and last). */
const inRows = (rows: readonly (readonly [number, number])[], cy: number): boolean => rows.some((r) => cy >= r[0] && cy <= r[1]);

/**
 * Every chunk inside the load bounds of a view or of the way to its lead
 * point (`leadRadius` either side of the segment from the view to it, the
 * lead point's own ring at its end), or round a point kept loaded, in
 * read order: columns by horizontal distance to the nearest lead point (or
 * kept point), a column's chunks together, nearest that lead point's height
 * first. Along the way a column's rows follow the height between the view
 * and the lead point.
 * Built column by column (a few hundred columns sorted, not the ring's
 * thousands of chunks), since it is rebuilt each time a view or a lead
 * point enters another chunk.
 */
export function readOrder(grid: ChunkGrid, views: readonly ReadView[], extent: ChunkBox | null = null, kept: KeptFoci = NONE_KEPT): WantedChunk[] {
  const e = grid.edge;
  const h = e / 2;
  // Chunk rows whose centre is within the load height of a point.
  // A grid that holds only some chunks (a structure's: `extent`) reads no chunk outside them.
  const yLo = Math.max(grid.chunkMinY, extent?.min[1] ?? -Infinity);
  const yHi = Math.min(grid.chunkMinY + grid.chunkSpanY - 1, extent?.max[1] ?? Infinity);
  const rows = (y: number, of: StreamRing): [number, number] => {
    const [lo, hi] = loadRows(grid, of, y);
    return [Math.max(yLo, lo), Math.min(yHi, hi)];
  };
  const cols: ReadColumn[] = views.length === 0 ? [] : columnsOf(grid, views[0]!, extent, rows);
  if (views.length > 1 || kept.points.length > 0) {
    const known = new Map(cols.map((c) => [chunkKeyOrNone(grid, c.cx, grid.chunkMinY, c.cz), c]));
    const want = (cx: number, cz: number, h2: number, y: number, spans: readonly [number, number][]): void => {
      const key = chunkKeyOrNone(grid, cx, grid.chunkMinY, cz);
      const col = known.get(key);
      if (col === undefined) {
        const next: ReadColumn = { cx, cz, h2, y, rows: [...spans] };
        known.set(key, next);
        cols.push(next);
        return;
      }
      if (h2 < col.h2) Object.assign(col, { h2, y });
      col.rows.push(...spans);
    };
    for (const v of views.slice(1)) for (const c of columnsOf(grid, v, extent, rows)) want(c.cx, c.cz, c.h2, c.y, c.rows);
    for (const o of kept.points) {
      const span: [number, number][] = [rows(o.y, kept.ring)];
      const r = kept.ring.loadRadius;
      const first = (v: number, a: 0 | 2): number => Math.max(grid.chunkMinXZ, extent?.min[a] ?? -Infinity, Math.floor((v - r) / e));
      const last = (v: number, a: 0 | 2): number => Math.min(grid.chunkMinXZ + grid.chunkSpanXZ - 1, extent?.max[a] ?? Infinity, Math.floor((v + r) / e));
      for (let cx = first(o.x, 0); cx <= last(o.x, 0); cx++) for (let cz = first(o.z, 2); cz <= last(o.z, 2); cz++) {
        const h2 = ((cx << grid.shift) + h - o.x) ** 2 + ((cz << grid.shift) + h - o.z) ** 2;
        if (h2 <= r * r) want(cx, cz, h2, o.y, span);
      }
    }
  }
  cols.sort((a, b) => a.h2 - b.h2);
  const out: WantedChunk[] = [];
  const cys: number[] = [];
  cols.forEach((col, column) => {
    cys.length = 0;
    const lo = Math.min(...col.rows.map((r) => r[0])), hi = Math.max(...col.rows.map((r) => r[1]));
    for (let cy = lo; cy <= hi; cy++) if (inRows(col.rows, cy)) cys.push(cy);
    cys.sort((a, b) => Math.abs((a << grid.shift) + h - col.y) - Math.abs((b << grid.shift) + h - col.y));
    for (const cy of cys) out.push({ cx: col.cx, cy, cz: col.cz, d2: nearestDistance2(grid, views, kept, col.cx, cy, col.cz), column });
  });
  return out;
}

/** Points (cells) whose surroundings stay loaded wherever the world is looked at from (players far from every view): what lies within `radius` and `height` cells of each. */
export interface KeptRound {
  readonly points: readonly Focus[];
  readonly radius: number;
  readonly height: number;
}

/** Those of them no view's ring holds anyway, and the ring round each. */
export interface KeptFoci {
  readonly points: readonly Focus[];
  readonly ring: StreamRing;
}
const NONE_KEPT: KeptFoci = Object.freeze({ points: Object.freeze([]), ring: DEFAULT_STREAM_RING });

/** The squared distance (cells²) from a chunk's centre to the nearest view or kept point. */
function nearestDistance2(grid: ChunkGrid, views: readonly { readonly at: Focus }[], kept: KeptFoci, cx: number, cy: number, cz: number): number {
  let out = Infinity;
  for (const v of views) out = Math.min(out, chunkDistance2(grid, v.at, cx, cy, cz));
  for (const o of kept.points) out = Math.min(out, chunkDistance2(grid, o, cx, cy, cz));
  return out;
}

/** The page query that pins {@link StreamReadPlan.detailPinned} in every world it plays (`?voxelDetail=held`; a bench's switch). */
export const VOXEL_DETAIL_URL_PARAM = 'voxelDetail';

/** Where a view is (cells), and its name (absent: its place in the views' order). */
export interface ViewPlace extends Focus {
  readonly view?: string;
}

/** What the reads of every view go by: the ring as set, the seconds of travel read ahead, and level 0 held back whatever the speed. */
interface ViewReadRules {
  readonly grid: ChunkGrid;
  readonly baseRing: StreamRing;
  readonly prefetchSeconds: number;
  readonly detailPinned: boolean;
}

/**
 * One view of the world as its reads are planned: its motion and lead point, the ring read round it at its speed, and
 * whether level 0 is held back round it. A split screen has one a picture, so that one player's fast drive takes
 * nothing from what another, standing still, sees.
 */
export class ViewReads implements ReadView {
  /** Where the view is heading (the view itself when still): the ring is kept around both. */
  lead: Focus;
  /** The ring read round it: the ring as set, narrowed at its speed ({@link speedRing}). */
  ring: StreamRing;
  /** The last update narrowed or widened the ring for the view's speed (the levels kept derived follow it). */
  ringChanged = false;
  /**
   * Level 0 is held back for the view's speed ({@link STREAM_DETAIL_SPEED}): set at once when the speed passes it,
   * cleared once the speed has stayed under it for {@link STREAM_WIDEN_AFTER_MS} (a moment's dip in a fast flight must
   * not ask for the level-0 ring's derives and draws).
   */
  detailHeld = false;
  /** The view is faster than {@link STREAM_DETAIL_SPEED} now (no delay: what the held level 0 is still derived by). */
  detailFast = false;
  /** Since when the view's speed has been under {@link STREAM_DETAIL_SPEED} while level 0 is held (NaN: it has not). */
  private slowSince = Number.NaN;
  /** Since when the view's speed has asked for a wider ring than the current one (NaN: it has not). */
  private widerSince = Number.NaN;
  private motion: FocusMotion;
  private atChunk = Number.NaN;
  private leadChunk = Number.NaN;
  /** The rows the read list was built for (round the view and its lead point). */
  private rowsKey = '';

  constructor(
    private readonly rules: ViewReadRules,
    /** Where the view is (cells). */
    public at: Focus,
    /** Its name ({@link ViewPlace.view}). */
    readonly view: string,
  ) {
    this.lead = at;
    this.ring = rules.baseRing;
    this.motion = ViewReads.motionFor(rules.baseRing);
  }

  /** A step past the near radius is a jump, not motion. */
  private static motionFor(ring: StreamRing): FocusMotion {
    return new FocusMotion(ring.nearRadius);
  }

  /** Another ring as set: read from the start round where the view is. */
  begin(): void {
    this.ring = this.rules.baseRing;
    this.widerSince = Number.NaN;
    this.slowSince = Number.NaN;
    this.motion = ViewReads.motionFor(this.rules.baseRing);
    this.leadChunk = Number.NaN;
    this.again();
  }

  /** Planned again at the next update wherever the view is, its motion kept. */
  again(): void {
    this.atChunk = Number.NaN;
  }

  moved(at: Focus, now: number): void {
    this.at = at;
    this.motion.move(at, now);
  }

  /** Whether the ring is narrowed for the view's speed. */
  private get narrowed(): boolean {
    return this.ring.loadRadius < this.rules.baseRing.loadRadius;
  }

  /** Nothing waits on time: level 0 is not held for speed and the ring is not narrowed for it (both change only as time passes). */
  get atRest(): boolean {
    const r = this.rules.baseRing;
    return !this.detailHeld && this.ring.loadRadius === r.loadRadius && this.ring.loadHeight === r.loadHeight;
  }

  /** Half-width (cells) of the way to the lead point that is read: {@link STREAM_LEAD_CORRIDOR} while the ring is narrowed for speed, else the load radius. */
  get leadRadius(): number {
    return this.narrowed ? Math.min(STREAM_LEAD_CORRIDOR, this.ring.loadRadius) : this.ring.loadRadius;
  }

  /** Whether a chunk lies within `radius` (cells, horizontally) of the way from the view to the lead point and within `height` of the height along it. */
  private onWay(cx: number, cy: number, cz: number, radius: number, height: number): boolean {
    if (this.lead === this.at) return false;
    const g = this.rules.grid;
    const w = alongWay(g, this.at, this.lead, cx, cz);
    if (w.d2 > radius * radius) return false;
    const dy = (cy << g.shift) + g.edge / 2 - (this.at.y + (this.lead.y - this.at.y) * w.t);
    return Math.abs(dy) <= height;
  }

  /** Whether a chunk is inside the load bounds of the view or of the way to its lead point. */
  wants(cx: number, cy: number, cz: number): boolean {
    return inLoadRing(this.rules.grid, this.ring, this.at, cx, cy, cz) || this.onWay(cx, cy, cz, this.leadRadius, this.ring.loadHeight);
  }

  /** A chunk's place in the pool's queue ({@link motionDistance2}). */
  order2(cx: number, cy: number, cz: number): number {
    return motionDistance2(this.rules.grid, this.at, this.lead, cx, cy, cz);
  }

  /** Whether a chunk column lies within the near radius of the view, or on the way read ahead of it at speed. */
  near(cx: number, cz: number): boolean {
    if (inNearRing(this.rules.grid, this.ring, this.at, cx, cz)) return true;
    if (this.lead === this.at || !this.narrowed) return false;
    return alongWay(this.rules.grid, this.at, this.lead, cx, cz).d2 <= this.leadRadius * this.leadRadius;
  }

  /**
   * Past the unload bounds of the view and of the way to its lead point (its read width and height plus the ring's
   * unload gap): the bounds are one shape along the way, so nothing between the view and the lead point is dropped
   * only to be read again a moment later.
   */
  pastUnload(cx: number, cy: number, cz: number): boolean {
    const r = this.ring;
    return pastUnloadRing(this.rules.grid, r, this.at, cx, cy, cz) && !this.onWay(cx, cy, cz, this.leadRadius + (r.unloadRadius - r.loadRadius), r.unloadHeight);
  }

  /** Sets the ring and the lead point for this update; true when the view or the lead point entered another chunk (or the ring changed). */
  update(now: number): boolean {
    const { grid: g, baseRing: base, prefetchSeconds } = this.rules;
    const chunkOf = (p: Focus): number => chunkKeyOrNone(g, Math.floor(p.x) >> g.shift, Math.floor(p.y) >> g.shift, Math.floor(p.z) >> g.shift);
    const focus = this.at;
    const fk = chunkOf(focus);
    // At speed the ring narrows to what the pool can fill (the motion stays: it is the base ring's).
    // It narrows at once and widens only once the speed has stayed down for STREAM_WIDEN_AFTER_MS: a widened ring
    // asks for the whole base ring's reads and derives, which a moment's dip in the speed must not start.
    const speed = this.motion.speed(now);
    this.holdDetail(speed, now);
    const ring = speedRing(base, speed, g.edge);
    if (ring.loadRadius > this.ring.loadRadius) {
      if (Number.isNaN(this.widerSince)) this.widerSince = now;
    } else this.widerSince = Number.NaN;
    this.ringChanged = ring.loadRadius < this.ring.loadRadius || (ring.loadRadius > this.ring.loadRadius && now - this.widerSince >= STREAM_WIDEN_AFTER_MS);
    if (this.ringChanged) {
      this.ring = ring;
      this.widerSince = Number.NaN;
    }
    // The lead point reaches a second of travel up to the ring as set, so faster travel reads further ahead.
    const lead = this.motion.lead(focus, now, prefetchSeconds, Math.max(base.nearRadius, base.loadRadius));
    const lk = lead === focus ? fk : chunkOf(lead);
    // A lead point outside the world leads nowhere.
    this.lead = lk < 0 ? focus : lead;
    // The rows read follow the view's height within its chunk too: a list kept while they changed would leave a row in
    // the ring unread (and the sections reaching it without their ground).
    const rk = `${loadRows(g, this.ring, focus.y).join()},${loadRows(g, this.ring, this.lead.y).join()}`;
    if (fk === this.atChunk && lk === this.leadChunk && rk === this.rowsKey && !this.ringChanged) return false;
    this.atChunk = fk;
    this.leadChunk = lk;
    this.rowsKey = rk;
    return true;
  }

  /**
   * Holds level 0 back at once past {@link STREAM_DETAIL_SPEED}, and lets it go once the speed stayed under it for
   * {@link STREAM_WIDEN_AFTER_MS}, or at once when the view stopped ({@link STREAM_STOPPED_MS}).
   */
  private holdDetail(speed: number, now: number): void {
    const held = this.detailHeld;
    const stopped = this.motion.stillFor(now) >= STREAM_STOPPED_MS;
    this.detailFast = this.rules.detailPinned || (!stopped && speed > STREAM_DETAIL_SPEED);
    if (this.detailFast) {
      this.slowSince = Number.NaN;
      this.detailHeld = true;
    } else if (held) {
      if (Number.isNaN(this.slowSince)) this.slowSince = now;
      if (stopped || now - this.slowSince >= STREAM_WIDEN_AFTER_MS) {
        this.detailHeld = false;
        this.slowSince = Number.NaN;
      }
    }
  }
}

/**
 * A streamer's read planning state: its views (each with its motion, lead
 * point and ring), the points kept loaded beside them, the chunks of all of
 * these (so the read list is rebuilt only when one crosses a chunk), and
 * the stored chunks read but waiting for room in the pool.
 */
export class StreamReadPlan<Held> implements ViewReadRules {
  /** The views read for, the stream's own first (there always is one). */
  readonly views: ViewReads[];
  /** Stored chunks read and waiting for room in the pool, oldest first. */
  readonly held: Held[] = [];
  /** The last update narrowed or widened a view's ring for its speed (the levels kept derived follow it). */
  ringChanged = false;
  /** The last update held level 0 back round another set of views than before ({@link ViewReads.detailHeld}). */
  detailChanged = false;
  /**
   * Level 0 held whatever the speed, as past {@link STREAM_DETAIL_SPEED} (a bench's switch: what a fast flight draws,
   * seen from a still camera).
   */
  detailPinned = false;
  /** What each view's picture draws of the near field, where there are several. */
  readonly parts = new ViewParts();
  /** Beside the views ({@link keep}): the read list, the unload bounds and the order of the work hold round them too. */
  kept: KeptFoci = NONE_KEPT;
  /** The rows the read list was built for round the kept points, and how many views it was built for. */
  private keptKey = '';
  private planned = 1;
  /** The places in their order of the views level 0 is held back round, at the last update. */
  private heldKey = '';

  constructor(
    readonly grid: ChunkGrid,
    /** The ring as set (a view's is it at the view's speed). */
    public baseRing: StreamRing,
    readonly prefetchSeconds: number,
  ) {
    this.views = [new ViewReads(this, { x: 0, y: 0, z: 0 }, '0')];
  }

  /** The stream's own view. */
  get first(): ViewReads {
    return this.views[0]!;
  }

  /** The widest load ring of the views (the ring as set unless every one of them is at speed). */
  get ring(): StreamRing {
    return this.views.reduce((a, v) => (v.ring.loadRadius > a.loadRadius ? v.ring : a), this.first.ring);
  }

  /** Nothing waits on time in any view ({@link ViewReads.atRest}). */
  get atRest(): boolean {
    return this.views.every((v) => v.atRest);
  }

  /** Whether a chunk is wanted: inside the load bounds of a view or of the way to its lead point, or of a kept point. */
  wants(cx: number, cy: number, cz: number): boolean {
    for (const v of this.views) if (v.wants(cx, cy, cz)) return true;
    for (const o of this.kept.points) if (inLoadRing(this.grid, this.kept.ring, o, cx, cy, cz)) return true;
    return false;
  }

  /** Squared distance (cells²) from a chunk's centre to the nearest view or kept point: what the budget drops by. */
  distance2(cx: number, cy: number, cz: number): number {
    return nearestDistance2(this.grid, this.views, this.kept, cx, cy, cz);
  }

  /** A chunk's place in the pool's queue ({@link motionDistance2}), by the nearest of the views and kept points. */
  order2(cx: number, cy: number, cz: number): number {
    let out = Infinity;
    for (const v of this.views) out = Math.min(out, v.order2(cx, cy, cz));
    for (const o of this.kept.points) out = Math.min(out, chunkDistance2(this.grid, o, cx, cy, cz));
    return out;
  }

  /** Whether a chunk column's work goes in the near lane: near a view ({@link ViewReads.near}) or a kept point. */
  near(cx: number, cz: number): boolean {
    for (const v of this.views) if (v.near(cx, cz)) return true;
    for (const o of this.kept.points) if (inNearRing(this.grid, this.kept.ring, o, cx, cz)) return true;
    return false;
  }

  /** A new load ring: the next update plans again (what it no longer holds unloads, what it now holds loads). */
  setRing(ring: StreamRing): void {
    this.baseRing = ring;
    for (const v of this.views) v.begin();
  }

  /**
   * The ring read now ended or widened (a baked world's read reach), the motion kept: a narrower ring applies at the
   * next update, a wider one once the speed allows it, as a speed ring does.
   */
  setBase(ring: StreamRing): void {
    this.baseRing = ring;
    for (const v of this.views) v.again();
  }

  /** Where the views are now (one at least), the stream's own first. A view goes on by its name, in whatever place. */
  moved(places: readonly ViewPlace[], now: number): void {
    const were = new Map(this.views.map((v) => [v.view, v]));
    const views = places.map((at, i) => were.get(at.view ?? `${i}`) ?? new ViewReads(this, at, at.view ?? `${i}`));
    views.forEach((v, i) => v.moved(places[i]!, now));
    if (views.length > 0) this.views.splice(0, this.views.length, ...views);
  }

  /**
   * What stays loaded besides, wherever the views are (undefined: nothing): never more round a point than round a
   * view, and with the same slack before it goes. A point in the inner half of a view's ring has it already.
   */
  keep(round: KeptRound | undefined): void {
    const r = this.baseRing;
    const far = (p: Focus): boolean => this.views.every(({ at }) => Math.hypot(p.x - at.x, p.z - at.z) > r.loadRadius / 2 || Math.abs(p.y - at.y) > r.loadHeight / 2);
    const points = round?.points.filter(far) ?? [];
    if (round === undefined || points.length === 0) {
      this.kept = NONE_KEPT;
      return;
    }
    const loadRadius = Math.min(r.loadRadius, round.radius);
    const loadHeight = Math.min(r.loadHeight, round.height);
    this.kept = { points, ring: { loadRadius, unloadRadius: loadRadius + (r.unloadRadius - r.loadRadius), loadHeight, unloadHeight: loadHeight + (r.unloadHeight - r.loadHeight), nearRadius: Math.min(r.nearRadius, loadRadius) } };
  }

  /** Sets each view's ring and lead point for this update; true when something was entered that asks for another read list. */
  update(now: number): boolean {
    const g = this.grid;
    let again = this.views.length !== this.planned;
    this.planned = this.views.length;
    this.ringChanged = false;
    for (const v of this.views) {
      if (v.update(now)) again = true;
      this.ringChanged ||= v.ringChanged;
    }
    const held = this.views.flatMap((v, i) => (v.detailHeld ? [i] : [])).join();
    this.detailChanged = held !== this.heldKey;
    this.heldKey = held;
    const kk = this.kept.points.map((o) => `${chunkKeyOrNone(g, Math.floor(o.x) >> g.shift, Math.floor(o.y) >> g.shift, Math.floor(o.z) >> g.shift)},${loadRows(g, this.kept.ring, o.y).join()}`).join('|');
    if (kk !== this.keptKey) again = true;
    this.keptKey = kk;
    return again;
  }

  /** What the reads go for now, in order ({@link readOrder}); `extent`: the only chunks there are to read (null: the world's). */
  order(extent: ChunkBox | null): WantedChunk[] {
    return readOrder(this.grid, this.views, extent, this.kept);
  }

  /** Past the unload bounds of every view ({@link ViewReads.pastUnload}) and of every kept point. */
  pastUnload(cx: number, cy: number, cz: number): boolean {
    for (const v of this.views) if (!v.pastUnload(cx, cy, cz)) return false;
    for (const o of this.kept.points) if (!pastUnloadRing(this.grid, this.kept.ring, o, cx, cy, cz)) return false;
    return true;
  }

  /**
   * The chunks next to a batch's columns along a source's row axis, as far
   * as the ring's hysteresis reaches (a chunk kept there stays until the
   * view leaves), within the unload bounds: the source reads a run of
   * neighbouring columns in one request, so ground the ring is about to
   * reach comes with the column wanted now instead of one request a column
   * later.
   */
  *rowNeighbours(axis: 'x' | 'z', batch: readonly { cx: number; cy: number; cz: number }[]): IterableIterator<{ cx: number; cy: number; cz: number }> {
    const reach = Math.floor((this.baseRing.unloadRadius - this.baseRing.loadRadius) / this.grid.edge);
    if (reach <= 0) return;
    const columns = new Map<number, { cx: number; cz: number; cys: number[] }>();
    for (const c of batch) {
      const k = chunkKeyOrNone(this.grid, c.cx, this.grid.chunkMinY, c.cz);
      let col = columns.get(k);
      if (col === undefined) columns.set(k, (col = { cx: c.cx, cz: c.cz, cys: [] }));
      col.cys.push(c.cy);
    }
    for (const col of columns.values()) {
      for (let d = -reach; d <= reach; d++) {
        if (d === 0) continue;
        const cx = axis === 'x' ? col.cx + d : col.cx;
        const cz = axis === 'z' ? col.cz + d : col.cz;
        for (const cy of col.cys) if (chunkKeyOrNone(this.grid, cx, cy, cz) >= 0 && !this.pastUnload(cx, cy, cz)) yield { cx, cy, cz };
      }
    }
  }
}
