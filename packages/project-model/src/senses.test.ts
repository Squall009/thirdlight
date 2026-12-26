/**
 * The `senses` component: how an empty one notices, what is refused, its
 * canonical form, and the collider field that lets eyes through.
 */
import { describe, expect, it } from 'vitest';

import { colliderSeenThrough } from './collider-fields';
import type { ModelErrorV2 } from './errors';
import { validateSceneV4 } from './scene-v3';
import { canonicalSenses, SENSES_FIELDS, sensesOf, validateSensesComponent, type SensesComponent } from './senses';
import { senses } from './senses-descriptor';

const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

function problems(value: unknown): string[] {
  const errors: ModelErrorV2[] = [];
  validateSensesComponent(value, '/s', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
}
const scene = (components: Record<string, unknown>): ReturnType<typeof validateSceneV4> => validateSceneV4({ schemaVersion: 4, sceneId: 'main', revision: 1, entities: [{ id: 'npc-000001', components: { transform: T, ...components } }] });

describe('senses', () => {
  it('empty is a person who looks out for the players', () => {
    expect(sensesOf({})).toEqual({ sight: 25, angle: 130, near: 1.2, hearing: 1, notices: 0.6, remembers: 20, eyes: null, players: true, tags: [] });
    expect(sensesOf(undefined)).toEqual(sensesOf({}));
    expect(sensesOf({ sight: 40, players: false, tags: ['people'] })).toEqual({ ...sensesOf({}), sight: 40, players: false, tags: ['people'] });
  });

  it('refuses values out of range, of another kind and unknown fields', () => {
    expect(problems({ sight: 0, angle: 360, near: 0, hearing: 0, notices: 0, remembers: 0, eyes: [0, 1.6, 0], players: true, tags: ['a', 'b'] })).toEqual([]);
    expect(problems([])).toEqual(['field_type /s']);
    expect(problems({ sight: -1, angle: 0, near: '1', hearing: NaN, notices: 601, remembers: Infinity })).toEqual(['sight', 'angle', 'near', 'hearing', 'notices', 'remembers'].map((k) => `field_value /s/${k}`));
    expect(problems({ eyes: [0, 1.6], players: 1, tags: [], smell: 2 })).toEqual(['field_unexpected /s/smell', 'field_value /s/eyes', 'field_type /s/players', 'field_value /s/tags']);
    for (const tags of [['two words'], ['People', 'people'], ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], 'people']) expect(problems({ tags }), JSON.stringify(tags)).toEqual(['field_value /s/tags']);
  });

  it('is stored field by field in one order, and only what was set', () => {
    const all: SensesComponent = { tags: ['people'], players: false, eyes: [0, 1.6, 0], remembers: 5, notices: 1, hearing: 2, near: 1, angle: 90, sight: 10 };
    expect(Object.keys(canonicalSenses(all))).toEqual(SENSES_FIELDS);
    expect(canonicalSenses(all)).toEqual(all);
    const r = scene({ senses: { near: 0, sight: 12 } });
    expect(r.ok && JSON.stringify(r.normalized.entities[0]!.components)).toBe(`{"transform":${JSON.stringify(T)},"senses":{"sight":12,"near":0}}`);
  });

  it('is offered as presets the format takes', () => {
    for (const p of senses.presets ?? []) expect(problems(p.value), p.label).toEqual([]);
  });

  it('a collider says whether eyes see through it', () => {
    const shape = { type: 'box', hx: 1, hy: 1, hz: 0.05 };
    const pane = scene({ collider: { sight: 'pass', shape } });
    expect(pane.ok && pane.normalized.entities[0]!.components.collider).toEqual({ shape, sight: 'pass' });
    expect([{ shape, sight: 'pass' }, { shape, sight: 'stop' }, { shape }, undefined].map(colliderSeenThrough)).toEqual([true, false, false, false]);
    const wrong = scene({ collider: { shape, sight: true } });
    expect(wrong.ok ? [] : wrong.errors.map((e) => `${e.code} ${e.path}`)).toEqual(['field_value /entities/0/components/collider/sight']);
  });
});
