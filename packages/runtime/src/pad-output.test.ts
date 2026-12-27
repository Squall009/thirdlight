/**
 * What scripts do with a player's gamepad past its buttons and sticks: the
 * requests the host takes for its rumble and its triggers, and the fingers on
 * its touchpad.
 */
import { describe, expect, it } from 'vitest';

import { validateActionFrame, type ActionFrame } from './actions';
import { inputView, type BehaviorInputView } from './behavior';
import { RuntimeInputStatus } from './input-status';
import { PAD_REQUESTS_MAX, padRequestOf, PadRequests } from './pad-output';

interface Run {
  step: number;
  readonly requests: PadRequests;
  /** The input a player's scripts have (null: a script of nobody's). */
  input(slot: number | null, frame?: ActionFrame): BehaviorInputView;
}

/** A run in which player 1 is the first one here (or somebody else: null, nobody). */
function run(first: number | null = 1): Run {
  const requests = new PadRequests(() => r.step, () => first);
  const status = new RuntimeInputStatus(requests);
  const r: Run = { step: 0, requests, input: (slot, frame = { stepIndex: 0 }) => inputView(frame, undefined, slot === null ? status.view : status.viewOf(slot)) };
  return r;
}

describe('a gamepad a script shakes', () => {
  it('is that of the player whose input it is, for a script of nobody\'s that of the first one here', () => {
    const r = run();
    r.input(null).rumble(1, 0.5, 0.2);
    r.input(1).rumble(0.25, 0, 1);
    r.input(3).stopRumble();
    expect(r.requests.take()).toEqual({
      requests: [
        { op: 'rumble', strong: 1, weak: 0.5, seconds: 0.2, player: 1 },
        { op: 'rumble', strong: 0.25, weak: 0, seconds: 1, player: 1 },
        { op: 'stopRumble', player: 3 },
      ],
      dropped: 0,
    });
    expect(r.requests.take()).toEqual({ requests: [], dropped: 0 });
    const empty = run(null);
    empty.input(null).stopRumble();
    expect(empty.requests.take().requests).toEqual([{ op: 'stopRumble', player: null }]);
  });

  it('keeps to what a motor can do; what is no number is the script\'s mistake', () => {
    const r = run();
    r.input(null).rumble(7, -1, 3600);
    expect(r.requests.take().requests).toEqual([{ op: 'rumble', strong: 1, weak: 0, seconds: 10, player: 1 }]);
    expect(() => r.input(null).rumble(Number.NaN, 0, 1)).toThrow(/the strong rumble is a number from 0 to 1 \(got "NaN"\)/);
    expect(() => r.input(null).rumble(1, 1, undefined as never)).toThrow(/seconds/);
    expect(r.requests.take().requests).toEqual([]);
  });

  it('asks for no more than the page takes in a frame', () => {
    const r = run();
    for (let i = 0; i < PAD_REQUESTS_MAX + 5; i += 1) r.input(null).rumble(1, 1, 1);
    const taken = r.requests.take();
    expect([taken.requests.length, taken.dropped]).toEqual([PAD_REQUESTS_MAX, 5]);
  });
});

describe('a trigger a script stiffens', () => {
  it('has one effect at a time: resistance, a click, a vibration, or none', () => {
    const r = run();
    const input = r.input(2);
    input.setTriggerResistance('left', 0.3, 0.5);
    input.setTriggerClick('right', 0.4, 0.6, 2);
    input.setTriggerVibration('right', 0.1, 1, 9000);
    input.clearTrigger('both');
    expect(r.requests.take().requests).toEqual([
      { op: 'trigger', side: 'left', effect: { kind: 'resistance', from: 0.3, strength: 0.5 }, player: 2 },
      { op: 'trigger', side: 'right', effect: { kind: 'click', from: 0.4, to: 0.6, strength: 1 }, player: 2 },
      { op: 'trigger', side: 'right', effect: { kind: 'vibration', from: 0.1, strength: 1, frequency: 200 }, player: 2 },
      { op: 'trigger', side: 'both', effect: null, player: 2 },
    ]);
    expect(() => input.setTriggerResistance('middle' as never, 0, 1)).toThrow(/'left', 'right' or 'both' \(got "middle"\)/);
  });

  it('may be set at every step: it is asked for when it changes, and once a second for who came since', () => {
    const r = run();
    const asked: number[] = [];
    for (r.step = 0; r.step < 130; r.step += 1) {
      r.input(null).setTriggerResistance('right', 0.2, r.step < 10 ? 0.5 : 0.9);
      if (r.requests.take().requests.length > 0) asked.push(r.step);
    }
    expect(asked).toEqual([0, 10, 70]);
    // Both are news as long as one of them is.
    r.input(null).setTriggerResistance('both', 0.2, 0.9);
    expect(r.requests.take().requests).toHaveLength(1);
    r.input(null).setTriggerResistance('left', 0.2, 0.9);
    expect(r.requests.take().requests).toHaveLength(0);
  });

  it('is loose again for whoever gets the number of somebody who left, and what is asked for them then is news', () => {
    const r = run();
    const stiffen = (): void => [null, 2, 3].forEach((player) => r.input(player).setTriggerResistance('right', 0.2, 1));
    stiffen();
    r.requests.forget(new Set([2]));
    stiffen();
    expect(r.requests.take().requests.map((x) => [x.op, x.player])).toEqual([['trigger', 1], ['trigger', 2], ['trigger', 3], ['gone', 2], ['trigger', 1], ['trigger', 2]]);
    // However much is asked for: that somebody left is told.
    for (let i = 0; i < PAD_REQUESTS_MAX; i += 1) r.input(2).stopRumble();
    r.requests.forget(new Set([2]));
    expect(r.requests.take().requests.at(-1)).toEqual({ op: 'gone', player: 2 });
  });

  it('is loose again in another run, whatever waited of the one before', () => {
    const r = run();
    r.input(null).setTriggerResistance('right', 0.2, 1);
    r.requests.newRun();
    r.input(null).setTriggerResistance('right', 0.2, 1);
    expect(r.requests.take().requests.map((x) => x.op)).toEqual(['newRun', 'trigger']);
  });
});

