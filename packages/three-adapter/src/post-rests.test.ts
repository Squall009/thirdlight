/**
 * An occlusion a stack holds for a look that has none: it is not computed and darkens nothing, and what shares its
 * history goes on. (A renderer that draws nothing runs the passes.)
 */
import * as THREE from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PostNumbers, PostPlan } from './environment-nodes';
import { ScreenSpaceOcclusion } from './post-ao';
import { ContactShadowsLight } from './post-contact-shadows';
import { ReflectionsLight } from './post-reflections';
import { drawnStack, EVERY_EFFECT } from './post-stack-fixture';

afterEach(() => void vi.restoreAllMocks());

const OCCLUSION = { radius: 0.4, intensity: 0.7 };
const ALONE: PostPlan = { ...EVERY_EFFECT, contactShadows: false, reflections: null };

/** A stack drawn by `plan`, with its lights sharing one history as in a game. */
function stack(plan: PostPlan) {
  const reflectionsLight = plan.reflections ? new ReflectionsLight() : null;
  const aoLight = new ScreenSpaceOcclusion(reflectionsLight);
  const contactLight = plan.contactShadows === true ? new ContactShadowsLight(aoLight) : null;
  let found: [holds: number, mixed: number] = [0, 0];
  const s = drawnStack(plan, new THREE.PerspectiveCamera(), { aoLight, contactLight, reflectionsLight }, () => (found = [aoLight.active.value as number, aoLight.intensity.value as number]));
  const row = (reflectionsLight ?? aoLight).historyTarget;
  return {
    pipeline: s.pipeline,
    /** A frame of a look with this occlusion: how many of its passes compute it, whether one draws the history, and what the scene's surfaces find: a history that holds a frame, and how much of its occlusion they take. */
    frame(ao: PostNumbers['ao']) {
      s.pipeline.setParams({ ao, bloom: plan.bloom, dof: plan.dof, grading: plan.grading });
      s.frame();
      return { computed: s.passes.filter((p) => /^(GT|SS)AO/.test(p.target.texture.name)).length, history: s.passes.some((p) => p.target === row), found };
    },
  };
}

describe('an occlusion at rest', () => {
  for (const kind of ['gtao', 'ssao'] as const) {
    it(`(${kind}) is not computed and darkens nothing; back again, it does once a frame has computed it`, () => {
      const s = stack({ ...EVERY_EFFECT, ao: { kind, ...OCCLUSION } });
      const { computed, found } = s.frame(OCCLUSION);
      expect(computed).toBeGreaterThan(0);
      expect(found).toEqual([0, 0]);
      expect(s.frame(OCCLUSION)).toMatchObject({ computed, found: [1, 0.7] });
      expect(s.pipeline.passes).toContain(kind);
      expect(s.frame(null)).toMatchObject({ computed: 0, found: [1, 0] });
      expect(s.pipeline.passes).not.toContain(kind);
      expect(s.frame(OCCLUSION)).toMatchObject({ computed, found: [1, 0] });
      expect(s.frame(OCCLUSION)).toMatchObject({ computed, found: [1, 0.7] });
      s.pipeline.dispose();
    });
  }

  it('is computed once all the same: its programs are there when a look has it', () => {
    const s = stack(EVERY_EFFECT);
    expect([s.frame(null), s.frame(null), s.frame(null)].map((f) => f.computed)).toEqual([1, 0, 0]);
    s.pipeline.dispose();
  });

  it('keeps the history the contact shadows and the reflections are read from; nobody else reading it, that rests too', () => {
    for (const plan of [EVERY_EFFECT, { ...EVERY_EFFECT, reflections: null }, { ...EVERY_EFFECT, contactShadows: false }]) {
      const s = stack(plan);
      s.frame(null);
      expect(s.frame(null)).toMatchObject({ history: true, found: [1, 0] });
      s.pipeline.dispose();
    }
    const s = stack(ALONE);
    s.frame(null);
    expect(s.frame(null)).toMatchObject({ history: false, found: [0, 0] });
    s.frame(OCCLUSION);
    expect(s.frame(OCCLUSION)).toMatchObject({ history: true, found: [1, 0.7] });
    s.pipeline.dispose();
  });
});
