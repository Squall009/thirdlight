/**
 * Changes to the scene as marks on the surface cache (`surface-relight.ts`).
 * Every change reaches the page through a few known paths, the editor's
 * commands and scripts alike; each is turned into the boxes whose light it
 * changes:
 *
 * - a light switched, recoloured, dimmed or moved: what it reaches, where it
 *   was and where it is;
 * - the sun (time of day, a preset): everything, but only once it has moved
 *   `SUN_STEP_RADIANS` or its colour changed `LIGHT_CHANGE_SHARE`, so a
 *   running day steps the sun instead of re-lighting every frame; another
 *   colour alone changes what is bounced and no texel (`sunHeld`);
 * - static geometry changed (a static object moved, live or scripted): the
 *   box itself and as far round it as bounced light reaches, the reach of every light that touches
 *   it (its shadows there changed), and its shadow's sweep away from the sun;
 *
 * Lights are not held to rooms: the passes are fed none
 * (`surface-room-words.ts`).
 *
 * Pure (no three.js).
 */
import { DEFAULT_PROBE_SPACING, LIGHT_LAYERS_ALL } from '@thirdlight/project-model';

import { latticeKey } from './probe-bricks';
import { boxDistance } from './eye-places';
import { litRegion, type StaleRegion, type SurfaceRelight } from './surface-relight';
import { bounceRayMetres } from './tracer-scene';

/** How far (radians) the sun turns before its light is computed again. */
export const SUN_STEP_RADIANS = (0.5 * Math.PI) / 180;
/** The share a light's colour × intensity changes by (any channel) before its reach is marked. */
export const LIGHT_CHANGE_SHARE = 0.02;
/** How far (m) a light moves before its reach is marked. */
export const LIGHT_MOVE_METRES = 0.01;
/** Irradiance (W/m², as the light's intensity counts it) below which a light no longer reaches: how far a light with no range is taken to light. */
export const LIGHT_REACH_FLOOR = 0.01;
/** The sun's elevation (sine) a shadow's sweep is taken at, at least: a sun on the horizon would sweep across the world. */
const SWEEP_MIN_SINE = 0.1;

/**
 * An area light's shape in world space: centred on the light's `position`,
 * `u` and `v` its half sides (a line has `v` zero), facing `direction`.
 */
export interface CacheLightArea {
  readonly u: readonly number[];
  readonly v: readonly number[];
  /** Emits on both sides (a one-sided light emits toward `direction` only). */
  readonly twoSided: boolean;
}

/** A light as the cache sees it: where it is, how far it reaches and what it gives. */
export interface CacheLight {
  readonly id: string;
  readonly kind: 'point' | 'spot' | 'directional' | 'area';
  readonly on: boolean;
  /** World position (point, spot). */
  readonly position: readonly number[];
  /** Unit direction toward the light (directional), the spot's axis, or the way an area light faces. */
  readonly direction: readonly number[];
  /** Linear colour × intensity (an area light: its whole intensity along its facing). */
  readonly color: readonly number[];
  /** Metres it reaches (0: no range; the falloff decides). */
  readonly range: number;
  /** The spot's cone (cos of the angle, penumbra); 0 for others. */
  readonly cone: number;
  readonly penumbra: number;
  /** An area light's shape (absent: not an area light). */
  readonly area?: CacheLightArea;
  /** Rays a texel casts toward it at cache level 0 (absent: its kind's count). */
  readonly rays?: number;
  /** Whether it casts shadows (absent: it does): a light without traces no shadow rays. */
  readonly shadows?: boolean;
  /** The light layers it lights and whose objects cast its shadow (bit masks; absent: every layer). */
  readonly lightMask?: number;
  readonly casterMask?: number;
  /** How the light's light is kept (absent: `realtime`): see `savedLights`. */
  readonly mode?: 'realtime' | 'baked' | 'mixed';
}

/**
 * The lights whose light goes into the saved result (the bake that WebGL 2
 * and the low tier draw, and that live tiers start from), per part: a
 * `baked` light's direct light and bounce, a `mixed` light's bounce only
 * (its direct light is drawn per pixel, with its shadows), a `realtime`
 * light nothing (it is lit live only). Live, every light lights the cache.
 */
export function savedLights(lights: readonly CacheLight[], part: 'direct' | 'bounce'): CacheLight[] {
  return lights.filter((l) => l.mode === 'baked' || (part === 'bounce' && l.mode === 'mixed'));
}

