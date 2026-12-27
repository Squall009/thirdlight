/**
 * The generic Inspector's model — pure functions over the
 * component and content descriptors (`queryGameConfig {descriptors:true}`).
 *
 * - `widgetFor`: one widget per field type (number/int with unit, range and
 *   step, a layer mask as one checkbox per bit, bool, enum, vec2/vec3, quat as Euler degrees, colour, asset ref
 *   with its kinds, entity ref, scene ref, named refs, signal, string,
 *   nested object, list, map; tool-written and loosely typed values are
 *   shown read-only).
 * - `visibleFields`: the fields that apply to a value (`when` conditions on a
 *   sibling or, with `../`, on the enclosing object; a key listed twice shows
 *   the variant that holds).
 * - `componentPatch`: one edit (a path and a new value, or `undefined` to
 *   remove it) → the partial top-level value the existing commands take
 *   (`setComponent`, `setTransform`, the content `set…` ops): fields that stop
 *   applying are dropped, required fields that start applying get the value
 *   of a preset of that variant, a fitting reference or their default
 *   (`Fill`), an optional
 *   field set to its default is removed (absent means the default). `null`
 *   = nothing changed.
 * - `addEntries`: the "+ Add component" list with the descriptor defaults and
 *   presets; components that cannot be added say why (already present,
 *   excluded by another component, needs another component, made by a tool).
 * - `createEntries`: the GameObject menu's create entries, from
 *   the descriptors' `create` lists.
 *
 * Types only from project-model (the editor never imports its values); no
 * DOM, no React — unit-tested in `descriptor-fields.test.ts` and against the
 * real registry and commands in `tests/integration/m15-inspector`.
 */
import type {
  ComponentDescriptor,
  DescriptorJson,
  DescriptorRegistry,
  FieldCondition,
  FieldDescriptor,
  MapFieldDescriptor,
  ObjectFieldDescriptor,
} from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

export type WidgetKind =
  | 'number'
  | 'int'
  | 'mask'
  | 'bool'
  | 'enum'
  | 'vector'
  | 'euler'
  | 'color'
  | 'asset'
  | 'entity'
  | 'scene'
  | 'ref'
  | 'signal'
  | 'text'
  | 'multiline'
  | 'object'
  | 'list'
  | 'map'
  | 'readonly';

/** A path from a component (or content block) root: object keys, map keys and list indices. */
export type FieldPath = readonly (string | number)[];

type Obj = Record<string, unknown>;

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** The widget that edits a field. */
export function widgetFor(f: FieldDescriptor): WidgetKind {
  if (f.readOnly === true) return 'readonly';
  switch (f.type) {
    case 'number':
      return 'number';
    case 'int':
      return f.mask !== undefined ? 'mask' : 'int';
    case 'bool':
      return 'bool';
    case 'enum':
      return 'enum';
    case 'vec2':
    case 'vec3':
      return 'vector';
    case 'quat':
      return 'euler';
    case 'color':
      return 'color';
    case 'assetRef':
      return 'asset';
    case 'entityRef':
      return 'entity';
    case 'sceneRef':
      return 'scene';
    case 'ref':
      return 'ref';
    case 'signal':
      return 'signal';
    case 'string':
      return f.format === 'multiline' ? 'multiline' : 'text';
    case 'object':
      return 'object';
    case 'list':
      return 'list';
    case 'map':
      return 'map';
    case 'components':
    case 'json':
      return 'readonly';
  }
}

/** A number field small enough for a slider next to its text box (both ends bounded). */
export function sliderRange(f: FieldDescriptor): { min: number; max: number; step: number } | null {
  if (f.type !== 'number' && f.type !== 'int') return null;
  if (intChoices(f) !== null) return null;
  if (f.min === undefined || f.max === undefined || !(f.max - f.min <= 10_000)) return null;
  const step = f.step ?? (f.type === 'int' ? 1 : (f.max - f.min) / 100);
  return { min: f.min, max: f.max, step };
}

/** A number limited to a list of values (e.g. the step rate, a cell size) is a choice, not a free number. */
export function intChoices(f: FieldDescriptor): readonly number[] | null {
  return (f.type === 'int' || f.type === 'number') && f.values !== undefined && f.values.length > 0 ? f.values : null;
}

