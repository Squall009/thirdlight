/**
 * When the key light's static shadow map is drawn again, and why
 * (`cached-shadow.ts` draws it): where it was last placed and along what, the
 * step and the turn it waits for, what changed in it, and the draws counted by
 * cause. And when a draw of it is left to a later frame.
 */
import * as THREE from 'three/webgpu';
import { FRAME_SHADOW_RESERVE_MS, frameArbiter } from '@thirdlight/shared';

import type { MapCasters } from './cached-shadow-casters';
import type { DrawnCasters, StaticChangeSource, StaticShadowRevision } from './shadow-casters';

const _basis = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _origin = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();

/**
 * `point` snapped to a grid of `step` metres in the frame three's shadow
 * camera has for a light shining along `direction` (normalized), written to
 * `out`. The camera's own axes (`lookAt` with +Y up) make the grid whole
 * texels of the map when `step` is a whole number of texels.
 */
export function snapToLightGrid(point: THREE.Vector3, direction: THREE.Vector3, step: number, out: THREE.Vector3): THREE.Vector3 {
  _eye.copy(direction).negate();
  _basis.lookAt(_eye, _origin, _up);
  _basis.extractBasis(_x, _y, _z);
  const u = Math.round(point.dot(_x) / step) * step;
  const v = Math.round(point.dot(_y) / step) * step;
  const w = Math.round(point.dot(_z) / step) * step;
  return out.set(0, 0, 0).addScaledVector(_x, u).addScaledVector(_y, v).addScaledVector(_z, w);
}

/** Frames in a row a draw of the static map waits at most. */
const MAX_STATIC_DEFER_FRAMES = 4;

/**
 * A kind of draw of the static map that can wait: it is left to a later frame where this one has no time left for what
 * the last of its kind took, a few times at most. Several things change where a city streams in, in the frames that
 * take it in.
 */
export class LaterFrame {
  /** What the last one took. */
  ms = 0;
  private putOff = 0;

  /** `leastMs`: what one takes at the least. */
  constructor(private readonly leastMs = 0) {}

  /** Whether it waits for the next frame (asked where it would be drawn, once a frame). */
  readonly waits = (): boolean => {
    if (!frameArbiter.inFrame || this.putOff >= MAX_STATIC_DEFER_FRAMES) return false;
    const left = frameArbiter.remainingMs(performance.now(), FRAME_SHADOW_RESERVE_MS);
    if (left === null || left >= Math.max(this.leastMs, this.ms)) return false;
    this.putOff += 1;
    return true;
  };

  /** It was drawn, in `ms`. */
  drawn(ms: number): void {
    this.ms = ms;
    this.putOff = 0;
  }
}

/** Why the static map was drawn again: the light turned, its region stepped, a caster changed, or anything else (a new renderer, settings, the first draw). */
export interface StaticRedrawCauses {
  readonly turn: number;
  readonly step: number;
  /** The steps where the centre moved along the light only (its place across the map unchanged: the map's depth window moved). */
  readonly stepAlong: number;
  /** Steps drawn by shifting the previous static target and drawing only uncovered strips. */
  readonly shift: number;
  /** Changes (their `within` counts them too) drawn in the rectangles of the map they lie in alone. */
  readonly patch: number;
  /** Drawings of what the map lacked over what is in it (the other counts have none of them). */
  readonly added: number;
  /** A caster changed: a draw with any of the four parts below, counted once. */
  readonly change: number;
  readonly other: number;
  /** The parts of `change`. The dynamic pass met a static caster the map does not hold. */
  readonly missed: number;
  /** A change reported where it happened lay within the map's reach. */
  readonly within: number;
  /** The `within` draws by who reported a change within reach (a draw with two sources counts under both). */
  readonly withinBy: Readonly<Partial<Record<StaticChangeSource, number>>>;
  /** A change reported anywhere (the revision moved). */
  readonly anywhere: number;
  /** A caster the map holds changed what its shadow wears (material or version), or stopped being static. */
  readonly look: number;
}

/** The parts of a caster change (`StaticRedrawCauses`' `missed`, `within`, `anywhere`, `look`). */
export type StaticChangePart = 'missed' | 'within' | 'anywhere' | 'look';