const NO_LIGHT: readonly number[] = [0, 0, 0];

/**
 * What a texel's own light holds of a sun (its colour, for each ray that
 * reaches it). Materials draw most suns per pixel, a shadow map being sharper
 * than a texel: of such a sun a texel holds in its alpha how much of it
 * reaches it, and nothing in its light. Its colour is then the one of the
 * moment wherever it counts (`sunLight`): a sun that dims or goes out shows
 * in the same frame everywhere, not texel by texel as each is lit again. A
 * sun materials do not draw is held whole, and so is one whose direct light
 * a bake saves: the saved texels hold it like that.
 */
export function sunHeld(l: CacheLight, drawn: ReadonlySet<string> | undefined): readonly number[] {
  return sunApart(l, drawn) ? NO_LIGHT : l.color;
}

/** Whether a texel holds only its share of this sun, not its light (`sunHeld`). */
export function sunApart(l: CacheLight, drawn: ReadonlySet<string> | undefined): boolean {
  return l.mode !== 'baked' && (drawn === undefined || drawn.has(l.id));
}

/**
 * The summed colour of the suns materials draw per pixel, as a texel's alpha
 * tells its share of it: `held`, what is in the texels' light (materials
 * take their share of it back out), and `apart`, the rest (whatever gathers
 * light from the texels adds its share of it).
 */
export function sunLight(suns: readonly CacheLight[], drawn?: ReadonlySet<string>): { held: number[]; apart: number[] } {
  const out = { held: [0, 0, 0], apart: [0, 0, 0] };
  for (const l of suns) {
    if (drawn?.has(l.id) === false) continue;
    const to = sunApart(l, drawn) ? out.apart : out.held;
    for (let k = 0; k < 3; k += 1) to[k]! += l.color[k] ?? 0;
  }
  return out;
}

/** The sphere (m) a point or spot light's shadow rays aim over: three's lights have no size, a little softness reads as real. */
export const POINT_LIGHT_RADIUS = 0.05;

/** The sphere round a light's position its light leaves from (an area light's half diagonal; a point or spot light's shadow-ray sphere). */
export function lightRadius(l: CacheLight): number {
  if (l.area === undefined) return POINT_LIGHT_RADIUS;
  return Math.hypot(...[0, 1, 2].map((k) => Math.abs(l.area!.u[k] ?? 0) + Math.abs(l.area!.v[k] ?? 0)));
}

/** How far a point, spot or area light reaches: its range, else where it falls under `LIGHT_REACH_FLOOR` (an area light: from its edge). */
export function lightReach(l: CacheLight): number {
  const edge = l.area === undefined ? 0 : Math.hypot(...[0, 1, 2].map((k) => Math.abs(l.area!.u[k] ?? 0) + Math.abs(l.area!.v[k] ?? 0)));
  return lightReachOf(l.range, l.color) + edge;
}

/** How far a light of `range` (0: none) and linear colour × intensity `color` reaches from its centre or emitting surface. */
export function lightReachOf(range: number, color: ArrayLike<number>): number {
  if (range > 0) return range;
  const i = Math.max(color[0] ?? 0, color[1] ?? 0, color[2] ?? 0);
  return Math.sqrt(Math.max(0, i) / LIGHT_REACH_FLOOR);
}

function vecMoved(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  for (let k = 0; k < 3; k += 1) if (Math.abs((a?.[k] ?? 0) - (b?.[k] ?? 0)) >= LIGHT_MOVE_METRES) return true;
  return false;
}

function colourChanged(a: readonly number[], b: readonly number[]): boolean {
  for (let k = 0; k < 3; k += 1) {
    const x = a[k] ?? 0;
    const y = b[k] ?? 0;
    if (Math.abs(x - y) > LIGHT_CHANGE_SHARE * Math.max(Math.abs(x), Math.abs(y), 1e-6)) return true;
  }
  return false;
}

function angle(a: readonly number[], b: readonly number[]): number {
  const d = (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);
  return Math.acos(Math.min(1, Math.max(-1, d)));
}

