/**
 * Where a character finds something to hold: rays against the colliders it
 * meets anyway, asked at the moment it needs them. So an edge is right on a
 * box, a hull, a mesh or a voxel cell, turned or sloped, in ground that is
 * dug and on what moves, and nothing is baked, stored or kept up to date.
 *
 * An edge is where a side it faces meets a top: scanning down a column of
 * air, a ray that hits a side under one that went past it has the edge
 * between the two; a ray down just behind the side finds the top, and one
 * right under that top the exact edge. What counts as a side, a top and an
 * edge's slope is the project model's rule (the Scene view draws by it).
 *
 * Movers have moved when a controller steps, their colliders and the
 * characters they carry have not: every answer here is where a thing still
 * stands for them, a placed ledge's too.
 */
import { CLIMB_EDGE_MAX_Y, CLIMB_SIDE_MAX_Y, CLIMB_TOP_MIN_Y } from '@thirdlight/project-model';

import type { ClimbSaid, GroundDir } from './climb-marks';
import type { PhysicsVec3, RaycastHit3D } from './ports';
import type { Character3DQueries, ClimbQuery } from './types-simulation';

/** An edge held straight before a character. */
export interface Ledge {
  /** The object it moves with: the collider its top belongs to, or the placed ledge. */
  readonly id: string;
  /** The point of the edge straight before the character. */
  readonly at: PhysicsVec3;
  /** Out of the side under it, over the ground (unit). */
  readonly out: GroundDir;
  /** Along the edge, to the right of who faces it (unit). */
  readonly along: PhysicsVec3;
  /** The top's normal (straight up for a placed ledge). */
  readonly top: PhysicsVec3;
  /** What is said of it (null: nothing). */
  readonly said: ClimbSaid | null;
}

/** A side held straight before a character. */
export interface WallHold {
  readonly id: string;
  readonly at: PhysicsVec3;
  readonly normal: PhysicsVec3;
  readonly out: GroundDir;
  /** From the column it was looked for in (m). */
  readonly distance: number;
}

/** Whether what is said of a surface allows what is looked for. */
export type Allows = (said: ClimbSaid | null) => boolean;

/** A stretch of air a character looks down along, facing `dir`: from `top` to `bottom` (world Y), as far as `reach` before it. */
export interface Column {
  readonly x: number;
  readonly z: number;
  readonly dir: GroundDir;
  readonly top: number;
  readonly bottom: number;
  readonly reach: number;
}

/** Metres between two rays of a scan: two edges closer together than this read as the upper one. */
const SCAN_STEP_M = 0.1;
/** How far under a top its side is read (m): thin enough for a board's edge. */
const UNDER_TOP_M = 0.02;
/** How far behind the side its top is looked for (m): a sharp edge first, then a rounded or bevelled one. */
const TOP_INSETS_M = [0.04, 0.15, 0.3] as const;
/** The least top a hand lies on (m). */
const TOP_DEPTH_M = 0.05;
/** What is faced: a side turned at most 60° away from who comes. */
const FACING_MIN = 0.5;
/** How far under an edge its side is asked once more what may be held (m, a voxel cell): turf over marked rock has the rock's edge. */
const SIDE_BELOW_M = 0.5;
/** Two edges closer than this (m) are one: a ledge placed on an edge that is there anyway. */
const SAME_EDGE_M = 0.25;
/** Behind this much of the way to a placed ledge nothing solid may stand (m): it may lie a little inside its wall. */
const PLACED_INSIDE_M = 0.12;

const DOWN: PhysicsVec3 = Object.freeze({ x: 0, y: -1, z: 0 });
const UP: PhysicsVec3 = Object.freeze({ x: 0, y: 1, z: 0 });
/** A placed ledge is there to hang from: it has no side to climb and is no obstacle. */
const PLACED_SAID: ClimbSaid = Object.freeze({ ledges: true, walls: false, vault: false });
const STILL: readonly [number, number, number] = Object.freeze([0, 0, 0]) as unknown as readonly [number, number, number];

/** To the right of who faces what `out` comes out of. */
export const rightOf = (out: GroundDir): GroundDir => ({ x: out.z, z: -out.x });