/** Bits of a static map's pending redraw causes. */
const CAUSE_TURN = 1;
const CAUSE_STEP = 2;
const CAUSE_OTHER = 8;
const CAUSE_PART: Readonly<Record<StaticChangePart, number>> = { missed: 16, within: 32, anywhere: 64, look: 128 };
const STATIC_CHANGE_PARTS = Object.keys(CAUSE_PART) as StaticChangePart[];
const CAUSE_CHANGE = CAUSE_PART.missed | CAUSE_PART.within | CAUSE_PART.anywhere | CAUSE_PART.look;

/**
 * When the static map is drawn again: the centre and light direction it was last placed with, the turn it waits for,
 * and why it is due (counted by cause once drawn). Every reason funnels into one pending flag, so a frame with several
 * (the sun turned, casters came and went) draws the map once.
 */
export class StaticMapSchedule {
  /** Where the map was last placed, and along what (NaN: never). */
  readonly centre = new THREE.Vector3(Number.NaN, 0, 0);
  readonly direction = new THREE.Vector3(Number.NaN, 0, 0);
  private causes = CAUSE_OTHER;
  private readonly by = { turn: 0, step: 0, stepAlong: 0, shift: 0, patch: 0, added: 0, change: 0, other: 0, missed: 0, within: 0, anywhere: 0, look: 0 };
  private readonly withinBy: Partial<Record<StaticChangeSource, number>> = {};
  /** Who reported the pending `within` part, and whether the centre moved across the light since the map was drawn. */
  private readonly withinFrom = new Set<StaticChangeSource>();
  private movedAcross = false;
  private lastAlong = Number.NaN;
  private cosTurn = 1;
  private readonly tmp = new THREE.Vector3();

  constructor(turnDegrees: number) {
    this.setTurnDegrees(turnDegrees);
  }

  /** The light turning by more than `degrees` since the map was drawn draws it again; less, the map keeps the direction it was drawn along. */
  setTurnDegrees(degrees: number): void {
    this.cosTurn = Math.cos(THREE.MathUtils.degToRad(degrees));
  }

  /**
   * The map's place this frame: `point` snapped to `step` m across the light, in the frame of the direction the map
   * keeps until the light (`direction`, normalized) turns past the turn. Along the light the map's place moves nothing
   * in its texels, only its depth window: it is the point's own whenever the map is placed, and kept until the point
   * is more than half a step from it (the window's pad); with `alongGrid` it is snapped to the step like the rest (a
   * diagnostic comparison). True when it moved (placed again, and due).
   */
  follow(point: THREE.Vector3, direction: THREE.Vector3, step: number, alongGrid = false): boolean {
    const turned = !(this.direction.dot(direction) >= this.cosTurn);
    if (turned) this.direction.copy(direction);
    const centre = snapToLightGrid(point, this.direction, step, this.tmp);
    // `_x`, `_y` are the light frame's axes across the map and `_z` along it (the snap just set them).
    const d = _eye.subVectors(centre, this.centre);
    const across = turned || !(Math.abs(d.dot(_x)) + Math.abs(d.dot(_y)) < 1e-6);
    if (alongGrid) {
      this.lastAlong = Number.NaN;
      if (!turned && centre.distanceToSquared(this.centre) < 1e-12) return false;
    } else {
      const along = point.dot(_z);
      this.lastAlong = along;
      const prevAlong = this.centre.dot(_z);
      const depthOutside = turned || !Number.isFinite(this.centre.x) || Math.abs(along - prevAlong) > step / 2;
      if (!across && !depthOutside) return false;
      // Keep the current depth window on across-the-light steps while the point stays inside the pad,
      // so shifting never moves the near/far planes across casters and opens discarded holes.
      const targetAlong = depthOutside ? along : prevAlong;
      centre.addScaledVector(_z, targetAlong - centre.dot(_z));
    }
    if (across) this.movedAcross = true;
    this.centre.copy(centre);
    // A turn moves the light's frame, so the snapped centre with it: counted as the turn.
    this.causes |= turned ? CAUSE_TURN : CAUSE_STEP;
    return true;
  }

  /** What it shows changed (a part of a caster change, or `other`: a new renderer, settings, a disposal). */
  due(cause: StaticChangePart | 'other'): void {
    this.causes |= cause === 'other' ? CAUSE_OTHER : CAUSE_PART[cause];
  }

