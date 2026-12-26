/**
 * The client's crowd as counts, in a real runtime: 500 networked characters
 * (a prefab with `netObject`, `netTransform`, a model and a locomotion
 * animator) spawned by the server's batch, then each given a path of its
 * own on the server's clock in one typed batch.
 *
 * - All 500 come in within the steps the spawn budget gives and take a row.
 * - While the paths run, every one of the 500 moves at every step, stands on
 *   its own path's line, and its animator reads `moving` at the path's speed:
 *   from the first step on where the view is near, and within a quarter of a
 *   second for the hundred who are a kilometre away.
 * - Once the paths have ended all 500 stand at their last points.
 *
 * What it costs to draw them is a browser's measurement (none here); the
 * motion as seen is unverified until someone looks.
 */
import { describe, expect, it } from 'vitest';

import { frameSliceMs } from '@thirdlight/shared';
import { SPAWN_COST_MS } from '@thirdlight/runtime';

import { startNet, T } from './net-objects-harness';

type Any = any;
const CROWD = 500;
/** So many of them stand near the view. */
const NEAR = 400;
const OFFSET = 7_654_321.5;
const SPEED = 1.5;
/** Each character walks 3 m along +x from its own start on a grid, 25 in a row. */
const LEG_M = 3;
const startOf = (i: number): [number, number, number] => [(i % 25) * 2, 0, Math.floor(i / 25) * 2 + (i < NEAR ? 0 : 1000)];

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
const CHARACTER = {
  prefabId: 'townsfolk',
  displayName: 'townsfolk',
  createdRevision: 1,
  entityCount: 1,
  depth: 1,
  entities: [{ localId: 'townsfolk-root', components: { transform: T([0, 0, 0]), netObject: { space: 'game', netId: 0 }, netTransform: { ground: false }, model: { asset: { assetId: 'asset-0001' } }, animator: { controller: 'loco' } } }],
};

describe('the crowd: 500 networked characters on paths', () => {
  it('spawns 500, moves every one at every step along its own path with its animator fed, and stands them at their ends', { timeout: 120_000 }, () => {
    let order: ((ctx: Any, now: number) => unknown) | null = null;
    let got: unknown = null;
    const h = startNet([], OFFSET, (ctx, now) => {
      if (order !== null) got = order(ctx, now);
      order = null;
    }, undefined, { prefabs: [CHARACTER], animators: [LOCO] });
    try {
      const rt = h.rt;
      for (let i = 0; i < 4; i++) h.tick();
      const ids = Uint32Array.from({ length: CROWD }, (_, i) => i + 1);
      const positions = new Float32Array(3 * CROWD);
      for (let i = 0; i < CROWD; i++) positions.set(startOf(i), 3 * i);
      order = (ctx) => ctx.net.objects.spawn('game', { prefab: 'townsfolk', ids, positions });
      h.tick();
      expect(got).toBe(CROWD);
      const perStep = Math.floor(frameSliceMs('netSpawn') / SPAWN_COST_MS + 1e-9);
      for (let k = 0; k < Math.ceil(CROWD / perStep); k++) h.tick();
      expect(rt.net.objects.counts()).toMatchObject({ rows: CROWD, moving: CROWD, queued: 0 });
      const entity = Array.from(ids, (n) => rt.net.objects.api.find('game', n) as string);
      expect(new Set(entity).size).toBe(CROWD);

      // Every path starts 100 ms of server time from now, in one batch.
      let start = 0;
      order = (ctx, now) => {
        start = now + OFFSET + 100;
        const points = new Float64Array(6 * CROWD);
        for (let i = 0; i < CROWD; i++) {
          const [x, y, z] = startOf(i);
          points.set([x, y, z, x + LEG_M, y, z], 6 * i);
        }
        return ctx.net.objects.paths('game', { ids, starts: new Float64Array(CROWD).fill(start), speeds: new Float64Array(CROWD).fill(SPEED), counts: new Uint32Array(CROWD).fill(2), points });
      };
      h.tick();
      expect(got).toBe(CROWD);

      const walkMs = (LEG_M / SPEED) * 1000;
      let prev = entity.map((id) => h.transform(id).position);
      let walkingSteps = 0;
      let movedAll = 0;
      for (let s = 0; s < 360; s++) {
        h.tick();
        const t = h.server();
        const now = entity.map((id) => h.transform(id).position);
        // A whole step inside every walk: all 500 moved, each on its own line, each animator walking.
        if (t - 1000 / 120 > start && t < start + walkMs) {
          walkingSteps += 1;
          let moved = 0;
          let fed = 0;
          const toldFar = t > start + 250 + 1000 / 120;
          for (let i = 0; i < CROWD; i++) {
            const [x0, , z0] = startOf(i);
            const p = now[i]!;
            if (p[0]! > prev[i]![0]!) moved += 1;
            expect(p[2]).toBeCloseTo(z0, 9);
            expect(p[0]! - x0).toBeCloseTo(((t - start) / 1000) * SPEED, 6);
            const m = rt.animators.machine(entity[i]!);
            if ((i < NEAR || toldFar) && m.get('moving') === true && Math.abs((m.get('speed') as number) - SPEED) < 1e-9) fed += 1;
          }
          expect([moved, fed]).toEqual([CROWD, toldFar ? CROWD : NEAR]);
          movedAll += 1;
        }
        prev = now;
      }
      expect(walkingSteps).toBeGreaterThan(200);
      expect(movedAll).toBe(walkingSteps);
      // All of them at their ends, standing.
      for (let i = 0; i < CROWD; i++) {
        const [x0, y0, z0] = startOf(i);
        expect(h.transform(entity[i]!).position).toEqual([x0 + LEG_M, y0, z0]);
        expect(rt.animators.machine(entity[i]!).get('moving')).toBe(false);
      }
      expect((rt.getDiagnostics().diagnostics.errors as Any[]).filter((e) => e.code === 'module_error')).toEqual([]);
    } finally {
      h.dispose();
    }
  });
});
