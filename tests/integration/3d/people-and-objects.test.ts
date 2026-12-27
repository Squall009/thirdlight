/**
 * People and animals among loose objects in the whole game: the production
 * host with the Rapier port, in the page and in the simulation worker.
 *
 * Who meets a crate on their way shoves it along or goes round it, as heavy
 * as it is; what rolls into somebody, falls on them or is shoved into them
 * sends them back by its weight, and they feel it; one who gives way to
 * nothing holds it. They go back to their place afterwards. A run started
 * over repeats the first one, and the worker computes what the page does.
 */
import { describe, expect, it } from 'vitest';

import type { Mode } from '../m22-worker/harness';
import { onStep, play } from './bodies-kit';
import { block, holdMove, HZ, STAND_Y, T, type Any, type Run, type WatchedStep } from './character-kit';

/** An adult (0.3 m across, 1.8 m tall round its origin, 75 kg) or what `body` says. */
const person = (id: string, at: number[], body: Any = {}, more: Any = {}): Any => ({ id, components: { transform: T(at), characterBody: body, ...more } });
/** Somebody who walks 8 m along x and back. */
const walker = (at: number[], body: Any = {}): Any => person('npc', at, body, { patrol: { mode: 'waypoints', waypoints: [[8, 0, 0]], speed: 1.4 } });
/** A crate (half extents), a barrel on its side or a ball. */
const crate = (id: string, at: number[], half: number[], mass: number): Any => {
  const b = block(id, at, half);
  return { ...b, components: { ...b.components, physicsBody: { mass } } };
};
const ball = (id: string, at: number[], radius: number, mass: number, more: Any = {}): Any => ({ id, components: { transform: T(at), collider: { shape: { type: 'sphere', radius } }, physicsBody: { mass, ...more } } });
/** Rolls or throws a body in the fifth step, and keeps what everybody hears. */
const throws = (id: string, v: readonly number[]): string => `
export default {
  step(_state, ctx) { if (ctx.phase === 'intent' && ctx.stepIndex === 5 && ctx.entityId === ${JSON.stringify(id)}) ctx.body.setVelocity(${JSON.stringify(id)}, ${JSON.stringify(v)}); },
  onImpact(_state, e, ctx) { ctx.save.set(ctx.entityId, [...(ctx.save.get(ctx.entityId) ?? []), e]); },
};
`;

const flat = (a: readonly number[], b: readonly number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);
const most = (list: readonly WatchedStep[], of: (s: WatchedStep) => number): number => Math.max(...list.map(of));
/** How far an object's own up leans from the world's, as it is drawn (degrees). */
const lean = (s: WatchedStep): number => (Math.acos(Math.min(1, 1 - 2 * (s.drawn.rotation[0]! ** 2 + s.drawn.rotation[2]! ** 2))) * 180) / Math.PI;
/** The nearest somebody's middle came to a crate's side (m; below their radius: they were in it). */
const nearest = (r: Run, id: string, crateId: string, half: readonly number[]): number =>
  Math.min(...r.watched(id).map((s, i) => {
    const c = r.watched(crateId)[i]!;
    const turned = 2 * Math.atan2(c.rotation[1]!, c.rotation[3]!);
    const [x, z] = [s.position[0]! - c.position[0]!, s.position[2]! - c.position[2]!];
    const [dx, dz] = [Math.abs(x * Math.cos(turned) - z * Math.sin(turned)) - half[0]!, Math.abs(x * Math.sin(turned) + z * Math.cos(turned)) - half[2]!];
    return Math.hypot(Math.max(0, dx), Math.max(0, dz));
  }));