describe('a request another machine sends', () => {
  it('is made anew from what it is, and nothing at all from anything else', () => {
    const r = run();
    r.input(4).rumble(1, 0.5, 2);
    r.input(4).stopRumble();
    r.input(4).setTriggerClick('left', 0.4, 0.6, 1);
    r.input(4).setTriggerVibration('left', 0.4, 0.6, 10);
    r.input(4).clearTrigger('left');
    for (const sent of r.requests.take().requests) expect(padRequestOf(JSON.parse(JSON.stringify(sent)))).toEqual(sent);
    for (const nonsense of [null, 7, {}, { op: 'rumble', player: 4 }, { op: 'rumble', strong: 1, weak: 1, seconds: 1 }, { op: 'stopRumble', player: 'all' }, { op: 'trigger', side: 'left', player: 1 }, { op: 'trigger', side: 'left', effect: { kind: 'spikes' }, player: 1 }, { op: 'newRun', player: null }, { op: 'gone', player: 1 }]) expect(padRequestOf(nonsense)).toBeNull();
    // Out of range is brought into it here too.
    expect(padRequestOf({ op: 'rumble', strong: 99, weak: 0, seconds: 1e9, player: null, more: 'x' })).toEqual({ op: 'rumble', strong: 1, weak: 0, seconds: 10, player: null });
  });
});

describe('the fingers on a touchpad', () => {
  const frame = (touch: unknown): ReturnType<typeof validateActionFrame> => validateActionFrame({ stepIndex: 0, touch });

  it('are read with what each moved, in the order they came; the page hears once that a script wants them', () => {
    const r = run();
    const f = frame([{ id: 7, x: 0.25, y: 0.5, dx: 0.01 }, { id: 8, x: 1, y: 0 }]);
    if (!f.ok) throw new Error(f.message);
    const input = r.input(1, f.frame);
    expect(input.touches()).toEqual([{ id: 7, x: 0.25, y: 0.5, dx: 0.01, dy: 0 }, { id: 8, x: 1, y: 0, dx: 0, dy: 0 }]);
    expect([input.touch()?.id, input.touch(1)?.id, input.touch(2), r.input(1).touch(), r.input(1).touches()]).toEqual([7, 8, null, null, []]);
    expect(r.requests.take().requests).toEqual([{ op: 'touchpad', player: 1 }]);
    r.input(2).touches();
    expect(r.requests.take().requests).toEqual([{ op: 'touchpad', player: 2 }]);
  });

  it('are at most two, on the touchpad', () => {
    const bad = (touch: unknown): string => {
      const f = frame(touch);
      return f.ok ? '' : f.field;
    };
    expect(bad([])).toBe('');
    expect(bad([{ id: 0, x: 0, y: 0 }, { id: 1, x: 0, y: 0 }, { id: 2, x: 0, y: 0 }])).toBe('touch');
    expect(bad({ id: 0, x: 0, y: 0 })).toBe('touch');
    expect(bad([{ id: 0, x: 1.5, y: 0 }])).toBe('touch/0');
    expect(bad([{ id: 0, x: 0, y: 0 }, { id: 1.5, x: 0, y: 0 }])).toBe('touch/1');
    expect(bad([{ id: 0, x: 0, y: 0, pressure: 1 }])).toBe('touch/0/pressure');
    // Another player's are checked by the same rules, under their slot.
    const theirs = validateActionFrame({ stepIndex: 0, players: { '2': { touch: [{ id: 0, x: 0, y: -1 }] } } });
    expect(theirs.ok ? '' : theirs.field).toBe('players/2/touch/0');
  });
});
