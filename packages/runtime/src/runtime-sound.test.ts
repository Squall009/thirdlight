/**
 * RuntimeSound over physics colliders: zero-muffle skipping, per-collider echo
 * overrides, moving-capsule and small-object defaults, and narrow door-seam
 * gap tolerance via sphere casts.
 */
import { describe, expect, it } from 'vitest';

import { OBJECT_ACOUSTICS, SMALL_OBJECT_MUFFLE, type ColliderAcousticContext } from '@thirdlight/project-model';

import { AudioMixer } from './audio-mixer';
import type { PhysicsPort3D, PhysicsQueryFilter3D, PhysicsVec3 } from './ports';
import { RuntimeSound } from './runtime-sound';
import type { BehaviorVoxels } from './voxel-api';

interface BoxBody {
  readonly id: string;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly collider: unknown;
  readonly context?: ColliderAcousticContext;
}

function castBox(from: PhysicsVec3, along: PhysicsVec3, maxDist: number, radius: number, boxes: readonly BoxBody[], filter?: PhysicsQueryFilter3D): { entityId: string; distance: number; normal: PhysicsVec3 } | null {
  const len = Math.hypot(along.x, along.y, along.z) || 1;
  const u = [along.x / len, along.y / len, along.z / len] as const;
  const o = [from.x, from.y, from.z] as const;
  let best: { entityId: string; distance: number; normal: PhysicsVec3 } | null = null;
  for (const b of boxes) {
    if (filter?.accept !== undefined && !filter.accept(b.id)) continue;
    let enter = 0;
    let leave = maxDist;
    for (let k = 0; k < 3; k += 1) {
      const dir = u[k]! || 1e-12;
      const lo = b.min[k]! - radius;
      const hi = b.max[k]! + radius;
      const t1 = (lo - o[k]!) / dir;
      const t2 = (hi - o[k]!) / dir;
      enter = Math.max(enter, Math.min(t1, t2));
      leave = Math.min(leave, Math.max(t1, t2));
    }
    if (enter < leave && leave > 0 && (best === null || enter < best.distance)) {
      best = { entityId: b.id, distance: enter, normal: { x: -u[0], y: -u[1], z: -u[2] } };
    }
  }
  return best;
}

function makeSound(boxes: readonly BoxBody[], withSphereCast = true): RuntimeSound {
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const port = {
    stageCharacterMove: () => undefined,
    step: () => ({ grounded: true, onSlope: false, hitWall: false, hitCeiling: false, position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } }),
    raycast: (o: PhysicsVec3, d: PhysicsVec3, max: number, f?: PhysicsQueryFilter3D) => {
      const h = castBox(o, d, max, 0, boxes, f);
      return h === null ? null : { ...h, point: o };
    },
    ...(withSphereCast ? { castSphere: (o: PhysicsVec3, d: PhysicsVec3, r: number, max: number, f?: PhysicsQueryFilter3D) => castBox(o, d, max, r, boxes, f) } : {}),
  } as unknown as PhysicsPort3D;
  const voxels = { worlds: () => [] as string[], world: () => null, materialOf: () => undefined } as unknown as BehaviorVoxels;
  return new RuntimeSound(new AudioMixer(60, {}, () => 0), undefined, {
    sim: { physics3d: port, parentOf: () => null },
    players: { views: () => [{ id: 'main' }] },
    drawn: {
      readCameraView: (p) => {
        p[0] = 0; p[1] = 1.5; p[2] = 0;
        return {};
      },
      readInterpolated: () => false,
    },
    voxels: () => voxels,
    colliderOf: (id) => byId.get(id)?.collider,
    soundColliderOf: (id) => {
      const b = byId.get(id);
      return { collider: b?.collider, ...(b?.context !== undefined ? { context: b.context } : {}) };
    },
  });
}

