/**
 * The scene's objects at rest: they are not visited until something about them changes.
 *
 * A walk that asks every object of a city whether it is what it was spends its time fetching them from memory, not on
 * the answers: with thousands of draws, several walks a frame are a third of it. three tells nobody when a field of an
 * object is written. So an object that has not changed for a while is laid to rest: what a walk would ask it for is
 * replaced by getters and setters that note a write, and what a walk needs of it (its sphere, whether it casts) stands
 * in arrays here, read in one go. Written with another value than it rested with, it is awake again from the next
 * look on, its fields plain ones as before.
 *
 * Such an object is not to be touched at all in a frame, for that is what costs: its sphere, its layers, what draws it
 * and its flags are in arrays, side by side. What is written into its world matrix is not heard of: for as long as it
 * rests, the matrix keeps its numbers in an array of all of them, and every look compares that with what it was. What
 * its geometry or its materials change within themselves is for whoever laid it down to ask (they are few, shared by
 * many).
 *
 * An object at rest is slow to read (the engine keeps such an object as a table of names), and stays so once awake: one
 * that woke by a change of its own has to stay as it is for longer each time before it may rest again
 * ({@link mayRest}).
 */
import type * as THREE from 'three';

import { worldSphereOf, type WorldSphere } from './world-sphere';

const MATRIX = 16;

/** What is asked of an object by the walks and by whoever draws it as it was. */
const FIELDS = [
  'visible', 'castShadow', 'receiveShadow', 'renderOrder', 'frustumCulled', 'layers', 'material', 'geometry', 'boundingSphere',
  'matrixWorld', 'matrixAutoUpdate', 'matrixWorldAutoUpdate', 'matrixWorldNeedsUpdate', 'onBeforeRender', 'onAfterRender', 'customDepthMaterial', 'customDistanceMaterial',
] as const;

const LAYERS = FIELDS.indexOf('layers');
const MATERIAL = FIELDS.indexOf('material');
const GEOMETRY = FIELDS.indexOf('geometry');
const MATRIX_WORLD = FIELDS.indexOf('matrixWorld');

/** Who drew an object at rest as it was, and is told once it is awake. */
export interface Rider {
  woke(): void;
}

/** The rider of a rest that nobody draws. */
export const NOBODY: Rider = { woke: () => undefined };

/** Who hears of every rest of a scene (what stands, and what strayed). */
export interface RestWatcher {
  laid?(rest: Rest): void;
  woke?(rest: Rest): void;
}

/** An object's rest. */
export class Rest {
  /** Something was written since the last look (it may be what it was again). */
  noted = false;
  /** It is over. */
  over = false;
  /** It ends at the next look, whatever its object is then. */
  private ends = false;
  /** It was found in the scene's lists (`flat-scene.ts`; else it ends). */
  placed = false;
  /** The look at the scene's children that last found it at another place among them. */
  seen = 0;
  /** Below one of them: the list it is in, and its place there. */
  where: unknown = null;
  at = -1;
  /** For who follows what may be hidden (occludees.ts): what it is to that one, and which look found that out (0: none yet). */
  occludee: { seen: number } | null = null;
  occludeeAt = 0;

  constructor(
    readonly object: Sleeper,
    readonly rider: Rider,
    /** What its fields hold, and what they held when it was laid down. */
    readonly now: unknown[],
    readonly was: readonly unknown[],
    /** Which of the fields it had of its own. */
    readonly own: readonly boolean[],
    /** The bits of its layers, as they are and as they were. */
    public mask: number,
    readonly maskWas: number,
    /** Where the numbers of its matrix are while it is awake. */
    readonly elements: number[],
    readonly table: Resting,
    public row: number,
    /** Where it is, with what that was worked out from. */
    readonly sphere: WorldSphere,
  ) {}

  /** What it wears, and its shape, without a look at the object. */
  get material(): THREE.Material | THREE.Material[] {
    return this.now[MATERIAL] as THREE.Material | THREE.Material[];
  }

  get geometry(): THREE.BufferGeometry {
    return this.now[GEOMETRY] as THREE.BufferGeometry;
  }

