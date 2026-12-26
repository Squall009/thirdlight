/**
 * Scene-view handles driven by the component descriptors — the
 * pure part (no DOM, no three.js).
 *
 * Every component of the selected object whose descriptor lists a handle
 * (`box2`, `box3`, `radius`, `capsule`, `cone`, `direction`,
 * `path`, `polygon`, `point`, `height`, `bounds`, `length`, `view`) and whose `when` holds becomes one
 * `HandleShape`: the bound fields read into a small geometric model, in the
 * handle's frame (world, or the object's position / rotation about Z /
 * rotation / whole transform — `follows`). The Scene view draws the model,
 * turns pointer positions into frame points, and asks this module where the
 * grips sit, what a drag makes of the model (snapped, inside the fields'
 * ranges) and which `setComponent` value stores it — one command on release,
 * one undo step. One system for size handles and mover waypoint handles.
 *
 * Snapping (the snap toggle; Shift turns it off for one drag): sizes, radii,
 * ranges and polygon corners land on 5 cm (`SNAP_SIZE_M`), path points on
 * the translate grid (`SNAP_TRANSLATE_M`), a spot
 * cone's half-angle and the width of a view on 5° steps, a direction's
 * components on 0.05.
 */
import type { DescriptorJson, DescriptorRegistry, FieldCondition, FieldDescriptor, HandleDescriptor, HandleKind, ObjectFieldDescriptor } from '@thirdlight/project-model';

import { MIN_POLYGON_AREA } from '@thirdlight/project-model/limits';
import { applies, deepEqual, fieldAt, setAt, type FieldPath, type Level } from './descriptor-fields';
import type { ProjectedEntity } from './projection';
import { getSnapSettings } from './snapping';
import { deleteSplineGrip, dragSplineGrip, insertSplinePoint, readSplineModel, splineGrips, splineLines, splinePointsValue, type SplineHandleModel } from './spline-handle';
import { isPlainObject } from '@thirdlight/shared';

/** The size snapping step (m): fine enough for a character's or a trigger's size in any genre, still round numbers. */
export const SNAP_SIZE_M = 0.05;
/** The snapping step of a spot cone's half-angle and of the width of a view (degrees). */
export const SNAP_ANGLE_DEG = 5;
/** A direction's component snapping step (the field's step). */
export const SNAP_DIRECTION = 0.05;
/** The drawn length of a direction handle and of a cone without a range (m). */
export const DIRECTION_LENGTH_M = 2;
export const CONE_DISPLAY_M = 3;
/** Where a zero radius's grip sits (m) — off the object's own gizmo. */
const MIN_GRIP_RADIUS_M = 0.25;
/** The ring a height in the scene (a water level, a fill's level) draws round its seed, metres: wide enough to see on the water and grab. */
export const SCENE_HEIGHT_RING_M = 2;
/** How far the tick that shows a length's front (+Z) reaches (m): long enough to read, short enough to stay by a ledge. */
export const FRONT_TICK_M = 0.3;

export type Frame = 'world' | 'position' | 'rotationZ' | 'rotation' | 'transform';

export interface P3 {
  x: number;
  y: number;
  z: number;
}

/** A draggable point: a size edge, a path/polygon corner or an "insert here" point on an edge. */
export interface Grip {
  id: string;
  at: P3;
  /** How the pointer moves it: on the frame's X/Y plane through it, along an axis through it, on a camera-facing plane, or across the ground (a horizontal plane through it). */
  drag: 'plane' | 'axis' | 'free' | 'level';
  axis?: P3;
  role: 'size' | 'vertex' | 'insert';
}

type Range = { min: number; max: number };

export type HandleModel =
  | { type: 'box'; dims: 2 | 3; roles: 'size' | 'half'; center: P3; half: P3 }
  /** `centered` — a capsule without an offset (a collider or trigger): its height grows both ways. */
  | { type: 'capsule'; cx: number; cy: number; radius: number; halfHeight: number; cz?: number; centered?: boolean }
  | { type: 'radius'; r: number; along: 'xy' | 'x'; band: number | null }
  | { type: 'cone'; dir: P3; angle: number; range: number }
  | { type: 'direction'; dir: P3 }
  | { type: 'points'; pts: P3[]; dims: 2 | 3; closed: boolean; start: boolean; minItems: number; maxItems: number }
  | { type: 'point'; p: P3; dims: 2 | 3 }
  /**
   * A height `h` above `base` (the capsule's feet, or the origin), along the frame's Y; `r` the drawn ring's radius;
   * `stored` what the field holds for `h` = 0 (a height in the scene, a water level: the object's own height).
   */
  | { type: 'height'; base: P3; h: number; r: number; stored?: number }
  /** An axis-aligned box between two corners; `dims` 2 draws and drags it in the XY plane (z kept). */
  | { type: 'bounds'; min: P3; max: P3; dims: 2 | 3 }
  /** A length along the frame's X, centred on it. */
  | { type: 'length'; l: number }
  /** What is seen from the frame's origin: a fan on the ground, `angle` degrees wide in all about the front (+Z). */
  | { type: 'view'; range: number; angle: number }
  /** A spline's points (`spline-handle.ts`). */
  | SplineHandleModel;

export interface HandleShape {
  entityId: string;
  component: string;
  /** The handle's index in the component descriptor's `handles`. */
  handleIndex: number;
  kind: HandleKind;
  label: string;
  frame: Frame;
  model: HandleModel;
  /** Field ranges by role (`x`/`y`/`z` for per-axis limits of vectors). */
  limits: Record<string, Range>;
  /** Why the previewed model cannot be stored (drawn red, not committed). */
  error?: string;
  /** The component value as stored when the shape was read (the commit diffs against it). */
  value: Record<string, unknown>;
  bind: Readonly<Record<string, string>>;
  root: ObjectFieldDescriptor;
  /** The frame sits on this object (plus `offset`) instead of the handle's own object. */
  anchor?: { entityId: string; offset: P3 };
}

