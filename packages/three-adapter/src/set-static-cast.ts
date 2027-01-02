/**
 * Whether an instance set casts into the key light's cached static shadow map, and what it tells the map
 * (`shadow-casters.ts`'s revision) when that changes.
 *
 * A set is a static caster unless it moves: a set that moves by itself (it or an entity above it carries a self-moving
 * component) never is; a set whose holder moved (a script, the editor) casts through the dynamic map until it has been
 * still for `MERGE_QUIET_MS`, the static merge's quiet time, then joins the static map again. A set that casts no
 * shadow, or whose material moves its own shadow (wind), is not one either: it casts every frame as before. And it
 * joins only once its copies are placed where a static pass draws them (the culled-instance table's pools).
 *
 * What it reports, where it happened (its copies' world sphere), never "anywhere":
 * - it became a static caster (attached, or still again): an arrival, drawn at the map's next drawing or once
 *   arrivals have been quiet a while (`StaticShadowRevision.arrived`);
 * - it stopped being one (moved, let go, disposed) or swapped a material while one: a change where it was cast,
 *   which draws the map again once (`changedWithin`).
 */
import * as THREE from 'three';

import { isStaticCaster, shadowMovesByMaterial, STATIC_CASTER_KEY, type StaticShadowRevision } from './shadow-casters';
import { MERGE_QUIET_MS } from './static-merge';
import { dropMark } from './user-marks';

/** Why a set's casting draws cast into the dynamic map (or that they cast into the static one). */
export interface SetCasterCounts {
  /** Draws casting into the static map. */
  static: number;
  /** Draws of sets that move by themselves, or whose holder moved within the quiet time. */
  moved: number;
  /** Draws whose material moves or cuts its own shadow (wind, a clock-driven alpha). */
  ownShadow: number;
  /** Draws of sets not placed yet for a static pass (the table has not taken their copies). */
  unplaced: number;
}

/** One of a set's draws as its casting reads it. */
export interface CastDraw {
  readonly mesh: THREE.Mesh;
  /** A shadow-only draw near the eye (always the dynamic map's). */
  readonly near: boolean;
  /** Its list holds every copy for a static map's pass (the most detailed level). */
  readonly list: { readonly staticAll: boolean };
}

export class SetStaticCast {
  /** Casts into the static map now (reported as arrived). */
  static = false;
  /** Would cast into it once placed: still, casting, not moving by itself (a set not culled yet: not moving by itself). */
  eligible: boolean;
  private seen = false;
  private stillSince = Number.NEGATIVE_INFINITY;
  private quiet = true;
  /** Where its copies were when it became static (what a change reports). */
  private readonly at = new THREE.Sphere();
  private worn: unknown[] = [];
  private readonly drawCache: ({ material: THREE.Material; version: number; castsDraw: boolean } | undefined)[] = [];
  /** Its copies lie where the key light's maps take casters (the view's shadow cover; true without one). */
  private reached = true;

  constructor(
    private readonly revision: StaticShadowRevision,
    /** It or an entity above it moves by itself. */
    readonly movesByItself: boolean,
    /** The set's draws (its own array: draws added later are read too). */
    private readonly draws: readonly CastDraw[],
  ) {
    this.eligible = !movesByItself;
  }

  /**
   * The frame's look from the set's cull ({@link update} over its draws): true when it changed, its draws then
   * marked static casters or not.
   */
  sync(moved: boolean, placed: boolean, reached: boolean, sphere: (out: THREE.Sphere) => THREE.Sphere | null): boolean {
    this.reached = reached;
    let casts = false;
    let drawMovesChanged = false;
    const draws = this.draws;
    const len = draws.length;
    const cache = this.drawCache;
    cache.length = len;
    let swapped = len !== this.worn.length;
    for (let i = 0; i < len; i += 1) {
      const d = draws[i]!;
      const mat = d.mesh.material;
      if (!swapped && this.worn[i] !== mat) swapped = true;
      if (d.near || !d.mesh.castShadow) continue;
      if (Array.isArray(mat)) {
        if (!shadowMovesByMaterial(d.mesh)) casts = true;
        continue;
      }
      const cached = cache[i];
      if (cached !== undefined && cached.material === mat && cached.version === mat.version) {
        if (cached.castsDraw) casts = true;
        continue;
      }
      const castsDraw = !shadowMovesByMaterial(d.mesh);
      if (cached !== undefined) {
        if (cached.castsDraw !== castsDraw) drawMovesChanged = true;
        cached.material = mat;
        cached.version = mat.version;
        cached.castsDraw = castsDraw;
      } else {
        cache[i] = { material: mat, version: mat.version, castsDraw };
      }
      if (castsDraw) casts = true;
    }
    if (swapped) {
      this.worn.length = len;
      for (let i = 0; i < len; i += 1) this.worn[i] = draws[i]!.mesh.material;
    }
    if (!this.applyUpdate(moved, casts, placed, sphere, swapped)) return drawMovesChanged;
    for (let i = 0; i < len; i += 1) {
      const d = draws[i]!;
      if (d.near) continue;
      if (this.static) d.mesh.userData[STATIC_CASTER_KEY] = true;
      else dropMark(d.mesh.userData, STATIC_CASTER_KEY);
    }
    return true;
  }

