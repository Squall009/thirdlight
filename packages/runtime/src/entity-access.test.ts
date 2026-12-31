/**
 * `EntityAccess` on its own — the switched-off set with
 * children, a new run, the save record, a conflict with an owned transform
 * intent, the per-step limit, objects that leave, material swaps.
 */
import { describe, expect, it } from 'vitest';
import type { EntityV3 } from '@thirdlight/project-model';

import { EntityAccess, MAX_ENTITY_WRITES_PER_STEP, type EntityAccessHost } from './entity-access';
import { RuntimeMaterials } from './material-params';
import type { DiagnosticErrorEntry, TransformState } from './types';

const T = (x: number, y: number) => ({ position: [x, y, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const ent = (id: string, components: Record<string, unknown>, parentId?: string, extra: Record<string, unknown> = {}): EntityV3 =>
  ({ id, ...(parentId !== undefined ? { parentId } : {}), ...extra, components: { transform: T(0, 0), ...components } }) as unknown as EntityV3;

function harness(entities: EntityV3[]) {
  const docs = new Map(entities.map((e) => [e.id, e]));
  const curr = new Map<string, TransformState>(entities.map((e) => [e.id, { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }]));
  const hidden = new Set<string>();
  const movers = new Map<string, { speed: number; active: boolean }>();
  for (const e of entities) {
    const m = (e.components as { mover?: { speed: number } }).mover;
    if (m !== undefined) movers.set(e.id, { speed: m.speed, active: true });
  }
  const records: DiagnosticErrorEntry[] = [];
  const changes: { off: string[]; on: string[] }[] = [];
  let step = 0;
  let intentWrote = new Set<string>();
  const swapped: [string, Readonly<Record<string, string>> | null][] = [];
  const host: EntityAccessHost = {
    doc: (id) => docs.get(id),
    stepStartTransform: (id) => curr.get(id),
    curr,
    order: () => [...docs.keys()],
    parentOf: (id) => docs.get(id)?.parentId,
    controllerIds: ['player'],
    isKept: () => false,
    keepProblem: () => null,
    setKept: () => undefined,
    isPhysicsBody: (id) => id === 'player' || (docs.get(id)?.components as { collider?: unknown } | undefined)?.collider !== undefined,
    transformIntentWrote: (id) => intentWrote.has(id),
    hiddenAtStepStart: (id) => hidden.has(id),
    setVisible: (id, v) => void (v ? hidden.delete(id) : hidden.add(id)),
    moverState: (id) => movers.get(id) ?? null,
    setMover: (id, p) => void Object.assign(movers.get(id)!, p),
    materials: new RuntimeMaterials(undefined),
    materialIds: () => new Set(['mat-day', 'mat-burnt', 'mat-night']),
    materialsSwapped: (id, swap) => void swapped.push([id, swap]),
    inactiveChanged: (off, on) => void changes.push({ off: [...off], on: [...on] }),
    record: (e) => void records.push(e),
    stepIndex: () => step,
    partRigs: () => null,
    warnParts: () => undefined,
  };
  const access = new EntityAccess(host);
  const h = (id: string) => access.control.handle('script "s" on "x"', id)!;
  return {
    access,
    h,
    curr,
    hidden,
    movers,
    records,
    changes,
    docs,
    swapped,
    next(): void {
      access.applyQueued();
      step += 1;
      intentWrote = new Set();
    },
    intent(id: string): void {
      intentWrote.add(id);
    },
  };
}

describe('EntityAccess', () => {
  it('switching a parent off takes its children along; switching it on brings them back (a child switched off itself stays off)', () => {
    const t = harness([ent('cam', { virtualCamera: { rig: 'fixed' } }), ent('player', { controller: {} }), ent('group', {}), ent('a', {}, 'group'), ent('b', {}, 'a'), ent('c', {})]);
    expect(t.h('b').set('object', { active: false }).ok).toBe(true);
    t.next();
    expect([...t.access.inactive()]).toEqual(['b']);
    expect(t.h('group').set('object', { active: false }).ok).toBe(true);
    t.next();
    expect([...t.access.inactive()].sort()).toEqual(['a', 'b', 'group']);
    expect(t.changes.at(-1)).toEqual({ off: ['group', 'a'], on: [] });
    t.h('group').set('object', { active: true });
    t.next();
    expect([...t.access.inactive()]).toEqual(['b']);
    expect(t.changes.at(-1)).toEqual({ off: [], on: ['group', 'a'] });
    // The object's own flag is what `get` reports (a child under a switched-off parent reads its own).
    expect(t.h('b').get('object')).toMatchObject({ active: false, visible: true });
    // A parent of the character stays on; a camera is a shot like any object (switching it off takes it out of the view).
    const withRig = harness([ent('rig', {}), ent('cam', { virtualCamera: { rig: 'fixed' } }, 'rig'), ent('body', {}), ent('player', { controller: {} }, 'body')]);
    expect(withRig.h('rig').set('object', { active: false }).ok).toBe(true);
    expect(withRig.h('body').set('object', { active: false })).toMatchObject({ ok: false, code: 'entity_character', field: 'object.active' });
  });

  it('what comes is off with its parent, and only what goes from the switched-off set is told', () => {
    const t = harness([ent('group', {}), ent('a', {}, 'group'), ent('other', {})]);
    t.h('group').set('object', { active: false });
    t.next();
    expect([...t.access.inactive()]).toEqual(['group', 'a']);
    t.changes.length = 0;
    const before = t.access.inactive();
    // Copies come under what is on: nothing is told, and the set is the same.
    const arrive = (...es: EntityV3[]): void => {
      for (const e of es) t.docs.set(e.id, e);
      t.access.added(es);
    };
    const leave = (...ids: string[]): void => {
      for (const id of ids) t.docs.delete(id);
      t.access.removed(new Set(ids));
    };
    arrive(ent('shell', {}), ent('smoke', {}, 'shell'), ent('mark', {}, 'other'));
    leave('smoke', 'shell');
    expect([t.access.inactive() === before, t.changes]).toEqual([true, []]);
    // One under what is off, with what is under it.
    arrive(ent('c', {}, 'a'), ent('d', {}, 'c'), ent('e', {}));
    expect([...t.access.inactive()]).toEqual(['group', 'a', 'c', 'd']);
    expect(t.changes).toEqual([{ off: ['c', 'd'], on: [] }]);
    leave('d', 'e');
    expect([...t.access.inactive()]).toEqual(['group', 'a', 'c']);
    // Switched on again, all are back.
    t.h('group').set('object', { active: true });
    t.next();
    expect([...t.access.inactive()]).toEqual([]);
    expect(t.changes.at(-1)).toEqual({ off: [], on: ['group', 'a', 'c'] });
  });

  it('a static object is fixed; a baked light too', () => {
    const t = harness([ent('wall', {}, undefined, { static: true }), ent('sun', { light: { type: 'point', color: '#ffffff', intensity: 3, mode: 'baked' } })]);
    expect(t.h('wall').set('object', { visible: false })).toMatchObject({ ok: false, code: 'entity_static' });
    expect(t.h('wall').set('transform', { position: [1, 0, 0] })).toMatchObject({ ok: false, code: 'entity_static' });
    expect(t.h('sun').set('light', { intensity: 1 })).toMatchObject({ ok: false, code: 'entity_static', field: 'light.intensity' });
  });

  it('a transform an owned intent also wrote this step: the write wins and the conflict is reported', () => {
    const t = harness([ent('box', {})]);
    t.h('box').set('transform', { position: [4, 5, 6] });
    t.intent('box');
    t.next();
    expect(t.curr.get('box')!.position).toEqual([4, 5, 6]);
    expect(t.records).toMatchObject([{ code: 'entity_write', reason: 'conflict', detail: 'transform.position' }]);
    expect(t.access.conflicts).toBe(1);
  });

  it('a refusal is noted once per step, script and field; the write limit per step', () => {
    const t = harness([ent('lamp', { light: { type: 'point', color: '#ffffff', intensity: 3 } })]);
    for (let i = 0; i < 3; i++) t.h('lamp').set('light', { type: 'spot' });
    expect(t.records.length).toBe(1);
    expect(t.access.refused).toBe(3);
    for (let i = 0; i < MAX_ENTITY_WRITES_PER_STEP; i++) expect(t.h('lamp').set('light', { intensity: 1 }).ok).toBe(true);
    expect(t.h('lamp').set('light', { intensity: 2 })).toMatchObject({ ok: false, code: 'write_limit' });
    t.next();
    expect(t.h('lamp').set('light', { intensity: 2 }).ok).toBe(true);
  });

  it('a new run puts every written field back; the save record restores them', () => {
    const t = harness([ent('lamp', { light: { type: 'point', color: '#ffffff', intensity: 3, range: 2 } }), ent('lift', { mover: { waypoints: [[1, 0, 0]], speed: 2, mode: 'loop' } }), ent('box', {})]);
    t.h('lamp').set('light', { intensity: 9 });
    t.h('lift').set('mover', { speed: 5, active: false });
    t.h('box').set('object', { active: false, visible: false });
    t.next();
    const saved = t.access.saveState();
    expect(saved).toEqual({ box: { active: false, visible: false }, lamp: { light: { intensity: 9 } }, lift: { mover: { speed: 5, active: false } } });
    expect(t.access.digestText()).not.toBeNull();
    expect(t.access.checkState(saved)).toBeNull();
    expect(t.access.checkState({ lamp: { light: { type: 'spot' } } })).toMatch(/light\.type is fixed/);
    expect(t.access.checkState({ gone: { active: false } })).toMatch(/not in this game/);
    t.access.reset();
    expect(t.access.lightOverrides().size).toBe(0);
    expect(t.access.inactive().size).toBe(0);
    expect(t.access.digestText()).toBeNull();
    t.access.restoreState(saved);
    expect(t.access.lightOverrides().get('lamp')).toEqual({ intensity: 9 });
    expect([...t.access.inactive()]).toEqual(['box']);
    expect(t.hidden.has('box')).toBe(true);
    expect(t.movers.get('lift')).toEqual({ speed: 5, active: false });
  });

  it('a portal opened by a script reads open the next step, is saved as a written field and restored by the save record', () => {
    const t = harness([ent('door', { voxelPortal: { open: false, stops: { light: true, sight: true, walk: true } } })]);
    expect(t.h('door').set('voxelPortal', { stops: { light: false } })).toMatchObject({ ok: false });
    expect(t.h('door').set('voxelPortal', { open: true }).ok).toBe(true);
    t.next();
    expect(t.access.portalOpen('door')).toBe(true);
    expect(t.h('door').get('voxelPortal')).toMatchObject({ open: true, stops: { light: true, sight: true, walk: true } });
    const saved = t.access.saveState();
    expect(saved).toEqual({ door: { voxelPortal: { open: true } } });
    expect(t.access.checkState(saved)).toBeNull();
    expect(t.access.checkState({ door: { voxelPortal: { open: 'yes' } } })).toMatch(/voxelPortal is \{ open/);
    t.access.reset();
    expect(t.access.portalOpen('door')).toBeUndefined();
    t.access.restoreState(saved);
    expect(t.access.portalOpen('door')).toBe(true);
  });

  it("a fog volume's colour and density written by a script read back the next step, are saved, restored and put back by a new run; its size and edges stay fixed", () => {
    const t = harness([ent('mist', { fogVolume: { size: [6, 3, 4], density: 0.25, color: '#dfe7ef', falloff: 0.5 } }), ent('box', {})]);
    // Fixed fields, a value out of range, a field it has not, an object without one.
    expect(t.h('mist').set('fogVolume', { size: [1, 1, 1] })).toMatchObject({ ok: false, code: 'field_not_writable', field: 'fogVolume.size' });
    expect(t.h('mist').set('fogVolume', { falloff: 1 })).toMatchObject({ ok: false, code: 'field_not_writable', field: 'fogVolume.falloff' });
    expect(t.h('mist').set('fogVolume', { heightFalloff: 1 })).toMatchObject({ ok: false, code: 'field_not_writable', field: 'fogVolume.heightFalloff' });
    expect(t.h('mist').set('fogVolume', { density: 1.5 })).toMatchObject({ ok: false, code: 'field_value', field: 'fogVolume.density' });
    expect(t.h('mist').set('fogVolume', { color: 'red' })).toMatchObject({ ok: false, code: 'field_value', field: 'fogVolume.color' });
    expect(t.h('mist').set('fogVolume', { thickness: 1 })).toMatchObject({ ok: false, code: 'field_unknown' });
    expect(t.h('box').set('fogVolume', { density: 0.5 })).toMatchObject({ ok: false, code: 'component_missing' });
    // Accepted: applied at the end of the step; the step itself reads the authored value.
    expect(t.h('mist').set('fogVolume', { color: '#FF2000', density: 0.75 }).ok).toBe(true);
    expect(t.h('mist').get('fogVolume')).toMatchObject({ density: 0.25, color: '#dfe7ef' });
    t.next();
    expect(t.h('mist').get('fogVolume')).toEqual({ size: [6, 3, 4], density: 0.75, color: '#ff2000', falloff: 0.5, heightFalloff: 0 });
    expect(t.access.visuals.fogVolumes.get('mist')).toEqual({ color: '#ff2000', density: 0.75 });
    // A later write of one field keeps the other.
    t.h('mist').set('fogVolume', { density: 0.1 });
    t.next();
    expect(t.access.visuals.fogVolumes.get('mist')).toEqual({ color: '#ff2000', density: 0.1 });
    const saved = t.access.saveState();
    expect(saved).toEqual({ mist: { fogVolume: { color: '#ff2000', density: 0.1 } } });
    expect(t.access.digestText()).not.toBeNull();
    expect(t.access.checkState(JSON.parse(JSON.stringify(saved)))).toBeNull();
    // A save writing a fixed field, a value out of range, or the fog of an object without one is refused.
    expect(t.access.checkState({ mist: { fogVolume: { size: [1, 1, 1] } } })).toMatch(/fogVolume\.size is fixed/);
    expect(t.access.checkState({ mist: { fogVolume: { density: 3 } } })).toMatch(/fogVolume\.density must be/);
    expect(t.access.checkState({ box: { fogVolume: { density: 0.5 } } })).toMatch(/writes the fogVolume of "box", which has none/);
    // A new run puts the authored values back; the save brings the written ones again.
    t.access.reset();
    expect(t.access.visuals.fogVolumes.size).toBe(0);
    expect(t.h('mist').get('fogVolume')).toMatchObject({ density: 0.25, color: '#dfe7ef' });
    expect(t.access.digestText()).toBeNull();
    t.access.restoreState(JSON.parse(JSON.stringify(saved)));
    expect(t.h('mist').get('fogVolume')).toMatchObject({ density: 0.1, color: '#ff2000' });
    // The object leaves: its writes go with it.
    t.access.removed(new Set(['mist']));
    expect(t.access.visuals.fogVolumes.size).toBe(0);
  });

  it("an interactor's strength written by a script reads back the next step, is saved, restored and put back by a new run; its radius and recovery stay fixed", () => {
    const t = harness([ent('presser', { interactor: { radius: 1.2, strength: 1, recovery: 0.5 } }), ent('box', {})]);
    expect(t.h('presser').set('interactor', { radius: 2 })).toMatchObject({ ok: false, code: 'field_not_writable', field: 'interactor.radius' });
    expect(t.h('presser').set('interactor', { recovery: 2 })).toMatchObject({ ok: false, code: 'field_not_writable', field: 'interactor.recovery' });
    expect(t.h('presser').set('interactor', { strength: 5 })).toMatchObject({ ok: false, code: 'field_value', field: 'interactor.strength' });
    expect(t.h('box').set('interactor', { strength: 0.5 })).toMatchObject({ ok: false, code: 'component_missing' });
    expect(t.h('presser').set('interactor', { strength: 0.25 }).ok).toBe(true);
    expect(t.h('presser').get('interactor')).toMatchObject({ strength: 1 });
    t.next();
    expect(t.h('presser').get('interactor')).toEqual({ radius: 1.2, strength: 0.25, recovery: 0.5 });
    expect(t.access.visuals.interactors.get('presser')).toEqual({ strength: 0.25 });
    const saved = t.access.saveState();
    expect(saved).toEqual({ presser: { interactor: { strength: 0.25 } } });
    expect(t.access.checkState(JSON.parse(JSON.stringify(saved)))).toBeNull();
    expect(t.access.checkState({ presser: { interactor: { radius: 3 } } })).toMatch(/interactor\.radius is fixed/);
    expect(t.access.checkState({ box: { interactor: { strength: 1 } } })).toMatch(/writes the interactor of "box", which has none/);
    t.access.reset();
    expect(t.access.visuals.interactors.size).toBe(0);
    expect(t.access.digestText()).toBeNull();
    t.access.restoreState(JSON.parse(JSON.stringify(saved)));
    expect(t.h('presser').get('interactor')).toMatchObject({ strength: 0.25 });
    t.access.removed(new Set(['presser']));
    expect(t.access.visuals.interactors.size).toBe(0);
  });

  it("a sprite's look written by a script reads back the next step, is saved, restored and put back by a new run; what it plays and how it stands is not written here", () => {
    const t = harness([ent('hero', { sprite: { sheet: 'sheet-hero', animation: 'walk', cutoff: 0.4 } }), ent('box', {})]);
    expect(t.h('hero').set('sprite', { animation: 'run' })).toMatchObject({ ok: false, code: 'field_not_writable', field: 'sprite.animation' });
    expect(t.h('hero').set('sprite', { facing: 'camera' })).toMatchObject({ ok: false, code: 'field_not_writable', field: 'sprite.facing' });
    expect(t.h('hero').set('sprite', { flashAmount: 2 })).toMatchObject({ ok: false, code: 'field_value', field: 'sprite.flashAmount' });
    expect(t.h('hero').set('sprite', { paletteRow: 1.5 })).toMatchObject({ ok: false, code: 'field_value', field: 'sprite.paletteRow' });
    expect(t.h('box').set('sprite', { tint: '#ff0000' })).toMatchObject({ ok: false, code: 'component_missing' });
    expect(t.h('hero').set('sprite', { tint: '#ff0000', flashAmount: 0.5 }).ok).toBe(true);
    expect(t.access.visuals.sprites!.size).toBe(0);
    t.next();
    expect(t.h('hero').get('sprite')).toMatchObject({ sheet: 'sheet-hero', cutoff: 0.4, tint: '#ff0000', flashAmount: 0.5 });
    t.h('hero').set('sprite', { flashAmount: 0 });
    t.next();
    expect(t.access.visuals.sprites!.get('hero')).toEqual({ tint: '#ff0000', flashAmount: 0 });
    const saved = JSON.parse(JSON.stringify(t.access.saveState()));
    expect(saved).toEqual({ hero: { sprite: { tint: '#ff0000', flashAmount: 0 } } });
    expect(t.access.checkState(saved)).toBeNull();
    expect(t.access.checkState({ hero: { sprite: { sheet: 'other' } } })).toMatch(/sprite\.sheet is fixed/);
    t.access.reset();
    expect(t.access.visuals.sprites!.size).toBe(0);
    expect(t.access.digestText()).toBeNull();
    t.access.restoreState(saved);
    expect(t.h('hero').get('sprite')).toMatchObject({ tint: '#ff0000' });
    t.access.removed(new Set(['hero']));
    expect(t.access.visuals.sprites!.size).toBe(0);
  });

  it('objects that leave take their writes along', () => {
    const t = harness([ent('lamp', { light: { type: 'point', color: '#ffffff', intensity: 3 } }), ent('box', {})]);
    t.h('lamp').set('light', { intensity: 9 });
    t.h('box').set('object', { active: false });
    t.next();
    t.access.removed(new Set(['lamp', 'box']));
    expect(t.access.lightOverrides().size).toBe(0);
    expect(t.access.inactive().size).toBe(0);
  });

  it('materials: a swap per slot over the authored mapping, applied with the step; null puts a slot back; a new run, a save and a leaving object', () => {
    const t = harness([ent('house', { model: { asset: { assetId: 'model-house' } }, materials: { roof: 'mat-day' } }), ent('crate', { box: { size: [1, 1, 1] } }), ent('marker', {})]);
    expect(t.h('house').get('materials')).toEqual({ roof: 'mat-day' });
    expect(t.h('house').set('materials', { roof: 'mat-burnt', walls: 'mat-night' }).ok).toBe(true);
    // Applied at the end of the step, as every write.
    expect(t.access.materialSwaps().size).toBe(0);
    t.next();
    expect(t.access.materialSwaps().get('house')).toEqual({ roof: 'mat-burnt', walls: 'mat-night' });
    expect(t.h('house').get('materials')).toEqual({ roof: 'mat-burnt', walls: 'mat-night' });
    expect(t.swapped.at(-1)).toEqual(['house', { roof: 'mat-burnt', walls: 'mat-night' }]);
    // A box without a materials component may swap ("*" is its one slot); an object wearing nothing may not.
    expect(t.h('crate').set('materials', { '*': 'mat-night' }).ok).toBe(true);
    expect(t.h('marker').set('materials', { '*': 'mat-night' })).toMatchObject({ ok: false, code: 'component_missing' });
    // A material the game does not ship, a bad value, an empty patch.
    expect(t.h('house').set('materials', { roof: 'mat-missing' })).toMatchObject({ ok: false, code: 'material_unknown', field: 'materials.roof' });
    expect(t.h('house').set('materials', { roof: 3 } as never)).toMatchObject({ ok: false, field: 'materials.roof' });
    expect(t.h('house').set('materials', {})).toMatchObject({ ok: false, code: 'patch_invalid' });
    t.next();
    // null: the slot back to the authored material.
    t.h('house').set('materials', { walls: null });
    t.next();
    expect(t.access.materialSwaps().get('house')).toEqual({ roof: 'mat-burnt' });
    // The save record keeps the swaps and restores them; a new run puts every material back.
    const saved = t.access.saveState();
    expect(saved['house']).toEqual({ materials: { roof: 'mat-burnt' } });
    expect(t.access.checkState(saved)).toBeNull();
    expect(t.access.checkState({ house: { materials: { roof: 'mat-missing' } } })).toContain('not a material this game ships');
    t.access.reset();
    expect(t.access.materialSwaps().size).toBe(0);
    expect(t.swapped.filter(([id, m]) => m === null).map(([id]) => id).sort()).toEqual(['crate', 'house']);
    t.access.restoreState(saved);
    expect(t.access.materialSwaps().get('house')).toEqual({ roof: 'mat-burnt' });
    expect(t.access.digestText()).toContain('mat-burnt');
    t.access.removed(new Set(['house']));
    expect([...t.access.materialSwaps().keys()]).toEqual(['crate']);
  });
});
