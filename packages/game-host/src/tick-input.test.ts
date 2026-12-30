/**
 * The worker's per-frame input becomes one frame per step — the
 * sampled frame for the first step of a tick, its continuation for the rest,
 * and a tick without a step keeps its edges for the next one.
 */
import { describe, expect, it } from 'vitest';

import { continueFrame, mergePhase, TickInputSource } from './tick-input';
import { simDelayFromUrl, threadingFromUrl, resolveThreadingMode, resolveTransport, threadingLogLine } from './threading';

describe('TickInputSource', () => {
  it('the first step of a tick sees the sample, later steps its continuation (no new device events)', () => {
    const src = new TickInputSource();
    src.push({ stepIndex: 0, actions: { move: { v: 1, p: 'none' }, jump: { v: 1, p: 'pressed' }, fire: { v: 1, p: 'pressed' }, aim: { v: 0.5, x: 0.5, y: 0, p: 'held' } } });
    const a = src.sample(12);
    const b = src.sample(13);
    const c = src.sample(14);
    expect(a).toEqual({ stepIndex: 12, actions: { move: { v: 1, p: 'none' }, jump: { v: 1, p: 'pressed' }, fire: { v: 1, p: 'pressed' }, aim: { v: 0.5, x: 0.5, y: 0, p: 'held' } } });
    expect(b).toEqual({ stepIndex: 13, actions: { move: { v: 1, p: 'none' }, jump: { v: 1, p: 'held' }, fire: { v: 1, p: 'held' }, aim: { v: 0.5, x: 0.5, y: 0, p: 'held' } } });
    expect(c.actions?.['jump']?.p).toBe('held');
    // A release is seen once, then nothing is held.
    src.push({ stepIndex: 15, actions: { move: { v: 0, p: 'none' }, jump: { v: 0, p: 'released' } } });
    expect(src.sample(15).actions?.['jump']?.p).toBe('released');
    expect(src.sample(16).actions?.['jump']?.p).toBe('none');
  });

  it('a tick that ran no step keeps its edges: press then release between steps is still a press, then a release', () => {
    const src = new TickInputSource();
    src.push({ stepIndex: 0 });
    src.sample(0);
    src.push({ stepIndex: 1, actions: { move: { v: 1, p: 'none' }, jump: { v: 1, p: 'pressed' } } }); // this frame ran no step
    src.push({ stepIndex: 1, actions: { move: { v: 1, p: 'none' }, jump: { v: 0, p: 'released' } } });
    expect(src.sample(1).actions?.['jump']?.p).toBe('pressed');
    expect(src.sample(2).actions?.['jump']?.p).toBe('released');
    expect(src.sample(3).actions?.['jump']?.p).toBe('none');
  });

  it('merge rules keep every edge', () => {
    expect(mergePhase('pressed', 'held')).toEqual({ now: 'pressed', then: null });
    expect(mergePhase('pressed', 'released')).toEqual({ now: 'pressed', then: 'released' });
    expect(mergePhase('released', 'pressed')).toEqual({ now: 'released', then: 'pressed' });
    expect(mergePhase('held', 'released')).toEqual({ now: 'released', then: null });
    expect(mergePhase('none', 'pressed')).toEqual({ now: 'pressed', then: null });
    expect(continueFrame({ stepIndex: 1, actions: { move: { v: 0.5, p: 'none' }, jump: { v: 0, p: 'released' } } })).toEqual({ stepIndex: 1, actions: { move: { v: 0.5, p: 'none' }, jump: { v: 0, p: 'none' } } });
  });

  it('a press (any key) reaches the first step of its tick only and survives a tick without a step', () => {
    const src = new TickInputSource();
    src.push({ stepIndex: 0, press: { device: 'keyboard', code: 'KeyK' } });
    expect(src.sample(0).press).toEqual({ device: 'keyboard', code: 'KeyK' });
    expect(src.sample(1).press).toBeUndefined();
    // Two samples before one step: the first press is kept.
    src.push({ stepIndex: 2, press: { device: 'gamepad', code: 'button0' } });
    src.push({ stepIndex: 2, press: { device: 'keyboard', code: 'KeyL' } });
    expect(src.sample(2).press).toEqual({ device: 'gamepad', code: 'button0' });
    src.push({ stepIndex: 3 });
    src.push({ stepIndex: 3, press: { device: 'keyboard', code: 'KeyL' } });
    expect(src.sample(3).press).toEqual({ device: 'keyboard', code: 'KeyL' });
  });

  it('the fingers on a touchpad rest on a further step; what they moved in a tick without a step counts in the next', () => {
    const src = new TickInputSource();
    src.push({ stepIndex: 0, touch: [{ id: 3, x: 0.5, y: 0.5, dx: 0.1, dy: -0.1 }], players: { '2': { touch: [{ id: 9, x: 0.2, y: 0.2, dx: 0.2 }] } } });
    expect(src.sample(0).touch).toEqual([{ id: 3, x: 0.5, y: 0.5, dx: 0.1, dy: -0.1 }]);
    expect([src.sample(1).touch, src.sample(2).players!['2']!.touch]).toEqual([[{ id: 3, x: 0.5, y: 0.5 }], [{ id: 9, x: 0.2, y: 0.2 }]]);
    src.push({ stepIndex: 3, touch: [{ id: 3, x: 0.6, y: 0.5, dx: 0.1 }, { id: 4, x: 0.9, y: 0.9, dx: 0 }] });
    src.push({ stepIndex: 3, touch: [{ id: 3, x: 0.8, y: 0.4, dx: 0.2, dy: -0.1 }, { id: 5, x: 0.1, y: 0.1, dx: 0 }] });
    expect(src.sample(3).touch).toEqual([{ id: 3, x: 0.8, y: 0.4, dx: 0.3, dy: -0.1 }, { id: 5, x: 0.1, y: 0.1, dx: 0 }]);
    // Lifted: there is none any more.
    src.push({ stepIndex: 4 });
    expect(src.sample(4).touch).toBeUndefined();
  });

  it('goes for every player on their own: edges, holds and what a tick without a step still owes them', () => {
    const src = new TickInputSource();
    const jump = (p: 'pressed' | 'held' | 'released' | 'none') => ({ actions: { jump: { v: p === 'pressed' || p === 'held' ? 1 : 0, p } } });
    src.push({ stepIndex: 0, ...jump('held'), players: { '2': { ...jump('pressed'), press: { device: 'gamepad', code: 'button0' } }, '3': jump('none') } });
    expect(src.sample(0).players).toEqual({ '2': { ...jump('pressed'), press: { device: 'gamepad', code: 'button0' } }, '3': jump('none') });
    expect(src.sample(1)).toEqual({ stepIndex: 1, ...jump('held'), players: { '2': jump('held'), '3': jump('none') } });
    // Two samples before one step: the second player let go and pressed again, the third pressed and let go, a fourth came.
    src.push({ stepIndex: 2, ...jump('held'), players: { '2': jump('released'), '3': jump('pressed') } });
    src.push({ stepIndex: 2, ...jump('held'), players: { '2': jump('pressed'), '3': jump('released'), '4': jump('none') } });
    const phases = (f: { players?: Readonly<Record<string, { readonly actions?: Readonly<Record<string, { readonly p: string }>> }>> }): Record<string, string> => Object.fromEntries(Object.entries(f.players!).map(([slot, i]) => [slot, i.actions!['jump']!.p]));
    expect(phases(src.sample(2))).toEqual({ '2': 'released', '3': 'pressed', '4': 'none' });
    expect(phases(src.sample(3))).toEqual({ '2': 'pressed', '3': 'released', '4': 'none' });
    expect(phases(src.sample(4))).toEqual({ '2': 'held', '3': 'none', '4': 'none' });
    // Who the newer sample does not list is gone.
    src.push({ stepIndex: 5, players: { '2': jump('pressed'), '3': jump('held') } });
    src.push({ stepIndex: 5, players: { '3': jump('held') } });
    expect(phases(src.sample(5))).toEqual({ '3': 'held' });
  });

  it('no sample yet: neutral; reset clears and tells the page', () => {
    const reasons: (string | undefined)[] = [];
    const src = new TickInputSource((r) => reasons.push(r));
    expect(src.sample(4)).toEqual({ stepIndex: 4 });
    src.push({ stepIndex: 5, actions: { move: { v: 1, p: 'none' }, jump: { v: 1, p: 'held' } } });
    src.reset('exclusive-test');
    expect(src.sample(5)).toEqual({ stepIndex: 5 });
    expect(reasons).toEqual(['exclusive-test']);
  });
});