  /** A change within reach reported by `sources` (the `within` part, its sources counted when drawn). */
  dueWithin(sources: Iterable<StaticChangeSource>): void {
    this.causes |= CAUSE_PART.within;
    for (const x of sources) this.withinFrom.add(x);
  }

  /** Re-centre the map along the light to the latest followed point before a whole drawing, keeping its across-the-light grid place unchanged. */
  recenterAlong(): boolean {
    if (!Number.isFinite(this.lastAlong) || !Number.isFinite(this.centre.x) || !Number.isFinite(this.direction.x)) return false;
    const prevAlong = -this.centre.dot(this.direction);
    const delta = this.lastAlong - prevAlong;
    if (Math.abs(delta) <= 1e-6) return false;
    this.centre.addScaledVector(this.direction, -delta);
    return true;
  }

  /** Placed again at the next follow and drawn (the map's size changed: its grid and reach with it). */
  forget(): void {
    this.centre.set(Number.NaN, 0, 0);
    this.lastAlong = Number.NaN;
    this.causes |= CAUSE_OTHER;
  }

  /** Whether the map is to be drawn this frame. */
  get pending(): boolean {
    return this.causes !== 0;
  }

  /** Whether pending causes represent a pure region step across the light (eligible for a shift). */
  get canShift(): boolean {
    return (this.causes & CAUSE_STEP) !== 0 && (this.causes & (CAUSE_TURN | CAUSE_OTHER | CAUSE_CHANGE)) === 0;
  }

  /** Whether pending causes represent only caster changes (safe to defer briefly while dynamic pass covers waiting casters). */
  get changeOnly(): boolean {
    return (this.causes & CAUSE_CHANGE) !== 0 && (this.causes & (CAUSE_TURN | CAUSE_STEP | CAUSE_OTHER)) === 0;
  }

  /** The map was drawn now: its causes counted and cleared. */
  drawn(shifted = false): void {
    const c = this.causes;
    if ((c & CAUSE_TURN) !== 0) this.by.turn += 1;
    if ((c & CAUSE_STEP) !== 0) this.by.step += 1;
    if ((c & CAUSE_STEP) !== 0 && !this.movedAcross) this.by.stepAlong += 1;
    if (shifted) this.by.shift += 1;
    for (const x of this.withinFrom) this.withinBy[x] = (this.withinBy[x] ?? 0) + 1;
    this.withinFrom.clear();
    this.movedAcross = false;
    if ((c & CAUSE_CHANGE) !== 0) this.by.change += 1;
    if ((c & CAUSE_OTHER) !== 0) this.by.other += 1;
    for (const part of STATIC_CHANGE_PARTS) if ((c & CAUSE_PART[part]) !== 0) this.by[part] += 1;
    this.causes = 0;
  }

  /** The rectangles of the map in which `sources` reported changes were drawn now, and nothing else was due. */
  patched(sources: Iterable<StaticChangeSource>): void {
    this.dueWithin(sources);
    this.by.patch += 1;
    this.drawn();
  }

  /** What the map lacked was drawn over what is in it. */
  added(): void {
    this.by.added += 1;
  }

  /** The draws so far by cause. */
  drawsBy(): StaticRedrawCauses {
    return { ...this.by, withinBy: { ...this.withinBy } };
  }
}

/**
 * The frame's check of the casters the static map was drawn with, each part due on its own (counted apart): the
 * revision moved since `drawnRevision` (`anywhere`), the dynamic pass met a static caster the map lacks while no hold
 * is in force (`missed`), a held caster changed what it wears (`look`). The holder walk runs only when nothing else
 * already draws the map this frame.
 */
export function checkStaticCasters(schedule: StaticMapSchedule, revision: StaticShadowRevision, drawnRevision: number, missed: boolean, drawnWith: DrawnCasters, casters: Pick<MapCasters, 'membersOf'>): void {
  if (revision.value !== drawnRevision) schedule.due('anywhere');
  if (missed && !revision.holding) schedule.due('missed');
  if (!schedule.pending && drawnWith.changed(casters.membersOf)) schedule.due('look');
}