/** The option text of one allowed number value (its value label, else the number and unit). */
export function intChoiceLabel(f: FieldDescriptor, value: number): string {
  if ((f.type === 'int' || f.type === 'number') && f.values !== undefined && f.valueLabels !== undefined) {
    const label = f.valueLabels[f.values.indexOf(value)];
    if (label !== undefined) return label;
  }
  return f.unit !== undefined ? `${value} ${f.unit}` : String(value);
}

/** The visible label: the descriptor label with its unit. */
export function fieldLabel(f: FieldDescriptor): string {
  return f.unit !== undefined ? `${f.label} (${f.unit})` : f.label;
}

/**
 * The accessible name of a field: the component name (none for the
 * transform), then the path (list positions from 1). Stable for tests and
 * screen readers: "trigger radius", "controller capsule height",
 * "mover waypoints 1", "position".
 */
export function fieldAria(component: string, path: FieldPath): string {
  const parts: string[] = component === 'transform' || component === '' ? [] : [component];
  for (const p of path) parts.push(typeof p === 'number' ? String(p + 1) : p);
  return parts.join(' ');
}

// ---- conditions and defaults -----------------------------------------------------

/**
 * Where required fields that start applying get their value: a preset of the
 * same variant (`seeds`, see `seedsOf`), else — for a reference — the first
 * object or asset that fits (`pick`; the user changes it after), else the
 * field's default.
 */
export interface Fill {
  readonly seeds?: readonly unknown[];
  readonly pick?: (f: FieldDescriptor) => unknown;
}

/** An object level: its descriptor and its stored value (the enclosing level for `../` conditions). */
export interface Level {
  readonly desc: ObjectFieldDescriptor;
  readonly value: Obj;
  readonly parent?: Level;
}

const conditionsOf = (f: FieldDescriptor): readonly FieldCondition[] =>
  f.when === undefined ? [] : Array.isArray(f.when) ? (f.when as readonly FieldCondition[]) : [f.when as FieldCondition];

/** The value a field of this level has in effect (stored, else the applicable variant's default). */
function effectiveAt(level: Level, key: string, depth: number): unknown {
  const stored = level.value[key];
  if (stored !== undefined) return stored;
  const candidates = level.desc.fields.filter((f) => f.key === key);
  const hit = candidates.find((f) => depth < 4 && conditionsOf(f).every((c) => holds(c, level, depth + 1))) ?? candidates[0];
  return hit?.default;
}

function holds(c: FieldCondition, level: Level, depth: number): boolean {
  let at: Level | undefined = level;
  let key = c.key;
  while (key.startsWith('../')) {
    at = at?.parent;
    key = key.slice(3);
  }
  if (at === undefined) return true;
  const v = effectiveAt(at, key, depth);
  return c.in.some((x) => x === v);
}

/** Whether a field applies at this level. */
export function applies(f: FieldDescriptor, level: Level): boolean {
  return conditionsOf(f).every((c) => holds(c, level, 0));
}

/** The fields shown for a value: those that apply (one per key) and are still read. */
export function visibleFields(level: Level): FieldDescriptor[] {
  const seen = new Set<string>();
  const out: FieldDescriptor[] = [];
  for (const f of level.desc.fields) {
    if (f.retired === true || seen.has(f.key) || !applies(f, level)) continue;
    seen.add(f.key);
    out.push(f);
  }
  return out;
}

/** Fields without a group first, then each group in order of first appearance. */
export function groupFields(fields: readonly FieldDescriptor[]): { group: string | null; fields: FieldDescriptor[] }[] {
  const out: { group: string | null; fields: FieldDescriptor[] }[] = [{ group: null, fields: [] }];
  for (const f of fields) {
    const g = f.group ?? null;
    let bucket = out.find((b) => b.group === g);
    if (bucket === undefined) {
      bucket = { group: g, fields: [] };
      out.push(bucket);
    }
    bucket.fields.push(f);
  }
  return out.filter((b) => b.fields.length > 0);
}

/** Project references a starting value may use (a required scene reference: this scene). */
export interface StartRefs {
  scene?: string;
}