/** Whether a light's light changed: switched, recoloured or dimmed, moved or turned (spots), its reach or cone changed. */
function lightChanged(was: CacheLight, now: CacheLight): boolean {
  if (was.on !== now.on || was.kind !== now.kind) return true;
  if (!now.on) return false;
  if (colourChanged(was.color, now.color)) return true;
  if (was.range !== now.range || was.cone !== now.cone || was.penumbra !== now.penumbra) return true;
  if ((was.shadows ?? true) !== (now.shadows ?? true) || (was.lightMask ?? LIGHT_LAYERS_ALL) !== (now.lightMask ?? LIGHT_LAYERS_ALL) || (was.casterMask ?? LIGHT_LAYERS_ALL) !== (now.casterMask ?? LIGHT_LAYERS_ALL)) return true;
  if ((was.area === undefined) !== (now.area === undefined) || was.area?.twoSided !== now.area?.twoSided) return true;
  if (vecMoved(was.area?.u, now.area?.u) || vecMoved(was.area?.v, now.area?.v)) return true;
  if (now.kind === 'directional') return angle(was.direction, now.direction) >= SUN_STEP_RADIANS;
  if (Math.hypot(now.position[0]! - was.position[0]!, now.position[1]! - was.position[1]!, now.position[2]! - was.position[2]!) >= LIGHT_MOVE_METRES) return true;
  return (now.kind === 'spot' || now.kind === 'area') && angle(was.direction, now.direction) >= SUN_STEP_RADIANS;
}

/** What a point, spot or area light lights. */
const regionOf = (l: CacheLight): StaleRegion => litRegion(l.position, lightReach(l));
/** What these lights light (null: everything; one of them is a sun). */
const regionsOf = (lights: readonly CacheLight[]): readonly StaleRegion[] | null => (lights.some((l) => l.kind === 'directional') ? null : lights.map(regionOf));

/** A light as last lit, and whether texels hold only their share of it (`sunApart`). */
interface LitLight extends CacheLight {
  readonly apart: boolean;
}

export class SurfaceChanges {
  /** The lights as last lit (a directional keeps the state its light was last computed for). */
  private lit = new Map<string, LitLight>();
  /** The list of lights and of suns last looked at. */
  private lookedAt: readonly CacheLight[] | null = null;
  private lookedFor: ReadonlySet<string> | undefined;

  constructor(private readonly relight: SurfaceRelight, private readonly probeSpacing = DEFAULT_PROBE_SPACING) {}

  /** The lights now, and the ids of the suns materials draw per pixel (absent: every sun). Every frame; cheap when nothing changed. */
  setLights(lights: readonly CacheLight[], drawnSuns?: ReadonlySet<string>): void {
    // The very list looked at before: its lights are what `lit` holds.
    if (lights === this.lookedAt && drawnSuns === this.lookedFor) return;
    this.lookedAt = lights;
    this.lookedFor = drawnSuns;
    const seen = new Set<string>();
    const marks: CacheLight[] = [];
    let suns = 0;
    for (const l of lights) if (l.on && l.kind === 'directional') suns += 1;
    let bounced = false;
    for (const l of lights) {
      seen.add(l.id);
      const was = this.lit.get(l.id);
      const apart = l.kind === 'directional' && sunApart(l, drawnSuns);
      if (was !== undefined && was.apart === apart && !lightChanged(was, l)) continue;
      // The only sun in another colour: its share of every texel is as it was (of several, it goes by their colours), and so is where the texels saw it.
      if (apart && suns === 1 && was?.apart === true && was.on && l.on && !lightChanged({ ...was, color: l.color }, l)) {
        this.lit.set(l.id, { ...l, direction: was.direction, apart });
        bounced = true;
        continue;
      }
      this.lit.set(l.id, { ...l, apart });
      // What it lit before and what it lights now (a sun: everything).
      if (was?.on === true) marks.push(was);
      if (l.on) marks.push(l);
    }
    for (const [id, was] of [...this.lit]) {
      if (seen.has(id)) continue;
      this.lit.delete(id);
      if (was.on) marks.push(was);
    }
    // Together: lamps flickering in a street are one look at its surfaces.
    const regions = regionsOf(marks);
    if (regions === null) this.relight.markAll();
    else {
      if (bounced) this.relight.bounceChanged();
      this.relight.mark(regions);
    }
  }

