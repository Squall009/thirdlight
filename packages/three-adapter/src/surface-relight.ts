/**
 * Which of the surface cache's light is stale, and what to re-light this
 * frame. Light is computed only where something changed: a unit of the cache
 * (a resident tile, a terrain ring patch) is stale when it came in, when its
 * texels moved, or when a change marked it (`surface-changes.ts` turns edits,
 * lights and the sun into marks). Each frame `plan` hands out stale texels
 * nearest the eye first, as many as the frame's budget holds, and a unit
 * waiting long is moved forward (its distance halves every `RELIGHT_AGING_FRAMES`
 * frames), so a far one is never starved by near ones marked again and again.
 *
 * The budget is GPU time, not texels: the work's measured cost (timestamps,
 * `report`) sets how many texels the next frames take. When nothing is
 * stale the scene is settled and a frame costs nothing.
 *
 * Pure (no three.js, no device).
 */

/** Texels a frame takes before any cost is measured (a 32k dispatch kept the Iris Xe within budget in the door room). */
export const RELIGHT_START_TEXELS = 32768;
/**
 * Texels a frame takes at least, however slow the GPU is now: a smaller
 * dispatch costs about as much on an integrated GPU (one ray's latency, not
 * the count, bounds it: 1 k and 8 k texels of sun rays each took about 2 ms
 * on the Iris Xe at its floor clock), so fewer would only slow the light.
 * The pass still holds a frame's rays to its budget (`MIN_PASS_RAYS` at
 * least) and hands back the texels it did not light.
 */
export const RELIGHT_MIN_TEXELS = 8192;
/** Texels a frame takes at most (one dispatch's rays stay within the tracer's buffers). */
export const RELIGHT_MAX_TEXELS = 262144;
/** Frames over which a waiting unit's distance halves when the stale units are ordered. */
export const RELIGHT_AGING_FRAMES = 30;
/** How much a new cost measurement moves the cost estimate (an exponential average). */
const COST_WEIGHT = 0.25;

/** A unit of the cache whose light is computed together: a resident tile, a terrain ring patch. */
export interface RelightUnit {
  readonly key: string;
  /** World box. */
  readonly min: readonly number[];
  readonly max: readonly number[];
  /** Texels it holds. */
  readonly texels: number;
  /** A flat unit's plane (normal and offset, n · p = d on it): a light behind it cannot reach it. */
  readonly plane?: readonly number[];
  /** The light layers its surface is in (a bit mask; absent: every layer): a light lights it when its mask shares one. */
  readonly layers?: number;
}

/** Texels `from` (inclusive) to `to` (exclusive) of a unit, in its own texel order. */
export interface RelightSlice {
  readonly unit: RelightUnit;
  readonly from: number;
  readonly to: number;
}

/** Slices cut after their first `texels` texels: `slices` hold those, `left` the ones after. */
export function cutSlices(planned: readonly RelightSlice[], texels: number): { slices: RelightSlice[]; left: RelightSlice[] } {
  const slices: RelightSlice[] = [];
  const left: RelightSlice[] = [];
  let room = texels;
  for (const { unit, from, to } of planned) {
    const cut = from + Math.min(room, to - from);
    if (cut > from) slices.push({ unit, from, to: cut });
    if (cut < to) left.push({ unit, from: cut, to });
    room -= cut - from;
  }
  return { slices, left };
}

export interface RelightDiagnostics {
  /** Live updates run (a budget and a pass to run them; the low tier and WebGL 2 draw saved light). */
  readonly live: boolean;
  readonly settled: boolean;
  /** Stale units ("pages") and the texels they hold still to light. */
  readonly stalePages: number;
  readonly staleTexels: number;
  readonly units: number;
  /** The frame budget and the last measured GPU time of the work (ms; null: none measured). */
  readonly budgetMs: number;
  readonly msUsed: number | null;
  /** Texels a frame takes now, and the measured cost per 1,000 texels (ms; null: none measured). */
  readonly texelsPerFrame: number;
  readonly msPerKiloTexel: number | null;
  /** The last change's time and frames until settled (null: none settled yet). */
  readonly lastSettleMs: number | null;
  readonly lastSettleFrames: number | null;
  /** Totals since the start. */
  readonly relitTexels: number;
  readonly marks: number;
}

interface UnitState {
  unit: RelightUnit;
  stale: boolean;
  /** The frame it was last marked stale. */
  since: number;
  /** Texels already handed out since it became stale. */
  cursor: number;
  /** Its place in the frame's order (the least first): how far it is, nearer the longer it waits. */
  rank: number;
}

/** Whether `a` is lit before `b`. */
const goesBefore = (a: UnitState, b: UnitState): boolean => a.rank < b.rank || (a.rank === b.rank && a.unit.key < b.unit.key);

