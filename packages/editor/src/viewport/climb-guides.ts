/**
 * What the Scene view draws of a climb mark: the edges of an object's
 * collider a character can hang from, and rungs over its sides where they can
 * be climbed. Found by the rule the game's probes use (climb-marks.ts): an
 * edge where a side meets a top.
 *
 * A round shape (a sphere, a capsule) has no edge; a voxel structure's shape
 * is not in the scene's data and is not drawn.
 */
import * as THREE from 'three';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';
import { CLIMB_EDGE_MAX_Y, CLIMB_SIDE_MAX_Y, CLIMB_TOP_MIN_Y, climbMarkOf, type ClimbMark } from '@thirdlight/project-model/climb-marks';

/** Metres between two rungs drawn over a side that can be climbed: close enough to read as a ladder on a one-metre crate. */
const RUNG_STEP_M = 0.25;
/** How far off the surface the guides are drawn (m): over the object's own faces, never inside them. */
const LIFT_M = 0.015;
const ROUND_SEGMENTS = 24;

/** A collider shape's surface as triangles (points of its object's frame, three a triangle, wound outward). */
type Triangles = THREE.Vector3[];

type Shape = { readonly type: string; readonly [k: string]: unknown };

const N = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function quad(out: Triangles, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3): void {
  out.push(a, b, c, a, c, d);
}

function boxTriangles(hx: number, hy: number, hz: number): Triangles {
  const p = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x * hx, y * hy, z * hz);
  const out: Triangles = [];
  quad(out, p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), p(-1, 1, -1));
  quad(out, p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1));
  quad(out, p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1));
  quad(out, p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1));
  quad(out, p(1, -1, 1), p(1, -1, -1), p(1, 1, -1), p(1, 1, 1));
  quad(out, p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1));
  return out;
}

function cylinderTriangles(r: number, half: number): Triangles {
  const out: Triangles = [];
  const at = (i: number, y: number): THREE.Vector3 => new THREE.Vector3(r * Math.sin((i / ROUND_SEGMENTS) * Math.PI * 2), y, r * Math.cos((i / ROUND_SEGMENTS) * Math.PI * 2));
  for (let i = 0; i < ROUND_SEGMENTS; i += 1) {
    quad(out, at(i, -half), at(i + 1, -half), at(i + 1, half), at(i, half));
    out.push(new THREE.Vector3(0, half, 0), at(i, half), at(i + 1, half));
    out.push(new THREE.Vector3(0, -half, 0), at(i + 1, -half), at(i, -half));
  }
  return out;
}

function hullTriangles(points: readonly (readonly number[])[]): Triangles {
  if (points.length < 4) return [];
  const hull = new ConvexHull().setFromPoints(points.map((p) => new THREE.Vector3(N(p[0]), N(p[1]), N(p[2]))));
  const out: Triangles = [];
  for (const face of hull.faces) {
    let e = face.edge;
    do {
      out.push(e.head().point.clone());
      e = e.next;
    } while (e !== face.edge);
  }
  return out;
}

function meshTriangles(shape: Shape): Triangles {
  const v = (shape['vertices'] as number[][] | undefined) ?? [];
  const out: Triangles = [];
  for (const t of (shape['triangles'] as number[][] | undefined) ?? []) {
    const corners = t.map((i) => v[i]).filter((p): p is number[] => p !== undefined);
    if (corners.length === 3) for (const p of corners) out.push(new THREE.Vector3(N(p[0]), N(p[1]), N(p[2])));
  }
  return out;
}

/** The surface of a collider shape with edges (a compound's parts together; a model shape from its `_COL` parts). */
function trianglesOf(shape: Shape, modelParts: readonly (readonly (readonly number[])[])[] | null | undefined): Triangles {
  if (shape.type === 'model') return (modelParts ?? []).flatMap((points) => hullTriangles(points));
  if (shape.type === 'compound') return ((shape['shapes'] as Shape[] | undefined) ?? []).flatMap((part) => trianglesOf(part, null));
  const local = shape.type === 'box' ? boxTriangles(N(shape['hx']), N(shape['hy']), N(shape['hz']))
    : shape.type === 'cylinder' ? cylinderTriangles(N(shape['radius']), N(shape['height']) / 2)
      : shape.type === 'convex' ? hullTriangles((shape['points'] as number[][] | undefined) ?? [])
        : shape.type === 'mesh' ? meshTriangles(shape)
          : [];
  const c = shape['center'] as number[] | undefined;
  const q = shape['rotation'] as number[] | undefined;
  if (c === undefined && q === undefined) return local;
  const at = new THREE.Vector3(N(c?.[0]), N(c?.[1]), N(c?.[2]));
  const turn = new THREE.Quaternion(N(q?.[0]), N(q?.[1]), N(q?.[2]), q?.[3] ?? 1);
  return local.map((p) => p.clone().applyQuaternion(turn).add(at));
}

