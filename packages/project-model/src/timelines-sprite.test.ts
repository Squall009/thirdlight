/** The sprite track of a timeline: what one key may say, and its stored form. */
import { describe, expect, it } from 'vitest';

import type { ModelErrorV2 } from './errors';
import { canonicalTimeline, validateTimeline, type TimelineAsset } from './timelines';

const cutscene = (keys: unknown[], target: string | undefined = 'hero'): TimelineAsset =>
  ({ timelineId: 'intro', name: 'Intro', duration: 3, slots: [{ name: 'hero' }], tracks: [{ trackId: 'figure', type: 'sprite', ...(target !== undefined ? { target } : {}), keys }] }) as never;
const problems = (t: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validateTimeline(t, '', errors);
  return errors.map((e) => `${e.code} ${e.path.replace('/tracks/0', '')}`);
};

describe('a timeline\'s sprite track', () => {
  it('plays an animation, holds a frame, sets the speed and turns the figure, on a bound object', () => {
    const keys = [{ time: 0, animation: 'walk left', speed: 1.5, direction: 'left' }, { time: 1, frame: 'hero-1' }, { time: 2, direction: 'movement' }, { time: 2.5, speed: 0 }];
    expect(problems(cutscene(keys))).toEqual([]);
    expect(canonicalTimeline(cutscene(keys)).tracks[0]).toEqual({ trackId: 'figure', type: 'sprite', target: 'hero', keys });
    expect(problems({ ...cutscene(keys), tracks: [{ trackId: 'figure', type: 'sprite', keys }] })).toEqual(['reference_missing /target']);
  });

  it('refuses a key that says nothing, shows two pictures, or names what no sprite has', () => {
    expect(problems(cutscene([{ time: 0 }]))).toEqual(['field_missing /keys/0']);
    expect(problems(cutscene([{ time: 0, animation: 'walk', frame: 'hero-1' }]))).toEqual(['field_unexpected /keys/0/frame']);
    expect(problems(cutscene([{ time: 0, animation: '' }, { time: 1, frame: 'no such!' }, { time: 1.5, speed: 11 }, { time: 2, direction: 'up' }]))).toEqual(['field_value /keys/0/animation', 'field_value /keys/1/frame', 'field_value /keys/2/speed', 'field_value /keys/3/direction']);
    expect(problems(cutscene([{ time: 0, animation: 'walk', fade: 0.2 }]))).toEqual(['field_unexpected /keys/0/fade']);
  });
});
