/**
 * An instance set's bounds (`instances.bounds`): the box of its copies' positions in the set's own frame and the
 * largest scale component of any copy. The backend writes it from the stored buffer wherever a command writes a set,
 * so a page can place a set's copies on the ground (which tiles it covers, how far it draws) before its buffer is
 * read. It always equals the buffer's: a set whose buffer has no copies, or any float that is not finite, has none,
 * and such a set (like one stored before bounds existed) loads whole.
 */
import { isPlainObject } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';
import { INSTANCE_FLOATS } from './types-v3';

export interface InstanceBounds {
  /** The least x, y, z of the copies' positions (the set's frame, m). */
  readonly min: readonly [number, number, number];
  /** The greatest x, y, z of the copies' positions. */
  readonly max: readonly [number, number, number];
  /** The largest absolute scale component of any copy (> 0). */
  readonly scale: number;
}

const INSTANCE_BOUNDS_FIELDS = ['min', 'max', 'scale'];

/**
 * The bounds of the first `count` copies of an instance buffer (floats as stored: position xyz, rotation xyzw,
 * scale xyz a copy). Undefined when there are no copies, the buffer is shorter than `count` copies, any of their
 * floats is not finite, or every scale is 0.
 */
export function instanceBoundsOf(floats: Float32Array, count: number): InstanceBounds | undefined {
  if (!Number.isInteger(count) || count < 1 || floats.length < count * INSTANCE_FLOATS) return undefined;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let scale = 0;
  for (let c = 0; c < count; c++) {
    const o = c * INSTANCE_FLOATS;
    for (let k = 0; k < INSTANCE_FLOATS; k++) if (!Number.isFinite(floats[o + k]!)) return undefined;
    for (let a = 0; a < 3; a++) {
      const v = floats[o + a]!;
      if (v < min[a]!) min[a] = v;
      if (v > max[a]!) max[a] = v;
    }
    for (let a = 7; a < 10; a++) scale = Math.max(scale, Math.abs(floats[o + a]!));
  }
  if (!(scale > 0)) return undefined;
  return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!], scale };
}

/** The bounds of an instance buffer's bytes as stored (little-endian float32; see {@link instanceBoundsOf}). */
export function instanceBoundsOfBytes(bytes: Uint8Array, count: number): InstanceBounds | undefined {
  if (bytes.byteLength % 4 !== 0) return undefined;
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  return instanceBoundsOf(new Float32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 4), count);
}

/** Two bounds the same (absent equals absent). */
export function sameInstanceBounds(a: InstanceBounds | undefined, b: InstanceBounds | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.scale === b.scale && a.min.every((v, i) => v === b.min[i]) && a.max.every((v, i) => v === b.max[i]);
}

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}) } as ModelErrorV2);
}

const vec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/** `instances.bounds`: {min, max, scale}, finite, min ≤ max on each axis, scale > 0 (absent: fine). */
export function validateInstanceBounds(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (value === undefined) return;
  if (!isPlainObject(value)) return err(errors, 'field_type', path, 'bounds is {min: [x, y, z], max: [x, y, z], scale}', value);
  for (const k of Object.keys(value)) if (!INSTANCE_BOUNDS_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown bounds field "${k}" (${INSTANCE_BOUNDS_FIELDS.join(', ')})`, k);
  const { min, max, scale } = value;
  if (!vec3(min)) err(errors, 'field_value', `${path}/min`, 'min is [x, y, z], three finite numbers', min);
  if (!vec3(max)) err(errors, 'field_value', `${path}/max`, 'max is [x, y, z], three finite numbers', max);
  else if (vec3(min) && min.some((v, i) => v > max[i]!)) err(errors, 'field_value', `${path}/max`, 'max is at least min on every axis', max);
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) err(errors, 'field_value', `${path}/scale`, 'scale is the largest copy scale, a finite number above 0', scale);
}

/** Field by field, in the stored order. */
export function canonicalInstanceBounds(b: InstanceBounds): InstanceBounds {
  return { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]], scale: b.scale };
}