/** A side's way out over the ground, or null: too much of a floor or a ceiling, or turned away from who comes along `dir`. */
function sideOut(hit: RaycastHit3D, dir: GroundDir): GroundDir | null {
  if (Math.abs(hit.normal.y) > CLIMB_SIDE_MAX_Y) return null;
  const h = Math.hypot(hit.normal.x, hit.normal.z);
  const out = { x: hit.normal.x / h, z: hit.normal.z / h };
  return -(out.x * dir.x + out.z * dir.z) >= FACING_MIN ? out : null;
}

/** Whether a side ends between its ray and the one above it: that went on past it, or lies on the top. */
const endsAt = (side: RaycastHit3D, above: RaycastHit3D | null): boolean => above === null || above.distance > side.distance + (above.normal.y >= CLIMB_TOP_MIN_Y ? -TOP_DEPTH_M : TOP_DEPTH_M);

export class ClimbProbe {
  constructor(
    private readonly queries: Character3DQueries,
    /** What is marked, and what moves this step (absent: nothing). */
    private readonly climb: ClimbQuery | undefined,
    /** What is never held: the player characters. */
    private readonly passes: (entityId: string) => boolean,
  ) {}

  private ray(from: PhysicsVec3, dir: PhysicsVec3, reach: number): RaycastHit3D | null {
    return this.queries.raycast(from, dir, reach, this.passes);
  }

  /** How far an object takes along what holds on to it, with its body at `o`, in this step (m). */
  carry(id: string, o: PhysicsVec3): readonly [number, number, number] {
    return this.climb?.holdMotion?.(id, [o.x, o.y, o.z]) ?? STILL;
  }

  /** The edges a character could hold in a column, highest first. */
  ledges(c: Column, allows: Allows): Ledge[] {
    const placed = this.placedLedges(c, allows);
    const found = this.edges(c, allows).filter((e) => !placed.some((p) => Math.abs(p.at.y - e.at.y) < SAME_EDGE_M));
    return placed.length === 0 ? found : [...placed, ...found].sort((a, b) => b.at.y - a.at.y);
  }

  /** The edges of the colliders in a column, highest first. */
  private edges(c: Column, allows: Allows): Ledge[] {
    const out: Ledge[] = [];
    // What the ray above met (undefined: the first has none above it, nothing is known of what is over it).
    let above: RaycastHit3D | null | undefined;
    const rays = Math.floor((c.top - c.bottom) / SCAN_STEP_M + 1e-6) + 1;
    for (let i = 0; i < rays; i += 1) {
      const y = c.top - i * SCAN_STEP_M;
      const hit = this.across(c, y);
      if (above !== undefined && hit !== null && hit.distance > 1e-6 && endsAt(hit, above) && sideOut(hit, c.dir) !== null) {
        const e = this.edgeOver(c, y, hit, above, allows);
        if (e !== null) out.push(e);
      }
      above = hit;
    }
    return out;
  }

  /** What a level ray at height `y` meets in a column. */
  private across(c: Column, y: number): RaycastHit3D | null {
    return this.ray({ x: c.x, y, z: c.z }, { x: c.dir.x, y: 0, z: c.dir.z }, c.reach);
  }

  /** The edge over a side the ray at height `y` hit, under one that met `above`. */
  private edgeOver(c: Column, y: number, hit: RaycastHit3D, above: RaycastHit3D | null, allows: Allows): Ledge | null {
    const at = (s: number, h: number): PhysicsVec3 => ({ x: c.x + c.dir.x * s, y: h, z: c.z + c.dir.z * s });
    const over = this.topOver(c, y, hit, above);
    if (over === null) return null;
    const { s, topY, top } = over;
    // Right under a rounded top there is no side yet: then it is the one that was hit.
    const near = this.across(c, topY - UNDER_TOP_M);
    const upper = near !== null && sideOut(near, c.dir) !== null ? near : null;
    const side = upper ?? hit;
    const sideY = upper === null ? y : topY - UNDER_TOP_M;
    const out = sideOut(side, c.dir);
    if (out === null) return null;
    const n = side.normal;
    const t = top.normal;
    const along = { x: t.y * n.z - t.z * n.y, y: t.z * n.x - t.x * n.z, z: t.x * n.y - t.y * n.x };
    const len = Math.hypot(along.x, along.y, along.z);
    if (len < 1e-6 || Math.abs(along.y) / len > CLIMB_EDGE_MAX_Y) return null;
    // Where the two faces meet before it: the top is never as steep as the side.
    const lean = n.y / (n.x * c.dir.x + n.z * c.dir.z);
    const rises = t.x * c.dir.x + t.z * c.dir.z;
    const edgeY = (t.y * topY - rises * (side.distance - s) - rises * lean * sideY) / (t.y - rises * lean);
    const marks = this.climb?.marks;
    const under = at(side.distance, sideY);
    const said = marks?.of(top.entityId, at(s, topY), t) ?? marks?.of(side.entityId, under, n) ?? marks?.of(side.entityId, { ...under, y: under.y - SIDE_BELOW_M }, n) ?? null;
    if (!allows(said)) return null;
    return { id: top.entityId, at: at(side.distance - lean * (edgeY - sideY), edgeY), out, along: { x: along.x / len, y: along.y / len, z: along.z / len }, top: t, said };
  }

