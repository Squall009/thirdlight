/**
 * Bulk spawn, despawn and the pool of networked copies
 * (`ctx.net.objects.spawn` / `despawn`), in a real runtime.
 *
 * - 400 copies asked for in one step come in over the steps the `netSpawn`
 *   slice pays for (its milliseconds over `SPAWN_COST_MS` a copy): after k
 *   boundaries exactly min(400, k × that) are alive, all of them at the step
 *   count the budget's arithmetic gives, each at its start position and yaw,
 *   found by its network id.
 * - 100 despawned leave the table at once and wait in their prefab's pool,
 *   switched off; 100 new ids take them from the pool (no new object made),
 *   placed where asked.
 * - Copies of a prefab with a script take their own property values and are
 *   destroyed when despawned (never pooled).
 * - Despawning the whole space (a map change) returns the game's object count
 *   to its start, twice over: nothing is left behind.
 */
import { describe, expect, it } from 'vitest';

import { frameSliceMs } from '@thirdlight/shared';
import { SPAWN_COST_MS } from '@thirdlight/runtime';

import { startNet, T } from './net-objects-harness';

type Any = any;
const COPIES = 400;
const NET = { space: 'game', netId: 0 };
const prefab = (prefabId: string, components: Any) => ({ prefabId, displayName: prefabId, createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: `${prefabId}-root`, components: { transform: T([0, 0, 0]), netObject: NET, ...components } }] });
const PREFABS = [
  prefab('walker', { box: { size: [0.5, 1.8, 0.5], material: { color: '#88aa66' } }, netTransform: { ground: false } }),
  prefab('mob', { box: { size: [1, 1, 1], material: { color: '#aa4444' } }, behavior: { behaviorId: 'mob', values: { hp: 1 } } }),
];

