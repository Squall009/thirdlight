/**
 * What materials and colliders say about sound, and what is assumed where
 * they say nothing.
 */
import { describe, expect, it } from 'vitest';

import { acousticsOf, colliderEchoOf, colliderMuffleOf, OBJECT_ACOUSTICS, SMALL_OBJECT_MUFFLE, soundStrengthOf, validateAcoustics } from './acoustics';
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
    expect(colliderEchoOf({ shape: { type: 'box' } })).toBe(OBJECT_ACOUSTICS.echo);
    expect(colliderEchoOf({ shape: { type: 'box' }, echo: 0.85 })).toBe(0.85);
    expect(colliderEchoOf({ shape: { type: 'box' }, echo: 1.5 })).toBe(OBJECT_ACOUSTICS.echo);
    expect(soundStrengthOf(undefined)).toEqual({ muffling: 1, echo: 1 });
    expect(soundStrengthOf({ audio_muffling: 0, audio_echo: 0.3 })).toEqual({ muffling: 0, echo: 0.3 });
  });

  it('gives lower default muffle to small/low colliders and zero to moving or character capsules, while honoring overrides', () => {
    // Chair, table, low fence, narrow post
    expect(colliderMuffleOf({ shape: { type: 'box', hx: 0.25, hy: 0.45, hz: 0.25 } })).toBe(SMALL_OBJECT_MUFFLE);
    expect(colliderMuffleOf({ shape: { type: 'box', hx: 0.9, hy: 0.4, hz: 0.45 } })).toBe(SMALL_OBJECT_MUFFLE);
    expect(colliderMuffleOf({ shape: { type: 'box', hx: 1.5, hy: 0.5, hz: 0.05 } })).toBe(SMALL_OBJECT_MUFFLE);
    expect(colliderMuffleOf({ shape: { type: 'box', hx: 0.1, hy: 1.5, hz: 0.1 } })).toBe(SMALL_OBJECT_MUFFLE);
    expect(colliderMuffleOf({ shape: { type: 'sphere', radius: 0.3 } })).toBe(SMALL_OBJECT_MUFFLE);
    // Standard closed door and double-door leaf stay at the full object default
    expect(colliderMuffleOf({ shape: { type: 'box', hx: 0.5, hy: 1.0, hz: 0.05 } })).toBe(0.5);
    expect(colliderMuffleOf({ shape: { type: 'box', hx: 0.3, hy: 1.0, hz: 0.04 } })).toBe(0.5);
    // Entity scale turns a unit cube into a full door or a small prop
    expect(colliderMuffleOf({ shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } }, { scale: [1, 2.2, 0.1] })).toBe(0.5);
    expect(colliderMuffleOf({ shape: { type: 'box', hx: 1, hy: 1, hz: 1 } }, { scale: [0.5, 0.5, 0.5] })).toBe(SMALL_OBJECT_MUFFLE);
    // Explicit muffle overrides always win
    expect(colliderMuffleOf({ shape: { type: 'box', hx: 0.25, hy: 0.45, hz: 0.25 }, muffle: 0.8 })).toBe(0.8);
    // Capsules: static tall capsule keeps default; moving/character capsule defaults to 0; explicit override wins
    const capsule = { shape: { type: 'capsule', radius: 0.35, height: 1.8 } };
    expect(colliderMuffleOf(capsule)).toBe(0.5);
    expect(colliderMuffleOf(capsule, { moving: true })).toBe(0);
    expect(colliderMuffleOf(capsule, { character: true })).toBe(0);
    expect(colliderMuffleOf({ ...capsule, muffle: 0.4 }, { moving: true })).toBe(0.4);
    expect(colliderMuffleOf({ shape: { type: 'model' } }, { size: [0.5, 0.8, 0.5] })).toBe(SMALL_OBJECT_MUFFLE);
    expect(colliderMuffleOf({ shape: { type: 'model' } }, { size: [2, 2.5, 0.2] })).toBe(0.5);
  });
});