/**
 * A starting value for a field: its default, else (an object) its required
 * applicable fields' starting values, (an enum) its first option, (a bool)
 * false, (a list) the smallest list of item starting values.
 */
export function startValue(f: FieldDescriptor, parent?: Level, refs?: StartRefs): unknown {
  if (f.default !== undefined) return clone(f.default);
  switch (f.type) {
    case 'object': {
      const value: Obj = {};
      const level: Level = { desc: f, value, ...(parent !== undefined ? { parent } : {}) };
      for (let pass = 0; pass < 3; pass++) {
        for (const g of visibleFields(level)) {
          if (g.required !== true || value[g.key] !== undefined) continue;
          const v = startValue(g, level, refs);
          if (v !== undefined) value[g.key] = v;
        }
      }
      return value;
    }
    case 'enum':
      return f.options[0]?.value;
    case 'bool':
      return false;
    case 'list': {
      const n = f.length ?? f.minItems ?? 0;
      const item = startValue(f.item);
      if (n > 0 && item === undefined) return undefined;
      return Array.from({ length: n }, () => clone(item));
    }
    case 'map':
      return {};
    case 'vec2':
      return [0, 0];
    case 'vec3':
      return [0, 0, 0];
    // A required text without a default (a collectible's counter) starts as its
    // key name — a valid name in every text format — and is renamed after.
    case 'string':
    case 'signal':
      return f.required === true ? f.key : undefined;
    // A required scene reference starts at a scene the caller offers (a scene transition's target).
    case 'sceneRef':
      return f.required === true ? refs?.scene : undefined;
    // A slot that may be empty starts empty (a part slot: no first model fits every rig).
    case 'assetRef':
      return f.required === true && f.nullable === true ? null : undefined;
    default:
      return undefined;
  }
}

/**
 * Bring a value in line with its conditions: drop keys whose every variant
 * stopped applying, add required applicable fields that are missing (their
 * starting value), recurse into nested objects and list items.
 */
export function normalize(desc: ObjectFieldDescriptor, value: Obj, parent?: Level, fill: Fill = {}, at: FieldPath = []): Obj {
  const out: Obj = { ...value };
  const level: Level = { desc, value: out, ...(parent !== undefined ? { parent } : {}) };
  for (let pass = 0; pass < 3; pass++) {
    for (const key of Object.keys(out)) {
      const variants = desc.fields.filter((f) => f.key === key);
      if (variants.length > 0 && !variants.some((f) => applies(f, level))) delete out[key];
    }
    for (const f of visibleFields(level)) {
      // A key listed per variant (a light's intensity in candela or as a factor) may
      // hold a value the new variant refuses: it starts over like a missing field.
      const cur = out[f.key];
      if ((f.type === 'number' || f.type === 'int') && typeof cur === 'number' && !checkNumber(f, cur).ok) delete out[f.key];
      if (f.required === true && out[f.key] === undefined) {
        const v = seeded(f, level, fill.seeds ?? [], at) ?? (f.type === 'entityRef' || f.type === 'assetRef' || f.type === 'sceneRef' || f.type === 'ref' ? fill.pick?.(f) : undefined) ?? startValue(f, level);
        if (v !== undefined) out[f.key] = v;
      }
    }
  }
  for (const f of visibleFields(level)) {
    const v = out[f.key];
    if (f.type === 'object' && isPlainObject(v)) out[f.key] = normalize(f, v, level, fill, [...at, f.key]);
    if (f.type === 'list' && f.item.type === 'object' && Array.isArray(v)) {
      const item = f.item;
      out[f.key] = v.map((x) => (isPlainObject(x) ? normalize(item, x, level) : x));
    }
  }
  return out;
}

/**
 * A required field's starting value from a seed (a preset or the add value)
 * whose object at the same place is the same variant — switching a collider
 * to a polygon takes the polygon preset's corners, not three zeros. Only
 * sibling conditions are compared.
 */
function seeded(f: FieldDescriptor, level: Level, seeds: readonly unknown[], at: FieldPath): unknown {
  const conds = conditionsOf(f);
  if (conds.some((c) => c.key.startsWith('../'))) return undefined;
  for (const seed of seeds) {
    const obj = getAt(seed, at);
    if (!isPlainObject(obj) || obj[f.key] === undefined) continue;
    if (conds.every((c) => c.in.some((x) => x === obj[c.key]))) return clone(obj[f.key]);
  }
  return undefined;
}