// ---- small helpers ------------------------------------------------------------

type Obj = Record<string, unknown>;
const N = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const round3 = (v: number): number => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
};
const clamp = (v: number, r: Range | undefined): number => (r === undefined ? v : Math.min(r.max, Math.max(r.min, v)));
const snapTo = (v: number, step: number, on: boolean): number => (on ? Math.round(v / step) * step : v);
const p3 = (x: number, y: number, z = 0): P3 => ({ x, y, z });
const len = (v: P3): number => Math.hypot(v.x, v.y, v.z);
const unit = (v: P3): P3 => {
  const l = len(v);
  return l < 1e-9 ? p3(0, -1, 0) : p3(v.x / l, v.y / l, v.z / l);
};
const cross = (a: P3, b: P3): P3 => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const dot = (a: P3, b: P3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const ptrPath = (ptr: string): FieldPath => ptr.split('/');

/** A vector perpendicular to `d` (the same choice the Scene view's spot-light cone uses). */
export function perpendicular(d: P3): P3 {
  const side = Math.abs(d.y) > 0.9 ? p3(1, 0, 0) : p3(0, 1, 0);
  return unit(cross(d, side));
}

/** The effective value at a pointer (stored, else the applicable variant's default) and its descriptor. */
function effective(root: ObjectFieldDescriptor, value: Obj, ptr: string): { v: unknown; f: FieldDescriptor | null } {
  const path = ptrPath(ptr);
  let level: Level | undefined;
  let desc: FieldDescriptor = root;
  let v: unknown = value;
  for (const seg of path) {
    if (desc.type !== 'object') return { v: undefined, f: null };
    const here: Level = { desc, value: isPlainObject(v) ? v : {}, ...(level !== undefined ? { parent: level } : {}) };
    const variants: readonly FieldDescriptor[] = desc.fields.filter((x) => x.key === seg);
    const next: FieldDescriptor | undefined = variants.find((x) => applies(x, here)) ?? variants[0];
    if (next === undefined) return { v: undefined, f: null };
    const stored = isPlainObject(v) ? v[seg] : undefined;
    level = here;
    desc = next;
    v = stored !== undefined ? stored : next.default !== undefined ? clone(next.default) : next.type === 'object' ? {} : undefined;
  }
  return { v, f: desc };
}

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

function conditionsHold(root: ObjectFieldDescriptor, value: Obj, when: FieldCondition | readonly FieldCondition[] | undefined): boolean {
  if (when === undefined) return true;
  const list = Array.isArray(when) ? (when as readonly FieldCondition[]) : [when as FieldCondition];
  return list.every((c) => c.in.some((x) => x === effective(root, value, c.key).v));
}

function rangeOf(f: FieldDescriptor | null): Range | undefined {
  if (f === null) return undefined;
  const t = f.type === 'list' ? f.item : f;
  if (t.type !== 'number' && t.type !== 'int' && t.type !== 'vec2' && t.type !== 'vec3') return undefined;
  const min = t.min ?? -Infinity;
  const max = t.max ?? Infinity;
  // An exclusive minimum of 0 (a size): the smallest step above it.
  const lo = (t as { minExclusive?: boolean }).minExclusive === true ? min + 0.001 : min;
  return { min: lo, max };
}

const frameOf = (h: HandleDescriptor): Frame => (h.space === 'world' ? 'world' : (h.follows ?? 'position'));

// ---- reading shapes -----------------------------------------------------------

/** The handle shapes of one object (its components in registry order, each handle whose `when` holds). */
export function handleShapesOf(e: ProjectedEntity, reg: DescriptorRegistry | null): HandleShape[] {
  if (reg === null) return [];
  const out: HandleShape[] = [];
  for (const c of reg.components) {
    if (c.handles.length === 0 || c.value.type !== 'object') continue;
    const raw = e.components[c.name];
    if (raw === undefined || !isPlainObject(raw)) continue;
    const root = c.value;
    c.handles.forEach((h, handleIndex) => {
      if (!conditionsHold(root, raw, h.when)) return;
      const shape = readShape(e.id, c.name, handleIndex, h, root, raw, e);
      if (shape === null) return;
      if (h.anchor !== undefined) {
        // On another object (a track camera's target); none named: no handle.
        const id = effective(root, raw, h.anchor.entity).v;
        if (typeof id !== 'string' || id === '') return;
        const o = h.anchor.offset !== undefined ? effective(root, raw, h.anchor.offset).v : undefined;
        const off = Array.isArray(o) ? p3(N(o[0]), N(o[1]), N(o[2])) : p3(0, 0, 0);
        out.push({ ...shape, anchor: { entityId: id, offset: off } });
        return;
      }
      out.push(shape);
    });
  }
  return out;
}

function readShape(entityId: string, component: string, handleIndex: number, h: HandleDescriptor, root: ObjectFieldDescriptor, value: Obj, e: ProjectedEntity): HandleShape | null {
  const at = (role: string): { v: unknown; f: FieldDescriptor | null } => effective(root, value, h.bind[role] ?? '');
  const limits: Record<string, Range> = {};
  const lim = (role: string, f: FieldDescriptor | null): void => {
    const r = rangeOf(f);
    if (r !== undefined) limits[role] = r;
  };
  const base = { entityId, component, handleIndex, kind: h.kind, label: h.label, frame: frameOf(h), limits, value, bind: h.bind, root };
  const vec = (v: unknown, n: number): number[] | null => (Array.isArray(v) && v.length >= n && v.slice(0, n).every((x) => typeof x === 'number') ? (v as number[]) : null);
  switch (h.kind) {
    case 'box2':
    case 'box3': {
      if (h.bind['size'] !== undefined) {
        const s = at('size');
        // A `box2` size with a depth ([w, h, d], a 3D trigger) is a 3-axis box turning with the object.
        const deep = h.kind === 'box2' && Array.isArray(s.v) && s.v.length === 3;
        const dims = h.kind === 'box3' || deep ? 3 : 2;
        const v = vec(s.v, dims);
        if (v === null) return null;
        lim('size', s.f);
        const half = p3(v[0]! / 2, v[1]! / 2, dims === 3 ? v[2]! / 2 : 0);
        // A deep box turns with the object unless the handle says it keeps to the world axes (`follows: 'position'`).
        return { ...base, ...(deep && h.follows === undefined ? { frame: 'rotation' as const } : {}), model: { type: 'box', dims, roles: 'size', center: p3(0, 0, 0), half } };
      }
      if (h.bind['halfX'] !== undefined) {
        const hx = at('halfX');
        const hy = at('halfY');
        if (typeof hx.v !== 'number' || typeof hy.v !== 'number') return null;
        lim('halfX', hx.f);
        lim('halfY', hy.f);
        // With its depth set (a collider's hz) the box has three axes and
        // turns with the object's whole rotation; without, it is a flat box
        // (its depth is the collider's), dragged in its XY plane.
        const hz = h.bind['halfZ'] !== undefined ? at('halfZ') : null;
        if (hz !== null && typeof hz.v === 'number') {
          lim('halfZ', hz.f);
          // The object's whole transform (a 3D collider scales with it).
          return { ...base, frame: 'transform', model: { type: 'box', dims: 3, roles: 'half', center: p3(0, 0, 0), half: p3(hx.v, hy.v, hz.v) } };
        }
        return { ...base, model: { type: 'box', dims: 2, roles: 'half', center: p3(0, 0, 0), half: p3(hx.v, hy.v, 0) } };
      }
      return null;
    }
    case 'capsule': {
      const r = at('radius');
      const ht = at('height');
      lim('radius', r.f);
      lim('height', ht.f);
      if (h.bind['offset'] === undefined) {
        // A centred capsule (a 3D collider or trigger, standing along the object's Y).
        return { ...base, model: { type: 'capsule', cx: 0, cy: 0, radius: N(r.v, 0.5), halfHeight: N(ht.v, 2) / 2, centered: true } };
      }
      const o = at('offset');
      const off = vec(o.v, 2) ?? [0, 0];
      lim('offset', o.f);
      // An offset's third component (z, a 3D project) is kept through a drag.
      return { ...base, model: { type: 'capsule', cx: off[0]!, cy: off[1]!, radius: N(r.v, 0.3), halfHeight: N(ht.v, 1.8) / 2, ...(typeof off[2] === 'number' ? { cz: off[2] } : {}) } };
    }
    case 'radius': {
      const r = at('radius');
      lim('radius', r.f);
      const band = h.band !== undefined ? N(effective(root, value, h.band).v, 0) : null;
      return { ...base, model: { type: 'radius', r: N(r.v), along: h.along === 'x' ? 'x' : 'xy', band } };
    }
    case 'cone': {
      const d = vec(at('direction').v, 3) ?? [0, -1, 0];
      const a = at('angle');
      const rg = at('range');
      lim('angle', a.f);
      lim('range', rg.f);
      return { ...base, model: { type: 'cone', dir: unit(p3(d[0]!, d[1]!, d[2]!)), angle: N(a.v, 30), range: N(rg.v) } };
    }
    case 'direction': {
      const d = vec(at('direction').v, 3) ?? [0, -1, 0];
      return { ...base, model: { type: 'direction', dir: unit(p3(d[0]!, d[1]!, d[2]!)) } };
    }
    case 'path':
    case 'polygon': {
      const role = h.kind === 'path' ? 'points' : 'vertices';
      const l = at(role);
      if (!Array.isArray(l.v)) return null;
      const f = l.f;
      const item = f?.type === 'list' ? f.item : null;
      const dims = item?.type === 'vec3' ? 3 : 2;
      lim(role, f);
      const pts = (l.v as unknown[]).map((q) => (Array.isArray(q) ? p3(N(q[0]), N(q[1]), dims === 3 ? N(q[2]) : 0) : p3(0, 0, 0)));
      const minItems = f?.type === 'list' ? (f.minItems ?? 0) : 0;
      const maxItems = f?.type === 'list' ? (f.maxItems ?? 64) : 64;
      const closed = h.kind === 'polygon' || (h.loop !== undefined && conditionsHold(root, value, h.loop));
      return { ...base, model: { type: 'points', pts, dims, closed, start: h.kind === 'path', minItems, maxItems } };
    }
    case 'point': {
      const pt = at('point');
      const v = vec(pt.v, 2);
      if (v === null) return null;
      lim('point', pt.f);
      const dims = Array.isArray(pt.v) && pt.v.length === 3 ? 3 : 2;
      return { ...base, model: { type: 'point', p: p3(v[0]!, v[1]!, dims === 3 ? N(v[2]) : 0), dims } };
    }
    case 'height': {
      const hv = at('height');
      lim('height', hv.f);
      // Measured from the feet of a capsule (`from`: its height and offset, defaults included), else the origin.
      let feet = p3(0, 0, 0);
      let r = 0.3;
      if (h.from !== undefined) {
        const radius = N(effective(root, value, `${h.from}/radius`).v, 0.3);
        const height = N(effective(root, value, `${h.from}/height`).v, 1.8);
        const off = vec(effective(root, value, `${h.from}/offset`).v, 2) ?? [0, 0];
        feet = p3(off[0]!, off[1]! - height / 2, typeof off[2] === 'number' ? off[2] : 0);
        r = radius;
      }
      if (h.scene === true) {
        // A height in the scene (a water level), drawn over the object: measured from the object's own height. One
        // not set (a world with no sea) has no ring: a drag would make half a record.
        if (typeof hv.v !== 'number') return null;
        const y = N(((e.components['transform'] as { position?: unknown[] } | undefined)?.position ?? [])[1]);
        return { ...base, model: { type: 'height', base: feet, h: N(hv.v) - y, r: SCENE_HEIGHT_RING_M, stored: y } };
      }
      return { ...base, model: { type: 'height', base: feet, h: N(hv.v), r } };
    }
    case 'spline': {
      const l = at('points');
      const f = l.f;
      lim('points', f?.type === 'list' && f.item.type === 'object' ? (f.item.fields.find((x) => x.key === 'at') ?? null) : null);
      lim('width', f?.type === 'list' && f.item.type === 'object' ? (f.item.fields.find((x) => x.key === 'width') ?? null) : null);
      const closed = h.loop !== undefined && conditionsHold(root, value, h.loop);
      const model = readSplineModel(l.v, effective(root, value, 'width').v, closed, f?.type === 'list' ? (f.minItems ?? 2) : 2, f?.type === 'list' ? (f.maxItems ?? 4096) : 4096);
      return model === null ? null : { ...base, model };
    }
    case 'bounds': {
      // Both corners set (one side alone has no box to draw).
      const lo = at('min');
      const hi = at('max');
      const a = vec(lo.v, 3);
      const b = vec(hi.v, 3);
      if (a === null || b === null) return null;
      lim('min', lo.f);
      lim('max', hi.f);
      return { ...base, model: { type: 'bounds', min: p3(a[0]!, a[1]!, a[2]!), max: p3(b[0]!, b[1]!, b[2]!), dims: 3 } };
    }
    case 'length': {
      const l = at('length');
      lim('length', l.f);
      return { ...base, model: { type: 'length', l: N(l.v) } };
    }
    case 'view': {
      const r = at('range');
      const a = at('angle');
      lim('range', r.f);
      lim('angle', a.f);
      return { ...base, model: { type: 'view', range: N(r.v), angle: N(a.v, 90) } };
    }
  }
}

/** Where a flat bounds box is drawn along z (z = 0, when the box spans it). */
const planeZ = (m: { min: P3; max: P3 }): number => Math.min(m.max.z, Math.max(m.min.z, 0));

// ---- grips --------------------------------------------------------------------

/** Where a points model's segment k (inserting at index k) starts and ends. */
function segmentEnds(m: Extract<HandleModel, { type: 'points' }>, k: number): [P3, P3] | null {
  const n = m.pts.length;
  if (m.start) {
    const origin = p3(0, 0, 0);
    if (k < n) return [k === 0 ? origin : m.pts[k - 1]!, m.pts[k]!];
    return m.closed && n > 0 ? [m.pts[n - 1]!, origin] : null;
  }
  if (k < 1 || k > n) return null;
  return [m.pts[k - 1]!, m.pts[k % n]!];
}

/** The grips of a shape (frame coordinates). */
export function gripsOf(s: HandleShape): Grip[] {
  const m = s.model;
  switch (m.type) {
    case 'box': {
      const g: Grip[] = [
        { id: 'top', at: p3(m.center.x, m.center.y + m.half.y, m.center.z), drag: 'plane', role: 'size' },
        { id: 'side', at: p3(m.center.x + m.half.x, m.center.y, m.center.z), drag: 'plane', role: 'size' },
      ];
      if (m.dims === 3) g.push({ id: 'depth', at: p3(m.center.x, m.center.y, m.center.z + m.half.z), drag: 'axis', axis: p3(0, 0, 1), role: 'size' });
      return g;
    }
    case 'capsule':
      return [
        { id: 'top', at: p3(m.cx, m.cy + m.halfHeight), drag: 'plane', role: 'size' },
        { id: 'side', at: p3(m.cx + m.radius, m.cy), drag: 'plane', role: 'size' },
      ];
    case 'radius':
      return [{ id: 'side', at: p3(Math.max(m.r, MIN_GRIP_RADIUS_M), 0), drag: 'plane', role: 'size' }];
    case 'cone': {
      const L = m.range > 0 ? m.range : CONE_DISPLAY_M;
      const tip = p3(m.dir.x * L, m.dir.y * L, m.dir.z * L);
      const u = perpendicular(m.dir);
      const r = Math.tan((m.angle * Math.PI) / 180) * L;
      return [
        { id: 'tip', at: tip, drag: 'free', role: 'size' },
        { id: 'angle', at: p3(tip.x + u.x * r, tip.y + u.y * r, tip.z + u.z * r), drag: 'free', role: 'size' },
      ];
    }
    case 'direction':
      return [{ id: 'tip', at: p3(m.dir.x * DIRECTION_LENGTH_M, m.dir.y * DIRECTION_LENGTH_M, m.dir.z * DIRECTION_LENGTH_M), drag: 'free', role: 'size' }];
    case 'points': {
      const g: Grip[] = m.pts.map((q, i) => ({ id: `p${i}`, at: q, drag: 'plane', role: 'vertex' }));
      if (m.pts.length < m.maxItems) {
        const count = m.start ? m.pts.length + (m.closed ? 1 : 0) : m.pts.length;
        for (let k = m.start ? 0 : 1; k < (m.start ? count : count + 1); k++) {
          const ends = segmentEnds(m, k);
          if (ends === null) continue;
          const [a, b] = ends;
          g.push({ id: `i${k}`, at: p3((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), drag: 'plane', role: 'insert' });
        }
      }
      return g;
    }
    case 'point':
      return [{ id: 'point', at: m.p, drag: 'plane', role: 'vertex' }];
    case 'height':
      return [{ id: 'height', at: p3(m.base.x + m.r, m.base.y + m.h, m.base.z), drag: 'axis', axis: p3(0, 1, 0), role: 'size' }];
    case 'length':
      return [
        { id: 'right', at: p3(m.l / 2, 0), drag: 'axis', axis: p3(1, 0, 0), role: 'size' },
        { id: 'left', at: p3(-m.l / 2, 0), drag: 'axis', axis: p3(1, 0, 0), role: 'size' },
      ];
    case 'view': {
      const r = Math.max(m.range, MIN_GRIP_RADIUS_M);
      return [
        { id: 'far', at: p3(0, 0, r), drag: 'axis', axis: p3(0, 0, 1), role: 'size' },
        { id: 'side', at: seenAt(r, m.angle / 2), drag: 'level', role: 'size' },
      ];
    }
    case 'spline':
      return splineGrips(m);
    case 'bounds': {
      const z = m.dims === 2 ? planeZ(m) : null;
      const g: Grip[] = [
        { id: 'min', at: p3(m.min.x, m.min.y, z ?? m.min.z), drag: 'plane', role: 'size' },
        { id: 'max', at: p3(m.max.x, m.max.y, z ?? m.max.z), drag: 'plane', role: 'size' },
      ];
      if (m.dims === 3) {
        const cx = (m.min.x + m.max.x) / 2;
        const cy = (m.min.y + m.max.y) / 2;
        g.push({ id: 'minZ', at: p3(cx, cy, m.min.z), drag: 'axis', axis: p3(0, 0, 1), role: 'size' });
        g.push({ id: 'maxZ', at: p3(cx, cy, m.max.z), drag: 'axis', axis: p3(0, 0, 1), role: 'size' });
      }
      return g;
    }
  }
}

// ---- dragging -----------------------------------------------------------------

/** Polygon rules the collider validator checks (convex, counter-clockwise, no repeated corner, some area). */
export function polygonProblem(pts: readonly { x: number; y: number }[]): string | null {
  const n = pts.length;
  if (n < 3) return 'a polygon needs at least 3 corners';
  let twice = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    if (a.x === b.x && a.y === b.y) return 'two corners are on the same spot';
    twice += a.x * b.y - b.x * a.y;
  }
  if (twice <= 0) return 'the corners must go counter-clockwise (the shape turned inside out)';
  if (twice / 2 < MIN_POLYGON_AREA) return 'the polygon has no area';
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    const c = pts[(i + 2) % n]!;
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) < -1e-9) return 'a polygon collider must stay convex';
  }
  return null;
}

