/** One sprite's playback: exact step counts, what follows an animation, its events, and going on from a save. */
import { describe, expect, it } from 'vitest';
import type { SpriteTiming } from '@thirdlight/project-model';

import { SpritePlayer } from './sprite-player';

const SHEET: SpriteTiming = {
  sheetId: 'hero',
  animations: [
    { name: 'blink', steps: [[33], [50], [17]], loop: true },
    { name: 'hit', steps: [[100, 'swing'], [50], [200, 'strike']] },
    { name: 'nod', steps: [[100], [100, 'low'], [100]], pingPong: true },
    { name: 'sway', steps: [[100], [100], [100]], pingPong: true, loop: true },
    { name: 'walk', steps: [[100, 'left'], [100], [100, 'right'], [100]], loop: true },
  ],
};
const player = (animation: string, hz = 120): SpritePlayer => {
  const p = new SpritePlayer(SHEET, hz);
  p.play(animation);
  return p;
};
/** The step shown after each simulation step, as runs: [step, how many simulation steps it was shown]. */
const runs = (p: SpritePlayer, steps: number): [number, number][] => {
  const out: [number, number][] = [];
  for (let i = 0; i < steps; i += 1) {
    p.step();
    const last = out.at(-1);
    if (last?.[0] === p.shown()) last[1] += 1;
    else out.push([p.shown(), 1]);
  }
  return out;
};

describe('how long a picture stays', () => {
  it('is the same number of simulation steps every time', () => {
    expect(runs(player('walk'), 60)).toEqual([[0, 12], [1, 12], [2, 12], [3, 12], [0, 12]]);
    expect(runs(player('walk', 60), 30)).toEqual([[0, 6], [1, 6], [2, 6], [3, 6], [0, 6]]);
  });

  it('carries what is left into the next picture: no drift over a long run', () => {
    // 33 + 50 + 17 ms make 12 steps of 120 Hz: every round ends on the same step.
    const p = player('blink');
    for (let round = 0; round < 500; round += 1) {
      const shown = runs(p, 12);
      expect(shown.map((r) => r[0])).toEqual([0, 1, 2]);
    }
  });

  it('follows the speed: twice as fast, held at 0, and more than one picture in one step', () => {
    const p = player('walk');
    p.setSpeed(2);
    expect(runs(p, 24)).toEqual([[0, 6], [1, 6], [2, 6], [3, 6]]);
    p.setSpeed(0);
    expect(p.playing()).toBe(true);
    expect(runs(p, 50)).toEqual([[3, 50]]);
    const fast = player('blink', 30);
    fast.setSpeed(10);
    // A step of 333 ms goes through three rounds and a third.
    fast.step();
    fast.step();
    expect(fast.shown()).toBe(1);
  });
});

describe('what comes after the last picture', () => {
  it('an animation played once stays on it and stops; back and forth it ends on its first', () => {
    const hit = player('hit');
    expect(runs(hit, 60)).toEqual([[0, 12], [1, 6], [2, 42]]);
    expect([hit.playing(), hit.animation(), hit.time()]).toEqual([false, 'hit', 0.35]);
    const nod = player('nod');
    expect(runs(nod, 80)).toEqual([[0, 12], [1, 12], [2, 12], [1, 12], [0, 32]]);
    expect(nod.playing()).toBe(false);
  });

  it('back and forth in a loop shows each end once', () => {
    expect(runs(player('sway'), 60)).toEqual([[0, 12], [1, 12], [2, 12], [1, 12], [0, 12]]);
  });

  it('a queued animation starts as the round ends, on the exact step, also after a looping one', () => {
    const p = player('walk');
    p.step();
    expect(p.queue('hit')).toBe(true);
    expect(p.queue('blink')).toBe(true);
    const seen: [string, number][] = [];
    for (let i = 0; i < 91; i += 1) {
      const last = seen.at(-1);
      if (last?.[0] === p.animation()) last[1] += 1;
      else seen.push([p.animation()!, 1]);
      p.step();
    }
    // The walk's whole round, 48 steps, then the hit's 42.
    expect(seen).toEqual([['walk', 48], ['hit', 42], ['blink', 1]]);
  });
});