  /** Who laid it down draws it otherwise from now on: it is awake from the next look on (a walk may be under way). */
  end(): void {
    this.ends = true;
    this.note();
  }

  /** Whether its object is what it was when it was laid down. */
  holds(): boolean {
    return !this.ends && !this.changed();
  }

  /** Whether its object changed itself. */
  changed(): boolean {
    return this.mask !== this.maskWas || this.object.children.length > 0 || this.now.some((v, k) => !Object.is(v, this.was[k]));
  }

  note(): void {
    if (this.noted || this.over) return;
    this.noted = true;
    this.table.noted.push(this);
  }
}

type Sleeper = THREE.Mesh & { tlRest?: Rest | null; tlRested?: number };
type SleepersLayers = THREE.Layers & { tlRest?: Rest | null };

/** One getter and one setter a field, the same for every object: they stay alike in the engine's eyes. */
const RESTING_FIELDS: PropertyDescriptorMap = Object.fromEntries(FIELDS.map((name, i) => [name, {
  configurable: true,
  enumerable: true,
  get(this: Sleeper): unknown {
    return this.tlRest!.now[i];
  },
  set(this: Sleeper, v: unknown): void {
    const rest = this.tlRest!;
    if (rest.now[i] === v) return;
    rest.now[i] = v;
    rest.note();
  },
}]));

const RESTING_MASK: PropertyDescriptor = {
  configurable: true,
  enumerable: true,
  get(this: SleepersLayers): number {
    return this.tlRest!.mask;
  },
  set(this: SleepersLayers, v: number): void {
    const rest = this.tlRest!;
    if (rest.mask === v) return;
    rest.mask = v;
    rest.note();
  },
};

const gainsChild = ({ target }: { target: unknown }): void => (target as Sleeper).tlRest?.note();

/** The rest of `o` (null: it is awake). */
export function restOf(o: THREE.Object3D): Rest | null {
  return (o as Sleeper).tlRest ?? null;
}

/** Whether `o` is at rest (and nothing was written to it since the last look). */
export function atRest(o: THREE.Object3D): boolean {
  const rest = (o as Sleeper).tlRest;
  return rest !== undefined && rest !== null && !rest.noted;
}

/** The frames an object has to stay as it is before it rests, and how many times as long after each that a change of its own ended, that many times at most. */
const RESTS_AFTER = 30;
const LONGER = 4;
const RESTS = 4;

/** Whether `o`, as it is for `frames` frames, may be laid to rest: a mesh without children, culled by its geometry's sphere, whose matrix its owner writes (whoever works out its world matrix writes numbers
 * that are compared: its owner, or a walk that something above it moved for). */
export function mayRest(o: THREE.Object3D, frames: number): boolean {
  const m = o as Sleeper;
  const rested = m.tlRested ?? 0;
  if (rested >= RESTS || frames < RESTS_AFTER * LONGER ** rested) return false;
  return m.isMesh === true && (m.tlRest ?? null) === null && m.visible && m.children.length === 0 && !m.matrixAutoUpdate && !m.matrixWorldNeedsUpdate && worldSphereOf(m) !== null;
}

/** What who laid one down notes of it ({@link Resting.flags}). */
export const REST = {
  /** Its draw is given its numbers in the recording. */
  shown: 1,
  /** A decal came or left near it: what it wears for that is to be asked. */
  near: 2,
} as const;

/** Those asked at a look whether their geometry's bounds are what they were. */
const ASKED_A_LOOK = 64;

/** The rows whose matrices lie in one array. */
const PAGE = 256;