  /** Draw `d` is in the static map's pass now (hidden by its cull or not). */
  castsNow(d: CastDraw): boolean {
    return this.static && !d.near && d.mesh.castShadow && isStaticCaster(d.mesh);
  }

  /** Draw `d` is static and currently held by the cached static shadow map (not waiting on arrival or redraw). */
  heldInStatic(d: CastDraw): boolean {
    return this.castsNow(d) && this.revision.holdsInStaticMap(d.mesh);
  }

  /** Monotonic stamp of the cached static shadow map's drawn caster set. */
  get drawnStamp(): number {
    return this.revision.drawnStamp;
  }

  /** Its copies are to stay placed for a static map's pass (a draw of every copy casts, once placed, where the key light's maps take casters). */
  wantsPlaces(): boolean {
    if (!this.eligible || !this.reached) return false;
    const draws = this.draws;
    for (let i = 0; i < draws.length; i += 1) {
      const d = draws[i]!;
      if (d.list.staticAll && d.mesh.castShadow) return true;
    }
    return false;
  }

  /** Its casting draws by where they cast (added to `out`). */
  counts(out: SetCasterCounts): void {
    for (const d of this.draws) {
      if (d.near || !d.mesh.castShadow) continue;
      if (shadowMovesByMaterial(d.mesh)) out.ownShadow += 1;
      else if (this.static) out.static += 1;
      else if (this.eligible) out.unplaced += 1;
      else out.moved += 1;
    }
  }

  /**
   * The frame's look (from the set's cull): `moved`, its holder's world changed since the last cull; `casts`, a draw
   * casts a shadow its material does not move; `placed`, its copies are where a static pass draws them; `sphere`, its
   * copies' world sphere now; `materials`, what its draws wear. True when `static` or `eligible` changed.
   */
  update(moved: boolean, casts: boolean, placed: boolean, sphere: (out: THREE.Sphere) => THREE.Sphere | null, materials: readonly unknown[]): boolean {
    let swapped = materials.length !== this.worn.length;
    for (let i = 0; i < materials.length && !swapped; i += 1) swapped = materials[i] !== this.worn[i];
    if (swapped) this.worn = [...materials];
    return this.applyUpdate(moved, casts, placed, sphere, swapped);
  }

  private applyUpdate(moved: boolean, casts: boolean, placed: boolean, sphere: (out: THREE.Sphere) => THREE.Sphere | null, swapped: boolean): boolean {
    if (moved && this.seen) {
      this.stillSince = this.revision.now();
      this.quiet = MERGE_QUIET_MS <= 0;
    } else if (!this.quiet && !this.movesByItself && this.revision.now() - this.stillSince >= MERGE_QUIET_MS) {
      this.quiet = true;
    }
    this.seen = true;
    const eligible = casts && !this.movesByItself && this.quiet;
    const want = eligible && placed;
    const changed = want !== this.static || eligible !== this.eligible;
    this.eligible = eligible;
    if (want === this.static) {
      // What it casts with changed under the map: drawn again where it is.
      if (want && swapped) this.leave();
      return changed;
    }
    this.static = want;
    if (want) this.arrive(sphere);
    else this.leave();
    return changed;
  }

  /** It goes (let go, disposed): the map drops it once. */
  dispose(): void {
    if (this.static) this.leave();
    this.static = false;
    this.eligible = false;
  }

  private arrive(sphere: (out: THREE.Sphere) => THREE.Sphere | null): void {
    const s = sphere(this.at);
    if (s === null) {
      this.at.makeEmpty();
      this.revision.bump();
      return;
    }
    this.revision.arrived(s.center.x, s.center.y, s.center.z, s.radius);
  }

  private leave(): void {
    const s = this.at;
    if (s.isEmpty()) this.revision.bump();
    else this.revision.changedWithin(s.center.x, s.center.y, s.center.z, s.radius, 'set left');
  }
}