describe('somebody on their way', () => {
  const HALF = [0.3, 0.3, 0.3];

  it('shoves a light crate along and goes round it, goes round one they cannot move, and is back on their way', async () => {
    const shoved: number[] = [];
    const passed: number[] = [];
    for (const mass of [5, 40, 400]) {
      const r = await play('single', [walker([0, STAND_Y, 0]), crate('crate', [2, 0.3, 0.05], HALF, mass)], 840, { watch: ['npc', 'crate'] });
      expect(r.errors).toEqual([]);
      expect(nearest(r, 'npc', 'crate', HALF)).toBeGreaterThan(0.3 - 0.03);
      const npc = r.watched('npc');
      shoved.push(most(r.watched('crate'), (s) => flat(s.position, [2, 0, 0.05])));
      passed.push(npc.findIndex((s, i) => s.position[0]! > r.watched('crate')[i]!.position[0]!));
      // Up to their end of the way and on the way back, in line.
      expect(most(npc, (s) => s.position[0]!)).toBeCloseTo(8, 1);
      expect(npc.at(-1)!.position[2]).toBeCloseTo(0, 2);
      expect(npc.at(-1)!.position[0]).toBeLessThan(7.5);
      await r.h.dispose();
    }
    expect(shoved[0]).toBeGreaterThan(1);
    expect(shoved[1]).toBeGreaterThan(0.5);
    expect(shoved[2]).toBeLessThan(0.05);
    for (const at of passed) expect(at).toBeGreaterThan(0);
    // What they cannot move they are past sooner than what they shove along.
    expect(passed[2]).toBeLessThan(passed[0]!);
  });

  it('goes along a whole row of heavy crates and round its end; before a closed one they try both sides and stay', async () => {
    const row = Array.from({ length: 6 }, (_, i) => crate(`c${i}`, [2, 0.3, (i - 2) * 0.61], HALF, 400));
    const open = await play('single', [walker([0, STAND_Y, 0]), ...row], 1500, { watch: ['npc'] });
    expect(open.errors).toEqual([]);
    expect(open.watched('npc').some((s) => s.position[0]! > 7.9)).toBe(true);
    expect(most(open.watched('npc'), (s) => Math.abs(s.position[2]!))).toBeGreaterThan(1.5);
    await open.h.dispose();
    const walls = [block('left', [2, 1, -1.72], [3, 1, 0.2]), block('right', [2, 1, 2.34], [3, 1, 0.2])];
    const closed = await play('single', [walker([0, STAND_Y, 0]), ...row, ...walls], 1500, { watch: ['npc'] });
    expect(closed.errors).toEqual([]);
    const npc = closed.watched('npc');
    expect(most(npc, (s) => s.position[0]!)).toBeLessThan(1.7);
    expect(most(npc, (s) => s.position[2]!)).toBeGreaterThan(1.5);
    expect(most(npc, (s) => -s.position[2]!)).toBeGreaterThan(0.9);
    await closed.h.dispose();
  });

  it('kicks on what is small and light, and hardly turns aside for it', async () => {
    const r = await play('single', [walker([0, STAND_Y, 0]), ball('ball', [1.2, 0.11, 0.02], 0.11, 0.45)], 600, { watch: ['npc', 'ball'] });
    expect(r.errors).toEqual([]);
    expect(most(r.watched('ball'), (s) => flat(s.position, [1.2, 0, 0.02]))).toBeGreaterThan(0.8);
    expect(most(r.watched('npc'), (s) => Math.abs(s.position[2]!))).toBeLessThan(0.35);
    await r.h.dispose();
  });
});

