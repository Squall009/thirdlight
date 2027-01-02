/**
 * Patches of the key light's cached static shadow map: the rectangles of it that hold a change.
 *
 * What stands in a level changes in one place at a time: a hole is shot into a wall, a chair is drawn in another level
 * of detail as one walks past it. The whole map drawn for each of them is every wall of the map, and in a town where
 * something of the kind happens in every second frame it was drawn all the time. So a change reported where it
 * happened is drawn there alone: the rectangle of the map that its bounds cover across the light is wiped, and the
 * static casters that meet it are drawn into it again (`PassShadowNode.drawPatch`). What covers a place anyway (a
 * roof, the ground, a merged cell) is drawn for the smallest of them, so it pays to draw few:
 *
 * - Changes that lie close are one patch. One is drawn at a time, the nearest to the eye first: a city that streams in
 *   changes in several places in one frame, which has enough to do with what came. A place that was drawn rests a
 *   while: a wall that is shot at is meshed again with each hit.
 * - What stood for a while and moves on leaves its shadow behind: its place goes first, and rests less.
 * - Another level of detail of what stands in the map casts nearly the same: it goes along with a patch over it. By
 *   itself it is drawn only near the eye, a while later and one place at a time.
 * - A caster the map lacks (it came near enough to be drawn, or draws from now on what others drew) takes nothing
 *   away: it is drawn over what is there, by itself and wherever it stands ({@link StaticPatcher.adds}). Until then it
 *   casts through the dynamic map.
 * - Where a patch is a good part of the map, or there are too many to get through, the map is drawn whole.
 */
import * as THREE from 'three/webgpu';

import { boxToLightBounds, lightBoxOfStrip, overlapsLightBox, sphereToLightBounds, type LightBox, type TexelRect } from './cached-shadow-shift';
import type { ChangeReach, KeptChange, StaticChangeSource, StaticShadowRevision } from './shadow-casters';

/** How long after a patch the next is drawn (ms), and how long after it was drawn a place is again. */
const PATCHES_APART_MS = 30;
const PATCH_REST_MS = 120;
/** The same of a place where something stood that has moved on: it leaves its shadow behind until that is drawn. */
const LEFT_REST_MS = 40;
/** Distance (m) within which a moved standing caster erases its old shadow even on a busy frame; farther ones defer to `later()`. */
const LEFT_IMMEDIATE_M = 20;
/** How long after what the map lacked was drawn into it more is (ms). */
const ADDS_APART_MS = 250;
/**
 * Levels of detail by themselves: how long one waits (ms), how near the eye it is, how long after the last such patch
 * (ms), and the side the patch has at least (metres): those beside it go along.
 */
const LEVEL_WAITS_MS = 2000;
const LEVEL_NEAR_M = 20;
const LEVELS_APART_MS = 1000;
const LEVEL_PATCH_M = 8;
/** Two changes are one patch while that covers no more than this beyond the two (a square's side, metres), and is no longer than that. */
const PATCH_GAP_M = 8;
const PATCH_MOST_M = 40;
/** The share of the map past which it is drawn whole, and how many patches that wait do the same. */
const WHOLE_SHARE = 0.35;
const WHOLE_PATCHES = 12;

/** Where a static map lies: its side (texels, and half of it in metres), its depths and the light's view of the world. */
export interface PatchedMap {
  readonly size: number;
  readonly halfExtent: number;
  readonly near: number;
  readonly far: number;
  readonly viewMatrixInverse: THREE.Matrix4;
}

/** The rectangle of a static map to draw again, and by its bounds what meets it. */
export interface StaticPatchPlan {
  readonly rect: TexelRect;
  sphereMeets(sphere: THREE.Sphere): boolean;
  boxMeets(box: THREE.Box3): boolean;
}

