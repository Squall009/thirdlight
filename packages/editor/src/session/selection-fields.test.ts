/** Several objects in the Inspector: which an edit fits, whose values differ, and what can be added to them. */
import type { ComponentDescriptor, DescriptorRegistry, FieldDescriptor, ObjectFieldDescriptor } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { fieldFits } from './descriptor-fields';
import { carriers, otherValues, selectionAddEntries, slotHolders } from './selection-fields';
import type { ProjectedEntity } from './projection';

const f = <T extends FieldDescriptor = FieldDescriptor>(x: Record<string, unknown>): T => ({ label: 'L', tooltip: 't', ...x }) as unknown as T;
const lamp = { key: 'type', in: ['point', 'spot'] };
const LIGHT: ObjectFieldDescriptor = f<ObjectFieldDescriptor>({
  type: 'object',
  key: 'light',
  fields: [
    f({ type: 'enum', key: 'type', required: true, options: [{ value: 'point', label: 'Point' }, { value: 'spot', label: 'Spot' }, { value: 'sun', label: 'Sun' }], default: 'point' }),
    f({ type: 'number', key: 'intensity', unit: 'cd', when: lamp, default: 10 }),
    f({ type: 'number', key: 'intensity', when: { key: 'type', in: ['sun'] }, default: 1 }),
    f({ type: 'number', key: 'range', when: lamp, default: 8 }),
    f<ObjectFieldDescriptor>({ type: 'object', key: 'flicker', fields: [f({ type: 'number', key: 'speed', required: true, default: 2 })] }),
    f({ type: 'list', key: 'stops', item: f({ type: 'number', key: '*' }) }),
  ],
});
const EFFECT: ObjectFieldDescriptor = f<ObjectFieldDescriptor>({
  type: 'object',
  key: 'effect',
  fields: [f({ type: 'ref', key: 'effectId', target: 'effect', required: true }), f({ type: 'map', key: 'params', keyLabel: 'Parameter', value: f({ type: 'json', key: '*', typedBy: 'effectParameter' }) })],
});
const PLAYER: ObjectFieldDescriptor = f<ObjectFieldDescriptor>({ type: 'object', key: 'controller', fields: [f<ObjectFieldDescriptor>({ type: 'object', key: 'capsule', fields: [f({ type: 'number', key: 'height', required: true, default: 1.8 })] })] });
const component = (name: string, value: ObjectFieldDescriptor, extra: Partial<ComponentDescriptor> = {}): ComponentDescriptor => ({ name, label: name, tooltip: 't', category: 'Gameplay', value, add: { kind: 'menu', value: {} }, handles: [], excludes: [], prefab: false, ...extra });
const COMPONENTS = [component('light', LIGHT), component('effect', EFFECT), component('controller', PLAYER), component('behavior', f({ type: 'object', key: 'behavior', fields: [f({ type: 'ref', key: 'behaviorId', target: 'behavior' })] }))];

const object = (id: string, components: Record<string, unknown>, kind = 'entity'): ProjectedEntity => ({ id, kind, components }) as unknown as ProjectedEntity;

describe('an edit fits another object', () => {
  const point = { type: 'point' };
  it('that shows the same field', () => {
    expect(fieldFits(LIGHT, { type: 'spot' }, ['range'], point)).toBe(true);
    expect(fieldFits(LIGHT, { type: 'sun' }, ['range'], point)).toBe(false);
    // The same key, but another field: candela is not a factor.
    expect(fieldFits(LIGHT, { type: 'sun' }, ['intensity'], point)).toBe(false);
    expect(fieldFits(LIGHT, { type: 'sun' }, ['type'], point)).toBe(true);
  });

  it('that has the part, unless the part is shown while absent; the part itself can be given to it', () => {
    const flickers = { type: 'point', flicker: { speed: 1 } };
    expect(fieldFits(LIGHT, point, ['flicker', 'speed'], flickers)).toBe(false);
    expect(fieldFits(LIGHT, { type: 'point', flicker: { speed: 3 } }, ['flicker', 'speed'], flickers)).toBe(true);
    expect(fieldFits(LIGHT, point, ['flicker'], flickers)).toBe(true);
    expect(fieldFits(PLAYER, {}, ['capsule', 'height'], { capsule: { height: 2 } }, ['capsule'])).toBe(true);
  });

  it('whose list has the item', () => {
    const shown = { type: 'point', stops: [1, 2] };
    expect(fieldFits(LIGHT, { type: 'point', stops: [5, 6, 7] }, ['stops', 1], shown)).toBe(true);
    expect(fieldFits(LIGHT, { type: 'point', stops: [5] }, ['stops', 1], shown)).toBe(false);
  });

  it('whose map takes the same keys', () => {
    const shown = { effectId: 'fire', params: { rate: 2 } };
    expect(fieldFits(EFFECT, { effectId: 'fire' }, ['params', 'rate'], shown)).toBe(true);
    expect(fieldFits(EFFECT, { effectId: 'rain', params: { rate: 1 } }, ['params', 'rate'], shown)).toBe(false);
  });
});

