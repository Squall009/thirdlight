/** Play's keys, and the scene a start at a place names. */
import { describe, expect, it } from 'vitest';

import { playKeyOf } from './play-keys';
import { sceneOfPlace } from './play-scene';

const pressed = (key: string, held: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'repeat', boolean>> = {}) => ({ key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, repeat: false, ...held });

describe("Play's keys", () => {
  it('are Enter with Ctrl or Cmd, with Shift from here', () => {
    expect(playKeyOf(pressed('Enter', { ctrlKey: true }))).toBe('play');
    expect(playKeyOf(pressed('Enter', { metaKey: true }))).toBe('play');
    expect(playKeyOf(pressed('Enter', { ctrlKey: true, shiftKey: true }))).toBe('playHere');
  });

  it('leave a plain Enter, an Alt chord and a key held down alone: a held one would start and stop over and over', () => {
    expect(playKeyOf(pressed('Enter'))).toBeNull();
    expect(playKeyOf(pressed('Enter', { shiftKey: true }))).toBeNull();
    expect(playKeyOf(pressed('Enter', { ctrlKey: true, altKey: true }))).toBeNull();
    expect(playKeyOf(pressed('Enter', { ctrlKey: true, repeat: true }))).toBeNull();
    expect(playKeyOf(pressed('p', { ctrlKey: true }))).toBeNull();
  });
});

describe('the scene of a start at a place', () => {
  it("is the place's own, loaded beside the start scenes", () => {
    expect(sceneOfPlace('scene-cave', 'scene-main', ['scene-main'])).toBe('scene-cave');
  });

  it('is the one being worked in when the place is on what is loaded anyway, or on nothing known', () => {
    expect(sceneOfPlace('scene-main', 'scene-cave', ['scene-main'])).toBe('scene-cave');
    expect(sceneOfPlace(undefined, 'scene-cave', ['scene-main'])).toBe('scene-cave');
    expect(sceneOfPlace(undefined, undefined, [])).toBeUndefined();
  });
});