function withError(s: HandleShape): HandleShape {
  const m = s.model;
  if (s.kind === 'polygon' && m.type === 'points') {
    const problem = polygonProblem(m.pts.map((q) => ({ x: round3(q.x), y: round3(q.y) })));
    if (problem !== null) return { ...s, error: problem };
  }
  const { error: _drop, ...rest } = s;
  return rest;
}

/**
 * The shape after dragging grip `id` to the frame point `p`. Values snap
 * when `snap` is on and stay inside the bound fields' ranges.
 */
export function dragGrip(s: HandleShape, id: string, p: P3, snap: boolean): HandleShape {
  const m = s.model;
  const L = s.limits;
  const size = (v: number): number => snapTo(v, SNAP_SIZE_M, snap);
  switch (m.type) {
    case 'box': {
      // Sizes are the full extent (a half-extent field's range doubles).
      const full = (axis: 'x' | 'y' | 'z', raw: number): number => {
        const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
        const r = m.roles === 'half' ? L[idx === 0 ? 'halfX' : idx === 1 ? 'halfY' : 'halfZ'] : L['size'];
        const range = r === undefined ? undefined : m.roles === 'half' ? { min: 2 * r.min, max: 2 * r.max } : r;
        return round3(clamp(size(raw), range));
      };
      if (id === 'side') return { ...s, model: { ...m, half: { ...m.half, x: full('x', 2 * Math.abs(p.x - m.center.x)) / 2 } } };
      if (id === 'depth') return { ...s, model: { ...m, half: { ...m.half, z: full('z', 2 * Math.abs(p.z - m.center.z)) / 2 } } };
      return { ...s, model: { ...m, half: { ...m.half, y: full('y', 2 * Math.abs(p.y - m.center.y)) / 2 } } };
    }
    case 'capsule': {
      const rr = L['radius'] ?? { min: 0.05, max: 5 };
      const hr = L['height'] ?? { min: 0.1, max: 20 };
      if (id === 'side') {
        const radius = round3(clamp(size(Math.abs(p.x - m.cx)), { min: rr.min, max: Math.min(rr.max, m.halfHeight) }));
        return { ...s, model: { ...m, radius } };
      }
      if (m.centered === true) {
        // A centred capsule grows both ways (its centre stays on the object).
        const height = round3(clamp(size(2 * Math.abs(p.y - m.cy)), { min: Math.max(hr.min, 2 * m.radius), max: hr.max }));
        return { ...s, model: { ...m, halfHeight: height / 2 } };
      }
      // The top moves; the feet stay (the offset follows).
      const bottom = m.cy - m.halfHeight;
      const height = round3(clamp(size(p.y - bottom), { min: Math.max(hr.min, 2 * m.radius), max: hr.max }));
      return { ...s, model: { ...m, cy: round3(bottom + height / 2), halfHeight: height / 2 } };
    }
    case 'radius': {
      const raw = m.along === 'x' ? Math.abs(p.x) : Math.hypot(p.x, p.y);
      return { ...s, model: { ...m, r: round3(clamp(size(raw), L['radius'])) } };
    }
    case 'cone': {
      if (id === 'tip') {
        const l = len(p);
        if (l < 1e-3) return s;
        const dir = unit(p);
        const range = m.range > 0 ? round3(clamp(size(l), L['range'])) : m.range;
        return { ...s, model: { ...m, dir, range } };
      }
      const Lc = m.range > 0 ? m.range : CONE_DISPLAY_M;
      const t = dot(p, m.dir);
      const perp = len(p3(p.x - m.dir.x * t, p.y - m.dir.y * t, p.z - m.dir.z * t));
      const deg = (Math.atan2(perp, Lc) * 180) / Math.PI;
      const angle = round3(clamp(snap ? Math.round(deg / SNAP_ANGLE_DEG) * SNAP_ANGLE_DEG : Math.round(deg * 10) / 10, L['angle'] ?? { min: 1, max: 89 }));
      return { ...s, model: { ...m, angle } };
    }
    case 'direction': {
      if (len(p) < 1e-3) return s;
      return { ...s, model: { ...m, dir: unit(p) } };
    }
    case 'points': {
      const i = Number(id.slice(1));
      if (!id.startsWith('p') || !Number.isInteger(i) || m.pts[i] === undefined) return s;
      const step = s.kind === 'path' ? getSnapSettings().translateM : SNAP_SIZE_M;
      const r = L[s.kind === 'path' ? 'points' : 'vertices'];
      const pts = m.pts.map((q, j) => (j === i ? p3(round3(clamp(snapTo(p.x, step, snap), r)), round3(clamp(snapTo(p.y, step, snap), r)), q.z) : q));
      return withError({ ...s, model: { ...m, pts } });
    }
    case 'point': {
      const r = L['point'];
      return { ...s, model: { ...m, p: p3(round3(clamp(snapTo(p.x, getSnapSettings().translateM, snap), r)), round3(clamp(snapTo(p.y, getSnapSettings().translateM, snap), r)), m.p.z) } };
    }
    case 'height':
      if (m.stored !== undefined) {
        // A height in the scene: the field's range holds for the stored value, which may lie below the object.
        const lim = L['height'] ?? { min: -Infinity, max: Infinity };
        return { ...s, model: { ...m, h: round3(clamp(snapTo(p.y - m.base.y + m.stored, getSnapSettings().translateM, snap), lim) - m.stored) } };
      }
      return { ...s, model: { ...m, h: round3(clamp(size(p.y - m.base.y), L['height'])) } };
    case 'length':
      // It stays centred on the object: both ends move.
      return { ...s, model: { ...m, l: round3(clamp(size(2 * Math.abs(p.x)), L['length'])) } };
    case 'view': {
      if (id === 'far') return { ...s, model: { ...m, range: round3(clamp(size(Math.max(0, p.z)), L['range'])) } };
      const wide = (2 * Math.atan2(Math.abs(p.x), p.z) * 180) / Math.PI;
      return { ...s, model: { ...m, angle: round3(clamp(snap ? Math.round(wide / SNAP_ANGLE_DEG) * SNAP_ANGLE_DEG : Math.round(wide), L['angle'])) } };
    }
    case 'spline':
      return { ...s, model: dragSplineGrip(m, id, p, snap, getSnapSettings().translateM, L) };
    case 'bounds': {
      // Corners land on the translate grid, inside the fields' ranges, never past the other corner.
      const step = getSnapSettings().translateM;
      const put = (v: number, r: Range | undefined, lo: number, hi: number): number => round3(Math.min(hi, Math.max(lo, clamp(snapTo(v, step, snap), r))));
      if (id === 'min') return { ...s, model: { ...m, min: p3(put(p.x, L['min'], -Infinity, m.max.x), put(p.y, L['min'], -Infinity, m.max.y), m.min.z) } };
      if (id === 'max') return { ...s, model: { ...m, max: p3(put(p.x, L['max'], m.min.x, Infinity), put(p.y, L['max'], m.min.y, Infinity), m.max.z) } };
      if (id === 'minZ') return { ...s, model: { ...m, min: { ...m.min, z: put(p.z, L['min'], -Infinity, m.max.z) } } };
      if (id === 'maxZ') return { ...s, model: { ...m, max: { ...m.max, z: put(p.z, L['max'], m.min.z, Infinity) } } };
      return s;
    }
  }
}

