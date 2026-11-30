/**
 * The generic Inspector against the real descriptor registry and
 * the real command layer, on a neutral v4 fixture (a camera, two lights, two
 * boxes, an empty object):
 *
 * - every descriptor field (components and content blocks, nested) has a
 *   widget;
 * - every component "+ Add component" offers without a choice is added with
 *   its descriptor value, and every preset too — one `setComponent` each;
 * - every editable field of every added component (top level and one nested
 *   object deep) is edited through the Inspector's `componentPatch` — one
 *   command, accepted — and one undo restores the component exactly;
 * - removing each component is one command and one undo brings it back.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { DESCRIPTORS, RETIRED_SETTINGS, RETIRED_SPLINE_SECTIONS, isRetiredComponent, validateContentV4, validateSceneV4, type FieldDescriptor, type ObjectFieldDescriptor } from '@thirdlight/project-model';
import { applyMutation, createCommandState, type CommandState, type ContentDocument } from '@thirdlight/commands';
import { addEntries, componentPatch, firstReference, seedsOf, visibleFields, widgetFor, type FieldPath } from '@thirdlight/editor/descriptor-fields';

type Any = any;
type State = CommandState<Any>;

const DIR = join(__dirname, '..', '..', '..', 'fixtures', 'commands', 'scenarios', '01-retry-lost-ack', 'disk-before');

function fresh(): State {
  const sceneFile = JSON.parse(readFileSync(join(DIR, 'scenes', 'scene-main.json'), 'utf8')) as { scene: unknown };
  const contentFile = JSON.parse(readFileSync(join(DIR, 'content.json'), 'utf8')) as { revision: number; content: unknown };
  const scene = validateSceneV4(sceneFile.scene);
  // content.json holds the project-wide settings; the corpus has no resource files (no prefabs or behaviors).
  const content = validateContentV4({ prefabs: [], behaviors: [], ...(contentFile.content as object) });
  if (!scene.ok || !content.ok) throw new Error('fixture invalid');
  return createCommandState({ ...scene.normalized, revision: Math.max(scene.normalized.revision, contentFile.revision) }, content.normalized as unknown as ContentDocument) as State;
}

let counter = 0;
function run(state: State, op: string, args: Record<string, unknown>): { ok: boolean; state: State; result: Any } {
  counter += 1;
  const out = applyMutation(state, { op, projectId: 'demo-0003', expectedRevision: state.scene.revision, requestId: `req-${(0x15f00000 + counter).toString(16).padStart(32, '0')}`, args });
  return { ok: out.ok, state: (out as { state?: State }).state ?? state, result: out.result };
}
function must(state: State, op: string, args: Record<string, unknown>, what: string): State {
  const r = run(state, op, args);
  expect(r.ok, `${what}: ${JSON.stringify(r.result)}`).toBe(true);
  return r.state;
}
const componentsOf = (s: State, id: string): Record<string, unknown> => s.scene.entities.find((e: Any) => e.id === id)!.components;

/** A different valid value for a field, or undefined when it has no simple one (references, lists, maps). */
function nudge(f: FieldDescriptor, current: unknown): unknown {
  switch (f.type) {
    case 'number':
    case 'int': {
      if (f.type === 'int' && f.values !== undefined && f.values.length > 1) {
        // A choice of numbers (the step rate): another allowed value.
        const now = current ?? f.default;
        return f.values.find((v) => v !== now);
      }
      const step = f.type === 'int' ? 1 : f.step ?? 0.1;
      const c = typeof current === 'number' ? current : typeof f.default === 'number' ? f.default : f.min ?? 0;
      let n = c + step;
      if (f.max !== undefined && (n > f.max || (f.type === 'number' && f.maxExclusive === true && n >= f.max))) n = c - step;
      if (f.min !== undefined && n < f.min) n = f.min;
      if (f.type === 'number' && f.nonZero === true && n === 0) n = step;
      return Number(n.toFixed(6));
    }
    case 'bool':
      return !(current ?? f.default ?? false);
    case 'enum': {
      const now = current ?? f.default;
      return f.options.find((o) => o.value !== now)?.value;
    }
    case 'color':
      return current === '#123456' ? '#654321' : '#123456';
    case 'vec2':
    case 'vec3': {
      const n = f.type === 'vec2' ? 2 : 3;
      const c = Array.isArray(current) ? (current as number[]) : Array.isArray(f.default) ? (f.default as number[]) : new Array(n).fill(0);
      const step = f.step ?? 0.1;
      let x = (c[0] ?? 0) + step;
      if (f.max !== undefined && x > f.max) x = (c[0] ?? 0) - step;
      const edited = Number(x.toFixed(6));
      // Tied components (a cell's x and z) move with the first one, as the Inspector edits them.
      return c.map((v, i) => (i === 0 || (f.same?.includes(0) === true && f.same.includes(i)) ? edited : v));
    }
    case 'signal':
    case 'string':
      return f.format === 'counter' || f.format === 'identifier' || f.format === 'id' || f.type === 'signal' ? 'edited_value' : 'Edited value';
    default:
      return undefined;
  }
}

