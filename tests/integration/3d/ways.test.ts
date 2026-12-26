/**
 * Ways over what is solid (`ctx.nav`) in the whole game: the production host
 * with the Rapier port, in the page and in the simulation worker.
 *
 * A script asks and gets its answer some steps later: through a door while
 * it stands open, round a crate that was pushed in the way, past people as if
 * they were not there. The worker answers what the page does, in the same
 * steps.
 */
import { describe, expect, it } from 'vitest';

import { onStep, play } from './bodies-kit';
import { block, STAND_Y, T, type Any } from './character-kit';

/** Two halves of a yard, west and east, with a wall between them that has a gap at z = 0 (1.2 m) and one far to the south (z = 20). */
const WALL = [block('north', [0, 1, -10.3], [0.1, 1, 9.7]), block('south', [0, 1, 9.3], [0.1, 1, 8.7]), block('far', [0, 1, 26], [0.1, 1, 4])];
const crate = (id: string, at: number[], half: number[], mass = 30): Any => {
  const b = block(id, at, half);
  return { ...b, components: { ...b.components, physicsBody: { mass } } };
};
/** Asks for the way from west to east in these steps, and keeps each answer with the step it came in. */
const ASKS = (steps: readonly number[], more = ''): string => onStep(`
    if (${JSON.stringify(steps)}.includes(s)) ctx.nav.findPath([-6, 0, 0], [6, 0, 0]);
    for (const a of ctx.nav.paths) note('way-' + a.path, { ...a, at: s });
    ${more}
`);