/**
 * Start dragging an "insert" grip: a new corner/point at the middle of its
 * segment (the drag then moves grip `p<k>`), or null when the list is full.
 */
export function insertPoint(s: HandleShape, gripId: string): { shape: HandleShape; grip: string } | null {
  const m = s.model;
  if (m.type === 'spline') {
    const made = insertSplinePoint(m, gripId);
    return made === null ? null : { shape: { ...s, model: made.model }, grip: made.grip };
  }
  if (m.type !== 'points' || !gripId.startsWith('i') || m.pts.length >= m.maxItems) return null;
  const k = Number(gripId.slice(1));
  const ends = segmentEnds(m, k);
  if (ends === null) return null;
  const [a, b] = ends;
  const mid = p3(round3((a.x + b.x) / 2), round3((a.y + b.y) / 2), round3((a.z + b.z) / 2));
  const pts = [...m.pts.slice(0, k), mid, ...m.pts.slice(k)];
  return { shape: withError({ ...s, model: { ...m, pts } }), grip: `p${k}` };
}

/** Delete a corner/point (Alt+click), or say why not. */
export function deletePoint(s: HandleShape, gripId: string): { ok: true; shape: HandleShape } | { ok: false; message: string } {
  const m = s.model;
  if (m.type === 'spline') {
    const r = deleteSplineGrip(m, gripId, s.label);
    return r.ok ? { ok: true, shape: { ...s, model: r.model } } : r;
  }
  if (m.type !== 'points' || !gripId.startsWith('p')) return { ok: false, message: 'only a corner or a path point can be deleted' };
  if (m.pts.length <= m.minItems) return { ok: false, message: `${s.label} keeps at least ${m.minItems} point${m.minItems === 1 ? '' : 's'}` };
  const i = Number(gripId.slice(1));
  const shape = withError({ ...s, model: { ...m, pts: m.pts.filter((_, j) => j !== i) } });
  return shape.error !== undefined ? { ok: false, message: shape.error } : { ok: true, shape };
}

