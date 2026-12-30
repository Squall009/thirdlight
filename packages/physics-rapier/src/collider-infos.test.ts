/** What is among a world's colliders, counted as they come and go. */
import { describe, expect, it, vi } from 'vitest';

import { ColliderInfos, type CountedCollider } from './collider-infos';

const plain: CountedCollider = { kinematic: false };
const among = (m: ColliderInfos<CountedCollider>): Record<string, boolean> => ({ climbLimits: m.climbLimits, fields: m.fields, movers: m.movers });
const NONE = { climbLimits: false, fields: false, movers: false };

describe('what is among a world\'s colliders', () => {
  it('is there from its first one that comes to its last that goes', () => {
    const m = new ColliderInfos<CountedCollider>();
    m.set(1, plain);
    expect(among(m)).toEqual(NONE);
    m.set(2, { kinematic: false, climbCos: 0.5 }).set(3, { kinematic: false, field: true }).set(4, { kinematic: true }).set(5, { kinematic: true });
    expect(among(m)).toEqual({ climbLimits: true, fields: true, movers: true });
    m.delete(4);
    expect(among(m)).toEqual({ climbLimits: true, fields: true, movers: true });
    m.delete(5);
    expect(among(m)).toEqual({ climbLimits: true, fields: true, movers: false });
    m.delete(2);
    m.delete(3);
    // One that is not there takes nothing with it.
    m.delete(3);
    m.set(6, { kinematic: true });
    expect(among(m)).toEqual({ ...NONE, movers: true });
  });

  it('follows a handle that another collider has now, and a world made anew', () => {
    const m = new ColliderInfos<CountedCollider>();
    m.set(1, { kinematic: true });
    m.set(1, { kinematic: false, field: true });
    expect(among(m)).toEqual({ ...NONE, fields: true });
    m.clear();
    expect([m.size, among(m)]).toEqual([0, NONE]);
    m.set(1, { kinematic: true });
    expect(among(m)).toEqual({ ...NONE, movers: true });
  });

  it('tells once that one a sweep may leave out came or went, and of no other', () => {
    const m = new ColliderInfos<CountedCollider>();
    m.set(1, plain).set(2, { kinematic: true, climbCos: 1, field: true });
    m.delete(1);
    expect(m.takeLeftOutChanged()).toBe(false);
    m.set(3, { kinematic: false, oneWay: {} });
    expect([m.takeLeftOutChanged(), m.takeLeftOutChanged()]).toEqual([true, false]);
    m.set(4, { kinematic: false, yields: true });
    expect(m.takeLeftOutChanged()).toBe(true);
    m.delete(3);
    expect(m.takeLeftOutChanged()).toBe(true);
    m.clear();
    expect(m.takeLeftOutChanged()).toBe(true);
  });

  it('is known without going through them', () => {
    const m = new ColliderInfos<CountedCollider>();
    for (let i = 0; i < 100; i += 1) m.set(i, plain);
    const through = [vi.spyOn(m, 'values'), vi.spyOn(m, 'entries'), vi.spyOn(m, 'forEach'), vi.spyOn(m, Symbol.iterator)];
    m.set(200, { kinematic: true });
    m.delete(5);
    expect([m.movers, m.fields, m.takeLeftOutChanged()]).toEqual([true, false, false]);
    for (const t of through) expect(t).not.toHaveBeenCalled();
  });
});