/** Puts the entry at `i` of a binary heap (the first to be lit on top) of `n` units where it belongs among those below it. */
function sink(heap: UnitState[], i: number, n: number): void {
  const s = heap[i]!;
  for (;;) {
    let below = i * 2 + 1;
    if (below + 1 < n && goesBefore(heap[below + 1]!, heap[below]!)) below += 1;
    if (below >= n || !goesBefore(heap[below]!, s)) break;
    heap[i] = heap[below]!;
    i = below;
  }
  heap[i] = s;
}

export function boxDistance(min: readonly number[], max: readonly number[], p: readonly number[]): number {
  let s = 0;
  for (let a = 0; a < 3; a += 1) {
    const d = Math.max(min[a]! - p[a]!, 0, p[a]! - max[a]!);
    s += d * d;
  }
  return Math.sqrt(s);
}

/** Whether a flat unit's plane has the point behind it (a small margin keeps a light on the plane). */
function facesAway(u: RelightUnit, c: readonly number[]): boolean {
  const p = u.plane;
  return p !== undefined && p[0]! * c[0]! + p[1]! * c[1]! + p[2]! * c[2]! - p[3]! < -1e-3;
}

/** The box round all of `boxes` (at least one). */
export function boxRound(boxes: readonly { readonly min: readonly number[]; readonly max: readonly number[] }[]): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    for (let k = 0; k < 3; k += 1) {
      min[k] = Math.min(min[k]!, b.min[k]!);
      max[k] = Math.max(max[k]!, b.max[k]!);
    }
  }
  return { min, max };
}

export function boxesTouch(aMin: readonly number[], aMax: readonly number[], bMin: readonly number[], bMax: readonly number[]): boolean {
  for (let k = 0; k < 3; k += 1) if (aMin[k]! > bMax[k]! || aMax[k]! < bMin[k]!) return false;
  return true;
}

/** A part of the world whose light is stale: a box, or what a light at `centre` reaches (`reach` metres; its box then). */
export interface StaleRegion {
  readonly min: readonly number[];
  readonly max: readonly number[];
  readonly centre?: readonly number[];
  readonly reach?: number;
}

/** What a light at `centre` reaching `reach` metres lights. */
export function litRegion(centre: readonly number[], reach: number): StaleRegion {
  return { min: centre.map((v) => v - reach), max: centre.map((v) => v + reach), centre, reach };
}

/** Whether a unit is in a region: a light's does not hold what is out of its reach, nor flat units it is behind. */
function inRegion(u: RelightUnit, { min, max, centre, reach }: StaleRegion): boolean {
  if (!boxesTouch(u.min, u.max, min, max)) return false;
  return centre === undefined || (boxDistance(u.min, u.max, centre) <= reach! && !facesAway(u, centre));
}

/** Called with what a change marked (null: everything): probes listen (they keep their own stale state). */
export type StaleListener = (regions: readonly StaleRegion[] | null) => void;

export class SurfaceRelight {
  private readonly units = new Map<string, UnitState>();
  private readonly listeners: StaleListener[] = [];
  private staleCount = 0;
  private frame = 0;
  private texelsPerFrame = RELIGHT_START_TEXELS;
  private msPerTexel: number | null = null;
  private msUsed: number | null = null;
  private settling: { ms: number; frame: number } | null = null;
  private lastSettle: { ms: number; frames: number } | null = null;
  private relit = 0;
  private marks = 0;
  /** Units are still to come in (tiles found that have no place yet): the scene is not settled, though all there is may be lit. */
  coming = false;

  /** `budgetMs`: GPU time a frame may spend (0: no live updates). */
  constructor(private budgetMs: number, private live = budgetMs > 0) {}

  /** The quality level's budget (0: no live updates), and whether a pass runs the work. */
  setBudget(ms: number, live = ms > 0): void {
    if (ms === this.budgetMs && live === this.live) return;
    this.budgetMs = ms;
    this.live = live && ms > 0;
    if (this.msPerTexel !== null) this.texelsPerFrame = this.countFor(this.msPerTexel);
  }

  /** A unit came in or its texels moved (packed again): it is stale. */
  add(unit: RelightUnit): void {
    const had = this.units.get(unit.key);
    if (had?.stale === true) this.staleCount -= 1;
    this.units.set(unit.key, { unit, stale: false, since: this.frame, cursor: 0, rank: 0 });
    this.stale(this.units.get(unit.key)!);
  }

  /** A unit holds its light already (a bake's saved light was put in its texels): not stale. */
  settle(key: string): void {
    const s = this.units.get(key);
    if (s === undefined || !s.stale) return;
    s.stale = false;
    s.cursor = 0;
    this.staleCount -= 1;
  }