describe('somebody a loose object runs into', () => {
  it('is sent back by its weight, sways, feels it as hard as it is for them, and goes back to their place', async () => {
    const away: number[] = [];
    const sways: number[] = [];
    const felt: number[] = [];
    for (const [mass, speed] of [[0.45, 15], [10, 5], [60, 5], [400, 5]] as const) {
      const r = await play('single', [person('npc', [0, STAND_Y, 0]), ball('ball', [-3, 0.4, 0.05], 0.4, mass)], 720, { watch: ['npc'], on: ['npc', 'ball'], script: throws('ball', [speed, 0, 0]) });
      expect(r.errors).toEqual([]);
      const npc = r.watched('npc');
      away.push(most(npc, (s) => flat(s.position, [0, 0, 0])));
      sways.push(most(npc, lean));
      expect(r.notes.npc).toHaveLength(1);
      const [e] = r.notes.npc;
      felt.push(e.speed);
      expect(e).toMatchObject({ type: 'impact', entity: 'npc', other: 'ball' });
      expect(e.normal[0]).toBeGreaterThan(0.9);
      expect(e.point[0]).toBeCloseTo(-0.3, 1);
      expect(e.point[1]).toBeCloseTo(0.4, 1);
      // The light ones bounced off, and hear of it as hard as that was; the heaviest rolled on.
      if (mass < 100) {
        expect(r.notes.ball[0]).toMatchObject({ entity: 'ball', other: 'npc' });
        expect(r.notes.ball[0].normal[0]).toBeLessThan(-0.9);
      }
      expect(npc.at(-1)!.position).toEqual([0, STAND_Y, 0]);
      await r.h.dispose();
    }
    expect(away[0]).toBeLessThan(0.01);
    expect(away[1]).toBeLessThan(0.1);
    expect(away[2]).toBeGreaterThan(0.25);
    expect(away[3]).toBeGreaterThan(1.2);
    for (const list of [away, sways]) expect(list).toEqual([...list].sort((a, b) => a - b));
    expect(sways[2]).toBeGreaterThan(5);
    // A hard shot with a football hurts, and nothing more.
    expect(felt[0]).toBeGreaterThan(1);
    expect(felt[0]).toBeLessThan(2.5);
    expect(felt[3]).toBeGreaterThan(4);
  });

  it('stays on their feet under what falls on their head, and feels it once', async () => {
    const r = await play('single', [person('npc', [0, STAND_Y, 0]), crate('crate', [0.06, 4, 0.02], [0.2, 0.2, 0.2], 10)], 480, { watch: ['npc', 'crate'], on: ['npc', 'crate'], script: throws('crate', [0, -1, 0]) });
    expect(r.errors).toEqual([]);
    expect(most(r.watched('npc'), (s) => flat(s.position, [0, 0, 0]))).toBeLessThan(0.1);
    expect(r.notes.npc).toHaveLength(1);
    expect(r.notes.npc[0].speed).toBeGreaterThan(3);
    expect(r.notes.npc[0].normal[1]).toBeLessThan(-0.8);
    expect(r.watched('crate').at(-1)!.position[1]).toBeCloseTo(0.2, 1);
    await r.h.dispose();
  });

  it('steps aside from what a player shoves into them, and lets both past; with a wall behind them they hold it', async () => {
    const HALF = [0.3, 0.3, 0.3];
    const scene = [person('npc', [2.4, STAND_Y, 0.05]), crate('crate', [1.2, 0.3, 0], HALF, 50)];
    const r = await play('single', scene, 720, { start: [0, STAND_Y, 0], replay: holdMove(420, 1, 0), watch: ['npc', 'crate'] });
    expect(r.errors).toEqual([]);
    expect(nearest(r, 'npc', 'crate', HALF)).toBeGreaterThan(0.3 - 0.03);
    expect(r.player.position[0]).toBeGreaterThan(5);
    expect(most(r.watched('npc'), (s) => Math.abs(s.position[2]!))).toBeGreaterThan(0.4);
    expect(r.watched('npc').at(-1)!.position).toEqual([2.4, STAND_Y, 0.05]);
    await r.h.dispose();
    // In a corridor's end, as wide as they are.
    const pen = [block('back', [3.2, 1, 0], [0.5, 1, 2]), block('left', [1.7, 1, -0.86], [1.4, 1, 0.5]), block('right', [1.7, 1, 0.86], [1.4, 1, 0.5])];
    const held = await play('single', [...scene, ...pen], 480, { start: [0, STAND_Y, 0], replay: holdMove(480, 1, 0), watch: ['npc', 'crate'] });
    expect(held.errors).toEqual([]);
    expect(nearest(held, 'npc', 'crate', HALF)).toBeGreaterThan(0.3 - 0.05);
    expect(most(held.watched('npc'), (s) => s.position[0]!)).toBeLessThan(2.7 - 0.27);
    expect(held.player.position[0]).toBeLessThan(2.7 - 0.27 - 0.6 - 0.25);
    await held.h.dispose();
  });

  it('shoves what lies in their place off it, stops before what they cannot move, and goes round what only reaches into it', async () => {
    const HALF = [0.3, 0.3, 0.3];
    /** The end of it when a crate of `mass` kg comes to lie at `x` in the middle of a run, after a push of `push` kg·m/s. */
    const taken = async (mass: number, x: number, push: number): Promise<{ npc: WatchedStep[]; crate: WatchedStep[]; near: number }> => {
      const script = `export default { step(_state, ctx) {
        if (ctx.phase !== 'intent' || ctx.entityId !== 'crate') return;
        if (ctx.stepIndex === 5) ctx.body.push('npc', [${push}, 0, 0]);
        if (ctx.stepIndex === 70) ctx.body.place('crate', [${x}, 0.3, 0.03]);
      } };`;
      const r = await play('single', [person('npc', [0, STAND_Y, 0]), crate('crate', [6, 0.3, 0], HALF, mass)], 1100, { watch: ['npc', 'crate'], on: ['crate'], script });
      expect(r.errors).toEqual([]);
      await r.h.dispose();
      return { npc: r.watched('npc'), crate: r.watched('crate'), near: nearest(r, 'npc', 'crate', HALF) };
    };
    const light = await taken(40, 0.1, 0);
    expect(light.npc.at(-1)!.position).toEqual([0, STAND_Y, 0]);
    expect(light.crate.at(-1)!.position[0]).toBeGreaterThan(0.58);
    const heavy = await taken(400, 0.1, 0);
    expect(flat(heavy.npc.at(-1)!.position, [0, 0, 0])).toBeGreaterThan(0.35);
    for (const s of heavy.npc.slice(-600)) expect(flat(s.position, heavy.npc.at(-1)!.position)).toBeLessThan(0.03);
    // It lies between them and their place, and leaves nearly all of that free.
    const beside = await taken(400, -0.55, -300);
    expect(most(beside.npc, (s) => -s.position[0]!)).toBeGreaterThan(1.2);
    expect(beside.near).toBeGreaterThan(0.3 - 0.03);
    expect(flat(beside.npc.at(-1)!.position, [0, 0, 0])).toBeLessThan(0.1);
  });

  it('holds it when they give way to nothing, and is passed over when they lie there; what they pull holds it as a wall does', async () => {
    const roll = (extra: Any[], more = ''): Promise<Run & { notes: Any }> =>
      play('single', [...extra, ball('ball', [-3, 0.4, 0], 0.4, 400)], 480, { watch: ['npc', 'ball'], on: ['ball', 'npc'], script: throws('ball', [5, 0, 0]).replace('step(_state, ctx) {', `step(_state, ctx) { ${more}`) });
    const guard = await roll([person('npc', [0, STAND_Y, 0], { givesWay: false })]);
    expect(guard.errors).toEqual([]);
    expect(most(guard.watched('npc'), (s) => flat(s.position, [0, 0, 0]))).toBe(0);
    expect(most(guard.watched('ball'), (s) => s.position[0]!)).toBeLessThan(-0.68);
    // Both hear of it all the same.
    expect(guard.notes.npc).toHaveLength(1);
    expect(guard.notes.ball).toHaveLength(1);
    await guard.h.dispose();
    const down = await roll([person('npc', [0, STAND_Y, 0], {}, { collider: { shape: { type: 'capsule', radius: 0.3, height: 1.8 } } })], "ctx.body.setActive('npc', false);");
    expect(down.errors).toEqual([]);
    expect(most(down.watched('npc'), (s) => flat(s.position, [0, 0, 0]))).toBe(0);
    expect(most(down.watched('ball'), (s) => s.position[0]!)).toBeGreaterThan(2);
    await down.h.dispose();
    // A cart (a child with a collider) behind a horse that stands clear of the ball.
    const cart = { id: 'cart', parentId: 'npc', components: { transform: T([0, -STAND_Y + 0.5, -3]), collider: { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.6 } } } };
    const drawn = await roll([person('npc', [0, STAND_Y, 3], { weight: 600 }), cart]);
    expect(drawn.errors).toEqual([]);
    expect(most(drawn.watched('ball'), (s) => s.position[0]!)).toBeLessThan(-0.88);
    expect(most(drawn.watched('npc'), (s) => flat(s.position, [0, 0, 3]))).toBe(0);
    await drawn.h.dispose();
  });
});