describe('the other chosen objects', () => {
  const chosen = [
    object('a', { light: { type: 'point', intensity: 20 } }),
    object('b', { light: { type: 'point' } }),
    object('c', { light: { type: 'point' } }),
    object('d', { light: { type: 'sun', intensity: 3 } }),
    object('e', {}),
  ];

  it('give the stored values of a field where it applies, each different value once', () => {
    const others = otherValues(COMPONENTS, chosen);
    expect(others.at('light', ['intensity'])).toEqual([undefined]);
    expect(others.at('light', ['type'])).toEqual(['point', 'sun']);
    expect(others.at('light', ['range'])).toEqual([undefined]);
    expect(others.at('effect', ['effectId'])).toEqual([]);
    expect(otherValues(COMPONENTS, chosen.slice(0, 1)).at('light', ['type'])).toEqual([]);
  });

  it('carry a component, and a script only when it is the same one', () => {
    expect(carriers(chosen, 'light').map((o) => o.id)).toEqual(['a', 'b', 'c', 'd']);
    const scripted = [object('a', { behavior: { behaviorId: 'flicker' } }), object('b', { behavior: { behaviorId: 'door' } }), object('c', { behavior: { behaviorId: 'flicker' } })];
    expect(carriers(scripted, 'behavior').map((o) => o.id)).toEqual(['a', 'c']);
    expect(carriers([], 'light')).toEqual([]);
  });
});

describe('the objects a material slot is edited on', () => {
  const drawn = (id: string, x: Partial<ProjectedEntity>): ProjectedEntity => ({ ...object(id, {}, x.kind), ...x });
  const chosen = [drawn('a', { kind: 'model', assetId: 'house' }), drawn('b', { kind: 'model', assetId: 'house' }), drawn('c', { kind: 'model', assetId: 'house', piece: 'roof' }), drawn('d', { kind: 'box' }), drawn('e', { kind: 'light' })];

  it('are the ones of the same model for a named slot, and all that draw something for every material', () => {
    expect(slotHolders(chosen, 'walls').map((o) => o.id)).toEqual(['a', 'b']);
    expect(slotHolders(chosen, '*').map((o) => o.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(slotHolders([chosen[4]!, chosen[0]!], 'walls')).toEqual([]);
    expect(slotHolders([], '*')).toEqual([]);
  });
});

describe('adding a component to several objects', () => {
  const reg = {
    components: [
      component('box', f({ type: 'object', key: 'box', fields: [] })),
      component('light', LIGHT, { presets: [{ label: 'Point', value: { type: 'point' } }, { label: 'Sun', value: { type: 'sun' } }] }),
      component('surface', f({ type: 'object', key: 'surface', fields: [] }), { requiresAnyOf: { components: ['box'], reason: 'it colours a shape' } }),
    ],
  } as unknown as DescriptorRegistry;

  it('is offered when one of them can take it, naming the ones that can', () => {
    const entries = selectionAddEntries(reg, [object('a', { box: {} }), object('b', { box: {} }), object('c', { light: {} }), object('files', { folder: {} }, 'folder')]);
    const of = (id: string) => entries.find((e) => e.id === id)!;
    expect(of('light:0')).toMatchObject({ label: 'light: Point (2 of 3)', enabled: true, takers: ['a', 'b'] });
    expect(of('box')).toMatchObject({ label: 'box (1 of 3)', enabled: true, takers: ['c'] });
    expect(of('surface')).toMatchObject({ label: 'surface (2 of 3)', enabled: true, takers: ['a', 'b'] });
  });

  it('says why when none can', () => {
    const [box, , , surface] = selectionAddEntries(reg, [object('a', { box: {}, surface: {} }), object('b', { box: {}, surface: {} })]);
    expect(box).toMatchObject({ label: 'box', enabled: false, reason: 'already on this object', takers: [] });
    expect(surface).toMatchObject({ enabled: false, reason: 'already on this object' });
    expect(selectionAddEntries(reg, []).map((e) => [e.id, e.enabled, e.takers])).toEqual([['box', false, []], ['light:0', false, []], ['light:1', false, []], ['surface', false, []]]);
  });
});