/** A component's seeds for `componentPatch`: its presets and its add value. */
export function seedsOf(c: ComponentDescriptor): unknown[] {
  return [...(c.presets ?? []).map((p) => p.value), ...(c.add.kind === 'menu' || c.add.kind === 'pick' ? [c.add.value] : [])];
}

// ---- paths -------------------------------------------------------------------------

/** The field descriptor a path names (walking objects by their applicable fields, lists by item, maps by value). */
export function fieldAt(root: FieldDescriptor, value: unknown, path: FieldPath): FieldDescriptor | null {
  let f: FieldDescriptor = root;
  let v: unknown = value;
  let level: Level | undefined;
  for (const p of path) {
    if (f.type === 'object') {
      const here: Level = { desc: f, value: isPlainObject(v) ? v : {}, ...(level !== undefined ? { parent: level } : {}) };
      const variants = f.fields.filter((x) => x.key === p);
      const next = variants.find((x) => applies(x, here)) ?? variants[0];
      if (next === undefined) return null;
      level = here;
      f = next;
      v = isPlainObject(v) ? v[String(p)] : undefined;
    } else if (f.type === 'list') {
      f = f.item;
      v = Array.isArray(v) ? v[Number(p)] : undefined;
    } else if (f.type === 'map') {
      f = f.value;
      v = isPlainObject(v) ? v[String(p)] : undefined;
    } else return null;
  }
  return f;
}

/** The sibling that says which keys a map takes (an animator's starting values: its controller's parameters), if one does. */
function keySourceOf(f: MapFieldDescriptor): string | null {
  if (f.keyRef === 'animatorParameter') return 'controller';
  return f.value.type === 'json' && f.value.typedBy === 'effectParameter' ? 'effectId' : null;
}

/**
 * Whether an edit at `path`, made on the component `shown`, fits another one:
 * the same variant of every field on the way applies to both (a light's
 * intensity in candela is not a directional light's factor), a list has the
 * item, an optional part is there (`alwaysShown`: top-level parts shown with
 * their defaults while absent), and a map whose keys a sibling names has the
 * same sibling (two effects have different parameters).
 */
export function fieldFits(root: FieldDescriptor, other: unknown, path: FieldPath, shown: unknown, alwaysShown: readonly string[] = []): boolean {
  let f: FieldDescriptor = root;
  let at: { value: unknown; level?: Level }[] = [{ value: other }, { value: shown }];
  for (const [i, p] of path.entries()) {
    const [theirs, ours] = at.map((x) => x.value);
    if (f.type === 'object') {
      const desc: ObjectFieldDescriptor = f;
      const levels = at.map((x): Level => ({ desc, value: isPlainObject(x.value) ? x.value : {}, ...(x.level !== undefined ? { parent: x.level } : {}) }));
      const [next, same] = levels.map((l) => desc.fields.find((x) => x.key === p && applies(x, l)));
      if (next === undefined || next !== same) return false;
      const inner = levels[0]!.value[String(p)];
      if (inner === undefined && next.type === 'object' && next.required !== true && i < path.length - 1 && !(i === 0 && alwaysShown.includes(next.key))) return false;
      if (next.type === 'map') {
        const source = keySourceOf(next);
        if (source !== null && getAt(theirs, [source]) !== getAt(ours, [source])) return false;
      }
      f = next;
      at = levels.map((level) => ({ value: level.value[String(p)], level }));
      continue;
    }
    if (f.type === 'list') {
      if (!Array.isArray(theirs) || Number(p) >= theirs.length) return false;
      f = f.item;
    } else if (f.type === 'map') f = f.value;
    else return false;
    at = at.map((x) => ({ value: getAt(x.value, [p]), ...(x.level !== undefined ? { level: x.level } : {}) }));
  }
  return true;
}

export function getAt(value: unknown, path: FieldPath): unknown {
  let v = value;
  for (const p of path) {
    if (Array.isArray(v)) v = v[Number(p)];
    else if (isPlainObject(v)) v = v[String(p)];
    else return undefined;
  }
  return v;
}