  /**
   * What a bake's saved light lacks on the surfaces holding it: where the
   * lights reach whose direct light a bake does not save (`mixed`,
   * `realtime`), and `baked` lights added, changed or gone since the bake
   * (`bake`: its lights as they were; null: not known, every baked light
   * counts as changed). Null: everywhere.
   */
  sinceBake(bake: readonly CacheLight[] | null): readonly StaleRegion[] | null {
    const was = new Map((bake ?? []).filter((l) => l.mode === 'baked' && l.on).map((l) => [l.id, l]));
    const marks: CacheLight[] = [];
    for (const l of this.lit.values()) {
      if (!l.on) continue;
      const b = was.get(l.id);
      if (l.mode !== 'baked' || bake === null || b === undefined || lightChanged(b, l)) marks.push(l);
      if (b !== undefined && (l.mode !== 'baked' || lightChanged(b, l))) marks.push(b);
      was.delete(l.id);
    }
    // Saved but no longer lit as baked: where they lit.
    for (const b of was.values()) if (!this.lit.get(b.id)?.on || this.lit.get(b.id)?.mode !== 'baked') marks.push(b);
    return regionsOf(marks);
  }

  /**
   * Where probes holding a bake's saved light are not lit as now (null: all
   * of them): the lights a bake's bounce leaves out (`realtime`), and
   * `baked` or `mixed` lights added, changed or gone since the bake.
   */
  probesSinceBake(bake: readonly CacheLight[] | null): readonly StaleRegion[] | null {
    const was = new Map((bake ?? []).filter((l) => l.on && (l.mode === 'baked' || l.mode === 'mixed')).map((l) => [l.id, l]));
    const marks: CacheLight[] = [];
    for (const l of this.lit.values()) {
      const b = was.get(l.id);
      was.delete(l.id);
      const saved = l.mode === 'baked' || l.mode === 'mixed';
      if (b !== undefined && (!l.on || !saved || lightChanged(b, l))) marks.push(b);
      if (l.on && (!saved || bake === null || b === undefined || lightChanged(b, l))) marks.push(l);
    }
    marks.push(...was.values());
    return regionsOf(marks);
  }

  /** Static geometry in this box changed (`geometriesChanged` of one). */
  geometryChanged(min: readonly number[], max: readonly number[], floorY?: number): void {
    this.geometriesChanged([{ min, max }], floorY);
  }

  /** Static geometry in these boxes changed: what its light reaches is stale. */
  geometriesChanged(changes: readonly ChangedBox[], floorY?: number): void {
    this.relight.mark(this.reachedFrom(changes, floorY));
  }

  /**
   * What static geometry changed in these boxes changes the light of: each
   * box and bounced light's reach round it, every light touching one (all it
   * reaches, once), and its shadow's sweep away from each sun down to
   * `floorY`. A map coming in changes thousands of boxes in one frame: many
   * are first joined into a few that hold them.
   */
  reachedFrom(changes: readonly ChangedBox[], floorY?: number): StaleRegion[] {
    if (changes.length === 0) return [];
    const boxes = joinBoxes(changes, MARKED_BOXES);
    const r = bounceRayMetres(this.probeSpacing);
    const out: StaleRegion[] = boxes.map(({ min, max }) => ({ min: min.map((v) => v - r), max: max.map((v) => v + r) }));
    let floor: number | null = null;
    for (const l of this.lit.values()) {
      if (!l.on) continue;
      if (l.kind === 'directional') {
        floor ??= floorY ?? this.relight.bounds()?.min[1] ?? Infinity;
        for (const b of boxes) out.push(sweptFrom(l, b, floor));
        continue;
      }
      // A light whose reach touches a box: all it reaches (its shadows there changed). Most are ruled out by the few boxes.
      const reach = lightReach(l);
      const touches = (c: ChangedBox): boolean => boxDistance(c.min, c.max, l.position) <= reach;
      if (boxes.some(touches) && (boxes === changes || changes.some(touches))) out.push(regionOf(l));
    }
    return out;
  }
}

/** A box and the shadow it casts away from a sun, down to `floorY`. */
function sweptFrom(sun: CacheLight, { min, max }: ChangedBox, floorY: number): StaleRegion {
  const sine = Math.max(SWEEP_MIN_SINE, sun.direction[1] ?? 0);
  const len = (max[1]! - Math.min(floorY, min[1]!)) / sine;
  return {
    min: [0, 1, 2].map((k) => Math.min(min[k]!, min[k]! - sun.direction[k]! * len)),
    max: [0, 1, 2].map((k) => Math.max(max[k]!, max[k]! - sun.direction[k]! * len)),
  };
}

