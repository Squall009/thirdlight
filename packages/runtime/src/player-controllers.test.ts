/** What a player's animators are told about how its character goes about. */
import type { EntityV3 } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import type { Steering } from './character-moves';
import { PlayerControllers } from './player-controllers';

const HZ = 120;
/** It goes ahead at 2 m/s and wants to go on like that. */
const AHEAD: Steering = { vx: 0, vz: 2, toX: 0, toZ: 2, acceleration: 40, deceleration: 12, turn: 0, turnSpeed: 9 };

function controllers(): PlayerControllers {
  const hero = { id: 'hero', name: 'Hero', components: { transform: { position: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, controller: {} } } as unknown as EntityV3;
  return new PlayerControllers(
    {
      hz: HZ,
      settings: { gravity_y: -19.62, run_speed: 4, jump_velocity: 7, max_fall_speed: -30, max_slope_climb_deg: 45, min_slope_slide_deg: 30 },
      physics3d: undefined,
      curr: () => new Map(),
      currentPhase: () => undefined,
      carry3D: () => [0, 0, 0],
      ride3D: () => [0, 0, 0],
      flushCollision: () => {},
      countStep: () => {},
      status3D: () => ({ stance: 'stand', yaw: 0 }),
      steering3D: () => AHEAD,
      resized: () => {},
      placed: () => {},
    },
    ['hero'],
    [hero],
  );
}

describe('how a player goes about', () => {
  it('is where the input takes it', () => {
    expect(controllers().going('hero').steering).toMatchObject({ vz: 2, toZ: 2, pushed: false });
  });

  it('is off its stride after a push for as long as it needs to brake what the push gave it', () => {
    const c = controllers();
    c.addImpulse('hero', [1.6, 0, 0]);
    let steps = 0;
    for (c.clearImpulses(); c.going('hero').steering!.pushed === true; c.clearImpulses()) steps += 1;
    // From 1.6 to 0.4 m/s at 12 m/s².
    expect(steps / HZ).toBeCloseTo(0.1, 1);
  });

  it('keeps its stride when somebody brushes past', () => {
    const c = controllers();
    c.addImpulse('hero', [0.3, 0, 0]);
    c.clearImpulses();
    expect(c.going('hero').steering!.pushed).toBe(false);
  });

  it('is told by the way its object goes when another machine moves it: what its input was here says nothing', () => {
    const c = controllers();
    c.setDriven('hero', false);
    expect(c.going('hero').steering).toBeNull();
    c.setDriven('hero', true);
    expect(c.going('hero').steering).toMatchObject({ toZ: 2 });
  });
});