/** The objects of a scene that are at rest, by row: rows are filled up from the last as objects wake. */
export class Resting {
  count = 0;
  /** How many were laid down, and woke, since the scene was first looked at. */
  laid = 0;
  woken = 0;
  readonly rests: Rest[] = [];
  readonly objects: THREE.Mesh[] = [];
  /** Their spheres in the world (x, y, z, r). */
  spheres = new Float64Array(0);
  /** Whether each casts, and its layers. */
  casts = new Uint8Array(0);
  masks = new Int32Array(0);
  /** For who laid it down: a number for what draws it, how much that draws of it, and {@link REST}. */
  drawnBy = new Int32Array(0);
  drawn = new Int32Array(0);
  flags = new Uint8Array(0);
  /** A mark a row for whoever walks them. */
  marks = new Uint8Array(0);
  /** For who asks whether they are hidden (hidden-things.ts; `askedBy`: who that is): its number for each (0: none yet). */
  slots = new Int32Array(0);
  askedBy: object | null = null;
  /** Their world matrices, as they are and as they were, a page of rows each. */
  private readonly places: Float64Array[] = [];
  private readonly at: Float64Array[] = [];
  private asked = 0;
  /** Those written to since the last look. */
  readonly noted: Rest[] = [];
  /** Those laid down since the lists of the scene last looked (`flat-scene.ts`). */
  readonly fresh: Rest[] = [];
  /** Those that ended since then. */
  readonly ended: Rest[] = [];
  readonly watchers = new Set<RestWatcher>();

  /** `o` rests from now on, until something of it changes ({@link mayRest} was asked); drawn by `drawnBy`, `drawn` of it. */
  lay(o: THREE.Object3D, rider: Rider, drawnBy = -1, drawn = 0): Rest {
    const m = o as Sleeper;
    const fields = m as unknown as Record<string, unknown>;
    const row = this.count;
    if (row === this.casts.length) this.grow();
    const was = FIELDS.map((name) => fields[name]);
    const s = worldSphereOf(m)!;
    const rest = new Rest(m, rider, [...was], was, FIELDS.map((name) => Object.hasOwn(m, name)), m.layers.mask, m.layers.mask, m.matrixWorld.elements, this, row, s);
    this.spheres.set([s.x, s.y, s.z, s.radius], row * 4);
    this.casts[row] = m.castShadow ? 1 : 0;
    this.masks[row] = rest.mask;
    this.drawnBy[row] = drawnBy;
    this.drawn[row] = drawn;
    this.flags[row] = 0;
    this.slots[row] = 0;
    this.rests[row] = rest;
    this.objects[row] = m;
    this.keep(rest, row, m.matrixWorld.elements);
    this.count += 1;
    this.laid += 1;
    this.fresh.push(rest);
    m.tlRest = rest;
    (m.layers as SleepersLayers).tlRest = rest;
    Object.defineProperty(m.layers, 'mask', RESTING_MASK);
    Object.defineProperties(m, RESTING_FIELDS);
    m.addEventListener('childadded', gainsChild);
    for (const w of this.watchers) w.laid?.(rest);
    return rest;
  }

  /** Those that are not what they were are awake (before a walk). */
  look(): void {
    const { noted, places, at, rests } = this;
    for (let i = 0; i < noted.length; i += 1) {
      const rest = noted[i]!;
      rest.noted = false;
      // (Hidden for a render and shown again, it is what it was.)
      if (!rest.over && !rest.holds()) this.wake(rest, rest.changed());
    }
    noted.length = 0;
    // (From the last: another takes the row of one that wakes.)
    for (let page = Math.ceil(this.count / PAGE) - 1; page >= 0; page -= 1) {
      const now = places[page]!;
      const was = at[page]!;
      for (let k = (Math.min(this.count, (page + 1) * PAGE) - page * PAGE) * MATRIX - 1; k >= 0; k -= 1) {
        if (now[k] === was[k]) continue;
        const row = Math.floor(k / MATRIX);
        k = row * MATRIX;
        this.wake(rests[page * PAGE + row]!, true);
      }
    }
    // (A geometry given other bounds in place tells nobody: a few are asked at every look.)
    for (let i = Math.min(ASKED_A_LOOK, this.count); i > 0 && this.count > 0; i -= 1) {
      this.asked = this.asked + 1 < this.count ? this.asked + 1 : 0;
      const rest = rests[this.asked]!;
      const bounds = rest.geometry.boundingSphere;
      if (bounds === null || !rest.sphere.standsBy(bounds)) this.wake(rest, true);
    }
  }