// ---- committing ---------------------------------------------------------------

function fieldWrites(s: HandleShape): [string, DescriptorJson][] {
  const m = s.model;
  const b = s.bind;
  const r3 = (v: P3, dims: 2 | 3): number[] => (dims === 3 ? [round3(v.x), round3(v.y), round3(v.z)] : [round3(v.x), round3(v.y)]);
  switch (m.type) {
    case 'box':
      if (m.roles === 'half') return [[b['halfX']!, round3(m.half.x)], [b['halfY']!, round3(m.half.y)], ...(m.dims === 3 && b['halfZ'] !== undefined ? [[b['halfZ'], round3(m.half.z)] as [string, DescriptorJson]] : [])];
      return [[b['size']!, m.dims === 3 ? [round3(2 * m.half.x), round3(2 * m.half.y), round3(2 * m.half.z)] : [round3(2 * m.half.x), round3(2 * m.half.y)]]];
    case 'capsule':
      if (m.centered === true) return [[b['radius']!, round3(m.radius)], [b['height']!, round3(2 * m.halfHeight)]];
      return [[b['radius']!, round3(m.radius)], [b['height']!, round3(2 * m.halfHeight)], [b['offset']!, m.cz !== undefined ? [round3(m.cx), round3(m.cy), m.cz] : [round3(m.cx), round3(m.cy)]]];
    case 'radius':
      return [[b['radius']!, round3(m.r)]];
    case 'cone': {
      const d = snapDirection(m.dir);
      const out: [string, DescriptorJson][] = [[b['direction']!, d], [b['angle']!, round3(m.angle)]];
      if (m.range > 0) out.push([b['range']!, round3(m.range)]);
      return out;
    }
    case 'direction':
      return [[b['direction']!, snapDirection(m.dir)]];
    case 'points':
      return [[b[s.kind === 'path' ? 'points' : 'vertices']!, m.pts.map((q) => r3(q, m.dims))]];
    case 'point':
      return [[b['point']!, r3(m.p, m.dims)]];
    case 'height':
      return [[b['height']!, round3(m.h + (m.stored ?? 0))]];
    case 'bounds':
      return [[b['min']!, r3(m.min, 3)], [b['max']!, r3(m.max, 3)]];
    case 'length':
      return [[b['length']!, round3(m.l)]];
    case 'view':
      return [[b['range']!, round3(m.range)], [b['angle']!, round3(m.angle)]];
    case 'spline':
      return [[b['points']!, splinePointsValue(m) as DescriptorJson]];
  }
}