describe('RuntimeSound colliders', () => {
  it('seals a 4 mm gap between two closed door leaves without double-muffling', () => {
    const leafL: BoxBody = { id: 'leaf-l', min: [5, 0, -0.8], max: [5.1, 2.2, -0.002], collider: { shape: { type: 'box', hx: 0.05, hy: 1.1, hz: 0.399 } } };
    const leafR: BoxBody = { id: 'leaf-r', min: [5, 0, 0.002], max: [5.1, 2.2, 0.8], collider: { shape: { type: 'box', hx: 0.05, hy: 1.1, hz: 0.399 } } };
    const closed = makeSound([leafL, leafR]);
    const answer = closed.hear({ ears: [{ view: 'main', at: [0, 1.5, 0] }], sounds: [{ at: [10, 1.2, 0], ear: 0 }] });
    expect(answer?.muffled[0]).toBeCloseTo(0.5, 1);

    // An open gap well wider than the tolerance still lets sound straight through.
    const ajarL: BoxBody = { id: 'leaf-l', min: [5, 0, -0.8], max: [5.1, 2.2, -0.1], collider: { shape: { type: 'box', hx: 0.05, hy: 1.1, hz: 0.35 } } };
    const ajarR: BoxBody = { id: 'leaf-r', min: [5, 0, 0.1], max: [5.1, 2.2, 0.8], collider: { shape: { type: 'box', hx: 0.05, hy: 1.1, hz: 0.35 } } };
    const open = makeSound([ajarL, ajarR]);
    expect(open.hear({ ears: [{ view: 'main', at: [0, 1.5, 0] }], sounds: [{ at: [10, 1.2, 0], ear: 0 }] })?.muffled[0]).toBe(0);
  });

  it('skips zero-muffle colliders and moving capsules for both muffling and echo, honoring overrides', () => {
    const npc: BoxBody = { id: 'npc', min: [3, 0, -0.4], max: [3.8, 1.8, 0.4], collider: { shape: { type: 'capsule', radius: 0.4, height: 1.8 } }, context: { moving: true } };
    const fence: BoxBody = { id: 'fence', min: [4, 0, -2], max: [4.05, 2, 2], collider: { shape: { type: 'box', hx: 0.025, hy: 1, hz: 2 }, muffle: 0, echo: 0.9 } };
    const sound = makeSound([npc, fence]);
    const ans = sound.hear({ ears: [{ view: 'main', at: [0, 1.5, 0] }], sounds: [{ at: [10, 1.2, 0], ear: 0 }] });
    expect(ans?.muffled[0]).toBe(0);
    expect(ans?.rooms[0]?.level).toBe(0);
    expect(ans?.rooms[0]?.hard).toBe(0);

    // Explicit muffle override on a moving capsule takes effect (flanked so sound goes through it, not around).
    const heavyNpc: BoxBody = { ...npc, collider: { shape: { type: 'capsule', radius: 0.4, height: 1.8 }, muffle: 0.6 } };
    const flankL: BoxBody = { id: 'flank-l', min: [3, 0, -6], max: [3.8, 4, -0.4], collider: { shape: { type: 'box', hx: 0.4, hy: 2, hz: 2.8 }, muffle: 1 } };
    const flankR: BoxBody = { id: 'flank-r', min: [3, 0, 0.4], max: [3.8, 4, 6], collider: { shape: { type: 'box', hx: 0.4, hy: 2, hz: 2.8 }, muffle: 1 } };
    const heavy = makeSound([heavyNpc, flankL, flankR]);
    expect(heavy.hear({ ears: [{ view: 'main', at: [0, 1.5, 0] }], sounds: [{ at: [10, 1.2, 0], ear: 0 }] })?.muffled[0]).toBeCloseTo(0.6, 1);
  });

  it('uses per-collider echo when muffle > 0, otherwise falls back to OBJECT_ACOUSTICS.echo', () => {
    const boxAt = (id: string, min: readonly [number, number, number], max: readonly [number, number, number], echo?: number): BoxBody => ({
      id,
      min,
      max,
      collider: { shape: { type: 'box', hx: (max[0] - min[0]) / 2, hy: (max[1] - min[1]) / 2, hz: (max[2] - min[2]) / 2 }, muffle: 0.5, ...(echo !== undefined ? { echo } : {}) },
    });
    const room = (echo?: number): BoxBody[] => [
      boxAt('l', [-3, -1, -3], [-2.5, 4, 3], echo),
      boxAt('r', [2.5, -1, -3], [3, 4, 3], echo),
      boxAt('f', [-3, -1, 2.5], [3, 4, 3], echo),
      boxAt('b', [-3, -1, -3], [3, 4, -2.5], echo),
      boxAt('ceil', [-3, 3.5, -3], [3, 4, 3], echo),
      boxAt('fl', [-3, -1, -3], [3, -0.5, 3], echo),
    ];
    const bright = makeSound(room(0.95)).hear({ ears: [{ view: 'main', at: [0, 1.5, 0] }], sounds: [] });
    const plain = makeSound(room(undefined)).hear({ ears: [{ view: 'main', at: [0, 1.5, 0] }], sounds: [] });
    expect(bright?.rooms[0]?.hard).toBeCloseTo(0.95, 2);
    expect(plain?.rooms[0]?.hard).toBeCloseTo(OBJECT_ACOUSTICS.echo, 2);
  });

  it('applies lower default muffle to small/low colliders', () => {
    const chair: BoxBody = { id: 'chair', min: [5, 0, -2], max: [5.5, 0.9, 2], collider: { shape: { type: 'box', hx: 0.25, hy: 0.45, hz: 2 } } };
    const ans = makeSound([chair]).hear({ ears: [{ view: 'main', at: [0, 0.5, 0] }], sounds: [{ at: [10, 0.2, 0], ear: 0 }] });
    expect(ans?.muffled[0]).toBeCloseTo(SMALL_OBJECT_MUFFLE, 2);
  });
});
