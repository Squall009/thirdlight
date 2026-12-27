/**
 * Loose objects in the fluids of a running game (the lake and the river of fluid-kit.ts): the physics, the streamed
 * world and the script's view of both at once. What a fluid does to a body by itself is physics-rapier's
 * `fluids3d.test.ts`.
 *
 * - Dropped into the lake, light ones float as deep as their weight asks for and heavy ones lie on the bed, each with
 *   one fluid event and one splash; at rest they lie still, looked at a few times a second, until the water under them
 *   goes.
 * - The river carries them as fast as it flows, and the bank holds them; they leave a wake where it runs past them.
 * - In a gale they go up and down with the waves a script reads. Far from the player they come to lie on them after a
 *   while and cost nothing, and go on when the player comes.
 * - A character stands on a raft without swimming, and drifts along with it.
 * - A saved game has them where they drifted, moving as they did.
 * Counts and places, never times.
 */
import type { EffectRequest, SaveRequest, WaterAt } from '@thirdlight/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RuntimeWater } from '../../packages/runtime/src/runtime-water';
import { fluidGames, GALE, HZ, STAND_Y, T, type Any, type Game } from './fluid-kit';

const game = fluidGames('fluid-bodies');

const box = (id: string, at: number[], [hx, hy, hz]: [number, number, number], mass: number, more: Record<string, unknown> = {}): Any => ({
  id,
  components: { transform: T(at), collider: { shape: { type: 'box', hx, hy, hz } }, physicsBody: { mass }, ...more },
});
const placeOf = (g: Game, id: string): number[] => {
  const p = [0, 0, 0];
  if (!g.rt.readInterpolated!(id, p, [0, 0, 0, 1], [1, 1, 1])) throw new Error(`no ${id}`);
  return p;
};
/** The ground under all of them is loaded: until it is, a body waits where it is. */
const released = async (g: Game, ...ids: string[]): Promise<void> => {
  while (await g.inStep((ctx) => ids.some((id) => ctx.physics.isSuspended(id)))) await g.steps(1);
};
/** The world is loaded, and the bodies are where they start: a river took them along meanwhile. */
const ready = async (g: Game, starts: Record<string, readonly number[]>): Promise<void> => {
  await g.ready();
  await released(g, ...Object.keys(starts));
  await g.inStep((ctx) => {
    for (const [id, at] of Object.entries(starts)) expect(id === 'player' ? ctx.character.place(at) : ctx.body.place(id, at) && ctx.body.setVelocity(id, [0, 0, 0], [0, 0, 0])).toBe(true);
  });
};
const events = (g: Game, id: string): string[] => g.water.filter((e) => e.entity === id).map((e) => e.type);
const plays = (g: Game, kind: string): (EffectRequest & { taken: number })[] => g.fx.filter((r) => r.op === 'play' && r.fluid?.kind === kind);
const splashes = (g: Game, near: (x: number) => boolean): EffectRequest[] => plays(g, 'splash').filter((r) => near(r.position[0]!));
/** How often the water is looked up for a loose body from now on. */
const looks = (id: string): { count(): number } => {
  const seen = vi.spyOn(RuntimeWater.prototype, 'seen');
  return { count: () => seen.mock.calls.filter((c) => c[0] === id).length };
};
afterEach(() => void vi.restoreAllMocks());