describe('what a script asks of it', () => {
  it('goes on when the same animation is asked for, starts again when told to', () => {
    const p = player('walk');
    runs(p, 20);
    p.play('walk');
    expect(p.shown()).toBe(1);
    p.play('walk', true);
    expect([p.shown(), p.time()]).toEqual([0, 0]);
  });

  it('holds and goes on, shows one frame and goes back to its animation', () => {
    const p = player('walk');
    runs(p, 20);
    p.stop();
    runs(p, 100);
    expect([p.playing(), p.shown()]).toEqual([false, 1]);
    p.play();
    expect(runs(p, 5)).toEqual([[1, 4], [2, 1]]);
    p.show('hero-9');
    expect([p.animation(), p.frame(), p.playing()]).toEqual([null, 'hero-9', false]);
    p.play();
    expect([p.animation(), p.frame(), p.shown()]).toEqual(['walk', null, 2]);
  });

  it('refuses what the sheet lacks and changes nothing', () => {
    const p = player('walk');
    runs(p, 20);
    expect([p.play('swim'), p.queue('swim'), p.animation(), p.shown(), p.playing()]).toEqual([false, false, 'walk', 1, true]);
  });

  it('starts an ended animation again, without a name and by it', () => {
    for (const name of [undefined, 'hit']) {
      const p = player('hit');
      runs(p, 60);
      p.play(name);
      expect([p.playing(), p.shown()]).toEqual([true, 0]);
    }
  });
});

describe('events', () => {
  it('come once a step, as it starts, the first one with the first simulation step', () => {
    const p = player('walk');
    const sent: [number, string][] = [];
    for (let i = 0; i < 60; i += 1) for (const e of p.step()) sent.push([i, e]);
    expect(sent).toEqual([[0, 'left'], [24, 'right'], [48, 'left']]);
  });

  it('are all sent when one simulation step passes several pictures', () => {
    const p = player('hit', 30);
    p.setSpeed(10);
    expect([...p.step(), '|', ...p.step()]).toEqual(['swing', '|', 'strike']);
  });

  it('come again on the way back', () => {
    const p = player('nod');
    let low = 0;
    for (let i = 0; i < 80; i += 1) low += p.step().filter((e) => e === 'low').length;
    expect(low).toBe(2);
  });
});

describe('a save', () => {
  it('goes on in the middle of a picture exactly where it stood', () => {
    const p = player('sway');
    p.setSpeed(0.7);
    p.queue('hit');
    for (let i = 0; i < 77; i += 1) p.step();
    const q = new SpritePlayer(SHEET, 120);
    q.restore(JSON.parse(JSON.stringify(p.save())) as never);
    for (let i = 0; i < 300; i += 1) {
      expect([q.animation(), q.shown(), q.time(), q.playing()]).toEqual([p.animation(), p.shown(), p.time(), p.playing()]);
      expect(q.step()).toEqual(p.step());
    }
  });

  it('keeps the first events of an animation that was only just started', () => {
    const p = player('hit');
    const q = new SpritePlayer(SHEET, 120);
    q.restore(p.save());
    expect(q.step()).toEqual(['swing']);
  });

  it('starts anew what the sheet no longer has, and stands inside an animation that became shorter', () => {
    const p = player('walk');
    runs(p, 40);
    const shorter: SpriteTiming = { sheetId: 'hero', animations: [{ name: 'idle', steps: [[500]] }, { name: 'walk', steps: [[100], [20]], loop: true }] };
    const q = new SpritePlayer(shorter, 120);
    q.restore(p.save());
    expect([q.animation(), q.shown()]).toEqual(['walk', 0]);
    q.restore({ ...p.save(), animation: 'swim' });
    expect([q.animation(), q.shown(), q.playing()]).toEqual(['idle', 0, true]);
  });
});

describe('another sheet', () => {
  it('goes on in the same animation at the same place, or starts the first of a sheet without it', () => {
    const p = player('walk');
    runs(p, 30);
    p.setSheet({ sheetId: 'knight', animations: [{ name: 'walk', steps: [[100], [100], [100], [100]], loop: true }] });
    // Six of the third picture's twelve steps were over.
    expect([p.animation(), p.shown(), runs(p, 7)]).toEqual(['walk', 2, [[2, 6], [3, 1]]]);
    p.setSheet({ sheetId: 'crate', animations: [{ name: 'closed', steps: [[100]] }] });
    expect([p.animation(), p.shown()]).toEqual(['closed', 0]);
  });
});

describe('a random start', () => {
  it('stands where the animation would have been after that share of a round', () => {
    const p = player('walk');
    p.startAt(0.6);
    expect(p.shown()).toBe(2);
    expect(p.time()).toBeCloseTo(0.24, 5);
    p.startAt(0.999999999);
    expect(p.shown()).toBe(3);
  });
});
