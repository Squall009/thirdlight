/** The right button in the Scene view: turning where it stands, flying with the keys, and a click that did neither. */
import { describe, expect, it } from 'vitest';

import { FLY_SPEED, FlyCamera, flownView, slidView, turnedView } from './fly-camera';
import type { ViewPose } from './view-framing';

/** At the origin, looking along -Z at a point 5 m ahead. */
const AHEAD: ViewPose = { position: [0, 0, 0], target: [0, 0, -5] };
const near = (p: ViewPose): ViewPose => {
  const r = (v: readonly [number, number, number]): [number, number, number] => v.map((x) => Math.round(x * 1000) / 1000 + 0) as [number, number, number];
  return { position: r(p.position), target: r(p.target) };
};

describe('the view of a flight', () => {
  it('turns where it stands: right and down as the pointer goes, the point ahead at its distance', () => {
    const right = turnedView(AHEAD, 450, 0);
    expect(near(right)).toEqual({ position: [0, 0, 0], target: [5, 0, 0] });
    const down = turnedView(AHEAD, 0, 150);
    expect(near(down).target).toEqual([0, -2.5, -4.33]);
  });

  it('never turns over the top: straight up has no heading', () => {
    const up = turnedView(AHEAD, 0, -10_000);
    expect(up.target[1]).toBeCloseTo(5 * Math.sin((89 * Math.PI) / 180), 6);
    expect(up.target[2]).toBeLessThan(0);
  });

  it('moves the way it looks, sideways level and up in the world, the point ahead with it', () => {
    expect(near(flownView(AHEAD, ['KeyW'], 2))).toEqual({ position: [0, 0, -2], target: [0, 0, -7] });
    expect(near(flownView(AHEAD, ['KeyD'], 2))).toEqual({ position: [2, 0, 0], target: [2, 0, -5] });
    expect(near(flownView(AHEAD, ['KeyQ'], 2))).toEqual({ position: [0, -2, 0], target: [0, -2, -5] });
    const down: ViewPose = { position: [0, 10, 0], target: [0, 6, -3] };
    expect(near(flownView(down, ['KeyW'], 5)).position).toEqual([0, 6, -3]);
    expect(near(flownView(down, ['KeyA'], 5)).position).toEqual([-5, 10, 0]);
  });

  it('slides with what it shows under the pointer: to the left and up as that goes right and down', () => {
    expect(near(slidView(AHEAD, 100, 50, 0.02))).toEqual({ position: [-2, 1, 0], target: [-2, 1, -5] });
    const alongX: ViewPose = { position: [8, 1, 0], target: [0, 1, 0] };
    expect(near(slidView(alongX, 100, 0, 0.02))).toEqual({ position: [8, 1, 2], target: [0, 1, 2] });
  });

  it('is no faster with two keys, and stands with opposite ones', () => {
    const both = flownView(AHEAD, ['KeyW', 'KeyD'], 2);
    expect(Math.hypot(...both.position)).toBeCloseTo(2, 6);
    expect(flownView(AHEAD, ['KeyW', 'KeyS'], 2)).toBe(AHEAD);
  });
});

function rig(allowed = true) {
  const listeners = new Map<string, (e: never) => void>();
  const frames: ((now: number) => void)[] = [];
  const later: (() => void)[] = [];
  const state = { pose: AHEAD, speed: 10, said: null as string | null, captured: 0, slides: null as number | null };
  const canvas = { setPointerCapture: () => (state.captured += 1) } as unknown as HTMLElement;
  const fly = new FlyCamera(
    { canvas: () => canvas, allowed: () => allowed, pose: () => state.pose, setPose: (p) => (state.pose = p), slides: () => state.slides, speed: { read: () => state.speed, write: (v) => (state.speed = v) }, say: (t) => (state.said = t) },
    {
      addEventListener: (type, l) => void listeners.set(type, l),
      removeEventListener: (type, l) => void (listeners.get(type) === l && listeners.delete(type)),
      requestAnimationFrame: (run) => frames.push(run),
      setTimeout: (run) => later.push(run),
    },
  );
  /** An event the page's listeners get; answers whether the flight kept it. */
  const send = (type: string, e: Record<string, unknown> = {}): boolean => {
    let kept = false;
    listeners.get(type)?.({ shiftKey: false, preventDefault: () => undefined, stopImmediatePropagation: () => (kept = true), ...e } as never);
    return kept;
  };
  const frame = (now: number): void => frames.splice(0).forEach((run) => run(now));
  return { fly, state, listeners, frames, later, send, frame };
}

const at = (clientX: number, clientY: number, e: Record<string, unknown> = {}): PointerEvent => ({ button: 2, buttons: 2, pointerId: 1, shiftKey: false, clientX, clientY, ...e }) as unknown as PointerEvent;