/**
 * A copy with the value at `path` replaced (`undefined` removes an object key or a list item). `next` may be a
 * function of the value stored there (see `resolveEdit`).
 */
export function setAt(value: unknown, path: FieldPath, next: unknown): unknown {
  if (path.length === 0) return resolveEdit(next, value);
  const [head, ...rest] = path;
  if (typeof head === 'number') {
    const arr = Array.isArray(value) ? [...(value as unknown[])] : [];
    const inner = setAt(arr[head], rest, next);
    if (inner === undefined && rest.length === 0) arr.splice(head, 1);
    else arr[head] = inner;
    return arr;
  }
  const obj: Obj = isPlainObject(value) ? { ...value } : {};
  const inner = setAt(obj[head!], rest, next);
  if (inner === undefined) delete obj[head!];
  else obj[head!] = inner;
  return obj;
}

// ---- edits → command values -------------------------------------------------------------

/**
 * One edit → the partial top-level value for the component's command: each
 * changed top-level field whole, `null` for a removed one. `null` when the
 * edit changes nothing (an edit that changes nothing is refused as
 * `no_change`, so it is never sent).
 */
/**
 * A field edit's value: the value itself, or a function of the field's stored value giving it. A widget that edits
 * one part of a value (one number of a vector) gives a function, so the edit made again from a newer value (the
 * Inspector makes it when the command is sent) keeps the other parts as they are then.
 */
export function resolveEdit(next: unknown, stored: unknown): unknown {
  return typeof next === 'function' ? (next as (s: unknown) => unknown)(stored) : next;
}

export function componentPatch(root: ObjectFieldDescriptor, current: Obj, path: FieldPath, next: unknown, fill: Fill = {}): Obj | null {
  const f = fieldAt(root, current, path);
  let v = resolveEdit(next, getAt(current, path));
  // An optional field set to its default is removed (absent means the default).
  if (f !== null && f.required !== true && v !== undefined && f.default !== undefined && f.default !== null && deepEqual(v, f.default) && path.length > 0 && typeof path[path.length - 1] === 'string') {
    const parentDesc = fieldAt(root, current, path.slice(0, -1));
    if (parentDesc?.type === 'object') v = undefined;
  }
  const candidate = normalize(root, setAt(current, path, v) as Obj, undefined, fill);
  const patch: Obj = {};
  for (const k of new Set([...Object.keys(current), ...Object.keys(candidate)])) {
    if (!deepEqual(current[k], candidate[k])) patch[k] = candidate[k] === undefined ? null : candidate[k];
  }
  return Object.keys(patch).length === 0 ? null : patch;
}

// ---- layer masks -------------------------------------------------------------------

/** How many bits a mask field has (its `max` is every bit set). */
export function maskBitCount(f: FieldDescriptor): number {
  return f.type === 'int' && f.max !== undefined && f.max > 0 ? Math.round(Math.log2(f.max + 1)) : 0;
}

/**
 * The mask after turning one bit on or off; null when the field's `min`
 * refuses it (an object stays in at least one layer).
 */
export function toggledMask(f: FieldDescriptor, mask: number, bit: number, on: boolean): number | null {
  const next = on ? mask | (1 << bit) : mask & ~(1 << bit);
  return f.type === 'int' && f.min !== undefined && next < f.min ? null : next;
}

// ---- number input ------------------------------------------------------------------

export type ParsedNumber = { ok: true; value: number | undefined } | { ok: false; message: string };

/** Parse a typed number against its field (empty: no value). The backend re-checks everything. */
export function parseNumberInput(f: FieldDescriptor, raw: string): ParsedNumber {
  const t = raw.trim();
  if (t === '') return { ok: true, value: undefined };
  const n = Number(t);
  if (!Number.isFinite(n)) return { ok: false, message: `${f.label}: "${t}" is not a number` };
  return checkNumber(f, n);
}

