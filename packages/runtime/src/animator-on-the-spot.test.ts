/** An animator as the editor previews it: a matching state walks and runs on the spot as the `speed` parameter says. */
import { mat4 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import type { AnimatorControllerLike } from './animator';
import { AnimatorOnTheSpot } from './animator-on-the-spot';
import { RigPoser } from './rig-pose';
import { clipRef, WALKER_CLIPS, walkerRig } from './test-walker';

const controller = (motion: AnimatorControllerLike['states'][number]['motion'], parameters: AnimatorControllerLike['parameters'] = [{ name: 'speed', type: 'float', default: 0 }]): AnimatorControllerLike => ({
  controllerId: 'c', parameters, states: [{ id: 's', name: 'Move', motion, speed: 1, loop: true }], transitions: [], entry: 's', events: [],
});
const MATCH = { kind: 'match' as const, clips: WALKER_CLIPS.map((c) => clipRef(c, 'walker')) };
const POSER = new RigPoser(walkerRig(), 'walker');
const run = (a: AnimatorOnTheSpot, seconds: number): void => {
  for (let i = 0; i < seconds * 60; i += 1) a.step(1 / 60);
};
const plays = (a: AnimatorOnTheSpot): string => [...a.pose().clips].sort((x, y) => y.weight - x.weight)[0]!.clip;

describe('an animator on the spot', () => {
  it('stands, walks, runs and stops at the origin by its speed parameter', () => {
    const a = new AnimatorOnTheSpot(controller(MATCH), POSER);
    let most = 0;
    for (const [speed, clip] of [[0, 'Stand'], [1, 'Walk'], [3, 'Run'], [0, /Stand|Stop/]] as const) {
      a.machine.set('speed', speed);
      run(a, 4);
      expect(plays(a), `at ${speed} m/s`).toMatch(clip);
      const m = POSER.nodeMatrix(POSER.nodeIndex('hips'), a.pose(), mat4());
      most = Math.max(most, Math.hypot(m[12]!, m[14]!));
    }
    expect(most).toBeLessThan(0.15);
    expect(a.problem).toBeNull();
  });

  it('walks when its controller has no such parameter', () => {
    const a = new AnimatorOnTheSpot(controller(MATCH, []), POSER);
    run(a, 4);
    expect(plays(a)).toBe('Walk');
  });

  it('says why nothing is matched, and plays other states as they are', () => {
    const none = new AnimatorOnTheSpot(controller({ ...MATCH, feet: ['a', 'b'] }), POSER);
    run(none, 1);
    expect(none.problem).toContain('no bone "a"');
    expect(plays(none)).toBe('Stand');
    const plain = new AnimatorOnTheSpot(controller({ kind: 'clip', clip: clipRef(WALKER_CLIPS[1]!, 'walker') }), null);
    run(plain, 0.5);
    expect(plain.pose()).toEqual({ state: 'Move', clips: [expect.objectContaining({ clip: 'Walk', time: expect.closeTo(0.5, 6) })] });
  });
});