export interface ClimbGuides {
  /** The edges to hang from, as world segments (x, y, z a point, two points a segment). */
  readonly ledges: number[];
  /** Rungs over the sides that can be climbed, as world segments. */
  readonly walls: number[];
}

/** What a mark shows of a collider shape whose object stands at `world`. */
export function climbGuides(shape: Shape, modelParts: readonly (readonly (readonly number[])[])[] | null | undefined, world: THREE.Matrix4, mark: ClimbMark): ClimbGuides {
  const says = climbMarkOf(mark);
  const out: ClimbGuides = { ledges: [], walls: [] };
  if (!says.ledges && !says.walls) return out;
  const points = trianglesOf(shape, modelParts).map((p) => p.clone().applyMatrix4(world));
  // A mirrored object turns its triangles inside out.
  const flip = world.determinant() < 0 ? -1 : 1;
  const faces: { p: [THREE.Vector3, THREE.Vector3, THREE.Vector3]; n: THREE.Vector3 }[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const p: [THREE.Vector3, THREE.Vector3, THREE.Vector3] = [points[i]!, points[i + 1]!, points[i + 2]!];
    const n = new THREE.Vector3().crossVectors(p[1].clone().sub(p[0]), p[2].clone().sub(p[0])).multiplyScalar(flip);
    if (n.length() > 1e-9) faces.push({ p, n: n.normalize() });
  }
  if (says.ledges) ledgeSegments(faces, out.ledges);
  if (says.walls) for (const f of faces) if (Math.abs(f.n.y) <= CLIMB_SIDE_MAX_Y) rungs(f.p, f.n, out.walls);
  return out;
}

const keyOf = (v: THREE.Vector3): string => `${Math.round(v.x * 1e4)},${Math.round(v.y * 1e4)},${Math.round(v.z * 1e4)}`;

/** The edges two faces share where one is a top and the other a side falling away from it. */
function ledgeSegments(faces: readonly { p: readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3]; n: THREE.Vector3 }[], out: number[]): void {
  const tops = new Map<string, { a: THREE.Vector3; b: THREE.Vector3; n: THREE.Vector3 }>();
  const edgeKey = (a: THREE.Vector3, b: THREE.Vector3): string => {
    const [k, l] = [keyOf(a), keyOf(b)];
    return k < l ? `${k}|${l}` : `${l}|${k}`;
  };
  for (const f of faces) if (f.n.y >= CLIMB_TOP_MIN_Y) for (let i = 0; i < 3; i += 1) tops.set(edgeKey(f.p[i]!, f.p[(i + 1) % 3]!), { a: f.p[i]!, b: f.p[(i + 1) % 3]!, n: f.n });
  for (const f of faces) {
    if (Math.abs(f.n.y) > CLIMB_SIDE_MAX_Y) continue;
    for (let i = 0; i < 3; i += 1) {
      const top = tops.get(edgeKey(f.p[i]!, f.p[(i + 1) % 3]!));
      // The side's far corner lies under the top: an inner corner (a wall standing on a floor) is no ledge.
      if (top === undefined || f.p[(i + 2) % 3]!.clone().sub(top.a).dot(top.n) >= -1e-6) continue;
      if (Math.abs(top.b.y - top.a.y) > CLIMB_EDGE_MAX_Y * top.a.distanceTo(top.b)) continue;
      const lift = top.n.clone().add(f.n).multiplyScalar(LIFT_M);
      out.push(top.a.x + lift.x, top.a.y + lift.y, top.a.z + lift.z, top.b.x + lift.x, top.b.y + lift.y, top.b.z + lift.z);
    }
  }
}