describe('a way over what is solid', () => {
  it('goes through the gap, with some room to its sides, the same in the page and in the worker', async () => {
    const script = ASKS([10], `
      if (s === 119) note('near', [ctx.nav.nearest([0, 0, 5]), ctx.nav.nearest([0, 0, 5], 0.2), ctx.nav.straight([-2, 0, 0], [2, 0, 0]), ctx.nav.straight([-2, 0, 3], [2, 0, 3]), ctx.nav.straight([-2, 0, 0], [2, 0, 0], 0.7)]);
      if (s === 60) ctx.nav.nearest([0, 0, 5]);
    `);
    const page = await play('single', WALL, 120, { script });
    expect(page.errors).toEqual([]);
    const way = page.notes['way-1'];
    expect(way.status).toBe('found');
    expect(way.at).toBeGreaterThan(10);
    expect(way.at).toBeLessThan(100);
    expect(way.points[0]).toEqual([-6, expect.closeTo(0, 2), 0]);
    expect(way.points.at(-1)).toEqual([6, expect.closeTo(0, 2), 0]);
    expect(way.length).toBeGreaterThanOrEqual(12);
    expect(way.length).toBeLessThan(12.3);
    const [beside, tooFar, through, blocked, tooWide] = page.notes['near'];
    expect(Math.abs(beside[0])).toBeGreaterThan(0.35);
    expect(Math.abs(beside[0])).toBeLessThan(0.7);
    expect([tooFar, through, blocked, tooWide]).toEqual([null, true, false, false]);
    const worker = await play('worker', WALL, 120, { script });
    expect(worker.errors).toEqual([]);
    expect(worker.notes).toEqual(page.notes);
    expect(worker.digests).toEqual(page.digests);
  });

  it('goes the long way round while a door is shut, and through it when it stands open again', async () => {
    // The door is lowered into the gap in step 100, and lifted out of it in step 400.
    const door = { id: 'door', components: { transform: T([0, 5, 0]), box: { size: [0.2, 2, 1.2], material: { color: '#888888' } }, collider: { shape: { type: 'box', hx: 0.1, hy: 1, hz: 0.6 } }, behavior: { behaviorId: 'script', values: {} } } };
    const script = `
export default {
  step(_s, ctx) {
    const s = ctx.stepIndex;
    if (ctx.phase === 'transform') ctx.emit({ kind: 'transform', entityId: 'door', position: { y: s < 100 || s >= 400 ? 5 : 1 } });
    if (ctx.phase !== 'intent') return;
    if ([10, 105, 250, 410, 600].includes(s)) ctx.nav.findPath([-6, 0, 0], [6, 0, 0]);
    for (const a of ctx.nav.paths) ctx.save.set('way-' + a.path, { ...a, at: s });
  },
};
`;
    const r = await play('single', [...WALL, door], 800, { script, on: ['door'], owns: true });
    expect(r.errors).toEqual([]);
    const lengths = [1, 2, 3, 4, 5].map((n) => Math.round(r.notes[`way-${n}`].length));
    // Just shut, it does not count yet (it might only pass by); a moment later it does, and the other way about.
    expect(lengths[0]).toBe(12);
    expect(lengths[2]).toBeGreaterThan(38);
    expect(lengths[4]).toBe(12);
    expect(r.notes['way-3'].points.every((p: number[]) => Math.abs(p[0]!) > 0.3 || p[2]! > 18)).toBe(true);
  });

  it('goes round what turns on the spot all the time, not round what only passes by', async () => {
    // A bar of 2.4 m that turns about its middle in the gap, and a cart that drives to and fro before it.
    const moved = (id: string, at: number[], half: number[]): Any => ({ id, components: { transform: T(at), box: { size: half.map((h) => h * 2), material: { color: '#888888' } }, collider: { shape: { type: 'box', hx: half[0], hy: half[1], hz: half[2] } }, behavior: { behaviorId: 'script', values: {} } } });
    const script = (gate: string): string => `
export default {
  step(_s, ctx) {
    const s = ctx.stepIndex;
    if (ctx.phase === 'transform') ctx.emit({ kind: 'transform', entityId: ctx.entityId, ...(ctx.entityId === 'bar' ? { position: { x: 0.3 }, quaternion: [0, Math.sin(s * 0.02), 0, Math.cos(s * 0.02)] } : { position: { z: 3 * Math.sin(s / 60) } }) });
    if (ctx.phase !== 'intent' || ctx.entityId !== '${gate}') return;
    if ([100, 500].includes(s)) ctx.nav.findPath([-6, 0, 0], [6, 0, 0]);
    for (const a of ctx.nav.paths) ctx.save.set('way-' + a.path, { ...a, at: s });
  },
};
`;
    const bar = await play('single', [...WALL, moved('bar', [0.3, 0.8, 0], [1.2, 0.1, 0.1])], 700, { script: script('bar'), on: ['bar'], owns: true });
    expect(bar.errors).toEqual([]);
    expect(bar.notes['way-2']).toMatchObject({ status: 'found' });
    expect(bar.notes['way-2'].length).toBeGreaterThan(38);
    const cart = await play('single', [...WALL, moved('cart', [-1.5, 0.5, 0], [0.5, 0.5, 0.5])], 700, { script: script('cart'), on: ['cart'], owns: true });
    expect(cart.errors).toEqual([]);
    expect(cart.notes['way-2'].length).toBeLessThan(12.3);
  });

  it('goes round a crate that lies in the gap, not round somebody who stands in it', async () => {
    const script = ASKS([10, 150]);
    const blocked = await play('single', [...WALL, crate('crate', [0, 0.5, 0], [0.5, 0.5, 0.5])], 400, { script });
    expect(blocked.errors).toEqual([]);
    expect(blocked.notes['way-2']).toMatchObject({ status: 'found' });
    expect(blocked.notes['way-2'].length).toBeGreaterThan(38);
    const someone = { id: 'someone', components: { transform: T([0, STAND_Y, 0]), characterBody: {} } };
    const open = await play('single', [...WALL, someone], 400, { script });
    expect(open.errors).toEqual([]);
    expect(open.notes['way-2'].length).toBeLessThan(12.3);
  });

  it('comes at the same step again when the run starts over, with doors and crates where they began', async () => {
    const door = { id: 'door', components: { transform: T([0, 5, 0]), box: { size: [0.2, 2, 1.2], material: { color: '#888888' } }, collider: { shape: { type: 'box', hx: 0.1, hy: 1, hz: 0.6 } }, behavior: { behaviorId: 'script', values: {} } } };
    const script = `
export default {
  instantiate() { return { n: 0 }; },
  reset(state) { state.n = 0; },
  step(state, ctx) {
    if (ctx.phase === 'transform') { ctx.emit({ kind: 'transform', entityId: 'door', position: { y: state.n < 60 ? 5 : 1 } }); return; }
    if (ctx.phase !== 'intent') return;
    state.n += 1;
    const run = ctx.save.get('runs') ?? 0;
    if (state.n === 5) ctx.body.setVelocity('crate', [0, 0, -4]);
    if ([10, 40, 200].includes(state.n)) ctx.nav.findPath([-6, 0, 0], [6, 0, 0]);
    for (const a of ctx.nav.paths) ctx.save.set('run' + run + 'way' + a.path, { ...a, at: state.n });
    if (state.n === 330 && run < 2) { ctx.save.set('runs', run + 1); ctx.lifecycle.restart(); }
  },
};
`;
    const r = await play('single', [...WALL, door, crate('crate', [-1, 0.3, 4], [0.3, 0.3, 0.3])], 1000, { script, on: ['door'], owns: true });
    expect(r.errors).toEqual([]);
    for (const n of [1, 2, 3]) {
      expect(r.notes[`run0way${n}`]).toBeDefined();
      for (const run of [1, 2]) expect(r.notes[`run${run}way${n}`]).toEqual(r.notes[`run0way${n}`]);
    }
    expect(r.notes['run0way3'].length).toBeGreaterThan(38);
  });

  it('says why there is none', async () => {
    const script = onStep(`
      if (s === 10) {
        ctx.nav.findPath([-6, 0, 0], [6, 0, NaN]);
        ctx.nav.findPath([-6, 0, 0], [6, 0, 0], { radius: 9 });
        ctx.nav.findPath([-6, 0, 0], [6, 0, 0], { avoid: [{ at: [0, 0], radius: 1, cost: 1 }] });
        ctx.nav.findPath([-6, 40, 0], [6, 0, 0]);
        ctx.nav.findPath([-6, 0, 0], [6, 40, 0]);
        ctx.nav.findPath([-6, 0, 0], [80, 0, 0]);
      }
      if (s === 200) for (let i = 0; i < 520; i += 1) ctx.nav.findPath([-6, 0, 0], [6, 0, 0]);
      for (const a of ctx.nav.paths) if (a.path < 7 || a.reason === 'busy') note(a.path < 7 ? 'way-' + a.path : 'busy', { status: a.status, reason: a.reason, at: s });
    `);
    const r = await play('single', WALL, 260, { script });
    expect(r.errors).toEqual([]);
    for (const n of [1, 2, 3]) expect(r.notes[`way-${n}`]).toEqual({ status: 'unreachable', reason: 'invalid', at: 11 });
    expect(r.notes['way-4']).toMatchObject({ status: 'unreachable', reason: 'from' });
    expect(r.notes['way-5']).toMatchObject({ reason: 'to' });
    expect(r.notes['way-6']).toMatchObject({ status: 'partial', reason: 'to' });
    expect(r.notes['busy']).toEqual({ status: 'unreachable', reason: 'busy', at: 201 });
  });
});
