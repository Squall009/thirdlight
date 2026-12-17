import { describe, expect, it } from 'vitest';

import { POOL_CONTROLLERS, POOL_PARTS_A_RIG, POOL_SLOTS, poolPlan } from './crowd-pool';

describe('the crowd bench pool plan', () => {
  it('four rigs of forty parts over six slots, each part on its slot span', () => {
    const { rigs } = poolPlan(150, 57);
    expect(rigs).toHaveLength(4);
    expect(POOL_SLOTS).toHaveLength(6);
    expect(POOL_PARTS_A_RIG).toBe(40);
    for (const r of rigs) {
      expect(r.parts).toHaveLength(40);
      for (const p of r.parts) expect([p.from, p.to]).toEqual([POOL_SLOTS[p.slot]!.from, POOL_SLOTS[p.slot]!.to]);
    }
    expect(new Set(rigs.flatMap((r) => r.parts.map((p) => p.id))).size).toBe(160);
    expect(new Set(rigs.map((r) => r.height)).size).toBe(4);
  });

  it('every character wears one part a slot from its own rig, half running, every other in the second clip group', () => {
    const { rigs, characters } = poolPlan(150, 57);
    expect(characters).toHaveLength(150);
    for (const c of characters) {
      const rig = rigs.find((r) => r.id === c.rig)!;
      expect(c.parts.map((id) => rig.parts.find((p) => p.id === id)?.slot)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(POOL_CONTROLLERS).toContain(c.controller);
    }
    // Running in pairs (two of every four): 74 of 150.
    expect(characters.filter((c) => c.controller.startsWith('run'))).toHaveLength(74);
    expect(characters.filter((_, i) => i % 2 === 1).every((c) => c.controller.endsWith('-b'))).toBe(true);
    expect(characters.filter((_, i) => i % 2 === 0).every((c) => c.controller.endsWith('-a'))).toBe(true);
    // Seeded gear: the crowd wears many distinct parts, every rig is used, and the same seed gives the same crowd.
    expect(new Set(characters.flatMap((c) => c.parts)).size).toBeGreaterThan(100);
    expect(new Set(characters.map((c) => c.rig)).size).toBe(4);
    expect(poolPlan(150, 57)).toEqual(poolPlan(150, 57));
    expect(poolPlan(48, 57).characters).toHaveLength(48);
  });
});