export function checkNumber(f: FieldDescriptor, n: number): ParsedNumber {
  const lim = f as { min?: number; max?: number; minExclusive?: boolean; maxExclusive?: boolean; nonZero?: boolean };
  if (f.type === 'int' && !Number.isInteger(n)) return { ok: false, message: `${f.label}: a whole number` };
  const choices = intChoices(f);
  if (choices !== null && !choices.includes(n)) return { ok: false, message: `${f.label}: one of ${choices.join(', ')}` };
  if (lim.min !== undefined && (n < lim.min || (lim.minExclusive === true && n === lim.min))) return { ok: false, message: `${f.label}: ${lim.minExclusive === true ? 'above' : 'at least'} ${lim.min}` };
  if (lim.max !== undefined && (n > lim.max || (lim.maxExclusive === true && n === lim.max))) return { ok: false, message: `${f.label}: ${lim.maxExclusive === true ? 'below' : 'at most'} ${lim.max}` };
  if (f.type === 'number' && lim.nonZero === true && n === 0) return { ok: false, message: `${f.label}: not 0` };
  return { ok: true, value: n };
}

/** Display a number (at most 4 decimals). */
export const formatNumber = (v: number): string => String(Number(v.toFixed(4)));

// ---- which command edits a component --------------------------------------------------------

export type ComponentOp = 'setTransform' | 'setBehaviorProperties' | 'setComponent' | null;

/** The command a component's edits go through (null: shown read-only — written by a tool). */
export function componentOp(name: string): ComponentOp {
  if (name === 'transform') return 'setTransform';
  if (name === 'behavior') return 'setBehaviorProperties';
  if (name === 'prefab' || name === 'folder') return null;
  return 'setComponent';
}

/** Whether "remove" is offered (the transform and the prefab link stay; a folder is a folder). */
export function removable(name: string): boolean {
  return componentOp(name) !== null && name !== 'transform';
}

// ---- "+ Add component" --------------------------------------------------------------------------

export interface AddEntry {
  /** A stable key (component, or component:preset index). */
  readonly id: string;
  readonly component: string;
  readonly label: string;
  readonly category: ComponentDescriptor['category'];
  /** The value added (menu entries; the starting draft of a pick entry). */
  readonly value: DescriptorJson | null;
  /** The fields the user picks before the component is added. */
  readonly pick: readonly string[];
  readonly enabled: boolean;
  /** Why it cannot be added. */
  readonly reason: string | null;
}

/**
 * The "+ Add component" list for an object carrying `present` (component
 * names). Every component but the transform is listed; one entry per preset.
 */
export function addEntries(reg: DescriptorRegistry, present: ReadonlySet<string>, opts: { folder?: boolean } = {}): AddEntry[] {
  const out: AddEntry[] = [];
  const labelOf = (name: string): string => reg.components.find((c) => c.name === name)?.label ?? name;
  for (const c of reg.components) {
    if (c.name === 'transform') continue;
    let reason: string | null = null;
    if (opts.folder === true) reason = 'a folder carries no components';
    else if (present.has(c.name)) reason = 'already on this object';
    else if (c.add.kind === 'tool') reason = `made by the ${c.add.tool}`;
    else if (c.add.kind === 'never') reason = c.add.reason;
    else {
      const clash = c.excludes.find((x) => present.has(x.component) && (x.unless === undefined || !present.has(x.unless)));
      if (clash !== undefined) reason = `${clash.reason} (it has ${labelOf(clash.component)})`;
      else if (c.requiresAnyOf !== undefined && !c.requiresAnyOf.components.some((n) => present.has(n))) reason = `needs ${c.requiresAnyOf.components.map(labelOf).join(' or ')}: ${c.requiresAnyOf.reason}`;
    }
    const pick = c.add.kind === 'pick' ? c.add.pick : [];
    const base = c.add.kind === 'menu' || c.add.kind === 'pick' ? c.add.value : null;
    const fitting = (c.presets ?? []).map((p, i) => ({ p, i }));
    if (fitting.length > 0 && c.add.kind === 'menu') {
      fitting.forEach(({ p, i }) => {
        const lacking = reason === null ? (p.requires ?? []).find((n) => !present.has(n)) : undefined;
        const why = reason ?? (lacking !== undefined ? `needs ${labelOf(lacking)} on this object` : null);
        out.push({ id: `${c.name}:${i}`, component: c.name, label: `${c.label}: ${p.label}`, category: c.category, value: p.value, pick: [], enabled: why === null, reason: why });
      });
    } else {
      out.push({ id: c.name, component: c.name, label: c.label, category: c.category, value: base, pick, enabled: reason === null, reason });
    }
  }
  return out;
}

