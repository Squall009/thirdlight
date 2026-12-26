/**
 * The Scene view's climb guides: the edges and sides they find on real
 * collider shapes, which mark holds for an object, and what is kept between
 * two edits (three.js objects, no pixels).
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { ClimbGuideLines, climbGuides, type GuidedObject } from './climb-guides';

const BOX = { type: 'box', hx: 1, hy: 0.5, hz: 0.25 };
const at = (x: number, y: number, z: number, turn = new THREE.Quaternion(), scale = 1): THREE.Matrix4 => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), turn, new THREE.Vector3(scale, scale, scale));
const about = (x: number, y: number, z: number, degrees: number): THREE.Quaternion => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(x, y, z), (degrees * Math.PI) / 180);
/** The total length of world segments, and the heights their points lie at. */
const length = (s: readonly number[]): number => {
  let sum = 0;
  for (let i = 0; i + 5 < s.length; i += 6) sum += Math.hypot(s[i + 3]! - s[i]!, s[i + 4]! - s[i + 1]!, s[i + 5]! - s[i + 2]!);
  return sum;
};
const heights = (s: readonly number[]): number[] => [...new Set(s.filter((_, i) => i % 3 === 1).map((y) => Math.round(y * 100) / 100))].sort((a, b) => a - b);

describe('the edges and sides a climb mark shows', () => {
  it("a box: the four edges of its top (not its bottom's), and rungs on its sides when they can be climbed", () => {
    const only = climbGuides(BOX, null, at(5, 2, 3), {});
    expect(length(only.ledges)).toBeCloseTo(2 * (2 + 0.5), 5);
    expect(heights(only.ledges)).toEqual([2.52]);
    expect(only.walls).toEqual([]);
    const walls = climbGuides(BOX, null, at(5, 2, 3), { walls: true, ledges: false });
    expect(walls.ledges).toEqual([]);
    expect(heights(walls.walls)).toEqual([1.75, 2, 2.25]);
    expect(length(walls.walls)).toBeCloseTo(3 * 2 * (2 + 0.5), 5);
  });

  it('follows how the object is turned: a box on its side has its new top, one tilted 20° keeps its edges, one tilted 45° has only edges too steep to move along', () => {
    const side = climbGuides(BOX, null, at(0, 0, 0, about(0, 0, 1, 90)), {});
    expect(length(side.ledges)).toBeCloseTo(2 * (1 + 0.5), 5);
    expect(climbGuides(BOX, null, at(0, 0, 0, about(1, 0, 0, 20)), {}).ledges.length).toBe(4 * 6);
    expect(climbGuides(BOX, null, at(0, 0, 0, about(1, 0, 0, 45)), {}).ledges).toEqual([]);
  });

  it('a cylinder its rim, a hull and a mesh the same edges as the box they describe, a mirrored one too; a ball none', () => {
    expect(length(climbGuides({ type: 'cylinder', radius: 1, height: 2 }, null, at(0, 0, 0), {}).ledges)).toBeCloseTo(2 * Math.PI, 0);
    const corners = [-1, 1].flatMap((x) => [-0.5, 0.5].flatMap((y) => [-0.25, 0.25].map((z) => [x, y, z])));
    expect(length(climbGuides({ type: 'convex', points: corners }, null, at(0, 0, 0), {}).ledges)).toBeCloseTo(5, 5);
    expect(length(climbGuides({ type: 'model' }, [corners], at(0, 0, 0), {}).ledges)).toBeCloseTo(5, 5);
    // An L of a floor and a wall behind it: the wall's top edges, never the inner corner where it stands on the floor.
    const vertices = [[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2], [0, 3, 0], [2, 3, 0], [2, 3, -1], [0, 3, -1]];
    const triangles = [[0, 2, 1], [0, 3, 2], [0, 1, 5], [0, 5, 4], [4, 5, 6], [4, 6, 7]];
    const step = { type: 'mesh', vertices, triangles };
    const found = climbGuides(step, null, at(0, 0, 0), {});
    expect(heights(found.ledges)).toEqual([3.02]);
    expect(length(found.ledges)).toBeCloseTo(2, 5);
    const mirrored = climbGuides(step, null, new THREE.Matrix4().makeScale(-1, 1, 1), {});
    expect(length(mirrored.ledges)).toBeCloseTo(2, 5);
    expect(climbGuides({ type: 'sphere', radius: 1 }, null, at(0, 0, 0), { walls: true })).toEqual({ ledges: [], walls: [] });
  });
});

describe('the guides of a scene', () => {
  const object = (id: string, o: Partial<GuidedObject> = {}): GuidedObject => ({ id, parentId: null, collider: { shape: BOX }, ...o });
  const worldOf = (o: GuidedObject): THREE.Matrix4 => at(o.id.length * 3, 0, 0);
  const segments = (lines: readonly THREE.LineSegments[], name: string): number => (lines.find((l) => l.name === name)?.geometry.getAttribute('position').count ?? 0) / 2;

  it("a mark holds for the objects under it, a nearer one wins, and an unmarked object shows nothing; a placed ledge shows its line and its front", () => {
    const guides = new ClimbGuideLines();
    const lines = guides.build(
      [object('a'), object('bb', { blocks: { climbable: {} } }), object('ccc', { parentId: 'bb' }), object('dddd', { parentId: 'bb', blocks: { climbable: { ledges: false } } }), object('eeeee', { collider: undefined, blocks: { ledge: { length: 2 } } })],
      worldOf,
      () => null,
    );
    expect(segments(lines, 'climb-ledges')).toBe(4 + 4 + 2);
    expect(segments(lines, 'climb-walls')).toBe(0);
    expect(guides.build([object('a')], worldOf, () => null)).toEqual([]);
  });

  it("finds an object's edges once and again only when it moves", () => {
    const guides = new ClimbGuideLines();
    const shape = { type: 'box', hx: 1, hy: 1, get hz(): number { reads += 1; return 1; } };
    let reads = 0;
    const marked = object('a', { collider: { shape }, blocks: { climbable: {} } });
    guides.build([marked], worldOf, () => null);
    const first = reads;
    expect(first).toBeGreaterThan(0);
    // An edit elsewhere: the object is the same one.
    guides.build([marked, object('bb')], worldOf, () => null);
    expect(reads).toBe(first);
    guides.build([marked], () => at(1, 1, 1), () => null);
    expect(reads).toBeGreaterThan(first);
  });
});