describe('bulk spawn, despawn and the pool (ctx.net.objects)', () => {
  it('releases a queued crowd within the budget\'s steps, reuses its pool, and leaves nothing after a map change', { timeout: 60_000 }, () => {
    // What the script does this step; what it got back (asserted outside the script: a throw there would only switch it off).
    let order: ((ctx: Any) => unknown) | null = null;
    let got: unknown = null;
    const h = startNet([], 1000, (ctx) => {
      if (order !== null) got = order(ctx);
      order = null;
    }, undefined, { prefabs: PREFABS, behaviors: [{ id: 'mob', properties: [{ key: 'hp', label: 'HP', type: 'number', default: 1, min: 0, max: 100, step: 1 }] }] });
    try {
      const rt = h.rt;
      const scriptErrors = (): unknown[] => (rt.getDiagnostics().diagnostics.errors ?? []).filter((e: Any) => e.code === 'module_error');
      const counts = (): Any => rt.net.objects.counts();
      const objects = (): number => rt.sim.order.length;
      const find = (netId: number): string | null => rt.net.objects.api.find('game', netId);
      for (let i = 0; i < 4; i++) h.tick();
      const start = objects();
      const serial = rt.entities.spawnRequests.serial as number;

      // The budget's arithmetic: copies a step, and the steps 400 take.
      const perStep = Math.floor(frameSliceMs('netSpawn') / SPAWN_COST_MS + 1e-9);
      const steps = Math.ceil(COPIES / perStep);
      expect([perStep, steps]).toEqual([20, 20]);

      const crowd = (from: number, n: number) => {
        const ids = new Uint32Array(n);
        const positions = new Float32Array(3 * n);
        const yaws = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          ids[i] = from + i;
          positions.set([i, 0, -i], 3 * i);
          yaws[i] = (i % 7) * 0.5;
        }
        return { prefab: 'walker', ids, positions, yaws };
      };
      const spawnCrowd = (from: number): void => {
        order = (ctx) => ctx.net.objects.spawn('game', crowd(from, COPIES));
        h.tick();
        expect(got).toBe(COPIES);
        expect(counts()).toMatchObject({ rows: 0, queued: COPIES });
        for (let k = 1; k <= steps; k++) {
          h.tick();
          const alive = Math.min(COPIES, k * perStep);
          expect(counts()).toMatchObject({ rows: alive, queued: COPIES - alive });
          expect(objects()).toBe(start + alive);
        }
      };

      spawnCrowd(1);
      // Each at its start position and yaw, found by its id.
      const last = find(COPIES)!;
      expect(h.transform(last).position).toEqual([COPIES - 1, 0, -(COPIES - 1)]);
      const yaw = ((COPIES - 1) % 7) * 0.5;
      expect(h.transform(last).rotation[1]).toBeCloseTo(Math.sin(Math.fround(yaw) / 2), 6);

      // 100 despawned: out of the table now, pooled (switched off) at the boundary.
      const gone = Array.from({ length: 100 }, (_, i) => find(i + 1)!);
      order = (ctx) => [ctx.net.objects.despawn('game', Uint32Array.from({ length: 100 }, (_, i) => i + 1)), ctx.net.objects.find('game', 1)];
      h.tick();
      expect(got).toEqual([100, null]);
      h.tick();
      expect(counts()).toMatchObject({ rows: COPIES - 100, pooled: 100 });
      expect(objects()).toBe(start + COPIES);
      expect(gone.every((id) => rt.entityAccess.inactive().has(id))).toBe(true);

      // 100 new ids take the pooled copies: no new object, placed where asked, switched on.
      order = (ctx) => ctx.net.objects.spawn('game', crowd(1001, 100));
      h.tick();
      expect(got).toBe(100);
      for (let k = 0; k < Math.ceil(100 / perStep); k++) h.tick();
      expect(counts()).toMatchObject({ rows: COPIES, pooled: 0, queued: 0 });
      expect(rt.entities.spawnRequests.serial).toBe(serial + COPIES);
      expect(new Set(Array.from({ length: 100 }, (_, i) => find(1001 + i)))).toEqual(new Set(gone));
      expect(h.transform(find(1100)!).position).toEqual([99, 0, -99]);
      expect(gone.some((id) => rt.entityAccess.inactive().has(id))).toBe(false);

      // Copies with a script take their own values and are destroyed when despawned.
      order = (ctx) => ctx.net.objects.spawn('game', { prefab: 'mob', ids: [5001, 5002, 5003], positions: [0, 0, 5, 1, 0, 5, 2, 0, 5], properties: [{ hp: 5 }, { hp: 6 }, null] });
      h.tick();
      expect(got).toBe(3);
      h.tick();
      const hp = [5001, 5002, 5003].map((id) => rt.entities.spawned.get(find(id)).components.behavior.values.hp);
      expect(hp).toEqual([5, 6, 1]);
      order = (ctx) => ctx.net.objects.despawn('game', [5001]);
      h.tick();
      h.tick();
      expect(counts()).toMatchObject({ rows: COPIES + 2, pooled: 0 });
      expect(objects()).toBe(start + COPIES + 2);

      // A map change: the whole space goes, with a few copies still pooled and some still queued.
      const mapChange = (): void => {
        const pooledIds = Uint32Array.from({ length: 10 }, (_, i) => (rt.net.objects.api.find('game', 1001) !== null ? 1001 : 1) + i);
        order = (ctx) => ctx.net.objects.despawn('game', pooledIds);
        h.tick();
        h.tick();
        expect(counts().pooled).toBe(10);
        const live = counts().rows as number;
        order = (ctx) => [ctx.net.objects.spawn('game', crowd(9001, 50)), ctx.net.objects.despawn('game')];
        h.tick();
        expect(got).toEqual([50, live + 10 + 50]);
        h.tick();
        expect(counts()).toEqual({ rows: 0, moving: 0, queued: 0, pooled: 0 });
        expect(objects()).toBe(start);
        expect(rt.entities.spawned.size).toBe(0);
      };
      mapChange();
      // And again: a second crowd and a second map change leave the count where it started.
      spawnCrowd(1);
      mapChange();
      expect(scriptErrors()).toEqual([]);
      expect(Object.keys(rt.getDiagnostics().diagnostics)).toContain('errors');
    } finally {
      h.dispose();
    }
  });
});
