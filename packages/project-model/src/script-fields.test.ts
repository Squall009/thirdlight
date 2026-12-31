/**
 * The script access table (what `ctx.entity(ref).get/set`
 * reads and writes) and the descriptor-based write check.
 */
import { describe, expect, it } from 'vitest';

import { DESCRIPTORS } from './descriptors';
import { SCRIPT_ACCESS_SCHEMA_VERSION, checkScriptPatch, scriptAccessTable, scriptComponentAccess, scriptSnapshot } from './script-fields';
import { PROJECT_SCHEMA_VERSION } from './project-schema';

describe('script access marks', () => {
  it('is versioned with the project schema and pinned for it', () => {
    const t = scriptAccessTable();
    expect(t.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(SCRIPT_ACCESS_SCHEMA_VERSION).toBe(8);
    // A field renamed, unmarked or newly marked changes this digest. A rename or an unmarked field is a
    // schema change (bump the project schemaVersion with an upgrade, then re-pin here for the new version);
    // a new optional field or component only adds to what scripts read — nothing they read before
    // changes — and re-pins for the same version.
    const digest = fnv(JSON.stringify(t));
    expect({ schemaVersion: t.schemaVersion, digest }).toEqual({ schemaVersion: 8, digest: PINNED_V8 });
  });

  it('writable fields are exactly the listed first set, all of them readable', () => {
    const t = scriptAccessTable();
    const writable = Object.entries(t.components).filter(([, a]) => a.write.length > 0).map(([c, a]) => `${c}:${a.write.join(',')}`);
    expect(writable).toEqual(['object:active,visible,keepLoaded', 'transform:position,rotation,scale', 'sprite:tint,paletteRow,flash,flashAmount,cutoff,lightWrap,inFocus', 'materials:*', 'materialParams:*', 'fogVolume:density,color', 'interactor:strength', 'viewAttach:position,rotation,scale,fovY', 'light:color,intensity,range,lightMask,shadowCasterMask', 'mover:speed,active', 'parts:slots', 'voxelPortal:open']);
    for (const a of Object.values(t.components)) for (const w of a.write) expect(a.read).toContain(w);
  });

  it('the fixed-at-run-time data is not writable, and bulk data is not readable', () => {
    for (const c of ['instances', 'blockLayer', 'folder']) expect(scriptComponentAccess(c)).toBeNull();
    for (const [c, key] of [['collider', 'shape'], ['model', 'asset'], ['light', 'type'], ['light', 'castShadow'], ['object', 'static']] as const) {
      expect(scriptComponentAccess(c)?.write ?? []).not.toContain(key);
    }
    // A material swap is written (the renderer loads the material before it shows); the model it dresses is fixed.
    expect(scriptComponentAccess('materials')?.write).toEqual(['*']);
    // `visible` is stored (how the object starts) and scripts write it while the game runs.
    const visible = DESCRIPTORS.entity.fields.find((f) => f.key === 'visible');
    expect(visible?.runtimeOnly).toBeUndefined();
    expect(visible?.runtimeWritable).toBe(true);
  });

  it('checks a patch against the descriptors: unknown, fixed, not applicable, out of range', () => {
    const point = { type: 'point', color: '#ffffff', intensity: 30, range: 8 };
    expect(checkScriptPatch('light', point, { intensity: 60, color: '#FF0000', range: 0 })).toEqual({ ok: true, fields: [['intensity', 60], ['color', '#ff0000'], ['range', 0]] });
    const refused = (component: string, current: Record<string, unknown>, patch: unknown): unknown => {
      const r = checkScriptPatch(component, current, patch);
      return r.ok ? null : { field: r.problem.field, code: r.problem.code };
    };
    expect(refused('light', point, { type: 'spot' })).toEqual({ field: 'light.type', code: 'field_not_writable' });
    expect(refused('light', point, { glow: 1 })).toEqual({ field: 'light.glow', code: 'field_unknown' });
    expect(refused('light', { type: 'directional', color: '#ffffff', intensity: 1 }, { range: 4 })).toEqual({ field: 'light.range', code: 'field_not_applicable' });
    expect(refused('light', point, { intensity: -1 })).toEqual({ field: 'light.intensity', code: 'field_value' });
    expect(refused('light', point, { color: 'red' })).toEqual({ field: 'light.color', code: 'field_value' });
    expect(refused('light', point, 5)).toEqual({ field: 'light', code: 'patch_invalid' });
    expect(refused('light', point, {})).toEqual({ field: 'light', code: 'patch_invalid' });
    expect(refused('instances', {}, { chunkSize: 4 })).toEqual({ field: 'instances', code: 'component_unknown' });
    expect(refused('nothing', {}, {})).toEqual({ field: 'nothing', code: 'component_unknown' });
    // A refused field refuses the whole patch (nothing of it is written).
    expect(refused('light', point, { intensity: 5, type: 'spot' })).toEqual({ field: 'light.type', code: 'field_not_writable' });
    expect(refused('mover', { waypoints: [[1, 0, 0]], speed: 2, mode: 'loop' }, { speed: 0 })).toEqual({ field: 'mover.speed', code: 'field_value' });
    expect(checkScriptPatch('mover', { waypoints: [[1, 0, 0]], speed: 2, mode: 'loop' }, { speed: 5, active: false })).toEqual({ ok: true, fields: [['speed', 5], ['active', false]] });
    expect(refused('object', {}, { static: true })).toEqual({ field: 'object.static', code: 'field_not_writable' });
    expect(refused('object', {}, { components: {} })).toEqual({ field: 'object.components', code: 'field_unknown' });
    // A rotation is normalized; a scale is above 0.
    const rot = checkScriptPatch('transform', {}, { rotation: [0, 0, 0, 2] });
    expect(rot.ok && rot.fields[0]![1]).toEqual([0, 0, 0, 1]);
    expect(refused('transform', {}, { scale: [1, 0, 1] })).toEqual({ field: 'transform.scale', code: 'field_value' });
    expect(refused('transform', {}, { position: [1, 2] })).toEqual({ field: 'transform.position', code: 'field_value' });
    // Material parameters: the value is a map (its values are the runtime's to check).
    expect(checkScriptPatch('materialParams', {}, { glow: { strength: 2 } }).ok).toBe(true);
    expect(refused('materialParams', {}, [1])).toEqual({ field: 'materialParams', code: 'patch_invalid' });
  });

  it('a snapshot holds the readable fields (with the engine defaults), frozen', () => {
    const s = scriptSnapshot('light', { type: 'point', color: '#ffffff', intensity: 30 });
    expect(s).toMatchObject({ type: 'point', color: '#ffffff', intensity: 30, range: 0, decay: 2 });
    expect(Object.isFrozen(s)).toBe(true);
    const obj = scriptSnapshot('object', { id: 'a-000001', active: true, visible: true, locked: true, components: {} } as never);
    expect(Object.keys(obj).sort()).toEqual(['active', 'id', 'keepLoaded', 'parentId', 'static', 'tags', 'visible']);
  });
});

// The pinned digest of what scripts may read on schemaVersion 8 objects and components: a change to it is a change scripts can see
// (re-pinned for an added optional field, as the voxel world's blend distance and its brick bake level and the model's
// `stamp` and `stampNoCollide`, and for `foliageBend` renamed `interactor` by the recorded schema 8 step that upgrades every project on open;
// re-pinned when block layers were retired: their components' fields left the table, as ctx.grid left the scripts;
// re-pinned when a fog volume's colour and density became writable;
// re-pinned for the network object and network transform components, read-only additions;
// re-pinned for the model's optional `lod` (read-only) and an interactor's strength becoming writable;
// re-pinned when a character's part slots became writable (`parts.slots`, as ctx.parts writes them);
// re-pinned for the sprite component, its look values writable;
// re-pinned for the model's optional `springs`, a read-only addition;
// re-pinned for the climb mark and ledge components and the controller's ledge fields, read-only additions;
// re-pinned for the physics body component and the controller's weight and push strength, and for a first
// person camera's fields and a player facing the view, read-only additions;
// re-pinned for an object held in the view, its place and field of view writable;
// re-pinned for the character body, for the walker, for the senses with the colliders eyes see through, for how water
// lifts and holds a physics body, and for who decides an object online, read-only additions;
// re-pinned for the collider's optional `echo`, a read-only addition).
const PINNED_V8 = '3a6c51de7a15f978';

/** 64-bit FNV-1a (two 32-bit lanes) of a text (project-model tests use no Node builtins). */
function fnv(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x050c5d1f;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ (c + 1), 0x01000193) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}
