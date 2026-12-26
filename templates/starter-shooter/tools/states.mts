/**
 * What the animators of the figures are put together from: states with a clip
 * or with clips blended by how fast and which way somebody goes, and the
 * changes from one to another.
 */
import type { AnimatorClipRef } from '@thirdlight/project-model';

/** The bones over the hips: what the hands do goes on over how the legs go. */
export const UPPER = ['spine', 'chest', 'neck', 'head', ...['L', 'R'].flatMap((side) => ['shoulder', 'upperarm', 'lowerarm', 'hand'].map((bone) => `${bone}_${side}`))];

export type Json = Record<string, unknown>;
export type Clips = (name: string) => AnimatorClipRef;

/** The clips a figure plays: the character's own, and the ones made for it with a weapon. */
export const clipsBy = (...files: readonly ReadonlyMap<string, AnimatorClipRef>[]): Clips => (name) => {
  const found = files.map((f) => f.get(name)).find((c) => c !== undefined);
  if (found === undefined) throw new Error(`no clip "${name}"`);
  return found;
};

export const state = (id: string, name: string, motion: Json, position: readonly [number, number], loop = true): Json => ({ id, name, motion, speed: 1, loop, position });
export const once = (clip: Clips, name: string): Json => ({ kind: 'clip', clip: clip(name) });
/** Clips by how fast somebody goes, each played as fast as it takes them along. Which way: `speed` for any, `velocityX` to the right, `velocityZ` ahead (below 0: the other way). */
export const going = (clip: Clips, parameter: 'speed' | 'velocityX' | 'velocityZ', ...at: readonly (readonly [speed: number, clip: string])[]): Json => ({ kind: 'blend1d', parameter, children: at.map(([speed, name]) => ({ threshold: speed, clip: clip(name), speed: Math.abs(speed) })) });

export const is = (parameter: string, value: boolean): Json => ({ parameter, op: value ? 'true' : 'false' });
export const over = (parameter: string, value: number): Json => ({ parameter, op: 'greater', value });
export const under = (parameter: string, value: number): Json => ({ parameter, op: 'less', value });
export const go = (from: string, to: string, duration: number, ...conditions: Json[]): Json => ({ from, to, conditions, duration });
/** At the end of a movement, on to what comes after it. */
export const after = (from: string, to: string, ...conditions: Json[]): Json => ({ ...go(from, to, 0.12, ...conditions), exitTime: 0.95 });
