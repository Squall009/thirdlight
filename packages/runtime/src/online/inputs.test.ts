/**
 * What a player presses, clicks and is told in a conversation, as the
 * scripts of the server get it from another machine.
 */
import { describe, expect, it } from 'vitest';

import type { ActionValue } from '../input-values';
import type { UiEventRecord } from '../ui';
import { InputsHeard, InputsTold } from './inputs';
import { OnlineTalks, readTalkEvent } from './talks';

const at = (p: ActionValue['p'], v = p === 'pressed' || p === 'held' ? 1 : 0): ActionValue => ({ v, p });
const theirs = (slot: number): boolean => slot === 2;

/** Steps of one player, told every fourth and played back by a server at the same pace: how each action read there. */
function relay(steps: readonly Record<string, ActionValue>[], every = 4): Record<string, string[]> {
  const [here, server] = [new InputsTold(), new InputsHeard()];
  const seen: Record<string, string[]> = {};
  let on: Record<string, ActionValue> = {};
  for (let i = 0; i < steps.length + every * 2; i += 1) {
    // A step without a change is the same frame's, as a source hands it on.
    const now = steps[i] ?? on;
    on = Object.fromEntries(Object.entries(now).map(([k, a]) => [k, on[k]?.p === a.p && on[k]?.v === a.v ? on[k]! : a]));
    here.step(2, { actions: on });
    if (i % every === every - 1) {
      const news = here.take(2);
      if (news !== null) server.heard(JSON.parse(JSON.stringify(news)), theirs);
    }
    for (const [name, a] of Object.entries(server.into({ stepIndex: i }).players?.['2']?.actions ?? {})) (seen[name] ??= []).push(`${a.p}:${a.v}`);
  }
  return seen;
}
const once = (list: readonly string[] | undefined): string[] => (list ?? []).filter((x, i, all) => x !== all[i - 1]);

describe("a remote player's input on the server", () => {
  it('has every press in one step, however many one piece of news covers', () => {
    // A tap that is over before anything is told, then a press that is held.
    const steps = [{ use: at('none') }, { use: at('pressed') }, { use: at('released') }, { use: at('none') }, { use: at('pressed') }, ...Array.from({ length: 9 }, () => ({ use: at('held') })), { use: at('released') }, { use: at('none') }];
    const seen = relay(steps)['use']!;
    expect(once(seen)).toEqual(['pressed:1', 'released:0', 'none:0', 'pressed:1', 'held:1', 'released:0', 'none:0']);
    expect(seen.filter((x) => x.startsWith('pressed'))).toHaveLength(2);
    expect(seen.filter((x) => x.startsWith('released'))).toHaveLength(2);
    // One that was held before anything was told is no press.
    expect(once(relay([{ use: at('held') }])['use'])).toEqual(['held:1']);
  });

  it('follows a stick to a hundredth, and says nothing while nothing changes', () => {
    const here = new InputsTold();
    const move = (x: number, y: number): { actions: Record<string, ActionValue> } => ({ actions: { move: { v: x, x, y, p: 'none' } } });
    here.step(2, move(0, 0));
    expect(here.take(2)).toBeNull();
    here.step(2, move(0.7071, -0.2));
    expect(here.take(2)).toEqual([2, { move: ['', 0.71, 0.71, -0.2] }, null]);
    here.step(2, move(0.7074, -0.2003));
    expect(here.take(2)).toBeNull();
    // It was let go: also when the action is not in the input at all any more.
    here.step(2, {});
    expect(here.take(2)).toEqual([2, { move: ['', 0] }, null]);
    // A mouse's way over its own screen is not told.
    here.step(2, { actions: { look: { v: 40, x: 40, y: 3, p: 'none', i: 1 } } });
    expect(here.take(2)).toBeNull();
  });

  it('is only heard of the machine the player is at, and nonsense changes nothing', () => {
    const server = new InputsHeard();
    const frame = { stepIndex: 1 };
    for (const nonsense of [null, 'x', [], [1, { use: ['d', 1] }, null], [2, { use: ['d', Number.NaN] }], [2, { 'not a name': ['d', 1] }], [2, { use: ['drop table', 1] }], [2, { use: 5 }]]) server.heard(nonsense, theirs);
    expect(server.into(frame).players?.['2']?.actions ?? {}).toEqual({});
    server.heard([2, { use: ['d'.repeat(500), 1] }, { device: 'gamepad', code: 'button9' }], theirs);
    const first = server.into(frame).players!['2']!;
    expect([first.actions!['use']!.p, first.press]).toEqual(['pressed', { device: 'gamepad', code: 'button9' }]);
    expect(server.into(frame).players!['2']!.press).toBeUndefined();
    let pressed = 2;
    for (let i = 0; i < 100; i += 1) if (server.into(frame).players!['2']!.actions!['use']!.p === 'pressed') pressed += 1;
    expect(pressed).toBeLessThan(20);
    server.gone(2);
    expect(server.into(frame)).toBe(frame);
  });

  it('has what they click, without what only is about their own screen or was typed as a password', () => {
    const e = (kind: UiEventRecord['kind'], more: Partial<UiEventRecord> = {}): UiEventRecord => ({ kind, doc: 'shop', widget: 'buy', name: 'buy', ...more });
    const told = InputsTold.clicks([e('click', { value: 3 }), e('focus'), e('show'), e('restart'), e('submit', { secret: true, value: 'hunter2' })].map((x) => ({ ...x, player: 2 })));
    expect(JSON.stringify(told)).not.toContain('hunter2');
    // (In a document of their own, which each player has in their part of a split screen.)
    expect(InputsTold.clicks([{ ...e('click'), player: 3, own: true }])).toEqual([[3, e('click', { player: 3, own: true })]]);
    const heard = told.map((x) => InputsHeard.click(JSON.parse(JSON.stringify(x)), theirs));
    expect(heard).toEqual([{ slot: 2, event: e('click', { value: 3 }) }, { slot: 2, event: e('submit', { secret: true, value: '*******' }) }]);
    expect([InputsHeard.click([1, told[0]![1]], theirs), InputsHeard.click([2, { kind: 'restart', doc: '', widget: '', name: '' }], theirs), InputsHeard.click([2, 7], theirs)]).toEqual([null, null, null]);
  });
});

