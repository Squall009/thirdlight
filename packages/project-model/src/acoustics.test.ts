/**
 * What materials and colliders say about sound, and what is assumed where
 * they say nothing.
 */
import { describe, expect, it } from 'vitest';

import { acousticsOf, colliderMuffleOf, soundStrengthOf, validateAcoustics } from './acoustics';
import type { ModelErrorV2 } from './errors';

const errorsOf = (v: unknown): ModelErrorV2[] => {
  const out: ModelErrorV2[] = [];
  validateAcoustics(v, '', out);
  return out;
};

describe('acoustics', () => {
  it('go by what a wall weighs: brick takes more than wood and rings more; ground is soft', () => {
    const wood = acousticsOf(undefined, 700, false);
    const brick = acousticsOf(undefined, 1900, false);
    expect(wood.muffle).toBeCloseTo(0.42, 2);
    expect(brick.muffle).toBeCloseTo(0.71, 2);
    expect(brick.echo).toBeGreaterThan(wood.echo + 0.2);
    expect(acousticsOf(undefined, 1900, true).echo).toBe(0.2);
    expect(acousticsOf({ echo: 0.95 }, 1900, false)).toEqual({ muffle: brick.muffle, echo: 0.95 });
  });

  it('are shares, 0 to 1, and nothing else', () => {
    expect(errorsOf({ muffle: 0, echo: 1 })).toEqual([]);
    expect(errorsOf({ muffle: 1.2 })).toHaveLength(1);
    expect(errorsOf({ echo: '1' })).toHaveLength(1);
    expect(errorsOf({ loud: 1 })).toHaveLength(1);
    expect(errorsOf([])).toHaveLength(1);
  });

  it('a collider that says nothing is a closed door; a project that says nothing has both', () => {
    expect(colliderMuffleOf({ shape: { type: 'box' } })).toBe(0.5);
    expect(colliderMuffleOf({ muffle: 0 })).toBe(0);
    expect(colliderMuffleOf(undefined)).toBe(0.5);
    expect(soundStrengthOf(undefined)).toEqual({ muffling: 1, echo: 1 });
    expect(soundStrengthOf({ audio_muffling: 0, audio_echo: 0.3 })).toEqual({ muffling: 0, echo: 0.3 });
  });
});