/** A GameObject menu entry that creates an object, from a component's descriptor. */
export interface CreateMenuEntry {
  readonly id: string;
  readonly component: string;
  readonly label: string;
  /** The submenu (null: the GameObject menu itself). */
  readonly menu: string | null;
  /** The `createEntity` args (without the transform). */
  readonly args: Obj;
  /** Pointers into the component's value that take another scene of the project. */
  readonly otherScene: readonly string[];
}

/**
 * The GameObject menu's create entries — every component's
 * `create` list (descriptor order):
 * a box or an empty object carrying the component (its entry value, else its
 * "+ Add component" value) and the entry's other components.
 */
export function createEntries(reg: DescriptorRegistry): CreateMenuEntry[] {
  const out: CreateMenuEntry[] = [];
  for (const c of reg.components) {
    (c.create ?? []).forEach((e, i) => {
      const base = e.value ?? (c.add.kind === 'menu' || c.add.kind === 'pick' ? c.add.value : {});
      const value = JSON.parse(JSON.stringify(base ?? {})) as Obj;
      const args: Obj = {
        kind: e.box !== undefined ? 'box' : 'group',
        name: e.name ?? e.label,
        ...(e.box !== undefined ? { box: { size: [...e.box.size], material: { color: e.box.color } } } : {}),
        components: { ...(JSON.parse(JSON.stringify(e.with ?? {})) as Obj), [c.name]: value },
      };
      out.push({ id: `${c.name}:${i}`, component: c.name, label: e.label, menu: e.menu ?? null, args, otherScene: e.otherScene ?? [] });
    });
  }
  return out;
}

/** An entry's args with its scene pointers set to `sceneId` (a copy). */
export function withOtherScene(entry: CreateMenuEntry, sceneId: string): Obj {
  const args = JSON.parse(JSON.stringify(entry.args)) as Obj;
  const value = (args['components'] as Obj)[entry.component] as Obj;
  for (const p of entry.otherScene) {
    const keys = p.split('/');
    let at = value;
    for (const k of keys.slice(0, -1)) {
      if (typeof at[k] !== 'object' || at[k] === null) at[k] = {};
      at = at[k] as Obj;
    }
    at[keys[keys.length - 1]!] = sceneId;
  }
  return args;
}

/**
 * A component's ready-made value for the GameObject menu — the
 * preset with this label, else (no label) its "+ Add component" value — so
 * the menu and the Inspector create the same thing from one table. A deep
 * copy; null when the registry has not arrived or has no such value.
 */
export function presetValue(reg: DescriptorRegistry | null, component: string, label?: string): Obj | null {
  const c = reg?.components.find((x) => x.name === component);
  if (c === undefined) return null;
  const v = label !== undefined ? c.presets?.find((p) => p.label === label)?.value : c.add.kind === 'menu' || c.add.kind === 'pick' ? c.add.value : undefined;
  return v !== undefined && v !== null && typeof v === 'object' && !Array.isArray(v) ? (JSON.parse(JSON.stringify(v)) as Obj) : null;
}

/** The value a pick entry adds once its pick fields are set (`*` names a map key), or why not yet. */
export function pickedValue(c: ComponentDescriptor, draft: Obj): { ok: true; value: Obj } | { ok: false; missing: string[] } {
  if (c.add.kind !== 'pick') return { ok: true, value: draft };
  const missing = c.add.pick.filter((p) => {
    const v = getAt(draft, p.split('/'));
    return v === undefined || v === '' || v === null;
  });
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, value: c.value.type === 'object' ? normalize(c.value, draft) : draft };
}

// ---- pickers ------------------------------------------------------------------------------

/** Every signal name the scene's components send or wait for (suggestions for signal fields). */
export function collectSignals(reg: DescriptorRegistry, bags: readonly Obj[]): string[] {
  const found = new Set<string>();
  for (const bag of bags) for (const sig of bagSignals(reg, bag)) found.add(sig);
  return [...found].sort();
}