describe('a ray at chest height', () => {
  it('finds somebody with a collider, passes over them while they lie there, and finds them again', async () => {
    const guard = person('npc', [0, STAND_Y, 0], {}, { collider: { shape: { type: 'capsule', radius: 0.3, height: 1.8 } } });
    const shield = { id: 'shield', parentId: 'npc', components: { transform: T([-0.5, 0, 0]), collider: { shape: { type: 'box', hx: 0.05, hy: 0.4, hz: 0.4 } } } };
    const script = onStep(`
      if (s === 10) ctx.body.setActive('npc', false);
      if (s === 20) ctx.body.setActive('npc', true);
      const ray = (y) => ctx.physics.raycast([-5, y, 0], [1, 0, 0], 9)?.entityId ?? '-';
      note('found', { ...(ctx.save.get('found') ?? {}), [s]: ray(${STAND_Y}) + ' ' + ray(${STAND_Y + 0.7}) });
    `);
    const r = await play('single', [guard, shield], 30, { script });
    expect(r.errors).toEqual([]);
    const found = r.notes.found as Record<string, string>;
    const steps = Object.keys(found).map(Number).sort((a, b) => a - b);
    const spans: [string, number][] = [];
    for (const s of steps) if (spans.at(-1)?.[0] !== found[s]) spans.push([found[s]!, s]);
    expect(spans).toEqual([['shield npc', steps[0]], ['- -', 11], ['shield npc', 21]]);
    await r.h.dispose();
  });
});

