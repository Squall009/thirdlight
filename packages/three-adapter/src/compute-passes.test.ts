/**
 * Compute passes written in nodes, built off the frame: a pass waits for its program, before the first picture as
 * between two; one let go meanwhile is disposed once its build is over; a list that outgrows its storage is run by the
 * pass it had until the larger one is built.
 */
import { describe, expect, it } from 'vitest';

import { computeTestRenderer, settled } from './compute-device-fixture';
import { dropPass, GrowingPass, passesReady, passReady, type ComputePass } from './compute-passes';

function pass(): ComputePass & { gone: number } {
  const p = { isComputeNode: true, gone: 0, dispose: () => void (p.gone += 1) };
  return p as unknown as ComputePass & { gone: number };
}

describe('a compute pass', () => {
  it.each([
    ['while frames are drawn', true],
    ['while none is: made at once it would hold up all that is made for the first picture', false],
  ])('waits for its program, asked for once, %s', async (_when, live) => {
    const r = computeTestRenderer(live);
    const p = pass();
    expect(passReady(r, p)).toBe(false);
    await settled();
    expect(passReady(r, p)).toBe(false);
    expect(r.building.map((b) => b.pass)).toEqual([p]);
    await r.built();
    expect(passReady(r, p)).toBe(true);
    expect(p.gone).toBe(0);
  });

  it('of a set that runs together waits for the last of them, and all are asked for at once', async () => {
    const r = computeTestRenderer();
    const set = [pass(), pass(), pass()];
    expect(passesReady(r, set)).toBe(false);
    await settled();
    expect(r.building.map((b) => b.pass)).toEqual(set);
    r.building.shift()!.done();
    await settled();
    expect(passesReady(r, set)).toBe(false);
    await r.built();
    expect(passesReady(r, set)).toBe(true);
  });

  it('runs at once where programs cannot be made ahead', () => {
    expect(passReady({ compute: () => undefined }, pass())).toBe(true);
  });

  it('that could not be built runs all the same, from nothing: its first run says why', async () => {
    const r = computeTestRenderer();
    const [thrown, refused] = [pass(), pass()];
    r.refuse.add(refused);
    passReady(r, thrown);
    passReady(r, refused);
    await settled();
    r.building.shift()!.fail();
    await r.built();
    expect([passReady(r, thrown), passReady(r, refused)]).toEqual([true, true]);
    // three keeps the record of a refused pipeline and would run the pass with none.
    expect(refused.gone).toBe(1);
  });

  it('let go while it is built is disposed once the build is over', async () => {
    const r = computeTestRenderer();
    const [going, idle] = [pass(), pass()];
    passReady(r, going);
    await settled();
    dropPass(going);
    dropPass(idle);
    expect([going.gone, idle.gone]).toEqual([0, 1]);
    await r.built();
    expect(going.gone).toBe(1);
  });
});

describe('a pass over a list that grows', () => {
  it('runs with the room it has until the larger one is built, then hands over once', async () => {
    const r = computeTestRenderer();
    const made: (ComputePass & { gone: number })[] = [];
    const work = new GrowingPass(4, 2, () => (made.push(pass()), made.at(-1)!));
    // The first: nothing to run until it is built.
    expect(work.fit(r, 1)).toBeNull();
    await r.built();
    expect(work.fit(r, 2)).toMatchObject({ pass: made[0], capacity: 2 });
    // Outgrown: the one there goes on, and one larger is built (one, however many frames ask).
    expect(work.fit(r, 3)).toMatchObject({ pass: made[0], capacity: 2 });
    expect(work.fit(r, 4)).toMatchObject({ pass: made[0], capacity: 2 });
    expect(work.bytes).toBe((2 + 4) * 4 * 4);
    expect(made.length).toBe(2);
    await r.built();
    expect(work.fit(r, 4)).toMatchObject({ pass: made[1], capacity: 4 });
    expect([made[0]!.gone, made[1]!.gone]).toEqual([1, 0]);
    expect(work.bytes).toBe(4 * 4 * 4);
    work.dispose();
    expect(made[1]!.gone).toBe(1);
    expect(work.pass).toBeNull();
  });
});
