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
 * What is held in a camera the view is not at is not in the picture, nor is
 * any of it before the first step.
 *
 * Pure simulation state: no I/O, no three.js.
 */
import type { ViewAttachComponent, ViewAttachOverride } from '@thirdlight/project-model';
import { composeMat4, mat4, mulMat4, type Mat4 } from '@thirdlight/shared';

/** An object held in the view now, as the renderer places and draws it. */
export interface HeldObject {
  readonly id: string;
  /**
   * Where it is in the view at the step before and at the last one: position, rotation and scale in the camera's own
   * axes (x right, y up, −z ahead), ten numbers each. The same array twice while it stays where it is.
   */
  readonly was: readonly number[];
  readonly now: readonly number[];
  /** Its own vertical field of view in degrees (absent: the view's). */
  readonly fovY?: number;
  /** What rides on its sockets, and on those of what is below it (absent: nothing): drawn as it is. */
  readonly riders?: readonly string[];
}

/** What the held objects need of the simulation. */
export interface HeldHost {
  /** Where scripts put them, by object (over the authored place). */
  heldPlaces?(): ReadonlyMap<string, ViewAttachOverride>;
  /** Write an object's own transform so that it stands at `world`. */
  placeInWorld?(id: string, world: Mat4): void;
  ridersOf?(id: string): readonly string[];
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

/** An authored or written place as ten numbers in the camera's axes: ahead is −z there, and an object facing ahead (+Z) is turned half round. */
function placeOf(c: ViewAttachComponent): readonly number[] {
  const p = c.position ?? [0, 0, 0];
  const q = c.rotation ?? [0, 0, 0, 1];
  const s = c.scale ?? [1, 1, 1];
  // The half turn about +Y, then the object's own rotation (0 − x: never a negative zero).
  return Object.freeze([p[0], p[1], 0 - p[2], q[2], q[3], 0 - q[0], 0 - q[1], s[0], s[1], s[2]]);
}

export class HeldInView {
  private readonly objects = new Map<string, Held>();
  private shown: readonly HeldObject[] | null = null;
  /** The held objects that are not in the picture now. */
  private away: ReadonlySet<string> = NONE;
  /** The last answer of {@link hiddenWith}. */
  private union: { readonly off: ReadonlySet<string>; readonly away: ReadonlySet<string>; readonly set: ReadonlySet<string> } | null = null;
  private readonly mView = mat4();
  private readonly mPlace = mat4();
  private readonly mWorld = mat4();

  /** Loaded objects (the start set, a loaded scene, a spawned copy): out of the picture until the next step. */
  add(entities: readonly { id: string; components: unknown }[]): void {
    let any = false;
    for (const e of entities) {
      const c = (e.components as { viewAttach?: ViewAttachComponent }).viewAttach;
      if (c === undefined) continue;
      this.objects.set(e.id, { authored: c, written: undefined, now: placeOf(c), fovY: c.fovY, shown: null });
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
    for (const [id, o] of this.objects) this.objects.set(id, { authored: o.authored, written: undefined, now: placeOf(o.authored), fovY: o.authored.fovY, shown: null });
    this.refresh();
  }

  /** Anything held in some camera's view is loaded. */
  get active(): boolean {
    return this.objects.size > 0;
  }

  /** What is held in the view now, in load order (null: nothing; the same list while nothing changes). */
  list(): readonly HeldObject[] | null {
    return this.shown;
  }

  /** `off` with the held objects that are not in the picture (the same set while neither changes). */
  hiddenWith(off: ReadonlySet<string>): ReadonlySet<string> {
    if (this.away.size === 0) return off;
    if (off.size === 0) return this.away;
    if (this.union === null || this.union.off !== off || this.union.away !== this.away) this.union = { off, away: this.away, set: new Set([...off, ...this.away]) };
    return this.union.set;
  }

  /** One step: place what is held in `view` (resolved on this step), and leave the rest out of the picture. */
  step(view: HeldView, host: HeldHost): void {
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
        o.now = placeOf(c);
        o.fovY = c.fovY;
      }
      const s = o.shown;
      if (o.authored.camera !== undefined && o.authored.camera !== view.at) {
        if (s === null) continue;
        o.shown = null;
        changed = true;
        continue;
      }
      composeMat4(this.mPlace, o.now, o.now.slice(3, 7), o.now.slice(7, 10));
      mulMat4(this.mWorld, this.mView, this.mPlace);
      host.placeInWorld?.(id, this.mWorld);
      const riding = host.ridersOf?.(id) ?? NO_RIDERS;
      const riders = riding.length > 0 ? riding : NO_RIDERS;
      // It comes into the picture where it is, and goes from place to place while it is in it.
      const was = s === null ? o.now : before;
      if (s !== null && s.was === was && s.now === o.now && s.fovY === o.fovY && (s.riders ?? NO_RIDERS) === riders) continue;
      o.shown = Object.freeze({ id, was, now: o.now, ...(o.fovY !== undefined ? { fovY: o.fovY } : {}), ...(riders.length > 0 ? { riders } : {}) });
      changed = true;
    }
    if (changed) this.refresh();
  }

  /** The list and the left-out set, from what each object is now. */
  private refresh(): void {
    const shown: HeldObject[] = [];
    const away: string[] = [];
    for (const [id, o] of this.objects) {
      if (o.shown === null) away.push(id);
      else shown.push(o.shown);
    }
    this.shown = shown.length > 0 ? Object.freeze(shown) : null;
    if (away.length !== this.away.size || away.some((id) => !this.away.has(id))) this.away = away.length === 0 ? NONE : new Set(away);
  }
}