/** A direction as stored: components on 0.05 steps (at most ±1; never all zero). */
function snapDirection(d: P3): number[] {
  let v = [d.x, d.y, d.z].map((c) => round3(Math.round(c / SNAP_DIRECTION) * SNAP_DIRECTION));
  if (v.every((c) => c === 0)) v = [d.x, d.y, d.z].map(round3);
  return v;
}

/**
 * The `setComponent` value that stores the shape: the changed top-level
 * fields whole (an optional field back at its default is removed — `null`),
 * `null` when nothing changed, or why it cannot be stored.
 */
export function commitValue(s: HandleShape): { ok: true; component: string; value: Record<string, unknown> } | { ok: false; message: string } | null {
  if (s.error !== undefined) return { ok: false, message: s.error };
  let candidate: unknown = clone(s.value);
  for (const [ptr, v] of fieldWrites(s)) {
    const path = ptrPath(ptr);
    const f = fieldAt(s.root, candidate, path);
    // A nested optional field (a capsule's offset) or an omit-default one back at its default is removed.
    const drop = f !== null && f.required !== true && (path.length > 1 || f.omitDefault === true) && f.default !== undefined && f.default !== null && deepEqual(v, f.default);
    candidate = setAt(candidate, path, drop ? undefined : v);
  }
  const next = candidate as Obj;
  const patch: Obj = {};
  for (const k of new Set([...Object.keys(s.value), ...Object.keys(next)])) {
    if (!deepEqual(s.value[k], next[k])) patch[k] = next[k] === undefined ? null : next[k];
  }
  return Object.keys(patch).length === 0 ? null : { ok: true, component: s.component, value: patch };
}

