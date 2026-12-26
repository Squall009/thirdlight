/**
 * Objects held in a view (`viewAttach`): they go wherever a camera looks, at a
 * fixed place in its picture.
 *
 * Every step, once the view is resolved, each object whose camera the view is
 * at is placed in the world by the view's pose and its own offset, so scripts,
 * sockets, sounds and effects find it where it is seen, in the page, the
 * worker and a replay alike. A page draws between two steps, and there the
 * camera and an object placed by it drift apart by a hair, which shows at arm's
 * length: the renderer gets the offsets (at both steps) and places it once
 * more, by the very camera it draws with.
 *
 * What rides on the sockets of a held object is held with it: its sockets put
 * it in its place later in the step, and from there on the renderer draws it
 * by the same rule (between two steps it would drift from what it rides on as
 * that drifts from the camera).
 *
 * What is held in a camera the view is not at is not in the picture, nor is
 * what rides on it, nor any of it before the first step.
 *
 * Pure simulation state: no I/O, no three.js.
 */
import type { ViewAttachComponent, ViewAttachOverride } from '@thirdlight/project-model';
import { composeMat4, decomposeMat4, invertMat4, mat4, mulMat4, type Mat4 } from '@thirdlight/shared';

/** An object held in the view now, or one that rides on a held one's sockets, as the renderer places and draws it. */
export interface HeldObject {
  readonly id: string;
  /**
   * Where it is in the view at the step before and at the last one: position, rotation and scale in the camera's own
   * axes (x right, y up, −z ahead), ten numbers each. The same array twice while it stays where it is.
   */
  readonly was: readonly number[];
  readonly now: readonly number[];
  /** Its own vertical field of view in degrees (absent: the view's); a rider's is that of what it rides on. */
  readonly fovY?: number;
}

/** What the held objects need of the simulation. */
export interface HeldHost {
  /** Where scripts put them, by object (over the authored place). */
  heldPlaces?(): ReadonlyMap<string, ViewAttachOverride>;
  /** Write an object's own transform so that it stands at `world`. */
  placeInWorld?(id: string, world: Mat4): void;
  /** What rides on the sockets of an object and of what is below it. */
  ridersOf?(id: string): readonly string[];
  /** Where an object stands (false: it is not there). */
  worldMatrix?(id: string, out: Mat4): boolean;
}

/** The view they are placed by: its pose, and the camera it is at (null: none). */
export interface HeldView {
  readonly position: ArrayLike<number>;
  readonly rotation: ArrayLike<number>;
  readonly at: string | null;
}

interface Held {
  readonly authored: ViewAttachComponent;
  /** What a script last wrote over it, as `now` was made from it. */
  written: ViewAttachOverride | undefined;
  now: readonly number[];
  fovY: number | undefined;
  /** What the renderer gets (null: not in the picture). */
  shown: HeldObject | null;
}

const NONE: ReadonlySet<string> = new Set();
const NO_RIDERS: readonly string[] = Object.freeze([]);
/** How much a rider's place (m, or a share of a turn or its size) may differ from the last step's and still be the same: what working it out through the world rounds. */
const SAME_PLACE = 1e-9;

/** An authored or written place as ten numbers in the camera's axes: ahead is −z there, and an object facing ahead (+Z) is turned half round. */
export function heldPlaceOf(c: ViewAttachComponent): readonly number[] {
  const p = c.position ?? [0, 0, 0];
  const q = c.rotation ?? [0, 0, 0, 1];
  const s = c.scale ?? [1, 1, 1];
  // The half turn about +Y, then the object's own rotation (0 − x: never a negative zero).
  return Object.freeze([p[0], p[1], 0 - p[2], q[2], q[3], 0 - q[0], 0 - q[1], s[0], s[1], s[2]]);
}

/** {@link heldPlaceOf} the other way round: what a component says of a place in the camera's axes. */
export const authoredPlaceOf = (p: ArrayLike<number>): Required<Pick<ViewAttachComponent, 'position' | 'rotation' | 'scale'>> => ({
  position: [p[0]!, p[1]!, 0 - p[2]!],
  rotation: [0 - p[5]!, 0 - p[6]!, p[3]!, p[4]!],
  scale: [p[7]!, p[8]!, p[9]!],
});

const shownAt = (id: string, was: readonly number[], now: readonly number[], fovY: number | undefined): HeldObject => Object.freeze({ id, was, now, ...(fovY !== undefined ? { fovY } : {}) });

/** A place in the camera's axes as ten numbers: `before` itself where it is the same. */
function placeAt(m: Mat4, before: readonly number[] | undefined): readonly number[] {
  const p = [0, 0, 0];
  const q = [0, 0, 0, 1];
  const s = [1, 1, 1];
  decomposeMat4(m, p, q, s);
  const now = [...p, ...q, ...s];
  return before !== undefined && now.every((v, i) => Math.abs(v - before[i]!) < SAME_PLACE) ? before : Object.freeze(now);
}

export class HeldInView {
  private readonly objects = new Map<string, Held>();
  /** What rides on them (null: on one that is not in the picture). */
  private readonly riders = new Map<string, HeldObject | null>();
  private shown: readonly HeldObject[] | null = null;
  /** The held objects that are not in the picture now. */
  private away: ReadonlySet<string> = NONE;
  /** The last answer of {@link hiddenWith}. */
  private union: { readonly off: ReadonlySet<string>; readonly away: ReadonlySet<string>; readonly set: ReadonlySet<string> } | null = null;
  private readonly mView = mat4();
  private readonly mBack = mat4();
  private readonly mPlace = mat4();
  private readonly mWorld = mat4();