describe('threading mode', () => {
  it('the URL flag, then the project setting, then the worker default; no worker: single thread', () => {
    expect(threadingFromUrl('?threads=off')).toBe('single');
    expect(threadingFromUrl('?a=1&threads=worker')).toBe('worker');
    expect(threadingFromUrl('?threads=maybe')).toBeNull();
    expect(resolveThreadingMode({ url: '', workerAvailable: true })).toEqual({ mode: 'worker', reason: 'the default' });
    expect(resolveThreadingMode({ url: '', setting: 2, workerAvailable: true }).mode).toBe('single');
    expect(resolveThreadingMode({ url: '?threads=on', setting: 2, workerAvailable: true }).mode).toBe('worker');
    expect(resolveThreadingMode({ url: '?threads=off', setting: 1, workerAvailable: true }).mode).toBe('single');
    // A play's start option (a play-test) comes after the URL flag, before the setting.
    expect(resolveThreadingMode({ url: '', setting: 1, start: 'single', workerAvailable: true })).toEqual({ mode: 'single', reason: 'the play start (threads)' });
    expect(resolveThreadingMode({ url: '', setting: 2, start: 'worker', workerAvailable: true }).mode).toBe('worker');
    expect(resolveThreadingMode({ url: '?threads=off', start: 'worker', workerAvailable: true }).mode).toBe('single');
    const fallback = resolveThreadingMode({ url: '', workerAvailable: false });
    expect(fallback.mode).toBe('single');
    expect(fallback.reason).toContain('cannot start one');
  });

  it('the debugging delay of the worker: a whole number of milliseconds, at most a second, else none', () => {
    expect(simDelayFromUrl('')).toBe(0);
    expect(simDelayFromUrl('?simDelayMs=40')).toBe(40);
    expect(simDelayFromUrl('?renderer=webgl2&simDelayMs=7&threads=on')).toBe(7);
    expect(simDelayFromUrl('?simDelayMs=5000')).toBe(1000);
    expect(simDelayFromUrl('?simDelayMs=-3')).toBe(0);
  });

  it('shared memory only when cross-origin isolated', () => {
    expect(resolveTransport({ crossOriginIsolated: true, SharedArrayBuffer })).toBe('shared');
    expect(resolveTransport({ crossOriginIsolated: false, SharedArrayBuffer })).toBe('message');
    expect(resolveTransport({ crossOriginIsolated: true })).toBe('message');
    expect(threadingLogLine('worker', 'the default', 'message', false)).toBe('[thirdlight] simulation: worker (the default); transforms by messages (cross-origin isolated: no)');
  });
});