/** A box static geometry changed in. */
export interface ChangedBox {
  readonly min: readonly number[];
  readonly max: readonly number[];
}

/** The most boxes one frame's geometry changes are marked as. */
export const MARKED_BOXES = 32;
/** The side of the first cells boxes are joined in (metres). */
const JOIN_CELL_M = 16;

/** The boxes, or where more than `most`, fewer that hold them all: those whose middles share a cell, the cells growing until few enough. */
export function joinBoxes(boxes: readonly ChangedBox[], most: number): readonly ChangedBox[] {
  let joined = boxes;
  for (let cell = JOIN_CELL_M; joined.length > most; cell *= 2) {
    const cells = new Map<number, { min: number[]; max: number[] }>();
    const at = ({ min, max }: ChangedBox, k: number): number => Math.round((min[k]! + max[k]!) / 2 / cell);
    for (const b of joined) {
      const key = latticeKey(at(b, 0), at(b, 1), at(b, 2));
      const had = cells.get(key);
      if (had === undefined) cells.set(key, { min: [...b.min], max: [...b.max] });
      else
        for (let k = 0; k < 3; k += 1) {
          had.min[k] = Math.min(had.min[k]!, b.min[k]!);
          had.max[k] = Math.max(had.max[k]!, b.max[k]!);
        }
    }
    joined = [...cells.values()];
  }
  return joined;
}

/** Where surfaces' colours changed: a box round every change, or anywhere (`true`). */
type ColourChanges = { readonly min: readonly number[]; readonly max: readonly number[] } | true;

/**
 * Where surfaces' colours changed since the probes last bounced them. The
 * probes there were marked at once (the change's light), but they read the
 * colours the materials wrote, which stay the old ones (a surface made again
 * has new places in the cache, holding what was drawn there before) until
 * each draw has written them again on its turn: a whole round after, they
 * are marked again. The scene coming in is such a change: its first probes
 * bounced a stand-in colour.
 */
export class SurfaceColourChanges {
  /** One box round every change (`true`: anywhere; null: nowhere). */
  private changes: ColourChanges | null = true;
  /** The changes the draws are writing the colours of, and for how many frames (null: none). */
  private writing: ColourChanges | null = null;
  private frames = 0;

  /** `ready`: every changed surface is made and listed (its place in the cache is where a draw's colours go). */
  constructor(private readonly probes: { markBox(min: readonly number[] | null, max: readonly number[] | null): void }, private readonly ready: () => boolean, private readonly probeSpacing = DEFAULT_PROBE_SPACING) {}

  /** Static geometry in this box changed: its colours, as far as the probes round it bounce light from it. */
  changed(min: readonly number[], max: readonly number[]): void {
    const had = this.changes;
    if (had === true) return;
    const r = bounceRayMetres(this.probeSpacing);
    const lo = min.map((v) => v - r);
    const hi = max.map((v) => v + r);
    this.changes = had === null ? { min: lo, max: hi } : { min: lo.map((v, k) => Math.min(v, had.min[k]!)), max: hi.map((v, k) => Math.max(v, had.max[k]!)) };
  }

  /** Colours changed anywhere (a material edited in place). */
  all(): void {
    this.changes = true;
  }

  /** Some probes are yet to bounce the colours as they are now. */
  get pending(): boolean {
    return this.changes !== null || this.writing !== null;
  }

  /**
   * A frame is about to be drawn, in which one in `round` of the draws write
   * their colours. Those that changed are marked once every draw had its turn
   * since; `missed`, asked then, says how many had no program to write with
   * yet since this last answered true (a round begins): another round.
   * `lookup`: the draws find the changed surfaces' places.
   */
  frame(round: number, missed: number, lookup: boolean): boolean {
    this.frames += 1;
    if (this.writing !== null) {
      if (this.frames < round) return false;
      this.frames = 0;
      if (missed > 0) return true;
      if (this.writing === true) this.probes.markBox(null, null);
      else this.probes.markBox(this.writing.min, this.writing.max);
      this.writing = null;
    }
    if (this.changes === null || !lookup || !this.ready()) return false;
    this.writing = this.changes;
    this.changes = null;
    this.frames = 0;
    return true;
  }
}