describe('the generic Inspector over the real registry', () => {
  it('has a widget for every field of every component and content block', () => {
    const seen = new Set<string>();
    const walk = (f: FieldDescriptor): void => {
      const w = widgetFor(f);
      expect(w, `${f.key} (${f.type})`).toBeTruthy();
      seen.add(w);
      if (f.type === 'object') f.fields.forEach(walk);
      if (f.type === 'list') walk(f.item);
      if (f.type === 'map') walk(f.value);
    };
    for (const c of DESCRIPTORS.components) walk(c.value);
    for (const b of DESCRIPTORS.content) walk(b.value);
    // (No component or content field is multiline; the UI editor's rich text fields are its own panel's.)
    for (const w of ['number', 'int', 'bool', 'enum', 'vector', 'euler', 'color', 'asset', 'entity', 'scene', 'ref', 'signal', 'text', 'object', 'list', 'map', 'readonly']) expect(seen, w).toContain(w);
  });

  it('adds every menu component (and preset) with its descriptor value, edits each field in one undoable command, removes it', () => {
    const entries = addEntries(DESCRIPTORS, new Set(['transform'])).filter((e) => e.enabled && e.pick.length === 0);
    const needs = (name: string): string | undefined => DESCRIPTORS.components.find((c) => c.name === name)?.requiresAnyOf?.components.find((x) => x !== 'model' && x !== 'instances');
    const edited: string[] = [];
    expect(entries.length).toBeGreaterThan(15);
    for (const entry of entries) {
      let s = fresh();
      // Room for any light type: the fixture's own lights go.
      for (const id of ['light-0001', 'light-0002']) s = must(s, 'deleteEntity', { entityId: id }, `delete ${id}`);
      // A spawn a field can name (a scene transition's arrival).
      s = must(s, 'createEntity', { kind: 'group', name: 'Spawn', components: { playerSpawn: {} } }, 'create a spawn');
      const created = run(s, 'createEntity', { kind: 'group', name: entry.label });
      expect(created.ok).toBe(true);
      s = created.state;
      const target = String(created.result.createdId);
      const pre = needs(entry.component);
      if (pre !== undefined) s = must(s, 'setComponent', { entityId: target, component: pre, value: addValueOf(pre) }, `${entry.label}: add ${pre}`);
      // A retired format (a block layer, a terrain, generated architecture, a spline's terrain or scatter section) is refused.
      const value = entry.value as Record<string, unknown>;
      if (isRetiredComponent(entry.component) || (entry.component === 'spline' && RETIRED_SPLINE_SECTIONS.some((k) => value[k] !== undefined))) {
        expect(run(s, 'setComponent', { entityId: target, component: entry.component, value }).result.error?.code, `add ${entry.label}`).toBe('retired_format');
        continue;
      }
      s = must(s, 'setComponent', { entityId: target, component: entry.component, value }, `add ${entry.label}`);

      // Every editable field: one command, accepted; one undo restores the component.
      const desc = DESCRIPTORS.components.find((c) => c.name === entry.component)!.value as ObjectFieldDescriptor;
      const paths: FieldPath[] = [];
      const value0 = componentsOf(s, target)[entry.component] as Record<string, unknown>;
      for (const f of visibleFields({ desc, value: value0 })) {
        if (f.readOnly === true) continue;
        if (f.type === 'object') {
          // An absent optional object (the player's capsule, camera bounds) is created by editing one of its fields.
          for (const g of visibleFields({ desc: f, value: (value0[f.key] ?? {}) as Record<string, unknown>, parent: { desc, value: value0 } })) if (g.readOnly !== true) paths.push([f.key, g.key]);
        } else paths.push([f.key]);
      }
      for (const path of paths) {
        // A world's sea and water table name a liquid voxel material of the project, which the fixture has none of
        // (each set, read back and refused over HTTP in voxel-world/voxel-fluid-formats.test.ts).
        if (entry.component === 'voxelWorld' && (path[0] === 'sea' || path[0] === 'waterTable')) continue;
        const before = componentsOf(s, target)[entry.component] as Record<string, unknown>;
        let f: FieldDescriptor | undefined = desc;
        let cur: unknown = before;
        for (const p of path) {
          f = (f as ObjectFieldDescriptor).fields.filter((x) => x.key === p).find((x) => visibleFields({ desc: f as ObjectFieldDescriptor, value: (cur ?? {}) as Record<string, unknown> }).includes(x));
          cur = (cur as Record<string, unknown> | undefined)?.[String(p)];
        }
        if (f === undefined) continue;
        const next = nudge(f, cur);
        if (next === undefined) continue;
        // The fixture's scene can be named (an absent scene transition is made with its required scene when one of its fields is edited).
        const pickers = { assets: [], scenes: [{ sceneId: String((s.scene as Any).sceneId), name: 'Main' }], refs: {}, entities: s.scene.entities.map((e: Any) => ({ id: e.id, name: e.name ?? e.id, components: Object.keys(e.components) })) };
        const patch = componentPatch(desc, before, path, next, { seeds: seedsOf(DESCRIPTORS.components.find((c) => c.name === entry.component)!), pick: (g) => firstReference(g, pickers) });
        if (patch === null) continue;
        const r = run(s, 'setComponent', { entityId: target, component: entry.component, value: patch });
        if (entry.component === 'spline' && (RETIRED_SPLINE_SECTIONS as readonly string[]).includes(String(path[0]))) {
          expect(r.result.error?.code, `${entry.label} ${path.join('/')}`).toBe('retired_format');
          continue;
        }
        expect(r.ok, `${entry.label} ${path.join('/')} = ${JSON.stringify(next)} → ${JSON.stringify(patch)}: ${JSON.stringify(r.result.error ?? r.result)}`).toBe(true);
        edited.push(`${entry.component}.${path.join('.')}`);
        const undone = must(r.state, 'undo', {}, `undo ${entry.label} ${path.join('/')}`);
        expect(componentsOf(undone, target)[entry.component], `${entry.label} ${path.join('/')} undo`).toEqual(before);
      }

      // Remove: one command; one undo brings it back.
      const kept = componentsOf(s, target)[entry.component];
      const removed = must(s, 'setComponent', { entityId: target, component: entry.component, value: null }, `remove ${entry.label}`);
      expect(componentsOf(removed, target)[entry.component]).toBeUndefined();
      const back = must(removed, 'undo', {}, `undo remove ${entry.label}`);
      expect(componentsOf(back, target)[entry.component]).toEqual(kept);
    }
    // The edits reached the fields a designer tunes.
    for (const k of ['box.size', 'virtualCamera.fovY', 'virtualCamera.near', 'virtualCamera.far', 'light.type', 'light.intensity', 'trigger.shape', 'patrol.mode', 'hitbox.shape', 'collectible.counter', 'controller.capsule.radius', 'fogVolume.density'])
      expect(edited, k).toContain(k);
  });
});