  /** A further view: it could hold whatever another one could, and none of it is in its picture yet. */
  startAs(other: HeldInView): void {
    this.objects.clear();
    for (const [id, o] of other.objects) this.objects.set(id, { authored: o.authored, written: undefined, now: heldPlaceOf(o.authored), fovY: o.authored.fovY, shown: null });
    this.refresh();
  }

  /** Loaded objects (the start set, a loaded scene, a spawned copy): out of the picture until the next step. */
  add(entities: readonly { id: string; components: unknown }[]): void {
    let any = false;
    for (const e of entities) {
      const c = (e.components as { viewAttach?: ViewAttachComponent }).viewAttach;
      if (c === undefined) continue;
      this.objects.set(e.id, { authored: c, written: undefined, now: heldPlaceOf(c), fovY: c.fovY, shown: null });
      any = true;
    }
    if (any) this.refresh();
  }

  remove(ids: ReadonlySet<string>): void {
    let any = false;
    for (const id of ids) if (this.objects.delete(id)) any = true;
    if (any) this.refresh();
  }

  /** A new run: as authored, and out of the picture until its first step. */
  reset(): void {
    if (this.objects.size === 0) return;
    this.riders.clear();
    for (const [id, o] of this.objects) this.objects.set(id, { authored: o.authored, written: undefined, now: heldPlaceOf(o.authored), fovY: o.authored.fovY, shown: null });
    this.refresh();
  }

  /** Whether an object is held in a camera's view, which says where it is. */
  has(id: string): boolean {
    return this.objects.has(id);
  }

  /** Anything held in some camera's view is loaded. */
  get active(): boolean {
    return this.objects.size > 0;
  }

  /** What is held in the view now, in load order, then what rides on it (null: nothing; the same list while nothing changes). */
  list(): readonly HeldObject[] | null {
    return this.shown;
  }

  /** `off` with what is held but not in the picture (the same set while neither changes). */
  hiddenWith(off: ReadonlySet<string>): ReadonlySet<string> {
    if (this.away.size === 0) return off;
    if (off.size === 0) return this.away;
    if (this.union === null || this.union.off !== off || this.union.away !== this.away) this.union = { off, away: this.away, set: new Set([...off, ...this.away]) };
    return this.union.set;
  }

  /**
   * One step: place what is held in `view` (resolved on this step), and leave the rest out of the picture; `whose`:
   * which objects this view may hold (null: every one).
   */
  step(view: HeldView, host: HeldHost, whose: { holds(id: string): boolean } | null = null): void {
    if (this.objects.size === 0) return;
    composeMat4(this.mView, view.position, view.rotation, [1, 1, 1]);
    const writes = host.heldPlaces?.();
    let changed = false;
    for (const [id, o] of this.objects) {
      const written = writes?.get(id);
      const before = o.now;
      if (written !== o.written) {
        const c = { ...o.authored, ...written };
        o.written = written;
        o.now = heldPlaceOf(c);
        o.fovY = c.fovY;
      }
      const s = o.shown;
      if ((o.authored.camera !== undefined && o.authored.camera !== view.at) || whose?.holds(id) === false) {
        if (s === null) continue;
        o.shown = null;
        changed = true;
        continue;
      }
      composeMat4(this.mPlace, o.now, o.now.slice(3, 7), o.now.slice(7, 10));
      mulMat4(this.mWorld, this.mView, this.mPlace);
      host.placeInWorld?.(id, this.mWorld);
      // It comes into the picture where it is, and goes from place to place while it is in it.
      const was = s === null ? o.now : before;
      if (s !== null && s.was === was && s.now === o.now && s.fovY === o.fovY) continue;
      o.shown = shownAt(id, was, o.now, o.fovY);
      changed = true;
    }
    if (changed) this.refresh();
  }

  /** The step's sockets have put what rides on them in its place: what rides on held objects is held there. */
  carry(host: HeldHost): void {
    if (this.objects.size === 0) return;
    invertMat4(this.mBack, this.mView);
    let riding: Set<string> | null = null;
    let changed = false;
    for (const [id, o] of this.objects) {
      for (const r of host.ridersOf?.(id) ?? NO_RIDERS) {
        riding ??= new Set();
        if (riding.has(r)) continue;
        riding.add(r);
        const before = this.riders.get(r);
        const next = o.shown === null || host.worldMatrix?.(r, this.mWorld) !== true ? null : this.riderAt(r, before ?? null, o.fovY);
        if (next === before) continue;
        this.riders.set(r, next);
        changed = true;
      }
    }
    if (this.riders.size > (riding?.size ?? 0)) for (const r of this.riders.keys()) if (riding?.has(r) !== true) changed = this.riders.delete(r);
    if (changed) this.refresh();
  }

  /** A rider standing at `mWorld`, as it is in the view (`before` itself where nothing about it changed). */
  private riderAt(id: string, before: HeldObject | null, fovY: number | undefined): HeldObject {
    const now = placeAt(mulMat4(this.mPlace, this.mBack, this.mWorld), before?.now);
    const was = before?.now ?? now;
    return before !== null && before.was === was && before.now === now && before.fovY === fovY ? before : shownAt(id, was, now, fovY);
  }

  /** The list and the left-out set, from what each object is now. */
  private refresh(): void {
    const shown: HeldObject[] = [];
    const away: string[] = [];
    for (const [id, o] of this.objects) {
      if (o.shown === null) away.push(id);
      else shown.push(o.shown);
    }
    for (const [id, r] of this.riders) {
      if (r === null) away.push(id);
      else shown.push(r);
    }
    this.shown = shown.length > 0 ? Object.freeze(shown) : null;
    if (away.length !== this.away.size || away.some((id) => !this.away.has(id))) this.away = away.length === 0 ? NONE : new Set(away);
  }
}