/**
 * One component bag's signals, cached per bag object (the
 * editor's projection replaces a bag only when it changes), so collecting
 * over thousands of entities after an edit re-walks only the edited one.
 */
const signalCache = new WeakMap<Obj, { reg: DescriptorRegistry; signals: readonly string[] }>();
function bagSignals(reg: DescriptorRegistry, bag: Obj): readonly string[] {
  const hit = signalCache.get(bag);
  if (hit !== undefined && hit.reg === reg) return hit.signals;
  const found: string[] = [];
  const walk = (f: FieldDescriptor, v: unknown): void => {
    if (v === undefined || v === null) return;
    if (f.type === 'signal' && typeof v === 'string' && v !== '') found.push(v);
    else if (f.type === 'object' && isPlainObject(v)) for (const g of f.fields) walk(g, v[g.key]);
    else if (f.type === 'list' && Array.isArray(v)) for (const x of v) walk(f.item, x);
    else if (f.type === 'map' && isPlainObject(v)) for (const x of Object.values(v)) walk(f.value, x);
  };
  for (const c of reg.components) walk(c.value, bag[c.name]);
  signalCache.set(bag, { reg, signals: found });
  return found;
}

export interface EntityOption {
  readonly id: string;
  readonly name: string;
  readonly sceneId?: string;
  readonly components: readonly string[];
}

/** The project items a `ref` field names that the pickers read from the project index (not a list the editor holds). */
export const INDEX_REF_TARGETS: ReadonlySet<string> = new Set(['material', 'behavior', 'prefab', 'kit', 'spritesheet']);

/** What the reference pickers offer. */
export interface PickerData {
  /**
   * The first asset or index item of these kinds, when it is known (a
   * starting choice); the pickers read assets and index items from the
   * project index themselves.
   */
  readonly firstOf?: (kinds: readonly string[]) => string | undefined;
  /** Every object of the project (entity refs may name other scenes). */
  readonly entities: readonly EntityOption[];
  readonly scenes: readonly { sceneId: string; name: string }[];
  readonly refs: Readonly<Partial<Record<'material' | 'animator' | 'behavior' | 'prefab' | 'effect' | 'uiDocument' | 'uiTheme' | 'uiTween' | 'uiWidget' | 'behaviorGroup' | 'inputMap' | 'mode', readonly { id: string; name: string }[]>>>;
  /** The scene of the object being edited (entity refs stay in it unless they may be anywhere). */
  readonly sceneId?: string;
}

/** The first object, asset, scene or project item a reference field may name (a starting choice). */
export function firstReference(f: FieldDescriptor, d: PickerData): string | undefined {
  switch (f.type) {
    case 'entityRef':
      return entityChoices(f, d.entities, d.sceneId)[0]?.id;
    case 'assetRef':
      return f.partOfModel === true ? undefined : d.firstOf?.(f.kinds as readonly string[]);
    case 'sceneRef':
      return d.scenes[0]?.sceneId;
    case 'ref':
      return INDEX_REF_TARGETS.has(f.target) ? d.firstOf?.([f.target]) : d.refs[f.target as 'material']?.[0]?.id;
    default:
      return undefined;
  }
}

/**
 * What an asset field's picker asks the index for: its kinds, and for a
 * field that names a part of the object's model (a character's slot) only
 * the parts of that model (`partFor`). Null: nothing fits (a part slot on an
 * object with no model).
 */
export function assetPickerQuery(f: FieldDescriptor, selfModel: string | undefined): { kinds: readonly string[]; partFor?: string } | null {
  if (f.type !== 'assetRef') return null;
  const kinds = f.kinds as readonly string[];
  if (f.partOfModel !== true) return { kinds };
  return selfModel === undefined ? null : { kinds, partFor: selfModel };
}

/** The objects an entity-ref field may name: carrying its component, in the same scene unless it may be anywhere. */
export function entityChoices(f: FieldDescriptor, all: readonly EntityOption[], sceneId: string | undefined): EntityOption[] {
  if (f.type !== 'entityRef') return [];
  return all.filter((e) => (f.component === undefined || e.components.includes(f.component)) && (f.anyScene === true || sceneId === undefined || e.sceneId === undefined || e.sceneId === sceneId));
}
