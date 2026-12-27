/**
 * The `walker` component: how an empty one walks, what is refused, what it
 * may sit with, and its canonical form.
 */
import { describe, expect, it } from 'vitest';

import type { ModelErrorV2 } from './errors';
import { validateSceneV4 } from './scene-v3';
import { canonicalWalker, validateWalkerComponent, walkerOf, WALKER_FIELDS } from './walker';
import { walker } from './walker-descriptor';

const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

function problems(value: unknown): string[] {
  const errors: ModelErrorV2[] = [];
  validateWalkerComponent(value, '/w', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
}
function sceneProblems(components: Record<string, unknown>): string[] {
  const r = validateSceneV4({ schemaVersion: 4, sceneId: 'main', revision: 1, entities: [{ id: 'npc-000001', components: { transform: T, ...components } }] });
  return r.ok ? [] : r.errors.map((e) => `${e.code} ${e.path}`);
}

describe('walker', () => {
  it('empty is an adult in no hurry who goes round others', () => {
    expect(walkerOf({})).toEqual({ speed: 1.4, acceleration: 5, turnSpeed: 360, avoids: true });
    expect(walkerOf(undefined)).toEqual(walkerOf({}));
    expect(walkerOf({ speed: 4.5, avoids: false })).toEqual({ speed: 4.5, acceleration: 5, turnSpeed: 360, avoids: false });
  });

  it('refuses values out of range, of another kind and unknown fields', () => {
    expect(problems({ speed: 0.01, acceleration: 500, turnSpeed: 3600, avoids: true })).toEqual([]);
    expect(problems([])).toEqual(['field_type /w']);
    expect(problems({ speed: 0, acceleration: Infinity, turnSpeed: '90', avoids: 1, run: true })).toEqual(['field_unexpected /w/run', 'field_value /w/speed', 'field_value /w/acceleration', 'field_value /w/turnSpeed', 'field_type /w/avoids']);
  });

  it('is stored field by field in one order, and only what was set', () => {
    const all = { avoids: false, turnSpeed: 90, acceleration: 2, speed: 1 };
    expect(Object.keys(canonicalWalker(all))).toEqual(WALKER_FIELDS);
    expect(canonicalWalker(all)).toEqual(all);
    const r = validateSceneV4({ schemaVersion: 4, sceneId: 'main', revision: 1, entities: [{ id: 'npc-000001', components: { walker: { avoids: false, speed: 2 }, transform: T } }] });
    expect(r.ok && JSON.stringify(r.normalized.entities[0]!.components)).toBe(`{"transform":${JSON.stringify(T)},"walker":{"speed":2,"avoids":false}}`);
  });

  it('may patrol, fall and be bumped into, but nothing else says where it is, and its collider needs a body', () => {
    const box = { shape: { type: 'capsule', radius: 0.3, height: 1.8 } };
    expect(sceneProblems({ walker: {}, characterBody: {}, collider: box })).toEqual([]);
    expect(sceneProblems({ walker: {}, characterBody: {}, collider: box, patrol: { mode: 'waypoints', waypoints: [[4, 0, 0]], speed: 1 } })).toEqual([]);
    expect(sceneProblems({ walker: {}, patrol: { mode: 'waypoints', waypoints: [[4, 0, 0]], speed: 1 } })).toEqual([]);
    expect(sceneProblems({ walker: {}, gravity: {} })).toEqual([]);
    expect(sceneProblems({ walker: {}, controller: {} })).toEqual(['component_conflict /entities/0/components']);
    expect(sceneProblems({ walker: {}, mover: { waypoints: [[1, 0, 0]], speed: 1, mode: 'loop' } })).toEqual(['component_conflict /entities/0/components']);
    expect(sceneProblems({ walker: {}, netObject: { space: 'game', netId: 1 }, netTransform: {} })).toEqual(['component_conflict /entities/0/components']);
    expect(sceneProblems({ walker: {}, socketAttach: { target: 'npc-000002', node: 'Hand' } })).toEqual(['component_conflict /entities/0/components']);
    expect(sceneProblems({ walker: {}, characterBody: {}, collider: box, physicsBody: {} })).toContain('component_conflict /entities/0/components');
    expect(sceneProblems({ walker: {}, collider: box })).toEqual(['component_missing /entities/0/components/walker']);
  });

  it('is offered as paces the format takes', () => {
    for (const p of walker.presets ?? []) expect(problems(p.value), p.label).toEqual([]);
  });
});
