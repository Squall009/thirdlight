/**
 * The collision bound on the Rapier 3D port (real WASM): a character
 * standing still a few millimetres inside a cliff's face (the solver
 * answers with a push out of 12–15 mm where nothing was asked) never ends
 * the step: each move is cut back to the bound, counted, and the largest
 * names the character's collider and the amounts; the character works its
 * way out a bound a step and then stands still with no further overrun.
 */
import { describe, expect, it } from 'vitest';

import { createPhysicsPort3D } from './index';
import { boundedMove } from './move-bound3d';

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

describe('a correction past the collision bound', () => {
  it('is cut back to the bound, counted and named, and the run goes on', async () => {
    const made = await createPhysicsPort3D({
      character: { position: { x: -0.295, y: 3, z: 0 }, radius: 0.3, halfHeight: 0.5, offset: { x: 0, y: 0, z: 0 } },
      statics: [{ entityId: 'cliff', shape: { type: 'box', hx: 1, hy: 5, hz: 2 }, position: { x: 1, y: 0, z: 0 }, rotation: IDENTITY }],
      solver: { hz: 60, gravityY: -9.81 },
      controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: 0.8, minSlopeSlideRad: 0.9, autostep: false },
    });
    if (!made.ok) throw new Error(made.error.message);
    const port = made.port;
    const moves: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      port.stageCharacterMove({ x: 0, y: 0, z: 0 });
      const r = port.step();
      moves.push(Math.hypot(r.applied.x, r.applied.y, r.applied.z));
    }
    const d = port.diagnostics!();
    // The first answer pushed it 15 mm out; every move applied stayed within the 1 mm the bound allows a still character.
    expect(Math.max(...moves)).toBeLessThanOrEqual(0.001 + 1e-9);
    expect(d.boundOverrunCount).toBeGreaterThan(0);
    expect(d.largestBoundOverrun).toMatchObject({ entityId: 'cliff', requested: { x: 0, y: 0, z: 0 }, allowance: 0.001 });
    expect(d.largestBoundOverrun!.excess).toBeGreaterThan(0.01);
    expect(d.largestBoundOverrun!.characterId).toBeUndefined();
    // Out of the face by then (its start was 5 mm in, the skin 10 mm): it stands still, and the count stopped growing.
    const count = d.boundOverrunCount!;
    expect(moves.slice(-5).every((m) => m < 1e-6)).toBe(true);
    port.stageCharacterMove({ x: 0, y: 0, z: 0 });
    port.step();
    expect(port.diagnostics!().boundOverrunCount).toBe(count);
    port.dispose();
  });

  it('cuts a move back along its own direction and keeps a locked plane\'s depth', () => {
    expect(boundedMove({ x: 0.03, y: 0, z: 0 }, { x: 0.03, y: -0.01, z: 0 }, 0.02, null)).toBeNull();
    const cut = boundedMove({ x: 0, y: 0, z: 0 }, { x: 0.003, y: 0.004, z: 0 }, 0.001, null)!;
    expect(cut.excess).toBeCloseTo(0.004, 12);
    expect(cut.movement.x).toBeCloseTo(0.0006, 12);
    expect(cut.movement.y).toBeCloseTo(0.0008, 12);
    const planed = boundedMove({ x: 0, y: 0, z: 0 }, { x: 0.003, y: 0, z: 0.002 }, 0.001, { axis: 'z', origin: 0 })!;
    expect(planed.movement.z).toBe(0.002);
    expect(planed.movement.x).toBeCloseTo(0.003 / Math.hypot(0.003, 0.002) * 0.001, 12);
  });
});
