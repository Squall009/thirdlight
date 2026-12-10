import { describe, expect, it } from 'vitest';
import { GPU_PASS_POST_STAGES } from '@thirdlight/project-model';

import type { PostPlan } from './environment-nodes';
import { gpuPassHides } from './gpu-pass-hides';
import { planWithoutStages, PostStageHides } from './post-stage-hides';

/** A low-like plan: fog volumes, the temporal upscale under a render scale, grading; no screen stages, bloom or DOF. */
const LOW_PLAN: PostPlan = {
  ao: null,
  contactShadows: false,
  reflections: null,
  fogVolumes: true,
  dof: null,
  bloom: { strength: 0.2, radius: 0.4, threshold: 0.9 },
  grading: { brightness: 0, contrast: 0, saturation: 0, tint: '#ffffff', lift: 0, gamma: 1, gain: 1, vignette: 0, vignetteOffset: 1 },
  aa: 'taau',
  displayBackground: null,
  samples: 0,
  upscale: { filter: 'fsr1', scale: 0.67 } as PostPlan['upscale'],
};

describe('the post stack’s stages as measured passes', () => {
  it('a plan without stages leaves out exactly those, and keeps the scale and samples', () => {
    expect(planWithoutStages(LOW_PLAN, new Set())).toBe(LOW_PLAN);
    const p = planWithoutStages(LOW_PLAN, new Set(['fogVolumes', 'antialias', 'grading']));
    expect([p.fogVolumes, p.aa, p.grading]).toEqual([false, 'none', null]);
    expect([p.bloom, p.upscale, p.samples]).toEqual([LOW_PLAN.bloom, LOW_PLAN.upscale, 0]);
    // The motion target alone: the temporal upscale stays, the scene pass draws without the target.
    const still = planWithoutStages(LOW_PLAN, new Set(['motionTarget']));
    expect([still.aa, still.motionTarget, still.fogVolumes]).toEqual(['taau', false, true]);
    // The plan it came from is untouched.
    expect([LOW_PLAN.fogVolumes, LOW_PLAN.aa]).toEqual([true, 'taau']);
    const screen = planWithoutStages({ ...LOW_PLAN, ao: { kind: 'gtao', radius: 1, intensity: 1 }, contactShadows: true, reflections: { quality: 'low' as never, traced: false } }, new Set(['screen']));
    expect([screen.ao, screen.contactShadows, screen.reflections]).toEqual([null, false, null]);
  });

  it('registers one pass a stage inside post, present as the stack built holds it, and a hidden stage rebuilds the stack', () => {
    let passes = ['render', 'fogVolumes', 'output', 'grading', 'taau'];
    let metering = false;
    let rebuilt = 0;
    const s = new PostStageHides(() => passes, () => metering, () => void (rebuilt += 1));
    try {
      expect(Object.keys(gpuPassHides.presentStages())).toEqual(['fogVolumes', 'antialias', 'motionTarget', 'grading']);
      metering = true;
      expect(Object.keys(gpuPassHides.presentStages())).toEqual(['fogVolumes', 'antialias', 'motionTarget', 'grading', 'exposureMeter']);
      gpuPassHides.set(['antialias']);
      expect([rebuilt, s.key(), s.metered]).toEqual([1, 'antialias', true]);
      expect(s.plan(LOW_PLAN).aa).toBe('none');
      // Rebuilt without it, the stage is still present (hidden) so it can be shown again.
      passes = ['render', 'fogVolumes', 'output', 'grading', 'fsr1'];
      expect(Object.keys(gpuPassHides.presentStages())).toContain('antialias');
      // The meter is no stage of the graph: hidden, nothing is rebuilt and the picture is not metered.
      gpuPassHides.set(['exposureMeter']);
      expect([rebuilt, s.key(), s.metered]).toEqual([2, '', false]);
      // The stack's own hide leaves the stages as they are.
      gpuPassHides.set(['post']);
      expect([rebuilt, s.key(), s.metered]).toEqual([2, '', true]);
      gpuPassHides.set([]);
      expect(s.plan(LOW_PLAN)).toBe(LOW_PLAN);
    } finally {
      gpuPassHides.set([]);
      s.dispose();
    }
    expect(gpuPassHides.presentStages()).toEqual({});
    expect(GPU_PASS_POST_STAGES).toHaveLength(10);
  });
});
