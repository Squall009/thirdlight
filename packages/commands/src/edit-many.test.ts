/**
 * An edit of a selection: `setTransform`, `updateEntity` and
 * `setBehaviorProperties` with `entityIds` change every named object in one
 * revision and one history entry, so one undo and one redo take all of them;
 * the change names the further objects' new values (clients take them), and a
 * refusal on any object changes nothing.
 */
import { describe, expect, it } from 'vitest';
import { MAX_REQUEST_BYTES, type SceneV4 } from '@thirdlight/project-model';

import { applyMutation, createCommandState } from './index';
import type { CommandState, ContentDocument } from './index';
import { m2EnvelopeV4 } from './test-fixtures';

const BEFORE = m2EnvelopeV4('contracts/commands/prefab-scenario.before.json');
type State = CommandState<SceneV4>;
type Entity = { id: string; name?: string; static?: boolean; active?: boolean; tags?: number; parentId?: string; components: Record<string, unknown> };

const at = (x: number): { position: number[]; rotation: number[]; scale: number[] } => ({ position: [x, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const DECLARATION = { properties: [{ key: 'speed', type: 'number', label: 'Speed', default: 1, min: 0, max: 100, step: 1 }, { key: 'loop', type: 'boolean', label: 'Loop', default: false }] };

/** Three lamps in a row (the third tagged and running faster), a folder and `more`, in a project with the script and tags they use. */
function state(more: readonly Entity[] = []): State {
  const scene = structuredClone(BEFORE.scene) as unknown as { entities: Entity[] };
  const script = (values: Record<string, unknown>): unknown => ({ behaviorId: 'flicker', values: { speed: 1, loop: false, ...values } });
  scene.entities.push({ id: 'lamp-000001', name: 'Lamp', components: { transform: at(1), behavior: script({}) } });
  scene.entities.push({ id: 'lamp-000002', name: 'Lamp', components: { transform: at(2), behavior: script({ loop: true }) } });
  scene.entities.push({ id: 'lamp-000003', name: 'Lamp', tags: 2, components: { transform: at(3), behavior: script({ speed: 7 }) } });
  scene.entities.push({ id: 'folder-000001', name: 'Lamps', components: { folder: {} } }, ...more);
  const base = structuredClone(BEFORE.content) as unknown as { behaviors: Record<string, unknown>[] };
  const content = {
    ...base,
    tags: [{ bit: 0, name: 'night' }, { bit: 1, name: 'street' }],
    behaviors: [...base.behaviors, { behaviorId: 'flicker', displayName: 'Flicker', declaration: DECLARATION, source: null, publishedRevision: 1 }].sort((a, b) => (String(a['behaviorId']) < String(b['behaviorId']) ? -1 : 1)),
  };
  return createCommandState(scene as unknown as SceneV4, content as unknown as ContentDocument) as unknown as State;
}

let counter = 0;
function run(s: State, op: string, args: Record<string, unknown>): { ok: boolean; state: State; result: Record<string, unknown>; code: string; path: string } {
  counter += 1;
  const out = applyMutation(s, { op, projectId: BEFORE.projectId, expectedRevision: s.scene.revision, requestId: `req-${(0x5d0000 + counter).toString(16).padStart(32, '0')}`, args });
  const result = out.result as unknown as Record<string, unknown> & { ok: boolean; error?: { code: string; path?: string } };
  return { ok: result.ok, state: ((out as { state?: State }).state ?? s) as State, result, code: result.error?.code ?? '', path: result.error?.path ?? '' };
}

const LAMPS = ['lamp-000001', 'lamp-000002', 'lamp-000003'];
const [first, ...rest] = LAMPS as [string, ...string[]];
const entity = (s: State, id: string): Entity => (s.scene.entities as unknown as Entity[]).find((e) => e.id === id)!;
const lamps = (s: State): Entity[] => LAMPS.map((id) => entity(s, id));

/** Undo then redo of one edit: back to `before` for every lamp, then to `after`, one entry each way. */
function undoesAndRedoes(before: State, after: State): void {
  expect(after.scene.revision).toBe(before.scene.revision + 1);
  expect(after.history.entries.length).toBe(before.history.entries.length + 1);
  const undone = run(after, 'undo', {});
  expect(undone.ok, JSON.stringify(undone.result)).toBe(true);
  expect(lamps(undone.state)).toEqual(lamps(before));
  const redone = run(undone.state, 'redo', {});
  expect(redone.ok, JSON.stringify(redone.result)).toBe(true);
  expect(lamps(redone.state)).toEqual(lamps(after));
}

describe('setTransform on several objects', () => {
  it('places each at its own transform, in one undo step, and names the further ones in the change', () => {
    const s0 = state();
    const r = run(s0, 'setTransform', { entityId: first, transform: { position: [1, 5, 0] }, entityIds: rest, transforms: [{ position: [2, 5, 0] }, { position: [3, 5, 0], scale: [2, 2, 2] }] });
    expect(r.ok, JSON.stringify(r.result)).toBe(true);
    expect(lamps(r.state).map((e) => (e.components['transform'] as { position: number[] }).position)).toEqual([[1, 5, 0], [2, 5, 0], [3, 5, 0]]);
    // A field a transform leaves out stays each object's own.
    expect(lamps(r.state).map((e) => (e.components['transform'] as { scale: number[] }).scale[0])).toEqual([1, 1, 2]);
    const change = r.result['change'] as { type: string; id: string; follows?: { entityId: string; component: string; next: { position: number[] } }[] };
    expect([change.type, change.id]).toEqual(['setTransform', first]);
    expect(change.follows?.map((f) => [f.entityId, f.component, f.next.position[1]])).toEqual([[rest[0], 'transform', 5], [rest[1], 'transform', 5]]);
    undoesAndRedoes(s0, r.state);
  });

  it('gives every object the same fields without transforms', () => {
    const r = run(state(), 'setTransform', { entityId: first, transform: { scale: [3, 3, 3] }, entityIds: rest });
    expect(lamps(r.state).map((e) => e.components['transform'])).toEqual([{ ...at(1), scale: [3, 3, 3] }, { ...at(2), scale: [3, 3, 3] }, { ...at(3), scale: [3, 3, 3] }]);
  });

  it('changes nothing when one is refused: a folder, one named twice or missing, a list of another length', () => {
    const s0 = state();
    const transform = { position: [0, 1, 0] };
    const folder = run(s0, 'setTransform', { entityId: first, transform, entityIds: ['folder-000001'] });
    expect([folder.code, folder.path, folder.state === s0]).toEqual(['field_value', '/args/entityIds/0', true]);
    expect(run(s0, 'setTransform', { entityId: first, transform, entityIds: [first] }).code).toBe('field_value');
    expect(run(s0, 'setTransform', { entityId: first, transform, entityIds: [] }).code).toBe('field_value');
    expect(run(s0, 'setTransform', { entityId: first, transform, entityIds: ['nope-000009'] }).code).toBe('entity_not_found');
    expect(run(s0, 'setTransform', { entityId: first, transform, entityIds: rest, transforms: [transform] }).path).toBe('/args/transforms');
    expect(run(s0, 'setTransform', { entityId: first, transform, entityIds: rest, transforms: [transform, {}] }).path).toBe('/args/transforms/1');
    expect(run(s0, 'setTransform', { entityId: first, transform, transforms: [] }).code).toBe('field_missing');
  });

  it('takes a selection larger than one object\'s request', () => {
    const ids = Array.from({ length: 900 }, (_, i) => `post-${String(i + 1).padStart(6, '0')}`);
    const s0 = state(ids.map((id, i) => ({ id, components: { transform: at(i) } })));
    const args = { entityId: ids[0], transform: { position: [0.123456789, 1, 0] }, entityIds: ids.slice(1), transforms: ids.slice(1).map((_, i) => ({ position: [i + 1.123456789, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] })) };
    expect(JSON.stringify(args).length).toBeGreaterThan(MAX_REQUEST_BYTES);
    const r = run(s0, 'setTransform', args);
    expect(r.ok, JSON.stringify(r.result).slice(0, 300)).toBe(true);
    expect((entity(r.state, ids[899]!).components['transform'] as { position: number[] }).position).toEqual([899.123456789, 1, 0]);
    // One object's own request keeps the single bound.
    expect(run(s0, 'updateEntity', { entityId: ids[0], tags: Array.from({ length: 20 }, () => 'x'.repeat(4000)) }).code).toBe('limits_exceeded');
  });
});

describe('updateEntity on several objects', () => {
  it('sets a flag on each, keeping its name, parent and tags, in one undo step', () => {
    const s0 = state();
    const r = run(s0, 'updateEntity', { entityId: first, static: true, entityIds: rest });
    expect(r.ok, JSON.stringify(r.result)).toBe(true);
    expect(lamps(r.state).map((e) => [e.static, e.name, e.tags])).toEqual([[true, 'Lamp', undefined], [true, 'Lamp', undefined], [true, 'Lamp', 2]]);
    const change = r.result['change'] as { id: string; others?: { id: string; next: { static: boolean } }[] };
    expect([change.id, ...(change.others ?? []).map((o) => o.id)]).toEqual(LAMPS);
    expect(change.others?.every((o) => o.next.static)).toBe(true);
    undoesAndRedoes(s0, r.state);
  });

  it('adds and takes off tags without touching the others each has', () => {
    const s0 = state();
    const added = run(s0, 'updateEntity', { entityId: first, addTags: ['Night'], entityIds: rest });
    expect(added.ok, JSON.stringify(added.result)).toBe(true);
    expect(lamps(added.state).map((e) => e.tags)).toEqual([1, 1, 3]);
    undoesAndRedoes(s0, added.state);
    const off = run(added.state, 'updateEntity', { entityId: first, removeTags: ['night'], entityIds: rest });
    expect(lamps(off.state).map((e) => e.tags)).toEqual([undefined, undefined, 2]);
    expect(run(s0, 'updateEntity', { entityId: first, addTags: ['nope'] }).path).toBe('/args/addTags/0');
    expect(run(s0, 'updateEntity', { entityId: first, tags: [], addTags: ['night'] }).code).toBe('field_value');
  });

  it('refuses a name or a parent for several objects', () => {
    const s0 = state();
    expect(run(s0, 'updateEntity', { entityId: first, name: 'Lamp 1', entityIds: rest }).path).toBe('/args/name');
    expect(run(s0, 'updateEntity', { entityId: first, parentId: null, entityIds: rest }).path).toBe('/args/parentId');
    expect(run(s0, 'updateEntity', { entityId: first, static: true, entityIds: ['nope-000009'] }).code).toBe('entity_not_found');
  });
});

describe('setComponent on several objects', () => {
  const light = (s: State): unknown[] => lamps(s).map((e) => e.components['light'] ?? null);

  it('gives each its own part of the values, and takes the component off where that is null', () => {
    const s0 = state();
    const point = { type: 'point', color: '#ffffff', intensity: 2 };
    const lit = run(s0, 'setComponent', { entityId: first, component: 'light', value: point, entityIds: rest });
    expect(lit.ok, JSON.stringify(lit.result)).toBe(true);
    const r = run(lit.state, 'setComponent', { entityId: first, component: 'light', value: { intensity: 5 }, entityIds: rest, values: [null, { color: '#ff0000' }] });
    expect(r.ok, JSON.stringify(r.result)).toBe(true);
    expect(light(r.state)).toEqual([{ ...point, intensity: 5 }, null, { ...point, color: '#ff0000' }]);
    undoesAndRedoes(lit.state, r.state);
    const wrong = run(lit.state, 'setComponent', { entityId: first, component: 'light', value: { intensity: 5 }, entityIds: rest, values: [{ intensity: 6 }, { intensity: 'bright' }] });
    expect([wrong.path, wrong.state === lit.state]).toEqual(['/args/values/1/intensity', true]);
  });
});

describe('setBehaviorProperties on several objects', () => {
  const values = (s: State): unknown[] => lamps(s).map((e) => (e.components['behavior'] as { values: unknown } | undefined)?.values ?? null);

  it('sets one property on each, keeping its other values, in one undo step', () => {
    const s0 = state();
    const r = run(s0, 'setBehaviorProperties', { entityId: first, behaviorId: 'flicker', values: { speed: 3 }, entityIds: rest });
    expect(r.ok, JSON.stringify(r.result)).toBe(true);
    expect(values(r.state)).toEqual([{ speed: 3, loop: false }, { speed: 3, loop: true }, { speed: 3, loop: false }]);
    const change = r.result['change'] as { follows?: { entityId: string; component: string }[] };
    expect(change.follows?.map((f) => [f.entityId, f.component])).toEqual([[rest[0], 'behavior'], [rest[1], 'behavior']]);
    undoesAndRedoes(s0, r.state);
  });

  it('takes the script off each, and gives it to objects without one', () => {
    const s0 = state();
    const off = run(s0, 'setBehaviorProperties', { entityId: first, behaviorId: null, entityIds: rest });
    expect(values(off.state)).toEqual([null, null, null]);
    undoesAndRedoes(s0, off.state);
    const on = run(off.state, 'setBehaviorProperties', { entityId: first, behaviorId: 'flicker', values: { speed: 2 }, entityIds: rest });
    expect(values(on.state)).toEqual([{ speed: 2, loop: false }, { speed: 2, loop: false }, { speed: 2, loop: false }]);
    expect(run(s0, 'setBehaviorProperties', { entityId: first, behaviorId: 'flicker', values: { speed: 300 }, entityIds: rest }).ok).toBe(false);
    expect(run(s0, 'setBehaviorProperties', { entityId: first, behaviorId: 'flicker', values: {}, entityIds: [first] }).path).toBe('/args/entityIds');
  });
});