describe('loose objects in the water', () => {
  it('float as deep as their weight asks for or lie on the bed, go in once, and go down with the water', { timeout: 120_000 }, async () => {
    const g = await game([-2, STAND_Y, 5], {}, undefined, [
      box('crate', [4, 1, 2], [0.35, 0.35, 0.35], 100),
      box('stone', [8, 1, -2], [0.15, 0.15, 0.15], 100),
    ]);
    try {
      await g.ready();
      await released(g, 'crate', 'stone');
      await g.steps(420);
      const crate = placeOf(g, 'crate');
      const stone = placeOf(g, 'stone');
      // 100 kg over 0.49 m² are 20.4 cm of water: 14.6 cm of its half height show over the surface at −0.5 m.
      expect(crate[1]).toBeCloseTo(-0.5 + 0.35 - 100 / (1000 * 0.49), 2);
      expect(stone[1]).toBeCloseTo(-5 + 0.15, 1);
      expect(events(g, 'crate')).toEqual(['fluidEnter']);
      expect(events(g, 'stone')).toEqual(['fluidEnter']);
      expect(splashes(g, (x) => x < 6)).toHaveLength(1);
      expect(splashes(g, (x) => x > 6)).toHaveLength(1);
      // At rest: exactly where they were a second ago, and the water looked at four times.
      const look = looks('crate');
      await g.steps(HZ);
      expect(placeOf(g, 'crate')).toEqual(crate);
      expect(placeOf(g, 'stone')).toEqual(stone);
      expect(look.count()).toBe(4);
      // The lake's upper two metres gone: the crate that lay still falls after them and floats again.
      const dug = await g.inStep((ctx) => ctx.voxels.dig({ min: [0.25, -2.25, -5.75], max: [11.75, -0.75, 5.75] }));
      expect(dug, JSON.stringify(dug)).toMatchObject({ ok: true });
      await g.steps(420);
      const level = (await g.inStep((ctx) => ctx.water.at(placeOf(g, 'crate')[0], -2, placeOf(g, 'crate')[2]) as WaterAt)).stillY;
      expect(level).toBeLessThan(-1.5);
      expect(placeOf(g, 'crate')[1]).toBeCloseTo(level + 0.146, 1);
    } finally {
      g.dispose();
    }
  });

  it('go down the river as fast as it flows until the bank holds them, with a wake only where it runs past them', { timeout: 120_000 }, async () => {
    const from = [-17, -0.3, 0];
    const g = await game([-12, STAND_Y, 4], {}, undefined, [box('crate', from, [0.3, 0.3, 0.3], 60)]);
    try {
      await ready(g, { crate: from });
      const path: number[] = [];
      const wakes: number[] = [];
      for (let i = 0; i < 24; i++) {
        const before = plays(g, 'wake').length;
        await g.steps(HZ / 2);
        path.push(placeOf(g, 'crate')[0]!);
        wakes.push(plays(g, 'wake').length - before);
      }
      const speeds = path.slice(1).map((x, i) => (x - path[i]!) * 2);
      expect(Math.max(...speeds)).toBeGreaterThan(1.7);
      expect(Math.max(...speeds)).toBeLessThan(2.1);
      // Its front lies against the bank's edge at x = −4, which the streamed ground rounds off.
      const end = placeOf(g, 'crate')[0]!;
      expect(Math.abs(end - -4.3)).toBeLessThan(0.2);
      expect(Math.abs(path[path.length - 3]! - end)).toBeLessThan(0.02);
      expect(events(g, 'crate')).toEqual(['fluidEnter']);
      // As fast as the river: none. Held in it: one every quarter of a second.
      expect(Math.min(...wakes)).toBe(0);
      expect(wakes.slice(-2)).toEqual([2, 2]);
    } finally {
      g.dispose();
    }
  });

  it('go up and down with the waves a script reads', { timeout: 120_000 }, async () => {
    const starts = { crate: [2, -0.35, 3.5], raft: [3, -0.45, -3.5] };
    const g = await game([-2, STAND_Y, 5], {}, undefined, [box('crate', starts.crate, [0.35, 0.35, 0.35], 100), box('raft', starts.raft, [1.2, 0.15, 1.2], 450)]);
    try {
      g.wind.value = GALE;
      const waves: number[] = [];
      const crate: number[] = [];
      const raft: number[] = [];
      // The gale drives them over the lake: they start anew at the near side before the far bank stops them.
      for (let round = 0; round < 3; round++) {
        await ready(g, starts);
        await g.steps(HZ);
        for (let i = 0; i < 14; i++) {
          await g.steps(6);
          const [c, r] = [placeOf(g, 'crate'), placeOf(g, 'raft')];
          const surface = (x: number, z: number): ((ctx: Any) => number) => (ctx) => ctx.water.at(x, -0.5, z).surfaceY;
          waves.push(await g.inStep(surface(c[0]!, c[2]!)));
          crate.push(c[1]! - waves.at(-1)!);
          // The raft lies on the waves under all of it.
          const under = await g.inStep((ctx) => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z]) => surface(r[0]! + x!, r[2]! + z!)(ctx)));
          raft.push(r[1]! - under.reduce((sum, y) => sum + y / 4, 0));
        }
      }
      const spread = (v: number[]): number => Math.max(...v) - Math.min(...v);
      expect(spread(waves)).toBeGreaterThan(0.4);
      expect(spread(crate)).toBeLessThan(0.2);
      expect(spread(raft)).toBeLessThan(0.3);
    } finally {
      g.dispose();
    }
  });

  it('come to lie on the waves far from the player and cost nothing, and go on when the player comes', { timeout: 120_000 }, async () => {
    // Bumping reaches 10 m from the player and the camera over them; four walls keep the crate in its place beyond that.
    const wall = (id: string, x: number, z: number, hx: number, hz: number): Any => ({ id, components: { transform: T([x, -0.5, z]), collider: { shape: { type: 'box', hx, hy: 2, hz } } } });
    const pen = [wall('west', 8.7, 3, 0.1, 1.4), wall('east', 11.3, 3, 0.1, 1.4), wall('north', 10, 1.7, 1.4, 0.1), wall('south', 10, 4.3, 1.4, 0.1)];
    const view = { id: 'view', components: { transform: T([-2, 3, 6]), virtualCamera: { rig: 'fixed' } } };
    let swims = false;
    const g = await game([-2, STAND_Y, 5], {}, () => ({ x: swims ? 1 : 0, y: 0 }), [view, ...pen, box('crate', [10, -0.35, 3], [0.35, 0.35, 0.35], 100)], { bump_range_m: 10 });
    try {
      // (In still water it would come to rest at once, and no wave sets one going that nobody is near.)
      g.wind.value = GALE;
      await g.ready();
      // It waits for the ground under it, goes on for twenty seconds, then lies where it is.
      for (const at = String(placeOf(g, 'crate')); String(placeOf(g, 'crate')) === at; ) await g.steps(1);
      let [was, lies] = [[0], placeOf(g, 'crate')];
      let seconds = 0;
      for (; String(was) !== String(lies) && seconds < 60; seconds++) {
        was = lies;
        await g.steps(HZ);
        lies = placeOf(g, 'crate');
      }
      expect(seconds).toBeGreaterThan(15);
      expect(seconds).toBeLessThan(60);
      const look = looks('crate');
      const said = events(g, 'crate');
      await g.steps(2 * HZ);
      expect(placeOf(g, 'crate')).toEqual(lies);
      expect(look.count()).toBe(0);
      expect(events(g, 'crate')).toEqual(said);
      swims = true;
      await g.steps(2 * HZ);
      expect(placeOf(g, 'crate')).not.toEqual(lies);
      expect(look.count()).toBeGreaterThan(HZ);
      // A crest lifted it to where it lay: with a trough under it when it goes on, it is out of the water until it falls in
      // again. (How long it waited for its ground decides where the waves are then.)
      const turns = events(g, 'crate');
      expect(turns[0]).toBe('fluidEnter');
      expect(turns).toEqual(turns.map((_, i) => (i % 2 === 0 ? 'fluidEnter' : 'fluidLeave')));
    } finally {
      g.dispose();
    }
  });

  it('carry a character who stands on them, along with the river, without one stroke', { timeout: 120_000 }, async () => {
    const top = -0.5 + 0.4 - 700 / (1000 * 5.76);
    const starts = { raft: [-14, top - 0.2, 0], player: [-14, top + STAND_Y, 0] };
    const g = await game(starts.player, {}, undefined, [box('raft', starts.raft, [1.2, 0.2, 1.2], 700)]);
    try {
      await ready(g, starts);
      await g.steps(60);
      const [from, player] = [placeOf(g, 'raft'), placeOf(g, 'player')];
      await g.steps(150);
      const [to, after] = [placeOf(g, 'raft'), placeOf(g, 'player')];
      expect(to[0]! - from[0]!).toBeGreaterThan(3);
      expect(after[0]! - player[0]!).toBeCloseTo(to[0]! - from[0]!, 0);
      expect(g.log.some((l) => l.swimming)).toBe(false);
      expect(events(g, 'player')).toEqual([]);
      // Deeper by the character's weight.
      expect(to[1]).toBeLessThan(top - 0.2);
      expect(to[1]).toBeGreaterThan(top - 0.2 - 0.06);
    } finally {
      g.dispose();
    }
  });

  it('are where they drifted in a saved game, and drift on from there', { timeout: 120_000 }, async () => {
    const from = [-17, -0.3, 0];
    const g = await game([-12, STAND_Y, 4], {}, undefined, [box('crate', from, [0.3, 0.3, 0.3], 60)]);
    try {
      await ready(g, { crate: from });
      await g.steps(120);
      await g.inStep((ctx) => expect(ctx.saves.save(1)).toBe(true));
      const saved = (g.rt.takeSaveRequests!() as readonly SaveRequest[]).find((r) => r.op === 'save')!;
      const at = placeOf(g, 'crate');
      expect(g.rt.queueSaveEvent!({ kind: 'saved', slot: 1, ok: true } as never)).toMatchObject({ ok: true });
      await g.steps(180);
      expect(placeOf(g, 'crate')[0]! - at[0]!).toBeGreaterThan(3);
      await g.inStep((ctx) => expect(ctx.saves.load(1)).toBe(true));
      expect(g.rt.queueSaveEvent!({ kind: 'loaded', slot: 1, ok: true, save: JSON.parse((saved as { text: string }).text) } as never)).toMatchObject({ ok: true });
      await g.steps(12);
      await released(g, 'crate');
      const back = placeOf(g, 'crate');
      expect(Math.abs(back[0]! - at[0]!)).toBeLessThan(0.6);
      expect(back[1]).toBeCloseTo(at[1]!, 1);
      // A second's drift, once the ground it drifts over is there again.
      for (let i = 0; i < 40 && placeOf(g, 'crate')[0]! - back[0]! <= 1.5; i++) await g.steps(15);
      expect(placeOf(g, 'crate')[0]! - back[0]!).toBeGreaterThan(1.5);
    } finally {
      g.dispose();
    }
  });
});
