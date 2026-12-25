/**
 * What the simulation reads of a sprite sheet: how long each step of an
 * animation lasts, what it sends as it starts, and what comes after the last
 * one. The pictures stay with the page: which frame a step shows depends on
 * the view's place, and the simulation knows of no view.
 */
import { SPRITE_LIMITS, type SpriteAnimation, type SpriteSheet, type SpriteStepRow } from './sprite-sheet';
import { isPlainObject } from './validate';

export type SpriteAnimationTiming = Readonly<Pick<SpriteAnimation, 'name' | 'loop' | 'pingPong'>> & { readonly steps: readonly SpriteStepRow[] };

export interface SpriteTiming {
  readonly sheetId: string;
  readonly animations: readonly SpriteAnimationTiming[];
}

export function spriteTimings(sheets: readonly SpriteSheet[]): SpriteTiming[] {
  return sheets.map((s) => ({
    sheetId: s.sheetId,
    animations: s.animations.map((a) => ({ name: a.name, ...(a.loop === true ? { loop: true as const } : {}), ...(a.pingPong === true ? { pingPong: true as const } : {}), steps: a.steps })),
  }));
}

/** Why a value is not a list of timings (null: it is one). A snapshot is checked again where it arrives. */
export function spriteTimingsProblem(v: unknown): string | null {
  if (!Array.isArray(v)) return 'sprites is a list of sheet timings';
  const { min, max } = SPRITE_LIMITS.stepMs;
  const step = (s: unknown): boolean => Array.isArray(s) && Number.isInteger(s[0]) && s[0] >= min && s[0] <= max && s.slice(1).every((e) => typeof e === 'string');
  for (const s of v as unknown[]) {
    if (!isPlainObject(s) || typeof s['sheetId'] !== 'string' || !Array.isArray(s['animations'])) return 'a sheet timing is { sheetId, animations }';
    for (const a of s['animations'] as unknown[]) {
      if (!isPlainObject(a) || typeof a['name'] !== 'string' || !Array.isArray(a['steps']) || a['steps'].length === 0 || !a['steps'].every(step)) {
        return `an animation of the sheet "${s['sheetId'].slice(0, 64)}" is { name, loop?, pingPong?, steps: [[milliseconds, ...events], …] }`;
      }
    }
  }
  return null;
}