describe('people, loose objects and the run', () => {
  it('come out the same in the page and in the worker, and again when the run starts over', async () => {
    // A street: walkers both ways, some who stand about, a cow and a guard, crates and balls between them, and an explosion; by then the guard lies on the ground.
    const street = (): Any[] => [
      walker([0, STAND_Y, 0]),
      person('back', [6, STAND_Y, 0.4], {}, { patrol: { mode: 'waypoints', waypoints: [[-6, 0, 0]], speed: 1.2 } }),
      ...[0, 1, 2, 3].map((i) => person(`by-${i}`, [2 + i, STAND_Y, (i % 2) * 1.1 - 0.9])),
      person('guard', [3.4, STAND_Y, 1.1], { givesWay: false }, { collider: { shape: { type: 'capsule', radius: 0.3, height: 1.8 } } }),
      person('cow', [5, STAND_Y, 1.2], { capsule: { radius: 0.35, height: 1.4, offset: [0, -0.21] }, length: 2.3, weight: 600 }),
      ...[0, 1, 2, 3, 4].map((i) => crate(`crate-${i}`, [1.4 + i * 0.8, 0.3, (i % 3) * 0.3 - 0.2], [0.25, 0.3, 0.25], 20 + 30 * i)),
      ball('ball', [-2, 0.4, 0.1], 0.4, 80),
    ];
    const ids = street().map((e) => e.id);
    // The first run ends in the middle of it; the two after it are the same one.
    const script = onStep(`
      const run = ctx.save.get('runs') ?? 0;
      state.n += 1;
      if (state.n === 30) ctx.body.setVelocity('ball', [6, 0, 0]);
      if (state.n === 100) ctx.body.setActive('guard', false);
      if (state.n === 200) ctx.body.blast([3.4, 0.2, 0], 2, 9);
      if (state.n === 90 || state.n === 330) note('run' + run + 'at' + state.n, ${JSON.stringify(ids)}.map((id) => at(id)));
      if (state.n === (run === 0 ? 150 : 350) && run < 2) { note('runs', run + 1); ctx.lifecycle.restart(); }
    `);
    const steps = 850;
    const go = (mode: Mode): Promise<Run & { notes: Any }> => play(mode, street(), steps, { script, start: [-1.5, STAND_Y, 0.3], replay: holdMove(900, 1, 0) });
    const page = await go('single');
    expect(page.errors).toEqual([]);
    expect(page.notes.run2at90).toEqual(page.notes.run1at90);
    expect(page.notes.run2at330).toEqual(page.notes.run1at330);
    // Nearly everybody and everything was moved in it.
    const at = street().map((e) => e.components.transform.position);
    const moved = ids.filter((_id, i) => [page.notes.run2at90, page.notes.run2at330].some((all) => flat(all[i].position, at[i]) > 0.05));
    expect(moved.length).toBeGreaterThan(ids.length - 3);
    const worker = await go('worker');
    expect(worker.notes).toEqual(page.notes);
    expect(worker.digests.slice(0, steps)).toEqual(page.digests.slice(0, steps));
    await page.h.dispose();
    await worker.h.dispose();
  });
});
