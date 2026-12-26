/**
 * Deterministic random numbers for effects.
 *
 * Everything random in an effect derives from the effect seed through
 * integer hashing, so the same seed, graph and step sequence give the same
 * particles on every run (the CPU reference; the GPU executor uses the same
 * hash). No Math.random, no clock.
 */

import { mulberry32 } from '@thirdlight/shared';

/** One mixing round of `h` with the 32-bit value `v`. */
function mix(h: number, v: number): number {
  let k = v >>> 0;
  k = Math.imul(k, 0xcc9e2d51);
  k = (k << 15) | (k >>> 17);
  k = Math.imul(k, 0x1b873593);
  h ^= k;
  h = (h << 13) | (h >>> 19);
  return (Math.imul(h, 5) + 0xe6546b64) >>> 0;
}

function finish(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

const START = 0x9e3779b9;

/** A 32-bit integer hash of several 32-bit values (murmur3-style mixing). */
export function hash32(...values: number[]): number {
  let h = START;
  for (const v of values) h = mix(h, v);
  return finish(h);
}

/** `hash32(v, a, b, c)` in two parts, with no list made for it: a flock asks for the second dozens of times a particle, every step. */
export const hashStart = (v: number): number => mix(START, v);
export const hash3 = (start: number, a: number, b: number, c: number): number => finish(mix(mix(mix(start, a), b), c));

/** A number in [0, 1) from a hash of the values. */
export function hashFloat(...values: number[]): number {
  return hash32(...values) / 4294967296;
}

/** FNV-1a of a string (node ids → stable 32-bit keys). */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A sequential generator (mulberry32): the draws of one particle's Initialize chain. */
export class Rng {
  /** A number in [0, 1). */
  readonly next: () => number;
  constructor(seed: number) {
    this.next = mulberry32(seed);
  }
  /** A number in [a, b]. */
  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
}
