/**
 * What things do to sound: what a voxel material's `acoustics` and a
 * collider's `muffle` and `echo` say, and what is assumed where they say nothing.
 *
 * - `muffle`: how much of a sound is gone behind it, 0 (none: a fence) to 1
 *   (all): of a voxel material half a metre of it (one cell, a plain wall);
 *   of a collider the whole object, however thick.
 * - `echo`: how well it throws sound back into a room, 0 (snow, curtains) to
 *   1 (tiles).
 *
 * A material that says nothing goes by its density: a heavy wall lets less
 * through and rings more (wood 700 kg/m³, brick about 1900, stone 2500).
 * Ground (the terrain use) is soft whatever it weighs.
 *
 * Pure value rules.
 */
import { isPlainObjectStrict } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';
import { colliderDepthOf } from './shape-2d-3d';
import { fieldType, fieldValue, isPlainObject, unexpectedField } from './validate';

export const ACOUSTICS_FIELDS = ['muffle', 'echo'] as const;

export interface Acoustics {
  /** The share of a sound half a metre of it takes, 0–1 (absent: by its density). */
  muffle?: number;
  /** How well it throws sound back, 0–1 (absent: by its density; ground 0.2). */
  echo?: number;
}

/** What an object does that says nothing: a closed door. */
export const OBJECT_ACOUSTICS: Readonly<Required<Acoustics>> = Object.freeze({ muffle: 0.5, echo: 0.4 });
/** What a small or low collider does by default (a chair, table, low fence, narrow post). */
export const SMALL_OBJECT_MUFFLE = 0.15;
/** m: a collider shorter than this on Y, or narrower than NARROW across both X and Z, gets the small-object default. */
const LOW_COLLIDER_HEIGHT = 1.2;
const NARROW_COLLIDER_WIDTH = 0.4;
/** Ground: soil, grass, sand. */
const GROUND_ECHO = 0.2;

/** Optional scene context used to derive a collider's default muffle when it names none. */
export interface ColliderAcousticContext {
  /** World scale of the entity [sx, sy, sz] (absent: [1, 1, 1]). */
  readonly scale?: readonly [number, number, number];
  /** Whether the collider is moved by a script, timeline, mover, or physics body. */
  readonly moving?: boolean;
  /** Whether the collider belongs to a character body. */
  readonly character?: boolean;
  /** Resolved world-space axis-aligned size [x, y, z] in metres (for `model` or rotated shapes). */
  readonly size?: readonly [number, number, number];
}

const share = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;
const pos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** A field that is a share of sound, 0–1. */
export function validateSoundShare(v: unknown, name: string, path: string, errors: ModelErrorV2[]): void {
  if (!share(v)) errors.push(fieldValue(path, v, 'a number 0-1', `${name} is 0 to 1`));
}

export function validateAcoustics(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObjectStrict(value)) {
    errors.push(fieldType(path, value, 'object { muffle?, echo? }'));
    return;
  }
  for (const k of Object.keys(value)) if (!(ACOUSTICS_FIELDS as readonly string[]).includes(k)) errors.push(unexpectedField(`${path}/${k}`, k, ACOUSTICS_FIELDS.join(', ')));
  for (const k of ACOUSTICS_FIELDS) if (value[k] !== undefined) validateSoundShare(value[k], k, `${path}/${k}`, errors);
}

export const canonicalAcoustics = (a: Acoustics): Acoustics => ({
  ...(a.muffle !== undefined ? { muffle: a.muffle } : {}),
  ...(a.echo !== undefined ? { echo: a.echo } : {}),
});

/** A voxel material's acoustics with what it leaves out filled in (`density` in kg/m³). */
export function acousticsOf(a: Acoustics | undefined, density: number, ground: boolean): Readonly<Required<Acoustics>> {
  const heavy = Math.min(1, Math.max(0, density) / 2500);
  return Object.freeze({ muffle: a?.muffle ?? 0.25 + 0.6 * heavy, echo: a?.echo ?? (ground ? GROUND_ECHO : 0.25 + 0.5 * heavy) });
}

type Bounds3 = { min: [number, number, number]; max: [number, number, number] };