  /** A unit was let go. */
  remove(key: string): void {
    const s = this.units.get(key);
    if (s === undefined) return;
    if (s.stale) this.staleCount -= 1;
    this.units.delete(key);
  }

  has(key: string): boolean {
    return this.units.has(key);
  }

  private stale(s: UnitState): void {
    if (!s.stale) {
      s.stale = true;
      this.staleCount += 1;
      if (this.settling === null) this.settling = { ms: -1, frame: this.frame };
    }
    // Marked again: its light is computed again from its first texel, and it waits from now (a unit marked
    // every frame does not age past the ones waiting behind it).
    s.since = this.frame;
    s.cursor = 0;
  }

  /**
   * Every unit in one of the regions is stale; listeners hear of them
   * together. One change of many things (a map coming in, a street of lamps
   * flickering) is one call: thousands of units are looked at once, not once
   * for each region. Returns the units marked.
   */
  mark(regions: readonly StaleRegion[]): number {
    const n = this.markIn(regions, this.units.values());
    if (regions.length > 0) for (const l of this.listeners) l(regions);
    return n;
  }

  /** Of these units, the ones in one of the regions (null: every one) are stale; listeners hear nothing (the caller marks the probes itself). */
  markAmong(keys: Iterable<string>, regions: readonly StaleRegion[] | null): number {
    const units: UnitState[] = [];
    for (const key of keys) {
      const s = this.units.get(key);
      if (s !== undefined) units.push(s);
    }
    if (regions !== null) return this.markIn(regions, units);
    this.marks += 1;
    for (const s of units) this.stale(s);
    return units.length;
  }

  private markIn(regions: readonly StaleRegion[], units: Iterable<UnitState>): number {
    if (regions.length === 0) return 0;
    this.marks += regions.length;
    const all = boxRound(regions);
    let n = 0;
    for (const s of units) {
      const u = s.unit;
      if (!boxesTouch(u.min, u.max, all.min, all.max)) continue;
      for (const r of regions) {
        if (!inRegion(u, r)) continue;
        this.stale(s);
        n += 1;
        break;
      }
    }
    return n;
  }

  /** `mark` of one box. */
  markBox(min: readonly number[], max: readonly number[]): number {
    return this.mark([{ min, max }]);
  }

  /** Units a light at `c` reaching `r` lights (for the checks). */
  unitsNear(c: readonly number[], r: number): string[] {
    const out: string[] = [];
    for (const s of this.units.values()) if (boxDistance(s.unit.min, s.unit.max, c) <= r && !facesAway(s.unit, c)) out.push(s.unit.key);
    return out;
  }

  /** Every unit is stale (the sun moved). */
  markAll(): void {
    this.marks += 1;
    for (const s of this.units.values()) this.stale(s);
    for (const l of this.listeners) l(null);
  }

  /** What the units bounce changed, everywhere, and no unit's own light: only the listeners hear of it. */
  bounceChanged(): void {
    this.marks += 1;
    for (const l of this.listeners) l(null);
  }

  /**
   * Planned work a pass did not run (its frame's rays outgrew the budget):
   * those texels wait again, from where they were, and stay first in line.
   */
  giveBack(slices: readonly RelightSlice[]): void {
    for (const sl of slices) {
      const s = this.units.get(sl.unit.key);
      if (s === undefined || s.unit !== sl.unit) continue;
      if (!s.stale) {
        // Taken whole this frame (its cursor went back to 0): it resumes where the pass stopped.
        s.stale = true;
        s.cursor = sl.from;
        this.staleCount += 1;
        this.settling ??= { ms: -1, frame: this.frame };
      } else s.cursor = Math.min(s.cursor, sl.from);
      this.relit -= sl.to - sl.from;
    }
  }

  /** One unit is stale. */
  markUnit(key: string): void {
    const s = this.units.get(key);
    if (s === undefined) return;
    this.marks += 1;
    this.stale(s);
  }

  /** Listen to marks (the probes' stale state). */
  onStale(listener: StaleListener): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /** The unit under `key` as it was added (undefined: none). */
  unitOf(key: string): RelightUnit | undefined {
    return this.units.get(key)?.unit;
  }

  /** Whether `key` waits for light. */
  isStale(key: string): boolean {
    return this.units.get(key)?.stale === true;
  }

  /** Stale unit keys, in the order `plan` would take them from `eye`. */
  order(eye: readonly number[]): string[] {
    const heap = this.heaped(eye);
    const out: string[] = [];
    for (let n = heap.length; n > 0; ) out.push(this.first(heap, n--).unit.key);
    return out;
  }

