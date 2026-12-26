/**
 * What tells whether a body made of a section's collision can stand
 * (`collisionStamp`), on a really derived section of ground, a wall and a
 * barrier: any change of what the physics engine is handed changes it, and
 * nothing the engine is never handed does.
 */
import { describe, expect, it } from 'vitest';

import { chunkGrid, sectionGrid } from './coords';
import { deriveSectionFromStore } from './derive-assembly';
import { collisionGeometry, collisionStamp, type CollisionSource } from './derived-collision';
import { SURFACE_VERTEX_BYTES, type SurfaceBuffer } from './derived-mesh';
import { createWorldStore } from './palette-store';
import { SHAPE_FULL, VOXEL_ROLE } from './record';
import { WORLD_RULES } from './rule-registry';

function section(): CollisionSource {
  const store = createWorldStore(chunkGrid(32));
  const put = (x: number, y: number, z: number, role: number): void => store.setVoxel(x, y, z, { material: 1, role, shape: SHAPE_FULL, wetness: 0 });
  for (let x = -4; x < 20; x++) for (let z = -4; z < 20; z++) for (let y = -4; y < 4 + ((x * 7 + z * 3) % 5 === 0 ? 1 : 0); y++) put(x, y, z, VOXEL_ROLE.terrain);
  for (let y = 4; y < 9; y++) for (let k = 2; k < 12; k++) {
    put(k, y, 5, VOXEL_ROLE.wall);
    put(k, y, 13, VOXEL_ROLE.barrier);
  }
  const d = deriveSectionFromStore(store, sectionGrid(16), 0, 0, 0, WORLD_RULES);
  // Roof planes come as a surface of their own: the ground's stands in for one.
  return { edge: d.edge, ground: d.ground, collision: { ...d.collision, ramps: copyOf(d.ground) } };
}

const copyOf = (s: SurfaceBuffer): SurfaceBuffer => ({ vertexCount: s.vertexCount, vertices: s.vertices.slice(), indices: s.indices.slice() });
/** The source with arrays of its own, changed by `write`. */
function changed(d: CollisionSource, write: (c: { boxes: Uint16Array; ground: SurfaceBuffer; ramps: SurfaceBuffer }) => void): CollisionSource {
  const c = { boxes: d.collision.boxes.slice(), ground: copyOf(d.ground), ramps: copyOf(d.collision.ramps) };
  write(c);
  return { edge: d.edge, ground: c.ground, collision: { ...d.collision, boxes: c.boxes, ramps: c.ramps } };
}
const handed = (d: CollisionSource): string => JSON.stringify(collisionGeometry(d));

describe('collisionStamp', () => {
  const d = section();
  const stamp = collisionStamp(d);

  it('is one for what collides alike, and leaves out what only the drawing reads', () => {
    expect(d.collision.undrawnBoxes).toBeGreaterThan(0);
    expect(d.collision.fullBoxes).toBeGreaterThan(d.collision.undrawnBoxes!);
    expect(d.ground.indices.length).toBeGreaterThan(300);
    expect(collisionStamp(changed(d, () => undefined))).toBe(stamp);
    // The crack strength, the owner offset and the normal of every vertex.
    const drawn = changed(d, (c) => {
      for (const s of [c.ground, c.ramps]) for (let v = 0; v < s.vertexCount; v++) for (let b = 6; b < SURFACE_VERTEX_BYTES; b++) s.vertices[v * SURFACE_VERTEX_BYTES + b]! ^= 0x55;
    });
    expect(handed(drawn)).toBe(handed(d));
    expect(collisionStamp(drawn)).toBe(stamp);
  });

  it('tells every single change of what the physics engine is handed', () => {
    const changes: [string, CollisionSource][] = [];
    d.collision.boxes.forEach((_, i) => changes.push([`box value ${i}`, changed(d, (c) => void (c.boxes[i]! += 1))]));
    for (const kind of ['ground', 'ramps'] as const) {
      for (let v = 0; v < d.ground.vertexCount; v += 17) for (let b = 0; b < 6; b++) changes.push([`${kind} vertex ${v} byte ${b}`, changed(d, (c) => void (c[kind].vertices[v * SURFACE_VERTEX_BYTES + b]! ^= 1))]);
      for (let i = 0; i < d.ground.indices.length; i += 31) changes.push([`${kind} index ${i}`, changed(d, (c) => void (c[kind].indices[i] = (c[kind].indices[i]! + 1) % d.ground.vertexCount))]);
      changes.push([`${kind} a triangle less`, changed(d, (c) => void (c[kind] = { ...c[kind], indices: c[kind].indices.slice(3) }))]);
    }
    changes.push(['a box less', changed(d, (c) => void (c.boxes = c.boxes.slice(6)))]);
    // The same boxes: one more of them drawn, or full.
    changes.push(['a drawn box drawn nowhere', { ...d, collision: { ...d.collision, undrawnBoxes: d.collision.undrawnBoxes! + 1 } }]);
    changes.push(['a full box in part', { ...d, collision: { ...d.collision, fullBoxes: d.collision.fullBoxes - 1 } }]);
    // The same surface, as ground or as a roof.
    const none: SurfaceBuffer = { vertexCount: 0, vertices: new Uint8Array(0), indices: new Uint16Array(0) };
    const ground = changed(d, (c) => void (c.ramps = none));
    const roof = changed(d, (c) => void (c.ground = none));
    changes.push(['no roof', ground], ['no ground', roof]);
    expect(collisionStamp(ground)).not.toBe(collisionStamp(roof));

    // (A vertex moved less than the engine is told of, inside a height patch, may change it too: that body is made again for nothing.)
    const seen = new Set([stamp]);
    for (const [what, c] of changes) {
      if (handed(c) === handed(d)) continue;
      const s = collisionStamp(c);
      expect(seen.has(s), what).toBe(false);
      seen.add(s);
    }
    expect(seen.size).toBeGreaterThan(200);
  });
});
