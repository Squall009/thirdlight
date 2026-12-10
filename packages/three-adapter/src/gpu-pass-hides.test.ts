import { describe, expect, it } from 'vitest';

import { GpuPassHides } from './gpu-pass-hides';

function pass(category: 'near' | 'far' | 'lighting', name: string, present = true, ring?: 'level0' | 'meshRings' | 'fineBricks') {
  const p = { category, name, hidden: false, calls: 0, present: () => present, hide: (h: boolean) => void ((p.hidden = h), (p.calls += 1)), ...(ring !== undefined ? { ring } : {}) };
  return p;
}

describe('GPU pass hides', () => {
  it('hides exactly the categories asked, shows the rest, and calls a pass only when its state changes', () => {
    const r = new GpuPassHides();
    const near = pass('near', 'near');
    const far = pass('far', 'far');
    const light = pass('lighting', 'surface light');
    for (const p of [near, far, light]) r.register(p);
    r.set(['lighting']);
    expect([near.hidden, far.hidden, light.hidden]).toEqual([false, false, true]);
    expect([near.calls, far.calls]).toEqual([0, 0]);
    r.set(['near', 'lighting']);
    expect([near.hidden, light.hidden, light.calls]).toEqual([true, true, 1]);
    expect(r.hidden().sort()).toEqual(['lighting', 'near']);
    r.set([]);
    expect([near.hidden, far.hidden, light.hidden]).toEqual([false, false, false]);
  });

  it('lists only present passes by category and hides a pass that registers while its category is hidden', () => {
    const r = new GpuPassHides();
    r.register(pass('near', 'chunks'));
    r.register(pass('far', 'bricks', false));
    expect(r.present()).toEqual({ near: ['chunks'] });
    r.set(['far']);
    const late = pass('far', 'late');
    const off = r.register(late);
    expect(late.hidden).toBe(true);
    off();
    r.set([]);
    // Taken out: not shown again by the registry, not listed.
    expect(late.hidden).toBe(true);
    expect(r.present()).toEqual({ near: ['chunks'] });
  });

  it('a hide that throws leaves nothing hidden and the error goes on', () => {
    const r = new GpuPassHides();
    const near = pass('near', 'near');
    const bad = { category: 'lighting' as const, name: 'bad', present: () => true, hide: (h: boolean) => { if (h) throw new Error('no'); } };
    r.register(near);
    r.register(bad);
    r.set(['near']);
    expect(near.hidden).toBe(true);
    expect(() => r.set(['near', 'lighting'])).toThrow('no');
    expect(near.hidden).toBe(false);
    expect(r.hidden()).toEqual([]);
    // A pass whose show throws does not stop the others being shown.
    const shy = { category: 'far' as const, name: 'shy', present: () => true, hide: (h: boolean) => { if (!h) throw new Error('stuck'); } };
    r.register(shy);
    r.set(['near', 'far']);
    r.showAll();
    expect(near.hidden).toBe(false);
  });

  it('a pass held by name stays hidden and absent whatever the categories, and comes back when let go', () => {
    const r = new GpuPassHides();
    const cache = pass('lighting', 'surface light');
    const volume = pass('lighting', 'voxel light volume');
    r.register(cache);
    r.register(volume);
    r.hold(['voxel light volume']);
    expect([cache.hidden, volume.hidden]).toEqual([false, true]);
    // The category's reading is the other pass's alone.
    expect(r.present()).toEqual({ lighting: ['surface light'] });
    r.set(['lighting']);
    expect([cache.hidden, volume.hidden]).toEqual([true, true]);
    r.set([]);
    expect([cache.hidden, volume.hidden]).toEqual([false, true]);
    r.showAll();
    expect(volume.hidden).toBe(true);
    // A pass registering while held is hidden at once.
    const late = pass('lighting', 'voxel light volume');
    r.register(late);
    expect(late.hidden).toBe(true);
    r.hold([]);
    expect([cache.hidden, volume.hidden, late.hidden]).toEqual([false, false, false]);
    expect(r.holding()).toEqual([]);
  });

  it('a ring hides on its own or with its category, and rings are listed apart from the passes of none', () => {
    const r = new GpuPassHides();
    const whole = pass('near', 'near field');
    const level0 = pass('near', 'level 0', true, 'level0');
    const rings = pass('near', 'mesh rings', true, 'meshRings');
    const fine = pass('far', 'fine bricks', false, 'fineBricks');
    for (const p of [whole, level0, rings, fine]) r.register(p);
    const state = (p: { hidden: boolean }) => p.hidden;
    r.set(['level0']);
    expect([state(whole), state(level0), state(rings)]).toEqual([false, true, false]);
    r.set(['near']);
    expect([state(whole), state(level0), state(rings)]).toEqual([true, true, true]);
    r.set([]);
    expect([state(whole), state(level0), state(rings), state(fine)]).toEqual([false, false, false, false]);
    expect(r.presentRings()).toEqual({ level0: ['level 0'], meshRings: ['mesh rings'] });
    expect(r.present()).toEqual({ near: ['near field', 'level 0', 'mesh rings'] });
    // A pass registered while its ring is hidden starts hidden.
    r.set(['meshRings']);
    const late = pass('near', 'late seam', true, 'meshRings');
    r.register(late);
    expect(state(late)).toBe(true);
  });

  it('a post stage hides by its stage only (the stack’s own hide leaves every stage out already) and is listed apart', () => {
    const r = new GpuPassHides();
    const fog = { category: 'post' as const, stage: 'fogVolumes' as const, name: 'post stage: fogVolumes', hidden: false, calls: 0, present: () => true, hide: (h: boolean) => void ((fog.hidden = h), (fog.calls += 1)) };
    const meter = { category: 'post' as const, stage: 'exposureMeter' as const, name: 'post stage: exposureMeter', hidden: false, calls: 0, present: () => false, hide: (h: boolean) => void ((meter.hidden = h), (meter.calls += 1)) };
    const whole = { category: 'post' as const, name: 'post stack', hidden: false, present: () => true, hide: (h: boolean) => void (whole.hidden = h) };
    for (const p of [fog, meter, whole]) r.register(p);
    expect(r.presentStages()).toEqual({ fogVolumes: ['post stage: fogVolumes'] });
    expect(r.presentRings()).toEqual({});
    expect(r.present()).toEqual({ post: ['post stage: fogVolumes', 'post stack'] });
    r.set(['post']);
    expect([whole.hidden, fog.hidden, fog.calls]).toEqual([true, false, 0]);
    r.set(['fogVolumes']);
    expect([whole.hidden, fog.hidden, meter.hidden, fog.calls]).toEqual([false, true, false, 1]);
    r.set([]);
    expect([fog.hidden, fog.calls, meter.calls]).toEqual([false, 2, 0]);
  });
});