  /** The top behind a side the ray at height `y` hit: what the ray above lies on where it slopes up, else what is found from over it; `s` metres before the column. */
  private topOver(c: Column, y: number, hit: RaycastHit3D, above: RaycastHit3D | null): { readonly s: number; readonly topY: number; readonly top: RaycastHit3D } | null {
    if (above !== null && above.normal.y >= CLIMB_TOP_MIN_Y) return { s: above.distance, topY: y + SCAN_STEP_M, top: above };
    for (const inset of TOP_INSETS_M) {
      const s = hit.distance + inset;
      // What stands over it closes the way to it.
      if (above !== null && s >= above.distance) return null;
      // From a little over the ray above: that may lie on the top itself.
      const from = y + SCAN_STEP_M + UNDER_TOP_M;
      const top = this.ray({ x: c.x + c.dir.x * s, y: from, z: c.z + c.dir.z * s }, DOWN, SCAN_STEP_M + 2 * UNDER_TOP_M);
      if (top !== null && top.distance > 1e-6 && top.normal.y >= CLIMB_TOP_MIN_Y) return { s, topY: from - top.distance, top };
    }
    return null;
  }

  /** The placed ledges in a column. */
  private placedLedges(c: Column, allows: Allows): Ledge[] {
    if (!allows(PLACED_SAID)) return [];
    const half = (c.top - c.bottom) / 2;
    const near = this.climb?.marks?.ledgesNear({ x: c.x, y: c.bottom + half, z: c.z }, half + c.reach) ?? [];
    const out: Ledge[] = [];
    for (const l of near) {
      if (-(l.out.x * c.dir.x + l.out.z * c.dir.z) < FACING_MIN) continue;
      // The mark is where the step takes it; its colliders are still where the last one left them.
      const m = this.climb?.motionOf?.(l.id) ?? STILL;
      const flat = l.along.x * l.along.x + l.along.z * l.along.z;
      const x0 = l.at.x - m[0];
      const z0 = l.at.z - m[2];
      const s = ((c.x - x0) * l.along.x + (c.z - z0) * l.along.z) / flat;
      if (Math.abs(s) > l.half) continue;
      const at = { x: x0 + l.along.x * s, y: l.at.y - m[1] + l.along.y * s, z: z0 + l.along.z * s };
      const far = (c.x - at.x) * l.out.x + (c.z - at.z) * l.out.z;
      if (at.y > c.top || at.y < c.bottom || far < 0 || far > c.reach) continue;
      if (far > PLACED_INSIDE_M && this.ray({ x: c.x, y: at.y, z: c.z }, { x: -l.out.x, y: 0, z: -l.out.z }, far - PLACED_INSIDE_M) !== null) continue;
      out.push({ id: l.id, at, out: l.out, along: l.along, top: UP, said: PLACED_SAID });
    }
    return out;
  }

  /** The side straight before a point, or null: none in reach, not a side, or not one to hold. */
  wall(from: PhysicsVec3, dir: GroundDir, reach: number, allows: Allows): WallHold | null {
    const hit = this.ray(from, { x: dir.x, y: 0, z: dir.z }, reach);
    if (hit === null || hit.distance <= 1e-6) return null;
    const out = sideOut(hit, dir);
    if (out === null) return null;
    const at = { x: from.x + dir.x * hit.distance, y: from.y, z: from.z + dir.z * hit.distance };
    if (!allows(this.climb?.marks?.of(hit.entityId, at, hit.normal) ?? null)) return null;
    return { id: hit.entityId, at, normal: hit.normal, out, distance: hit.distance };
  }
}