// ---- drawing ------------------------------------------------------------------

const circle = (cx: number, cy: number, r: number, n = 48): P3[] => Array.from({ length: n + 1 }, (_, i) => p3(cx + r * Math.cos((i / n) * 2 * Math.PI), cy + r * Math.sin((i / n) * 2 * Math.PI)));
const rect = (x0: number, y0: number, x1: number, y1: number, z = 0): P3[] => [p3(x0, y0, z), p3(x1, y0, z), p3(x1, y1, z), p3(x0, y1, z), p3(x0, y0, z)];

/**
 * A height drawn round a point: a level ring of radius `r` at `h` over `base`, and a post from `base` up to it (a
 * capsule's height, a water body's level, the level a fill is dragged to).
 */
export function heightRingLines(base: P3, h: number, r: number): P3[][] {
  const y = base.y + h;
  const ring = Array.from({ length: 33 }, (_, i) => p3(base.x + r * Math.cos((i / 32) * 2 * Math.PI), y, base.z + r * Math.sin((i / 32) * 2 * Math.PI)));
  return [ring, [p3(base.x + r, base.y, base.z), p3(base.x + r, y, base.z)]];
}

/** The point `r` metres off, so many degrees from the front (+Z) toward +X. */
const seenAt = (r: number, degrees: number): P3 => p3(r * Math.sin((degrees * Math.PI) / 180), 0, r * Math.cos((degrees * Math.PI) / 180));

