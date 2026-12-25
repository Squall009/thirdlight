/** What a new key of a timeline's track says, from the object the track is bound to. */
import type { SpriteSheet, TimelineTrack } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { newKey, type NewKeySources } from './new-key';
import type { TimelineEntityLike } from './TimelineDocument';

const object = (id: string, components: Record<string, unknown>): TimelineEntityLike => ({ id, name: id, position: [1, 0, 2.00049], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [1, 1, 1], components });
const HERO = { sheetId: 'hero', animations: [{ name: 'Idle', steps: [[100]], directions: {} }] } as unknown as SpriteSheet;
const from = (e: TimelineEntityLike | undefined, more: Partial<NewKeySources> = {}): NewKeySources => ({
  slots: [{ name: 'cam' }],
  bound: () => e,
  sheet: (id) => (id === 'hero' ? HERO : undefined),
  firstSound: null,
  effects: [],
  actions: [],
  modes: [],
  ...more,
});
const track = (type: string, keys: TimelineTrack['keys'] = []): TimelineTrack => ({ trackId: 't', type, target: 'hero', keys }) as TimelineTrack;

describe('a new key', () => {
  it('of a sprite track plays what the sprite shows now, else the sheet\'s first animation', () => {
    expect(newKey(track('sprite'), 1, from(object('a', { sprite: { sheet: 'hero', animation: 'Walk' } })))).toEqual({ time: 1, animation: 'Walk' });
    expect(newKey(track('sprite'), 1, from(object('a', { sprite: { sheet: 'hero', frame: 'hero-3' } })))).toEqual({ time: 1, frame: 'hero-3' });
    expect(newKey(track('sprite'), 1, from(object('a', { sprite: { sheet: 'hero' } })))).toEqual({ time: 1, animation: 'Idle' });
    expect(newKey(track('sprite'), 1, from(object('a', { sprite: { sheet: 'unread' } })))).toContain('no animations yet');
  });

  it('of one an animator plays turns the figure: what is shown stays the animator\'s', () => {
    expect(newKey(track('sprite'), 0, from(object('a', { sprite: { sheet: 'hero', animation: 'Walk' }, animator: { controller: 'moves' } })))).toEqual({ time: 0, direction: 'front' });
  });

  it('says what to bind first where the track\'s object cannot do it', () => {
    expect(newKey(track('sprite'), 0, from(object('a', { model: {} })))).toContain('an object with a sprite');
    expect(newKey(track('sprite'), 0, from(undefined))).toContain('an object with a sprite');
    expect(newKey(track('transform'), 0, from(undefined))).toContain('to an object');
    expect(newKey(track('character'), 0, from(object('a', {})))).toContain('player character');
    expect(newKey(track('camera'), 0, from(undefined, { slots: [] }))).toContain('virtual camera');
  });

  it('takes the object\'s place: a character is put there first, then walked', () => {
    const e = object('a', { controller: {} });
    expect(newKey(track('transform'), 2, from(e))).toEqual({ time: 2, position: [1, 0, 2.00049], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] });
    expect(newKey(track('character'), 2, from(e))).toEqual({ time: 2, mode: 'place', position: [1, 0, 2], facing: 90 });
    expect(newKey(track('character', [{ time: 0, mode: 'place', position: [0, 0, 0] }]), 2, from(e))).toMatchObject({ mode: 'walk' });
  });
});
