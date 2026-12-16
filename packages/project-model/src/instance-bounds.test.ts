/** An instance set's bounds: made from a buffer, validated, and kept field by field by the canonicalizer. */
import { describe, expect, it } from 'vitest';

import type { ModelErrorV3 } from './errors';
import { instanceBoundsOf, instanceBoundsOfBytes, sameInstanceBounds } from './instance-bounds';
import { serializeCanonical } from './normalize';
import { canonicalComponentsV3, validateInstancesComponent } from './scene-v3';
import { INSTANCE_FLOATS } from './types-v3';

const SET = { asset: { assetId: 'rock' }, buffer: 'a'.repeat(64), count: 2, castShadow: true };

/** A buffer of copies [x, y, z, scale xyz]. */
function buffer(copies: ReadonlyArray<readonly [number, number, number, number, number, number]>): Float32Array {
  const f = new Float32Array(copies.length * INSTANCE_FLOATS);
  copies.forEach(([x, y, z, sx, sy, sz], i) => f.set([x, y, z, 0, 0, 0, 1, sx, sy, sz], i * INSTANCE_FLOATS));
  return f;
}

const check = (v: unknown): ModelErrorV3[] => {
  const errors: ModelErrorV3[] = [];
  validateInstancesComponent({ ...SET, bounds: v }, '/c', errors);
  return errors;
};

describe('instance set bounds', () => {
  it('is the copies’ position box and their largest absolute scale component', () => {
    const f = buffer([[1, 2, 3, 1, 1, 1], [-4.5, 0, 10, 0.5, -2.25, 1], [2, -1, -3, 1, 1, 1]]);
    expect(instanceBoundsOf(f, 3)).toEqual({ min: [-4.5, -1, -3], max: [2, 2, 10], scale: 2.25 });
    // Only the first `count` copies.
    expect(instanceBoundsOf(f, 1)).toEqual({ min: [1, 2, 3], max: [1, 2, 3], scale: 1 });
    // The stored bytes read the same, also from an unaligned view.
    const bytes = new Uint8Array(f.buffer);
    const shifted = new Uint8Array(bytes.length + 1);
    shifted.set(bytes, 1);
    expect(instanceBoundsOfBytes(shifted.subarray(1), 3)).toEqual(instanceBoundsOf(f, 3));
  });

  it('is absent with no copies, a short buffer, any float not finite, or every scale 0', () => {
    const f = buffer([[1, 2, 3, 1, 1, 1], [4, 5, 6, 1, 1, 1]]);
    expect(instanceBoundsOf(f, 0)).toBeUndefined();
    expect(instanceBoundsOf(f, 3)).toBeUndefined();
    for (const k of [0, 4, 9]) {
      const g = f.slice();
      g[INSTANCE_FLOATS + k] = k === 4 ? Number.POSITIVE_INFINITY : Number.NaN;
      expect(instanceBoundsOf(g, 2)).toBeUndefined();
    }
    expect(instanceBoundsOf(buffer([[1, 2, 3, 0, 0, 0]]), 1)).toBeUndefined();
    expect(instanceBoundsOfBytes(new Uint8Array(41), 1)).toBeUndefined();
  });

  it('compares field by field, absent equal to absent only', () => {
    const a = { min: [0, 0, 0] as const, max: [1, 2, 3] as const, scale: 1 };
    expect(sameInstanceBounds(a, { min: [0, 0, 0], max: [1, 2, 3], scale: 1 })).toBe(true);
    expect(sameInstanceBounds(a, { ...a, scale: 2 })).toBe(false);
    expect(sameInstanceBounds(a, { ...a, max: [1, 2, 4] })).toBe(false);
    expect(sameInstanceBounds(undefined, undefined)).toBe(true);
    expect(sameInstanceBounds(a, undefined)).toBe(false);
  });

  it('validates: a box with min ≤ max, finite, scale above 0, no other fields', () => {
    expect(check({ min: [-1, 0, 2.5], max: [3, 0, 2.5], scale: 0.75 })).toEqual([]);
    const bad: Array<[unknown, string]> = [
      [{ min: [2, 0, 0], max: [1, 0, 0], scale: 1 }, '/c/bounds/max'],
      [{ min: [0, Number.NaN, 0], max: [1, 1, 1], scale: 1 }, '/c/bounds/min'],
      [{ min: [0, 0, 0], max: [1, 1, Number.POSITIVE_INFINITY], scale: 1 }, '/c/bounds/max'],
      [{ min: [0, 0], max: [1, 1, 1], scale: 1 }, '/c/bounds/min'],
      [{ min: [0, 0, 0], max: [1, 1, 1], scale: 0 }, '/c/bounds/scale'],
      [{ min: [0, 0, 0], max: [1, 1, 1], scale: -1 }, '/c/bounds/scale'],
      [{ min: [0, 0, 0], max: [1, 1, 1], scale: Number.NaN }, '/c/bounds/scale'],
      [{ min: [0, 0, 0], max: [1, 1, 1] }, '/c/bounds/scale'],
      [{ min: [0, 0, 0], max: [1, 1, 1], scale: 1, radius: 3 }, '/c/bounds/radius'],
      ['box', '/c/bounds'],
    ];
    for (const [v, path] of bad) expect(check(v).map((e) => e.path)).toContain(path);
  });

  it('the canonicalizer keeps bounds byte for byte, and a set without them unchanged', () => {
    const bounds = { min: [-12.5, 0, 3.0000001192092896], max: [250.25, 4, 255.99998474121094], scale: 1.4500000476837158 };
    const scene = (instances: Record<string, unknown>): Record<string, unknown> => ({
      schemaVersion: 4,
      sceneId: 'scene-main',
      revision: 0,
      entities: [{ id: 'set-1', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, instances } }],
    });
    const bytes = (doc: unknown): string => {
      const r = serializeCanonical(doc);
      if (!r.ok) throw new Error(JSON.stringify(r.errors));
      return new TextDecoder().decode(r.bytes);
    };
    const once = bytes(scene({ ...SET, bounds }));
    expect(bytes(JSON.parse(once))).toBe(once);
    const parsed = JSON.parse(once) as { entities: Array<{ components: { instances: { bounds: unknown } } }> };
    expect(parsed.entities[0]!.components.instances.bounds).toEqual(bounds);
    // A set without bounds: the same bytes as before bounds existed.
    const plain = bytes(scene(SET));
    expect(plain).not.toContain('bounds');
    expect(bytes(JSON.parse(plain))).toBe(plain);
    // The components' canonicalizer alone: fields in the stored order, nothing added.
    const c = canonicalComponentsV3({ instances: { ...SET, bounds: { scale: 2, max: [1, 1, 1], min: [0, 0, 0] } } });
    expect(Object.keys(c.instances!.bounds!)).toEqual(['min', 'max', 'scale']);
    expect(canonicalComponentsV3({ instances: SET }).instances).toEqual(SET);
  });
});