function pointBounds(list: unknown, depth: number, stride: 2 | 3): Bounds3 | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const min: [number, number, number] = [Infinity, Infinity, stride === 2 ? -depth / 2 : Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, stride === 2 ? depth / 2 : -Infinity];
  for (const p of list) {
    if (!Array.isArray(p)) continue;
    for (let k = 0; k < stride; k += 1) {
      const v = p[k];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  return Number.isFinite(min[0]) && Number.isFinite(min[1]) && Number.isFinite(min[2]) ? { min, max } : null;
}

function shapeBounds(shape: unknown, depth: number): Bounds3 | null {
  if (!isPlainObject(shape)) return null;
  const c = Array.isArray(shape['center']) ? shape['center'] : [0, 0, 0];
  const shift = (b: Bounds3): Bounds3 => ({
    min: [b.min[0] + (typeof c[0] === 'number' ? c[0] : 0), b.min[1] + (typeof c[1] === 'number' ? c[1] : 0), b.min[2] + (typeof c[2] === 'number' ? c[2] : 0)],
    max: [b.max[0] + (typeof c[0] === 'number' ? c[0] : 0), b.max[1] + (typeof c[1] === 'number' ? c[1] : 0), b.max[2] + (typeof c[2] === 'number' ? c[2] : 0)],
  });
  switch (shape['type']) {
    case 'box': {
      const hx = shape['hx'], hy = shape['hy'], hz = shape['hz'];
      if (!pos(hx) || !pos(hy)) return null;
      const d = pos(hz) ? hz : depth / 2;
      return shift({ min: [-hx, -hy, -d], max: [hx, hy, d] });
    }
    case 'sphere':
      return pos(shape['radius']) ? shift({ min: [-shape['radius'], -shape['radius'], -shape['radius']], max: [shape['radius'], shape['radius'], shape['radius']] }) : null;
    case 'capsule':
    case 'cylinder':
      return pos(shape['radius']) && pos(shape['height']) ? shift({ min: [-shape['radius'], -shape['height'] / 2, -shape['radius']], max: [shape['radius'], shape['height'] / 2, shape['radius']] }) : null;
    case 'polygon': {
      const b = pointBounds(shape['vertices'], depth, 2);
      return b === null ? null : shift(b);
    }
    case 'convex': {
      const b = pointBounds(shape['points'], depth, 3);
      return b === null ? null : shift(b);
    }
    case 'mesh': {
      const b = pointBounds(shape['vertices'], depth, 3);
      return b === null ? null : shift(b);
    }
    case 'compound': {
      if (!Array.isArray(shape['shapes']) || shape['shapes'].length === 0) return null;
      let out: Bounds3 | null = null;
      for (const part of shape['shapes']) {
        const b = shapeBounds(part, depth);
        if (b === null) continue;
        if (out === null) out = { min: [...b.min], max: [...b.max] };
        else for (let k = 0; k < 3; k += 1) {
          out.min[k] = Math.min(out.min[k]!, b.min[k]!);
          out.max[k] = Math.max(out.max[k]!, b.max[k]!);
        }
      }
      return out;
    }
    default:
      return null;
  }
}

function shapeSizeOf(collider: Record<string, unknown>, scale?: readonly [number, number, number]): [number, number, number] | null {
  const b = shapeBounds(collider['shape'], colliderDepthOf(collider));
  if (b === null) return null;
  const sx = scale ? Math.abs(scale[0]) : 1;
  const sy = scale ? Math.abs(scale[1]) : 1;
  const sz = scale ? Math.abs(scale[2]) : 1;
  return [(b.max[0] - b.min[0]) * sx, (b.max[1] - b.min[1]) * sy, (b.max[2] - b.min[2]) * sz];
}

/** The share of a sound an object with this collider takes. */
export function colliderMuffleOf(collider: unknown, context?: ColliderAcousticContext): number {
  const v = isPlainObject(collider) ? collider['muffle'] : undefined;
  if (share(v)) return v;
  if (!isPlainObject(collider)) return OBJECT_ACOUSTICS.muffle;
  const shape = collider['shape'];
  if (isPlainObject(shape) && shape['type'] === 'capsule' && (context?.moving === true || context?.character === true)) return 0;
  const size = context?.size ?? shapeSizeOf(collider, context?.scale);
  if (size !== null && (size[1] < LOW_COLLIDER_HEIGHT || Math.max(size[0], size[2]) < NARROW_COLLIDER_WIDTH)) return SMALL_OBJECT_MUFFLE;
  return OBJECT_ACOUSTICS.muffle;
}

/** How well an object with this collider throws sound back when it muffles sound. */
export function colliderEchoOf(collider: unknown): number {
  const v = isPlainObject(collider) ? collider['echo'] : undefined;
  return share(v) ? v : OBJECT_ACOUSTICS.echo;
}

/** A collider's canonical `muffle` (absent when it names none). */
export function colliderMuffleField(collider: unknown): { muffle?: number } {
  const v = isPlainObject(collider) ? collider['muffle'] : undefined;
  return share(v) ? { muffle: v } : {};
}

/** A collider's canonical `echo` (absent when it names none). */
export function colliderEchoField(collider: unknown): { echo?: number } {
  const v = isPlainObject(collider) ? collider['echo'] : undefined;
  return share(v) ? { echo: v } : {};
}

/** How strongly walls muffle and rooms echo in a project (`audio_muffling`, `audio_echo`; absent: 1, as they are). */
export function soundStrengthOf(settings: unknown): { readonly muffling: number; readonly echo: number } {
  const of = (key: string): number => {
    const v = isPlainObject(settings) ? settings[key] : undefined;
    return share(v) ? v : 1;
  };
  return { muffling: of('audio_muffling'), echo: of('audio_echo') };
}