describe('content blocks edited from their descriptors (every settings field included)', () => {
  it('edits every settings field in one setSettings each, undoable', () => {
    const desc = DESCRIPTORS.content.find((b) => b.key === 'settings')!.value as ObjectFieldDescriptor;
    const s = fresh();
    const edited: string[] = [];
    for (const f of desc.fields) {
      const next = nudge(f, (s.content as Any).settings?.[f.key]);
      expect(next, f.key).not.toBeUndefined();
      const r = run(s, 'setSettings', { settings: { [f.key]: next } });
      // A retired setting is kept as stored, never set.
      if ((RETIRED_SETTINGS as readonly string[]).includes(f.key)) {
        expect(r.result.error?.code, f.key).toBe('retired_format');
        continue;
      }
      expect(r.ok, `${f.key} = ${JSON.stringify(next)}: ${JSON.stringify(r.result.error ?? r.result)}`).toBe(true);
      expect((r.state.content as Any).settings[f.key], f.key).toBe(next);
      const undone = must(r.state, 'undo', {}, `undo ${f.key}`);
      expect((undone.content as Any).settings, `${f.key} undo`).toEqual((s.content as Any).settings);
      edited.push(f.key);
    }
    for (const k of ['gravity_y', 'fixed_step_hz', 'audio_voices', 'music_fade_s', 'animation_crossfade_s']) expect(edited, k).toContain(k);
  });
});

function addValueOf(name: string): Record<string, unknown> {
  const add = DESCRIPTORS.components.find((c) => c.name === name)!.add;
  return add.kind === 'menu' || add.kind === 'pick' ? (JSON.parse(JSON.stringify(add.value)) as Record<string, unknown>) : {};
}
