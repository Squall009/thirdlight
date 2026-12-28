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
 * - Changes that lie close are one patch, and patches rest a little after each other: a wall that is shot at is meshed
 *   again with each hit.
 * - Another level of detail of what stands in the map casts nearly the same: it goes along with a patch over it. By
 *   itself it is drawn only near the eye, a while later and one place at a time.
 * - A caster the map lacks (it came near enough to be drawn, or draws from now on what others drew) takes nothing
 *   away: it is drawn over what is there, by itself and wherever it stands ({@link StaticPatcher.adds}). Until then it
 *   casts through the dynamic map.
 * - Where the changes are a good part of the map, or too many to get through, the map is drawn whole.
 */
import * as THREE from 'three/webgpu';

import { boxToLightBounds, lightBoxOfStrip, overlapsLightBox, sphereToLightBounds, type LightBox, type TexelRect } from './cached-shadow-shift';
import type { ChangeReach, KeptChange, StaticChangeSource, StaticShadowRevision } from './shadow-casters';

/** The patches drawn in one frame at most, and how long after them the next are (ms). */
const PATCHES_AT_ONCE = 3;
const PATCH_REST_MS = 120;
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
/** The share of the map past which it is drawn whole, and how many changes left waiting do the same. */
const WHOLE_SHARE = 0.35;
const WHOLE_LEFT = 24;

/** Where a static map lies: its side (texels, and half of it in metres), its depths and the light's view of the world. */
export interface PatchedMap {
  readonly size: number;
  readonly halfExtent: number;
  readonly near: number;
  readonly far: number;
  readonly viewMatrixInverse: THREE.Matrix4;
}

/** The rectangles of a static map to draw again, and by its bounds what meets each. */
export interface StaticPatchPlan {
  readonly rects: readonly TexelRect[];
  sphereMeets(sphere: THREE.Sphere, index: number): boolean;
  boxMeets(box: THREE.Box3, index: number): boolean;
}

/** A rectangle being put together: whole texels, its ends not in it. */
interface Patch {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const areaOf = (p: Patch): number => (p.x1 - p.x0) * (p.y1 - p.y0);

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

/** The plan of `patches` of `map`. */
function planOf(map: PatchedMap, patches: readonly Patch[]): StaticPatchPlan {
  const texel = (2 * map.halfExtent) / map.size;
  const view = map.viewMatrixInverse.clone();
  const rects = patches.map((p) => ({ x: p.x0, y: p.y0, width: p.x1 - p.x0, height: p.y1 - p.y0 }));
  const boxes = rects.map((r) => lightBoxOfStrip(r, map.halfExtent, texel, -map.far, -map.near, texel));
  const meets = (b: LightBox, i: number): boolean => overlapsLightBox(b.minX, b.maxX, b.minY, b.maxY, b.minZ, b.maxZ, boxes[i]!);
  return {
    rects,
    sphereMeets: (sphere, i) => meets(sphereToLightBounds(sphere, view), i),
    boxMeets: (box, i) => meets(boxToLightBounds(box, view), i),
  };
}

/** When and where one static map is drawn again for the changes reported to its revision. */
export class StaticPatcher {
  private readonly patches: Patch[] = [];
  private lastAt = Number.NEGATIVE_INFINITY;
  private levelsAt = Number.NEGATIVE_INFINITY;
  private addedAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly revision: StaticShadowRevision) {}

  /** Whether what the map lacks is drawn into it now (`patched`: a place of it is in this frame, so it goes along). */
  adds(patched: boolean): boolean {
    const now = this.revision.now();
    if (!patched && now - this.addedAt < ADDS_APART_MS) return false;
    this.addedAt = now;
    return true;
  }

  /**
   * What of `map` is to be drawn now for the kept changes that meet `takes` (null: nothing now), seen from `eye`, their
   * sources into `from`. A change that is in a patch is forgotten. `whole`: all of the map is.
   */
  next(map: PatchedMap, takes: ChangeReach, eye: THREE.Vector3, from: Set<StaticChangeSource>): StaticPatchPlan | 'whole' | null {
    const { patches, revision } = this;
    const now = revision.now();
    if (now - this.lastAt < PATCH_REST_MS) return null;
    patches.length = 0;
    let left = 0;
    /** The level of detail nearest to the eye that waited long enough. */
    let level: KeptChange | null = null;
    let nearest = LEVEL_NEAR_M;
    revision.takeKept(takes, (change) => {
      if (change.level) {
        const far = change.sphere.center.distanceTo(eye) - change.sphere.radius;
        if (far < nearest && now - change.at >= LEVEL_WAITS_MS) {
          nearest = far;
          level = change;
        }
        return false;
      }
      const p = patchOf(map, change);
      if (p === null) return true;
      if (!this.join(map, p)) {
        if (patches.length >= PATCHES_AT_ONCE) {
          left += 1;
          return false;
        }
        patches.push(p);
      }
      from.add(change.source);
      return true;
    });
    if (patches.length === 0 && level !== null && now - this.levelsAt >= LEVELS_APART_MS) {
      const p = patchOf(map, level, LEVEL_PATCH_M);
      if (p !== null) patches.push(p);
      this.levelsAt = now;
    }
    if (patches.length === 0) return null;
    this.lastAt = now;
    let covered = 0;
    for (const p of patches) covered += areaOf(p);
    if (left > WHOLE_LEFT || covered > WHOLE_SHARE * map.size * map.size) return 'whole';
    revision.takeKept(takes, (change) => {
      if (!change.level || !this.covers(map, change)) return false;
      from.add(change.source);
      return true;
    });
    return planOf(map, patches);
  }

  /** Whether a patch takes another level of detail along: it covers the middle of it. */
  private covers(map: PatchedMap, change: KeptChange): boolean {
    const p = patchOf(map, change);
    if (p === null) return true;
    const x = (p.x0 + p.x1) / 2;
    const y = (p.y0 + p.y1) / 2;
    return this.patches.some((q) => x >= q.x0 && x <= q.x1 && y >= q.y0 && y <= q.y1);
  }

  /** Take `p` into the patch that grows least by it (false: none that is near). */
  private join(map: PatchedMap, p: Patch): boolean {
    const texels = map.size / (2 * map.halfExtent);
    let into: Patch | null = null;
    let least = (PATCH_GAP_M * texels) ** 2;
    for (const q of this.patches) {
      const width = Math.max(p.x1, q.x1) - Math.min(p.x0, q.x0);
      const height = Math.max(p.y1, q.y1) - Math.min(p.y0, q.y0);
      const grown = width * height - areaOf(p) - areaOf(q);
      if (grown > least || (grown > 0 && Math.max(width, height) > PATCH_MOST_M * texels)) continue;
      least = grown;
      into = q;
    }
    if (into === null) return false;
    into.x0 = Math.min(into.x0, p.x0);
    into.y0 = Math.min(into.y0, p.y0);
    into.x1 = Math.max(into.x1, p.x1);
    into.y1 = Math.max(into.y1, p.y1);
    return true;
  }
}