/** Level lines across a triangle, `RUNG_STEP_M` apart in height. */
function rungs(p: readonly [THREE.Vector3, THREE.Vector3, THREE.Vector3], n: THREE.Vector3, out: number[]): void {
  const low = Math.min(p[0].y, p[1].y, p[2].y);
  const high = Math.max(p[0].y, p[1].y, p[2].y);
  for (let k = Math.ceil(low / RUNG_STEP_M + 1e-6); k * RUNG_STEP_M < high; k += 1) {
    const y = k * RUNG_STEP_M;
    const cut: number[] = [];
    for (let i = 0; i < 3 && cut.length < 6; i += 1) {
      const a = p[i]!;
      const b = p[(i + 1) % 3]!;
      if ((a.y <= y) === (b.y <= y)) continue;
      const t = (y - a.y) / (b.y - a.y);
      cut.push(a.x + (b.x - a.x) * t + n.x * LIFT_M, y + n.y * LIFT_M, a.z + (b.z - a.z) * t + n.z * LIFT_M);
    }
    if (cut.length === 6) out.push(...cut);
  }
}

/** What the guides read of an object. */
export interface GuidedObject {
  readonly id: string;
  readonly parentId: string | null;
  readonly collider?: unknown;
  readonly blocks?: { readonly climbable?: unknown; readonly ledge?: unknown } | undefined;
}

/** Edges to hang from, and the rungs over climbable sides: one colour family with the climb volumes. */
const LEDGE_COLOR = 0x9dffcf;
const WALL_COLOR = 0x5ad18c;
/** How far the tick of a placed ledge reaches to its front (m). */
const LEDGE_FRONT_M = 0.3;

/** The guides of a scene's marked objects as line objects, each object's found once and kept until it changes. */
export class ClimbGuideLines {
  private kept = new Map<string, { shape: unknown; mark: unknown; parts: unknown; world: THREE.Matrix4; guides: ClimbGuides }>();

  /**
   * The lines to draw: every collider under a mark (the nearest one up its
   * parents wins), then the ledges placed by hand.
   */
  build<E extends GuidedObject>(objects: readonly E[], worldOf: (o: E) => THREE.Matrix4, partsOf: (o: E) => number[][][] | null): THREE.LineSegments[] {
    const kept: typeof this.kept = new Map();
    const ledges: number[] = [];
    const walls: number[] = [];
    if (objects.some((o) => o.blocks?.climbable !== undefined)) {
      const byId = new Map(objects.map((o) => [o.id, o]));
      const markOf = (o: E): ClimbMark | undefined => {
        let cur: E | undefined = o;
        for (let depth = 0; cur !== undefined && depth < 64; depth += 1) {
          if (cur.blocks?.climbable !== undefined) return cur.blocks.climbable as ClimbMark;
          cur = cur.parentId !== null ? byId.get(cur.parentId) : undefined;
        }
        return undefined;
      };
      for (const o of objects) {
        const shape = (o.collider as { shape?: Shape } | undefined)?.shape;
        const mark = shape === undefined ? undefined : markOf(o);
        if (shape === undefined || mark === undefined) continue;
        const world = worldOf(o);
        const parts = shape.type === 'model' ? partsOf(o) : null;
        const old = this.kept.get(o.id);
        const guides = old !== undefined && old.shape === shape && old.mark === mark && old.parts === parts && old.world.equals(world) ? old.guides : climbGuides(shape, parts, world, mark);
        kept.set(o.id, { shape, mark, parts, world, guides });
        for (const v of guides.ledges) ledges.push(v);
        for (const v of guides.walls) walls.push(v);
      }
    }
    this.kept = kept;
    for (const o of objects) {
      const length = (o.blocks?.ledge as { length?: number } | undefined)?.length;
      if (length === undefined) continue;
      // Metres along the object's X whatever its scale, its front (+Z) shown by a tick.
      const at = new THREE.Vector3();
      const turn = new THREE.Quaternion();
      worldOf(o).decompose(at, turn, new THREE.Vector3());
      const point = (x: number, z: number): void => {
        const p = new THREE.Vector3(x, 0, z).applyQuaternion(turn).add(at);
        ledges.push(p.x, p.y, p.z);
      };
      point(-length / 2, 0);
      point(length / 2, 0);
      point(0, 0);
      point(0, LEDGE_FRONT_M);
    }
    const lines = (name: string, points: number[], color: number): THREE.LineSegments[] => {
      if (points.length === 0) return [];
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
      const line = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color }));
      line.name = name;
      return [line];
    };
    return [...lines('climb-ledges', ledges, LEDGE_COLOR), ...lines('climb-walls', walls, WALL_COLOR)];
  }
}
