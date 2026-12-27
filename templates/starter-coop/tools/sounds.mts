/**
 * What the course sounds like, worked out from numbers: bells for a coin and for the end, and a dull knock for a plate
 * that goes down.
 */
import { RATE, soundFile } from '../../starter-street/tools/sounds.mts';

/** A bell: how high (Hz), when it is struck (s), and how long until it has fallen to a third (s). */
type Bell = readonly [hz: number, at: number, dies: number];

/** Bells over each other, `seconds` long. Each rings at its own pitch and, softer and shorter, at two above it. */
function bells(seconds: number, struck: readonly Bell[]): Uint8Array {
  const samples = new Float64Array(Math.round(seconds * RATE));
  for (const [hz, at, dies] of struck) {
    for (const [times, loud] of [[1, 1], [2.76, 0.3], [5.4, 0.12]] as const) {
      for (let i = Math.round(at * RATE); i < samples.length; i += 1) {
        const t = i / RATE - at;
        samples[i]! += loud * Math.sin(2 * Math.PI * hz * times * t) * Math.exp((-t * times) / dies) * Math.min(1, t / 0.002);
      }
    }
  }
  // Silence at the end.
  for (let i = 0; i < samples.length; i += 1) samples[i]! *= Math.min(1, (samples.length - 1 - i) / (0.03 * RATE));
  return soundFile(samples);
}

/** A coin: two bells, the second a fourth higher. */
export const coin = (): Uint8Array => bells(0.45, [[988, 0, 0.05], [1319, 0.07, 0.16]]);
/** A plate goes down: low and short. */
export const plateDown = (): Uint8Array => bells(0.25, [[147, 0, 0.06], [98, 0.015, 0.05]]);
/** Everybody is there: up a chord. */
export const arrived = (): Uint8Array => bells(1.6, [[523, 0, 0.25], [659, 0.12, 0.25], [784, 0.24, 0.3], [1047, 0.38, 0.6]]);
