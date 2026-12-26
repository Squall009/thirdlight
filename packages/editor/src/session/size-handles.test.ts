/**
 * The player's capsule outline and "Fit to model" (pure
 * geometry). Dragging sizes is the handle system (`handles.ts`,
 * tested against the real descriptors in `tests/integration/m15-handles`).
 */
import { describe, expect, it } from 'vitest';

import type { ProjectedEntity } from './projection';
import { capsuleDistance, capsuleShapeOf, fitCapsule, fitToModel, outlinePoints, SNAP_SIZE_M } from './size-handles';

const entity = (over: Partial<ProjectedEntity>): ProjectedEntity => ({
  id: 'e-0001',
  name: 'E',
  parentId: null,
  kind: 'entity',
  active: true,
  visible: true,
  locked: false,
  static: false,
  keepLoaded: false,
  tags: 0,
  position: [2, 1, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
  components: {},
  ...over,
});

describe('the capsule outline', () => {
  it('the default capsule sits centred on the player; a stored one follows its offset', () => {
    expect(capsuleShapeOf(entity({}))).toBeNull();
    expect(capsuleShapeOf(entity({ controller: true }))).toMatchObject({ kind: 'capsule', center: { x: 2, y: 1 }, half: { x: 0.3, y: 0.9 } });
    expect(capsuleShapeOf(entity({ controller: true, capsule: { radius: 0.25, height: 1, offset: [0.1, 0.5] } }))!.center).toEqual({ x: 2.1, y: 1.5 });
    expect(SNAP_SIZE_M).toBe(0.05);
  });

  it('a circle outline is closed', () => {
    const pts = outlinePoints({ kind: 'circle', center: { x: 2, y: 1 }, half: { x: 1, y: 1 } }, 12);
    expect(pts[0]).toEqual(pts[pts.length - 1]);
    for (const p of pts) expect(Math.hypot(p.x - 2, p.y - 1)).toBeCloseTo(1, 9);
  });

  it('fits a capsule to a model bounding box (feet at its lowest point)', () => {
    expect(fitCapsule({ min: [-0.3, 0, -0.2], max: [0.3, 1.1, 0.25] })).toEqual({ radius: 0.225, height: 1.1, offset: [0, 0.55] });
    // A model hanging below the origin (origin at the hips) and a very wide one.
    expect(fitCapsule({ min: [-2, -0.5, -2], max: [2, 0.5, 2] })).toEqual({ radius: 0.5, height: 1, offset: [0, 0] });
    // Lower than wide, and an odd number of millimetres high: never wider than high.
    expect(fitCapsule({ min: [-1, 0, -1], max: [1, 0.283, 1] })).toEqual({ radius: 0.141, height: 0.283, offset: [0, 0.142] });
    expect(fitCapsule({ min: [0, 0, 0], max: [0, 1, 1] })).toBeNull();
  });

  it('fits somebody who can be bumped into as a player, and somebody long along their length', () => {
    const man = { min: [-0.3, 0, -0.2], max: [0.3, 1.6, 0.25] };
    expect(fitToModel('controller', man)).toEqual({ capsule: fitCapsule(man) });
    // A length it had goes: a man is as long as he is wide.
    expect(fitToModel('characterBody', man)).toEqual({ capsule: fitCapsule(man), length: null });
    // A cow with its origin between its front feet: 0.7 m wide, 2.4 m long, its middle 0.8 m behind them.
    expect(fitToModel('characterBody', { min: [-0.35, 0, -2], max: [0.35, 1.5, 0.4] })).toEqual({ capsule: { radius: 0.35, height: 1.5, offset: [0, 0.75, -0.8] }, length: 2.4 });
    // With the arms out, 0.28 m from back to front: the shoulders count, not the arms and not the chest.
    expect(fitToModel('characterBody', { min: [-0.85, 0, -0.14], max: [0.85, 1.8, 0.14] })).toEqual({ capsule: { radius: 0.225, height: 1.8, offset: [0, 0.9] }, length: null });
    // A turtle: as high as it is wide, so that nobody walks into its sides.
    expect(fitToModel('characterBody', { min: [-0.3, 0, -0.4], max: [0.3, 0.3, 0.4] })).toEqual({ capsule: { radius: 0.3, height: 0.6, offset: [0, 0.3] }, length: null });
    expect(fitToModel('characterBody', { min: [0, 0, 0], max: [0, 1, 1] })).toBeNull();
    expect(fitToModel('controller', { min: [0, 0, 0], max: [0, 1, 1] })).toBeNull();
  });

  it('measures the distance to a capsule outline', () => {
    const cap = capsuleShapeOf(entity({ controller: true }))!;
    expect(capsuleDistance(cap, { x: 2, y: 1 })).toBeCloseTo(-0.3, 9);
    expect(capsuleDistance(cap, { x: 2.3, y: 1.2 })).toBeCloseTo(0, 9);
    expect(capsuleDistance(cap, { x: 2, y: 2.4 })).toBeCloseTo(0.5, 9);
  });
});