describe('a pointer movement in the worker\'s live input', () => {
  const look = (x: number, i: 1 | 2) => ({ stepIndex: 0, actions: { look: { v: Math.abs(x), x, y: 0, p: 'none' as const, i } } });

  it('counted in pixels, it adds up over samples without a step, and is spent on the first step', () => {
    const src = new TickInputSource();
    for (const x of [12, 9, 0.5]) src.push(look(x, 2));
    expect(src.sample(1).actions).toEqual({ look: { v: 21.5, x: 21.5, y: 0, p: 'none', i: 2 } });
    expect(src.sample(2).actions).toEqual({ look: { v: 0, x: 0, y: 0, p: 'none', i: 2 } });
    // In shares of the view the sum keeps its bound; two samples of different kinds do not add.
    src.push(look(8, 1));
    src.push(look(8, 1));
    expect(src.sample(3).actions!['look']).toMatchObject({ x: 10, i: 1 });
    src.push(look(8, 1));
    src.push(look(3, 2));
    expect(src.sample(4).actions!['look']).toMatchObject({ x: 3, i: 2 });
  });

  it('made in a tick without a step, it is there for the next step though the pointer rests by then', () => {
    const src = new TickInputSource();
    const rest = { stepIndex: 0, actions: { look: { v: 0, x: 0, y: 0, p: 'none' as const } } };
    src.push(look(-1.33, 2));
    src.push(rest);
    src.push(rest);
    expect(src.sample(1).actions).toEqual({ look: { v: 1.33, x: -1.33, y: 0, p: 'none', i: 2 } });
    expect(src.sample(2).actions!['look']).toMatchObject({ v: 0, x: 0 });
    // Once a step had it, it is not seen again.
    src.push(rest);
    expect(src.sample(3).actions).toEqual(rest.actions);
    // The wheel's notch alike, with its press and then the release.
    src.push({ stepIndex: 0, actions: { zoom: { v: 1, p: 'pressed', i: 1 } } });
    src.push({ stepIndex: 0, actions: { zoom: { v: 0, p: 'released' } } });
    expect(src.sample(4).actions).toEqual({ zoom: { v: 1, p: 'pressed', i: 1 } });
    expect(src.sample(5).actions).toEqual({ zoom: { v: 0, p: 'released', i: 1 } });
    // A stick held by the newer sample is what the action reads now.
    src.push(look(4, 2));
    src.push({ stepIndex: 0, actions: { look: { v: 0.5, x: 0.5, y: 0, p: 'held' } } });
    expect(src.sample(6).actions).toEqual({ look: { v: 0.5, x: 0.5, y: 0, p: 'held' } });
  });
});

