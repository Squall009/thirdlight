/** An instance set's `impostorSize`: validated against the scatter rules' limits and kept field by field. */
import { describe, expect, it } from 'vitest';

import type { ModelErrorV3 } from './errors';
import { serializeCanonical } from './normalize';
import { SCATTER_LIMITS } from './scatter';
import { canonicalComponentsV3, validateInstancesComponent } from './scene-v3';

const SET = { asset: { assetId: 'rock' }, buffer: 'a'.repeat(64), count: 2, castShadow: true };

const check = (v: unknown): ModelErrorV3[] => {
  const errors: ModelErrorV3[] = [];
  validateInstancesComponent({ ...SET, impostorSize: v }, '/c', errors);
  return errors;
};

const bytes = (instances: Record<string, unknown>): string => {
  const r = serializeCanonical({
    schemaVersion: 4,
    sceneId: 'scene-main',
    revision: 0,
    entities: [{ id: 'set-1', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, instances } }],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return new TextDecoder().decode(r.bytes);
};

describe('instance set impostorSize', () => {
  it('takes a screen size within the scatter rules\' limits, and refuses one out of range', () => {
    const L = SCATTER_LIMITS.impostorSize;
    for (const ok of [L.min, 0.02, L.max]) expect(check(ok)).toEqual([]);
    for (const bad of [L.min / 2, 0, -0.1, L.max + 0.01, Number.NaN, Number.POSITIVE_INFINITY, '0.02', true]) {
      expect(check(bad).map((e) => e.path)).toEqual(['/c/impostorSize']);
    }
  });

  it('round-trips byte for byte, in the stored order, and stays absent when absent', () => {
    const once = bytes({ ...SET, impostorSize: 0.015 });
    expect(bytes(JSON.parse(once).entities[0].components.instances)).toBe(once);
    expect(JSON.parse(once).entities[0].components.instances.impostorSize).toBe(0.015);
    const bounds = { min: [0, 0, 0], max: [1, 1, 1], scale: 1 };
    const c = canonicalComponentsV3({ instances: { impostorSize: 0.02, ...SET, bounds } });
    expect(Object.keys(c.instances!).slice(-2)).toEqual(['bounds', 'impostorSize']);
    const plain = bytes(SET);
    expect(plain).not.toContain('impostorSize');
    expect(canonicalComponentsV3({ instances: SET }).instances).toEqual(SET);
  });
});