describe('the right button in the Scene view', () => {
  it('a press that hardly moves is a click, and leaves the view alone', () => {
    const r = rig();
    expect(r.fly.pointerDown(at(100, 100))).toBe(true);
    expect(r.state.captured).toBe(1);
    expect(r.fly.pointerMove(at(101, 101))).toBe(true);
    expect([r.state.pose, r.state.said]).toEqual([AHEAD, null]);
    expect(r.fly.pointerUp()).toBe('click');
    expect(r.fly.pointerUp()).toBeNull();
  });

  it('a drag turns the view from where it left the click, says the keys, and is no click', () => {
    const r = rig();
    r.fly.pointerDown(at(100, 100));
    r.fly.pointerMove(at(110, 100));
    expect(r.state.pose).toBe(AHEAD);
    r.fly.pointerMove(at(560, 100));
    expect(near(r.state.pose).target).toEqual([5, 0, 0]);
    expect(r.state.said).toContain('W A S D');
    expect(r.fly.pointerUp()).toBe('flown');
    expect(r.state.said).toBeNull();
  });

  it('slides a side view instead of turning it, and flies it all the same', () => {
    const r = rig();
    r.state.slides = 0.01;
    r.fly.pointerDown(at(100, 100));
    r.fly.pointerMove(at(110, 100));
    r.fly.pointerMove(at(310, 200));
    expect(near(r.state.pose)).toEqual({ position: [-2, 1, 0], target: [-2, 1, -5] });
    r.send('keydown', { code: 'KeyD' });
    r.frame(0);
    r.frame(100);
    expect(near(r.state.pose).position).toEqual([-1, 1, 0]);
    expect(r.fly.pointerUp()).toBe('flown');
  });

  it('flies while its keys are held, at the speed over the time that passed, faster with Shift', () => {
    const r = rig();
    r.fly.pointerDown(at(0, 0));
    expect(r.send('keydown', { code: 'KeyW' })).toBe(true);
    expect(r.send('keydown', { code: 'KeyW', repeat: true })).toBe(true);
    expect(r.frames).toHaveLength(1);
    r.frame(1000);
    r.frame(1050);
    expect(near(r.state.pose).position).toEqual([0, 0, -0.5]);
    r.send('keydown', { code: 'ShiftLeft', shiftKey: true });
    r.frame(1100);
    expect(near(r.state.pose).position).toEqual([0, 0, -2.5]);
    r.send('keyup', { code: 'ShiftLeft', shiftKey: false });
    // A stall moves it by a tenth of a second, not by the whole wait.
    r.frame(9000);
    expect(near(r.state.pose).position).toEqual([0, 0, -3.5]);
    expect(r.send('keyup', { code: 'KeyW' })).toBe(true);
    r.frame(9050);
    expect(r.frames).toHaveLength(0);
    expect(near(r.state.pose).position).toEqual([0, 0, -3.5]);
    expect(r.fly.pointerUp()).toBe('flown');
  });

  it('leaves other keys, and every key once the button is up, to the editor', () => {
    const r = rig();
    r.fly.pointerDown(at(0, 0));
    expect(r.send('keydown', { code: 'KeyF' })).toBe(false);
    expect(r.send('keydown', { code: 'KeyS', ctrlKey: true })).toBe(false);
    r.fly.pointerUp();
    expect(r.listeners.has('keydown')).toBe(false);
  });

  it('the wheel sets the speed within its bounds, only during a flight', () => {
    const r = rig();
    const wheel = (deltaY: number): WheelEvent => ({ deltaY, deltaMode: 0 }) as WheelEvent;
    expect(r.fly.wheel(wheel(-100))).toBe(false);
    r.fly.pointerDown(at(0, 0));
    expect(r.fly.wheel(wheel(-100))).toBe(true);
    expect(r.state.speed).toBeCloseTo(12.5, 6);
    for (let i = 0; i < 100; i += 1) r.fly.wheel(wheel(-240));
    expect(r.state.speed).toBe(FLY_SPEED.max);
    for (let i = 0; i < 100; i += 1) r.fly.wheel(wheel(240));
    expect(r.state.speed).toBe(FLY_SPEED.min);
    expect(r.fly.pointerUp()).toBe('flown');
  });

  it('ends when the button is let go beside another one, and when the page loses the keyboard', () => {
    const r = rig();
    r.fly.pointerDown(at(0, 0));
    r.send('keydown', { code: 'KeyW' });
    expect(r.fly.pointerMove(at(5, 5, { button: 2, buttons: 1 }))).toBe(true);
    expect(r.fly.pointerMove(at(9, 9))).toBe(false);
    r.frame(1000);
    expect(r.frames).toHaveLength(0);
    r.fly.pointerDown(at(0, 0));
    r.send('blur');
    expect(r.fly.pointerUp()).toBeNull();
  });

  it('keeps the menu event that follows its release from whatever the pointer has reached', () => {
    const r = rig();
    r.fly.pointerDown(at(0, 0));
    r.fly.pointerMove(at(50, 0));
    r.fly.pointerUp();
    expect(r.send('contextmenu')).toBe(true);
    r.later.forEach((run) => run());
    expect(r.send('contextmenu')).toBe(false);
  });

  it('leaves the button to the world map, and other buttons to the view', () => {
    expect(rig(false).fly.pointerDown(at(0, 0))).toBe(false);
    expect(rig().fly.pointerDown(at(0, 0, { button: 0, buttons: 1 }))).toBe(false);
  });
});