describe('the worker\'s live input keeps the second move axis', () => {
  it('a frame\'s moveY reaches every step of its tick and survives a merge; frames without it stay without', () => {
    const src = new TickInputSource();
    src.push({ stepIndex: 0, actions: { move: { v: 0.5, x: 0.5, y: -1, p: 'none' }, jump: { v: 0, p: 'none' } } });
    expect(src.sample(1)).toEqual({ stepIndex: 1, actions: { move: { v: 0.5, x: 0.5, y: -1, p: 'none' }, jump: { v: 0, p: 'none' } } });
    expect(src.sample(2)).toEqual({ stepIndex: 2, actions: { move: { v: 0.5, x: 0.5, y: -1, p: 'none' }, jump: { v: 0, p: 'none' } } });
    expect(continueFrame({ stepIndex: 0, actions: { move: { v: 0, x: 0, y: 1, p: 'none' }, jump: { v: 1, p: 'pressed' } } })).toEqual({ stepIndex: 0, actions: { move: { v: 0, x: 0, y: 1, p: 'none' }, jump: { v: 1, p: 'held' } } });
    const merged = new TickInputSource();
    merged.push({ stepIndex: 0, actions: { move: { v: 0, x: 0, y: 1, p: 'none' }, jump: { v: 1, p: 'pressed' } } });
    merged.push({ stepIndex: 1, actions: { move: { v: 0, x: 0, y: 0.5, p: 'none' }, jump: { v: 1, p: 'held' } } });
    expect(merged.sample(1)).toEqual({ stepIndex: 1, actions: { move: { v: 0, x: 0, y: 0.5, p: 'none' }, jump: { v: 1, p: 'pressed' } } });
    const old = new TickInputSource();
    old.push({ stepIndex: 0, actions: { move: { v: 1, p: 'none' }, jump: { v: 0, p: 'none' } } });
    expect('moveY' in old.sample(1)).toBe(false);
  });
});