/** A fan on the ground `angle` degrees wide in all: its rim and, unless it goes all the way round, both its sides. */
export function viewLines(range: number, angle: number): P3[][] {
  const pieces = Math.max(4, Math.ceil(angle / 6));
  const rim = Array.from({ length: pieces + 1 }, (_, i) => seenAt(range, (i / pieces - 0.5) * angle));
  return angle >= 360 ? [rim] : [[p3(0, 0, 0), ...rim, p3(0, 0, 0)]];
}

/** A length along X centred on the frame, with a tick at its middle toward its front (+Z). */
export function lengthLines(l: number): P3[][] {
  return [[p3(-l / 2, 0), p3(l / 2, 0)], [p3(0, 0), p3(0, 0, FRONT_TICK_M)]];
}

/** The shape's outline as polylines (frame coordinates) — the drag preview. */
export function linesOf(s: HandleShape): P3[][] {
  const m = s.model;
  switch (m.type) {
    case 'box': {
      const { x: hx, y: hy, z: hz } = m.half;
      const c = m.center;
      if (m.dims === 2) return [rect(c.x - hx, c.y - hy, c.x + hx, c.y + hy, c.z)];
      const front = rect(c.x - hx, c.y - hy, c.x + hx, c.y + hy, c.z + hz);
      const back = rect(c.x - hx, c.y - hy, c.x + hx, c.y + hy, c.z - hz);
      const edges = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [p3(c.x + a! * hx, c.y + b! * hy, c.z - hz), p3(c.x + a! * hx, c.y + b! * hy, c.z + hz)]);
      return [front, back, ...edges];
    }
    case 'capsule': {
      const seg = Math.max(0, m.halfHeight - m.radius);
      const pts: P3[] = [];
      for (let i = 0; i <= 16; i++) pts.push(p3(m.cx + m.radius * Math.cos((i / 16) * Math.PI), m.cy + seg + m.radius * Math.sin((i / 16) * Math.PI)));
      for (let i = 0; i <= 16; i++) pts.push(p3(m.cx + m.radius * Math.cos(Math.PI + (i / 16) * Math.PI), m.cy - seg + m.radius * Math.sin(Math.PI + (i / 16) * Math.PI)));
      pts.push(pts[0]!);
      return [pts];
    }
    case 'radius':
      if (m.along === 'x') {
        const h = m.band !== null && m.band > 0 ? m.band : 0.2;
        return [rect(-m.r, -h, m.r, h)];
      }
      return [circle(0, 0, m.r)];
    case 'cone': {
      const L = m.range > 0 ? m.range : CONE_DISPLAY_M;
      const u = perpendicular(m.dir);
      const v = unit(cross(m.dir, u));
      const r = Math.tan((m.angle * Math.PI) / 180) * L;
      const ring = Array.from({ length: 33 }, (_, i) => {
        const a = (i / 32) * Math.PI * 2;
        return p3(m.dir.x * L + (u.x * Math.cos(a) + v.x * Math.sin(a)) * r, m.dir.y * L + (u.y * Math.cos(a) + v.y * Math.sin(a)) * r, m.dir.z * L + (u.z * Math.cos(a) + v.z * Math.sin(a)) * r);
      });
      return [ring, ...[0, 8, 16, 24].map((i) => [p3(0, 0, 0), ring[i]!])];
    }
    case 'direction':
      return [[p3(0, 0, 0), p3(m.dir.x * DIRECTION_LENGTH_M, m.dir.y * DIRECTION_LENGTH_M, m.dir.z * DIRECTION_LENGTH_M)]];
    case 'points': {
      const pts = m.start ? [p3(0, 0, 0), ...m.pts] : [...m.pts];
      if (m.closed && pts.length > 0) pts.push(pts[0]!);
      return [pts];
    }
    case 'point':
      return [[p3(m.p.x - 0.2, m.p.y, m.p.z), p3(m.p.x + 0.2, m.p.y, m.p.z)], [p3(m.p.x, m.p.y - 0.2, m.p.z), p3(m.p.x, m.p.y + 0.2, m.p.z)]];
    case 'height': {
      return heightRingLines(m.base, m.h, m.r);
    }
    case 'bounds': {
      const { min: a, max: b } = m;
      if (m.dims === 2) return [rect(a.x, a.y, b.x, b.y, planeZ(m))];
      const front = rect(a.x, a.y, b.x, b.y, b.z);
      const back = rect(a.x, a.y, b.x, b.y, a.z);
      const edges = [[a.x, a.y], [b.x, a.y], [b.x, b.y], [a.x, b.y]].map(([x, y]) => [p3(x!, y!, a.z), p3(x!, y!, b.z)]);
      return [front, back, ...edges];
    }
    case 'length':
      return lengthLines(m.l);
    case 'view':
      return viewLines(m.range, m.angle);
    case 'spline':
      return splineLines(m);
  }
}