describe("conversations held at the players' machines", () => {
  const said = (kind: string, more: Record<string, unknown> = {}): NonNullable<ReturnType<typeof readTalkEvent>> => readTalkEvent({ kind, dialogueId: 'elder', index: -1, ...more })!;
  /** A server whose scripts start conversations for these machines. */
  function server(machines: readonly number[]) {
    let n = 0;
    const talks = new OnlineTalks(() => (n += 1), () => new Set(machines));
    const hear = (machine: number, ...events: ReturnType<typeof said>[]): string[] => talks.step(0.1, events.map((event) => ({ machine, player: machine, event }))).map((e) => `${e.player} ${e.conversation} ${e.kind} ${e.name}`.trim());
    return { talks, hear };
  }

  it('count once for everybody they were started for, and are over when the last one is through', () => {
    const { talks, hear } = server([1, 2]);
    const n = talks.start('elder');
    expect([n, talks.running(n), talks.running()]).toEqual([1, true, true]);
    expect(hear(1, said('start'), said('signal', { nodeId: 'gift', name: 'give-key' }))).toEqual(['1 1 start', '1 1 signal give-key']);
    expect(hear(2, said('start'), said('signal', { nodeId: 'gift', name: 'give-key' }), said('chosen', { nodeId: 'ask', name: 'no', index: 1 }))).toEqual(['2 1 chosen no']);
    // One who comes to it twice did so twice.
    expect(hear(1, said('signal', { nodeId: 'gift', name: 'give-key' }))).toEqual(['1 1 signal give-key']);
    expect(hear(1, said('end', { name: 'end' }))).toEqual([]);
    expect(talks.running(n)).toBe(true);
    expect(hear(2, said('end', { name: 'end' }))).toEqual(['2 1 end end']);
    expect([talks.running(n), talks.running()]).toEqual([false, false]);
  });

  it('are told apart by the machine they are at when a script of its own began them', () => {
    const { talks, hear } = server([]);
    // Nobody is there to hold one.
    expect(talks.start('elder')).toBe(0);
    expect(hear(3, said('start'))).toEqual(['3 1 start']);
    expect(hear(5, said('start'), said('signal', { name: 'hello' }))).toEqual(['5 2 start', '5 2 signal hello']);
    expect(hear(3, said('signal', { name: 'hello' }))).toEqual(['3 1 signal hello']);
    // What is said of a conversation that never began is nothing.
    expect(hear(7, said('signal', { name: 'hello' }))).toEqual([]);
    talks.left(5);
    expect(hear(3)).toEqual(['0 2 end stopped']);
    expect(talks.running()).toBe(true);
  });

  it('do not wait for a player who is in another one', () => {
    const { talks, hear } = server([1, 2]);
    const n = talks.start('elder');
    hear(1, said('start'), said('end', { name: 'end' }));
    expect(talks.running(n)).toBe(true);
    for (let i = 0; i < 60; i += 1) hear(2);
    expect(talks.running(n)).toBe(false);
  });
});
