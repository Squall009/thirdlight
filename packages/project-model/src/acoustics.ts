/**
 * What things do to sound: what a voxel material's `acoustics` and a
 * collider's `muffle` say, and what is assumed where they say nothing.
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
/** Ground: soil, grass, sand. */
const GROUND_ECHO = 0.2;

const share = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;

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

/** The share of a sound an object with this collider takes. */
export function colliderMuffleOf(collider: unknown): number {
  const v = isPlainObject(collider) ? collider['muffle'] : undefined;
  return share(v) ? v : OBJECT_ACOUSTICS.muffle;
}

/** A collider's canonical `muffle` (absent when it names none). */
export function colliderMuffleField(collider: unknown): { muffle?: number } {
  const v = isPlainObject(collider) ? collider['muffle'] : undefined;
  return share(v) ? { muffle: v } : {};
}

/** How strongly walls muffle and rooms echo in a project (`audio_muffling`, `audio_echo`; absent: 1, as they are). */
export function soundStrengthOf(settings: unknown): { readonly muffling: number; readonly echo: number } {
  const of = (key: string): number => {
    const v = isPlainObject(settings) ? settings[key] : undefined;
    return share(v) ? v : 1;
  };
  return { muffling: of('audio_muffling'), echo: of('audio_echo') };
}