  /** The stale units as a heap: a frame takes a few of what may be thousands, so only those are put in order. */
  private heaped(eye: readonly number[]): UnitState[] {
    const heap: UnitState[] = [];
    for (const s of this.units.values()) {
      if (!s.stale) continue;
      s.rank = boxDistance(s.unit.min, s.unit.max, eye) / 2 ** ((this.frame - s.since) / RELIGHT_AGING_FRAMES);
      heap.push(s);
    }
    for (let i = (heap.length >> 1) - 1; i >= 0; i -= 1) sink(heap, i, heap.length);
    return heap;
  }

  /** The first unit of a heap of `n`, taken from it. */
  private first(heap: UnitState[], n: number): UnitState {
    const top = heap[0]!;
    heap[0] = heap[n - 1]!;
    sink(heap, 0, n - 1);
    return top;
  }

  /**
   * This frame's work: stale texels nearest `eye` first, up to the frame's
   * texel count. `now` (ms) times how long a change takes to settle. Empty
   * when settled or not live.
   */
  plan(eye: readonly number[], now: number): RelightSlice[] {
    this.frame += 1;
    if (this.settling !== null && this.settling.ms < 0) this.settling.ms = now;
    if (this.staleCount === 0) {
      this.settled(now);
      return [];
    }
    if (!this.live) return [];
    const out: RelightSlice[] = [];
    let left = this.texelsPerFrame;
    const heap = this.heaped(eye);
    for (let n = heap.length; n > 0 && left > 0; ) {
      const s = this.first(heap, n--);
      const take = Math.min(left, s.unit.texels - s.cursor);
      if (take > 0) out.push({ unit: s.unit, from: s.cursor, to: s.cursor + take });
      s.cursor += take;
      left -= take;
      this.relit += take;
      if (s.cursor >= s.unit.texels) {
        s.stale = false;
        s.cursor = 0;
        this.staleCount -= 1;
      }
    }
    if (this.staleCount === 0) this.settled(now);
    return out;
  }

  private settled(now: number): void {
    if (this.settling === null || this.coming) return;
    const start = this.settling.ms < 0 ? now : this.settling.ms;
    this.lastSettle = { ms: now - start, frames: this.frame - this.settling.frame };
    this.settling = null;
  }

  private countFor(msPerTexel: number): number {
    const n = Math.floor(this.budgetMs / Math.max(msPerTexel, 1e-9) / 256) * 256;
    return Math.min(RELIGHT_MAX_TEXELS, Math.max(RELIGHT_MIN_TEXELS, n));
  }

  /** The GPU time (ms) a frame's work of `texels` took: the next frames' count follows the budget. */
  report(ms: number, texels: number): void {
    if (!(texels > 0) || !(ms >= 0)) return;
    this.msUsed = ms;
    const per = ms / texels;
    this.msPerTexel = this.msPerTexel === null ? per : this.msPerTexel + (per - this.msPerTexel) * COST_WEIGHT;
    this.texelsPerFrame = this.countFor(this.msPerTexel);
  }

  /** Nothing waits for light, and no unit is on its way. */
  get isSettled(): boolean {
    return this.staleCount === 0 && !this.coming;
  }

  /** Units touching a box (for the checks and the probes). */
  unitsIn(min: readonly number[], max: readonly number[]): string[] {
    const out: string[] = [];
    for (const s of this.units.values()) if (boxesTouch(s.unit.min, s.unit.max, min, max)) out.push(s.unit.key);
    return out;
  }

  /** The units' common world box (null: none). */
  bounds(): { min: number[]; max: number[] } | null {
    return this.units.size === 0 ? null : boxRound(Array.from(this.units.values(), (s) => s.unit));
  }

  /** Each stale unit's world box (the editor's stale-pages view). */
  forEachStale(fn: (min: readonly number[], max: readonly number[]) => void): void {
    for (const s of this.units.values()) if (s.stale) fn(s.unit.min, s.unit.max);
  }

  diagnostics(): RelightDiagnostics {
    let staleTexels = 0;
    for (const s of this.units.values()) if (s.stale) staleTexels += s.unit.texels - s.cursor;
    return {
      live: this.live,
      settled: this.isSettled,
      stalePages: this.staleCount,
      staleTexels,
      units: this.units.size,
      budgetMs: this.budgetMs,
      msUsed: this.msUsed,
      texelsPerFrame: this.texelsPerFrame,
      msPerKiloTexel: this.msPerTexel === null ? null : this.msPerTexel * 1000,
      lastSettleMs: this.lastSettle?.ms ?? null,
      lastSettleFrames: this.lastSettle?.frames ?? null,
      relitTexels: this.relit,
      marks: this.marks,
    };
  }
}