  /** Its fields are its own again, and it is asked as every other object is; `changed`: by a change of its own, after which it may rest again only later. */
  wake(rest: Rest, changed = false): void {
    if (rest.over) return;
    rest.over = true;
    if (changed) rest.object.tlRested = (rest.object.tlRested ?? 0) + 1;
    this.woken += 1;
    const { object: m, own, now, was, elements } = rest;
    m.removeEventListener('childadded', gainsChild);
    for (let i = 0; i < FIELDS.length; i += 1) {
      const name = FIELDS[i]!;
      if (own[i] === true || now[i] !== was[i]) Object.defineProperty(m, name, { configurable: true, enumerable: true, writable: true, value: now[i] });
      else delete (m as unknown as Record<string, unknown>)[name];
    }
    const layers = was[LAYERS] as SleepersLayers;
    layers.tlRest = null;
    Object.defineProperty(layers, 'mask', { configurable: true, enumerable: true, writable: true, value: rest.mask });
    m.tlRest = null;
    const matrix = was[MATRIX_WORLD] as THREE.Matrix4;
    const e = matrix.elements;
    for (let i = 0; i < MATRIX; i += 1) elements[i] = e[i]!;
    matrix.elements = elements as THREE.Matrix4['elements'];
    this.free(rest.row);
    this.ended.push(rest);
    rest.rider.woke();
    for (const w of this.watchers) w.woke?.(rest);
  }

  /** All are awake. */
  clear(): void {
    while (this.count > 0) this.wake(this.rests[this.count - 1]!);
    this.noted.length = this.fresh.length = 0;
  }

  /** The matrix of `rest` has its numbers in the row `row` from now on. */
  private keep(rest: Rest, row: number, e: ArrayLike<number>): void {
    const page = Math.floor(row / PAGE);
    const from = (row - page * PAGE) * MATRIX;
    const now = (this.places[page] ??= new Float64Array(PAGE * MATRIX)).subarray(from, from + MATRIX);
    now.set(e);
    (this.at[page] ??= new Float64Array(PAGE * MATRIX)).set(e, from);
    (rest.was[MATRIX_WORLD] as THREE.Matrix4).elements = now as unknown as THREE.Matrix4['elements'];
  }

  private free(row: number): void {
    const last = this.count - 1;
    const { rests, objects, spheres } = this;
    if (row !== last) {
      const moved = rests[last]!;
      moved.row = row;
      rests[row] = moved;
      objects[row] = objects[last]!;
      spheres.copyWithin(row * 4, last * 4, last * 4 + 4);
      for (const list of [this.casts, this.masks, this.drawnBy, this.drawn, this.flags, this.marks, this.slots]) list[row] = list[last]!;
      // (One that was written to since the look: the row says so after the next one too.)
      const { elements } = moved.was[MATRIX_WORLD] as THREE.Matrix4;
      const page = Math.floor(last / PAGE);
      const from = (last - page * PAGE) * MATRIX;
      const was = this.at[page]!.slice(from, from + MATRIX);
      this.keep(moved, row, elements);
      this.at[Math.floor(row / PAGE)]!.set(was, (row % PAGE) * MATRIX);
    }
    rests.length = objects.length = last;
    this.count = last;
  }

  private grow(): void {
    const rows = Math.max(PAGE, this.count * 2);
    const larger = <A extends Float64Array | Uint8Array | Int32Array>(was: A, now: A): A => (now.set(was as never), now);
    this.spheres = larger(this.spheres, new Float64Array(rows * 4));
    this.casts = larger(this.casts, new Uint8Array(rows));
    this.masks = larger(this.masks, new Int32Array(rows));
    this.drawnBy = larger(this.drawnBy, new Int32Array(rows));
    this.drawn = larger(this.drawn, new Int32Array(rows));
    this.flags = larger(this.flags, new Uint8Array(rows));
    this.slots = larger(this.slots, new Int32Array(rows));
    this.marks = larger(this.marks, new Uint8Array(rows));
  }
}
