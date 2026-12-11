/**
 * A networked object's animator feed and its collider (`netTransform`), in a
 * real runtime with the Rapier backend.
 *
 * - The walker follows a server's path at 3 m/s: its animator and its model
 *   child's get `speed` = 3 and `moving` = true at every step it walks, and 0 /
 *   false once it has arrived; an object whose transform names no parameters
 *   ("") keeps its animator's defaults.
 * - Its box collider becomes a kinematic body the engine poses: a script's ray
 *   straight down through where it stands hits it at every step it walks, the
 *   place it left is empty, and physics (gravity included) never moves it: its
 *   height is the path's at every step.
 */
import { describe, expect, it } from 'vitest';

import { createPhysicsPort3D } from '@thirdlight/physics-rapier';
import { physics3DConfigOf } from '@thirdlight/runtime';

import { SETTINGS, startNet, T } from './net-objects-harness';

type Any = any;
const OFFSET = 52_000.25;
const SPEED = 3;
const FROM = -10;
const TO = 10;
const Y = 1;

const clip = (id: string) => ({ id: `st-${id}`, name: id, motion: { kind: 'clip', clip: { assetId: 'asset-0001', clip: id, duration: 1 } }, speed: 1, loop: true });
const LOCO = {
  controllerId: 'loco',
  name: 'Locomotion',
  parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'moving', type: 'bool', default: false }],
  states: [clip('idle'), clip('walk')],
  transitions: [{ from: 'st-idle', to: 'st-walk', conditions: [{ parameter: 'moving', op: 'true' }], duration: 0 }],
  entry: 'st-idle',
  events: [],
};

describe('animator feed and picking (netTransform)', () => {
  it('feeds the path\'s speed to its animators, and a ray picks it where it walks while physics never moves it', { timeout: 60_000 }, async () => {
    const box = { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } };
    const model = { asset: { assetId: 'asset-0001' } };
    const entities = [
      { id: 'walker', components: { transform: T([FROM, Y, 0]), netObject: { space: 'game', netId: 1 }, netTransform: { ground: false }, collider: box, model, animator: { controller: 'loco' } } },
      { id: 'walker-model', parentId: 'walker', components: { transform: T([0, 0, 0]), model, animator: { controller: 'loco' } } },
      { id: 'mute', components: { transform: T([FROM, Y, 6]), netObject: { space: 'game', netId: 2 }, netTransform: { ground: false, speedParam: '', movingParam: '' }, model, animator: { controller: 'loco' } } },
    ];
    const physics = await createPhysicsPort3D(physics3DConfigOf(entities, SETTINGS, { required: true })!);
    if (!physics.ok) throw new Error(JSON.stringify(physics.error));
    let start: number | null = null;
    let lastX = FROM;
    const hits: { x: number; hit: string | null; left: string | null }[] = [];
    const h = startNet(entities, OFFSET, (ctx, now) => {
      // The walk starts half a second after the first sample.
      if (start === null) {
        start = now + OFFSET + 500;
        const ids = Uint32Array.of(1, 2);
        const points = Float64Array.of(FROM, Y, 0, TO, Y, 0, FROM, Y, 6, TO, Y, 6);
        expect(ctx.net.objects.paths('game', { ids, starts: Float64Array.of(start, start), speeds: Float64Array.of(SPEED, SPEED), counts: Uint32Array.of(2, 2), points })).toBe(2);
      }
      // Where the last step left it: a ray down through it, and one through the place it started from.
      const x = lastX;
      const down = (px: number): string | null => (ctx.physics.raycast3d([px, Y + 5, 0], [0, -1, 0], 10) as Any)?.entityId ?? null;
      hits.push({ x, hit: down(x), left: x > FROM + 2 ? down(FROM) : null });
    }, undefined, { animators: [LOCO], physics3d: physics.port });
    try {
      const machines = (id: string): Any => h.rt.animators.machine(id);
      let walked = 0;
      let after = 0;
      const total = ((TO - FROM) / SPEED) * 1000;
      for (let i = 0; i < 1200; i++) {
        h.tick();
        if (start === null) continue;
        const t = h.server();
        const x = h.transform('walker').position;
        lastX = x[0]!;
        // Physics never moves it: the path's height, at every step.
        expect(x[1]).toBe(Y);
        const speed = machines('walker').get('speed');
        const moving = machines('walker').get('moving');
        expect(machines('walker-model').get('speed')).toBe(speed);
        expect(machines('walker-model').get('moving')).toBe(moving);
        expect([machines('mute').get('speed'), machines('mute').get('moving')]).toEqual([0, false]);
        // A whole step inside the walk: the path's speed; past its end: standing.
        if (t - 1000 / 120 > start && t < start + total) {
          expect(speed).toBeCloseTo(SPEED, 9);
          expect(moving).toBe(true);
          walked += 1;
        } else if (t > start + total + 1000 / 120) {
          expect([speed, moving]).toEqual([0, false]);
          after += 1;
        }
      }
      expect(walked).toBeGreaterThan(700);
      expect(after).toBeGreaterThan(100);
      // The collider is where the object is drawn: every ray down through it found it, the start was left empty.
      const along = hits.filter((r) => r.x > FROM + 2);
      expect(along.length).toBeGreaterThan(500);
      expect(along.every((r) => r.hit === 'walker')).toBe(true);
      expect(along.every((r) => r.left === null)).toBe(true);
      expect(hits.at(-1)!.x).toBeCloseTo(TO, 6);
      // The script's own checks held (a throw there would only have switched it off).
      expect((h.rt.getDiagnostics().diagnostics.errors as Any[]).filter((e) => e.code === 'module_error')).toEqual([]);
    } finally {
      h.dispose();
    }
  });
});