/** A rectangle: whole texels, its ends not in it. */
interface Patch {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** One being put together: how far from the eye the nearest of its changes is (m), and whether something that stood left one. */
interface Waiting extends Patch {
  far: number;
  left: boolean;
}

const areaOf = (p: Patch): number => (p.x1 - p.x0) * (p.y1 - p.y0);
const meets = (p: Patch, q: Patch): boolean => p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1;
const holds = (p: Patch, q: Patch): boolean => p.x0 <= q.x0 && p.y0 <= q.y0 && p.x1 >= q.x1 && p.y1 >= q.y1;
/** Whether `p` is drawn before `q`. */
const before = (p: Waiting, q: Waiting): boolean => (p.left === q.left ? p.far < q.far : p.left);

/** The texels of `map` a change can show in, one more on each side (null: it lies beside the map). */
function patchOf(map: PatchedMap, change: Pick<KeptChange, 'sphere' | 'box' | 'boxed'>, least = 0): Patch | null {
  const texel = (2 * map.halfExtent) / map.size;
  let { minX, maxX, minY, maxY } = sphereToLightBounds(change.sphere, map.viewMatrixInverse);
  if (change.boxed) {
    const b = boxToLightBounds(change.box, map.viewMatrixInverse);
    minX = Math.max(minX, b.minX);
    maxX = Math.min(maxX, b.maxX);
    minY = Math.max(minY, b.minY);
    maxY = Math.min(maxY, b.maxY);
  }
  const growX = Math.max(0, least - (maxX - minX)) / 2;
  const growY = Math.max(0, least - (maxY - minY)) / 2;
  const clip = (v: number): number => Math.min(map.size, Math.max(0, v));
  const x0 = clip(Math.floor((minX - growX + map.halfExtent) / texel) - 1);
  const x1 = clip(Math.ceil((maxX + growX + map.halfExtent) / texel) + 1);
  // The map's rows go down from its greatest y.
  const y0 = clip(Math.floor((map.halfExtent - maxY - growY) / texel) - 1);
  const y1 = clip(Math.ceil((map.halfExtent - minY + growY) / texel) + 1);
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

/** The plan of `patch` of `map`. */
function planOf(map: PatchedMap, patch: Patch): StaticPatchPlan {
  const texel = (2 * map.halfExtent) / map.size;
  const view = map.viewMatrixInverse.clone();
  const rect = { x: patch.x0, y: patch.y0, width: patch.x1 - patch.x0, height: patch.y1 - patch.y0 };
  const place = lightBoxOfStrip(rect, map.halfExtent, texel, -map.far, -map.near, texel);
  const inPlace = (b: LightBox): boolean => overlapsLightBox(b.minX, b.maxX, b.minY, b.maxY, b.minZ, b.maxZ, place);
  return {
    rect,
    sphereMeets: (sphere) => inPlace(sphereToLightBounds(sphere, view)),
    boxMeets: (box) => inPlace(boxToLightBounds(box, view)),
  };
}

/** Asked of what can wait: whether it does, this frame having enough to do. */
export type Later = () => boolean;
const NEVER: Later = () => false;

/** When and where one static map is drawn again for the changes reported to its revision. */
export class StaticPatcher {
  /** Whether the map can be drawn again in places now. */
  on = false;
  /** Casters the map lacks, static ones and those that stand for now, as the dynamic pass met them: they are drawn over what is in it. */
  readonly lacking = new Set<THREE.Object3D>();
  private readonly waiting: Waiting[] = [];
  /** The patches drawn within the last {@link PATCH_REST_MS}, where the map lay then, and when. */
  private readonly drawn: { readonly patch: Patch; readonly at: number }[] = [];
  private lastAt = Number.NEGATIVE_INFINITY;
  /** The map was asked for whole then: nothing goes before that has rested. */
  private lastWhole = false;
  private levelsAt = Number.NEGATIVE_INFINITY;
  private addedAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly revision: StaticShadowRevision) {}

  /** Whether something the map lacks is drawn into it now (`patched`: a place of it is in this frame, so it goes along; else `later` is asked). */
  adds(patched: boolean, later: Later = NEVER): boolean {
    const now = this.revision.now();
    if (!patched && (this.lacking.size === 0 || now - this.addedAt < ADDS_APART_MS || later())) return false;
    this.addedAt = now;
    return true;
  }

  /**
   * What of `map` is to be drawn now for the kept changes that meet `takes` (null: nothing now), seen from `eye`, their
   * sources into `from`. A change that is in a patch is forgotten. `whole`: all of the map is. `later` is asked of a
   * patch that leaves no shadow behind while it waits.
   */
  next(map: PatchedMap, takes: ChangeReach, eye: THREE.Vector3, from: Set<StaticChangeSource>, later: Later = NEVER): StaticPatchPlan | 'whole' | null {
    const { waiting, drawn, revision } = this;
    const now = revision.now();
    if (now - this.lastAt < (this.lastWhole ? PATCH_REST_MS : PATCHES_APART_MS)) return null;
    while (drawn.length > 0 && now - drawn[0]!.at >= PATCH_REST_MS) drawn.shift();
    waiting.length = 0;
    /** The level of detail nearest to the eye that waited long enough. */
    let level: KeptChange | null = null;
    let nearest = LEVEL_NEAR_M;
    revision.takeKept(takes, (change) => {
      const far = change.sphere.center.distanceTo(eye) - change.sphere.radius;
      if (change.level) {
        if (far < nearest && now - change.at >= LEVEL_WAITS_MS) {
          nearest = far;
          level = change;
        }
        return false;
      }
      const p = patchOf(map, change);
      if (p === null) return true;
      const left = change.source === 'stood';
      if (!this.rests(p, now - (left ? LEFT_REST_MS : PATCH_REST_MS))) this.join(map, { ...p, far, left });
      return false;
    });
    const patch = waiting.length > 0 ? waiting.reduce((p, q) => (before(q, p) ? q : p)) : level !== null && now - this.levelsAt >= LEVELS_APART_MS ? this.aroundLevel(map, level) : null;
    if (patch === null || ((!patch.left || patch.far > LEFT_IMMEDIATE_M) && later())) return null;
    if (waiting.length === 0) this.levelsAt = now;
    this.lastAt = now;
    const whole = waiting.length > WHOLE_PATCHES || areaOf(patch) > WHOLE_SHARE * map.size * map.size;
    this.lastWhole = whole;
    revision.takeKept(takes, (change) => {
      const p = patchOf(map, change);
      if (!whole && p !== null && !(change.level ? this.covers(patch, p) : holds(patch, p))) return false;
      if (p !== null) from.add(change.source);
      return true;
    });
    if (whole) return 'whole';
    drawn.push({ patch, at: now });
    return planOf(map, patch);
  }

  /** The place of a level of detail by itself. */
  private aroundLevel(map: PatchedMap, level: KeptChange): Waiting | null {
    const p = patchOf(map, level, LEVEL_PATCH_M);
    return p === null ? null : { ...p, far: 0, left: false };
  }

  /** Whether a place `p` meets was drawn after `since`. (A step of the map since then moved it a little on the map: it rests less, or another does.) */
  private rests(p: Patch, since: number): boolean {
    return this.drawn.some((d) => d.at > since && meets(d.patch, p));
  }

  /** Whether `patch` takes another level of detail along, which lies in `p`: it covers the middle of it. */
  private covers(patch: Patch, p: Patch): boolean {
    const x = (p.x0 + p.x1) / 2;
    const y = (p.y0 + p.y1) / 2;
    return x >= patch.x0 && x <= patch.x1 && y >= patch.y0 && y <= patch.y1;
  }

  /** `p` goes into the patch that grows least by it, or is one by itself where none is near. */
  private join(map: PatchedMap, p: Waiting): void {
    const texels = map.size / (2 * map.halfExtent);
    let into: Waiting | null = null;
    let least = (PATCH_GAP_M * texels) ** 2;
    for (const q of this.waiting) {
      const width = Math.max(p.x1, q.x1) - Math.min(p.x0, q.x0);
      const height = Math.max(p.y1, q.y1) - Math.min(p.y0, q.y0);
      const grown = width * height - areaOf(p) - areaOf(q);
      if (grown > least || (grown > 0 && Math.max(width, height) > PATCH_MOST_M * texels)) continue;
      least = grown;
      into = q;
    }
    if (into === null) {
      this.waiting.push(p);
      return;
    }
    into.x0 = Math.min(into.x0, p.x0);
    into.y0 = Math.min(into.y0, p.y0);
    into.x1 = Math.max(into.x1, p.x1);
    into.y1 = Math.max(into.y1, p.y1);
    into.far = Math.min(into.far, p.far);
    into.left ||= p.left;
  }
}
