/**
 * The first person rig: eyes that follow a character's capsule, a look that
 * turns by how far the mouse moved whatever the step rate, a lean the walls
 * stop, kicks that swing back, and the target left out of the view inside it.
 */
import { describe, expect, it } from 'vitest';

import type { ActionFrame, ActionValue } from './actions';
import { CameraBrain, type CameraWorld, type VirtualCameraData } from './camera-brain';
import { MAX_VIEW_KICKS } from './camera-impulses';
import { rotateVec } from './camera-rig';

const HZ = 120;
const BASE = { position: [0, 2, 10], rotation: [0, 0, 0, 1] };
const LENS = { fovY: 60, near: 0.1, far: 100 };
const DEG = Math.PI / 180;

/** A character of 1.8 m whose origin is its middle, standing on y = 0; a test moves and changes it between steps. */
class Body {
  at = [0, 0.9, 0];
  /** The way it faces (degrees, 0 facing +Z). */
  yaw = 0;
  top = 0.9;
  grounded = true;
  moved: { yaw: number | null; placed: boolean } | null = null;
  riders: readonly string[] = [];
  /** How far a lean gets before a wall (m; null: no wall). */
  wall: number | null = null;
  readonly world: CameraWorld = {
    worldOf: (id, p, r) => {
      if (id !== 'hero' && id !== 'eyes' && id !== 'far') return false;
      const at = id === 'hero' ? this.at : id === 'eyes' ? [7, 7, 7] : [0, 3, 20];
      for (let k = 0; k < 3; k += 1) p[k] = at[k]!;
      const half = id === 'hero' ? (this.yaw * DEG) / 2 : 0;
      r[0] = 0;
      r[1] = Math.sin(half);
      r[2] = 0;
      r[3] = Math.cos(half);
      return true;
    },
    castSphere: (_o, _d, _radius, max) => (this.wall !== null && this.wall < max ? { distance: this.wall } : null),
    capsuleOf: (id) => (id === 'hero' ? { bottom: -0.9, top: this.top, grounded: this.grounded } : null),
    moved: (id) => (id === 'hero' ? this.moved : null),
    ridersOf: () => this.riders,
  };
}

const eyes = (data: Partial<VirtualCameraData> = {}): { id: string; components: Record<string, unknown> } => ({ id: 'eyes', components: { transform: {}, virtualCamera: { rig: 'firstPerson', target: 'hero', ...data } } });
const far = { id: 'far', components: { transform: {}, virtualCamera: { rig: 'fixed', priority: 5, enabled: false } } };

/** A brain with a first person camera on a body, stepped by hand. */
function scene(data: Partial<VirtualCameraData> = {}, hz = HZ) {
  const body = new Body();
  const warnings: string[] = [];
  const brain = new CameraBrain(hz, LENS, (m) => warnings.push(m));
  brain.add([eyes(data), far]);
  let index = 0;
  const step = (n = 1, actions: Readonly<Record<string, ActionValue>> = {}): ReturnType<CameraBrain['view']> => {
    for (let i = 0; i < n; i += 1) {
      brain.step(BASE, { stepIndex: index, actions } as ActionFrame, body.world);
      index += 1;
      body.moved = null;
    }
    return brain.view();
  };
  return { body, brain, step, warnings };
}

const forward = (v: { rotation: readonly number[] }): number[] => [...rotateVec(v.rotation, 0, 0, -1)];
/** The mouse's movement in this step, counted in pixels. */
const pixels = (x: number, y = 0): Record<string, ActionValue> => ({ look: { v: x / 100, x: x / 100, y: y / 100, i: 2 } as ActionValue });

describe('first person eyes', () => {
  it('sit a little under the top of the capsule as tall as it is now, and look the way the character faces', () => {
    const { body, step } = scene();
    body.yaw = 90;
    let v = step();
    expect(v.position[1]).toBeCloseTo(1.7, 9);
    // Facing +X: the view looks along +X.
    const f = forward(v);
    expect(f[0]).toBeCloseTo(1, 9);
    expect(v.heading).toBeCloseTo(-90, 9);
    // Crouching to 1.2 m lowers them by as much, without a delay of their own.
    body.top = 0.3;
    v = step();
    expect(v.position[1]).toBeCloseTo(1.1, 9);
  });

  it('an authored heading stands; the offset moves the eyes in the way they look', () => {
    const { step } = scene({ yaw: 180, targetOffset: [0, 0.05, 0.1] });
    const v = step();
    // Looking along +Z: a tenth of a metre ahead is +Z.
    expect(forward(v)[2]).toBeCloseTo(1, 9);
    expect(v.position[0]).toBeCloseTo(0, 9);
    expect(v.position[1]).toBeCloseTo(1.75, 9);
    expect(v.position[2]).toBeCloseTo(0.1, 9);
  });

  it('trail a stair\'s height and settle, but go along with a jump, a fall and a placement', () => {
    const { body, step } = scene();
    step(2);
    // Up a step of 0.2 m, still standing: the eyes rise over the next moments.
    body.at[1] = 1.1;
    let y = step().position[1];
    expect(y).toBeGreaterThan(1.7);
    expect(y).toBeLessThan(1.75);
    y = step(HZ / 2).position[1];
    expect(y).toBeCloseTo(1.9, 3);
    // Off the ground they are where the character is.
    body.grounded = false;
    body.at[1] = 1.5;
    expect(step().position[1]).toBeCloseTo(2.3, 3);
    body.grounded = true;
    body.at[1] = 1.4;
    expect(step().position[1]).toBeCloseTo(2.2, 3);
    // Put on another floor: there at once.
    body.at[1] = 9.9;
    body.moved = { yaw: null, placed: true };
    expect(step().position[1]).toBeCloseTo(10.7, 9);
  });

  it('a placement turns the view the way the character is put and levels it; the picture jumps instead of sliding', () => {
    const { body, brain, step } = scene({ yawAction: 'look' });
    step(3, pixels(50, 200));
    expect(brain.get('eyes')!.pitch).toBeLessThan(-10);
    body.at = [40, 0.9, -12];
    body.moved = { yaw: 90 * DEG, placed: true };
    const v = step();
    expect(forward(v)[0]).toBeCloseTo(1, 9);
    expect(brain.get('eyes')!.pitch).toBe(0);
    // Drawn between the last two steps, the view is already there.
    const at = [0, 0, 0];
    const rot = [0, 0, 0, 1];
    brain.readInterpolated(0.1, at, rot);
    expect(at[0]).toBeCloseTo(40, 9);
  });

  it('a script that turns the character turns the view, and keeps its tilt', () => {
    const { body, brain, step } = scene({ pitch: 30 });
    step();
    body.moved = { yaw: 0, placed: false };
    step();
    expect(Math.abs(brain.get('eyes')!.yaw)).toBeCloseTo(180, 9);
    expect(brain.get('eyes')!.pitch).toBe(30);
  });

  it('without a loaded target they look from where the camera is placed, and say so once', () => {
    const { step, warnings } = scene({ target: 'nobody' });
    const v = step(3);
    expect(v.position).toEqual([7, 7, 7]);
    expect(warnings.filter((w) => w.includes('nobody'))).toHaveLength(1);
  });
});

describe('looking with a mouse and a stick', () => {
  it('turns by how far the mouse moved: the same at any step rate and however the movement is split', () => {
    const at = (hz: number, moves: readonly number[]): number => {
      const { brain, step } = scene({ yaw: 0, yawAction: 'look' }, hz);
      for (const m of moves) step(1, pixels(m));
      return brain.get('eyes')!.yaw;
    };
    // 6 degrees for 100 pixels, to the right (a positive yaw turns left).
    expect(at(120, [250])).toBeCloseTo(-15, 9);
    expect(at(60, [250])).toBeCloseTo(-15, 9);
    expect(at(120, [100, 0, 25, 125])).toBeCloseTo(-15, 9);
  });

  it('a movement counted in shares of the view turns as far as its pixels', () => {
    const { brain, step } = scene({ yaw: 0, yawAction: 'look', pointerSpeed: 10 });
    brain.setViewport(1000, 500);
    // A tenth of the width is 100 pixels, a tenth of the height 50 (percent of the view).
    step(1, { look: { v: 10, x: 10, y: 10, i: 1 } as ActionValue });
    expect(brain.get('eyes')!.yaw).toBeCloseTo(-10, 9);
    expect(brain.get('eyes')!.pitch).toBeCloseTo(-5, 9);
  });

  it('a stick turns at a speed, a script changes both speeds, and the tilt keeps its limits', () => {
    const { brain, step } = scene({ yaw: 0, yawAction: 'look', rotateSpeed: 90 });
    step(HZ, { look: { v: 1, x: 1, y: 0 } as ActionValue });
    expect(brain.get('eyes')!.yaw).toBeCloseTo(-90, 6);
    expect(brain.set('eyes', { yaw: 0, pointerSpeed: 3, rotateSpeed: 45 })).toBe(true);
    step(1, pixels(100));
    expect(brain.get('eyes')!.yaw).toBeCloseTo(-3, 9);
    step(HZ, { look: { v: 1, x: 1, y: 0 } as ActionValue });
    expect(brain.get('eyes')!.yaw).toBeCloseTo(-48, 6);
    // Straight up and down are out of reach: past them the view would turn over.
    step(1, pixels(0, 9000));
    expect(brain.get('eyes')!.pitch).toBe(-85);
    step(1, pixels(0, -9000));
    expect(brain.get('eyes')!.pitch).toBe(85);
  });

  const stick = (x: number, y = 0): Record<string, ActionValue> => ({ look: { v: x, x, y } as ActionValue });

  it('a stick’s curve bends how far it is out, keeping its direction; the mouse has none', () => {
    const { brain, step } = scene({ yaw: 0, yawAction: 'look', rotateSpeed: 100, tiltSpeed: 50, lookCurve: 2 });
    step(HZ, stick(0.3, 0.4));
    // Half out: half as fast as an even stick would turn it.
    expect(brain.get('eyes')!.yaw).toBeCloseTo(-15, 6);
    expect(brain.get('eyes')!.pitch).toBeCloseTo(-10, 6);
    brain.set('eyes', { yaw: 0, pitch: 0 });
    step(HZ, stick(1));
    expect(brain.get('eyes')!.yaw).toBeCloseTo(-100, 6);
    brain.set('eyes', { yaw: 0 });
    step(1, pixels(100));
    expect(brain.get('eyes')!.yaw).toBeCloseTo(-6, 9);
  });

  it('held at its rim a stick turns faster after a moment, and no longer once it leaves the rim', () => {
    const { brain, step } = scene({ yaw: 0, yawAction: 'look', rotateSpeed: 100, rimBoost: 3, rimTime: 0.5 });
    const turned = (n: number, x: number): number => {
      brain.set('eyes', { yaw: 0 });
      step(n, stick(x));
      return -brain.get('eyes')!.yaw * (HZ / n);
    };
    expect(turned(1, 1)).toBeLessThan(105);
    turned(HZ / 2, 1);
    expect(turned(HZ / 4, 1)).toBeCloseTo(300, 4);
    expect(turned(HZ / 4, 0.8)).toBeCloseTo(80, 4);
    expect(turned(1, 1)).toBeLessThan(105);
  });

  it('a script that slows the turn (to aim) slows the tilt with it, unless it says otherwise', () => {
    const { brain, step } = scene({ yaw: 0, yawAction: 'look', rotateSpeed: 100, tiltSpeed: 50 });
    const pitched = (): number => {
      brain.set('eyes', { pitch: 0 });
      step(HZ, stick(0, 1));
      return -brain.get('eyes')!.pitch;
    };
    brain.set('eyes', { rotateSpeed: 40 });
    expect(pitched()).toBeCloseTo(20, 6);
    brain.set('eyes', { rotateSpeed: 100 });
    expect(pitched()).toBeCloseTo(50, 6);
    brain.set('eyes', { rotateSpeed: 40, tiltSpeed: 30 });
    expect(pitched()).toBeCloseTo(30, 6);
  });

  it('the player’s own speeds and inversion lie over the camera’s, a stick’s apart from the mouse’s', () => {
    const { body, brain, step } = scene({ yaw: 0, yawAction: 'look', rotateSpeed: 40 });
    const look = { stick: { speed: 0.5, invert: true }, mouse: { speed: 2, invert: false } };
    Object.assign(body.world, { look: () => look });
    step(HZ, stick(1, 1));
    expect([brain.get('eyes')!.yaw, brain.get('eyes')!.pitch].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([-20, 20]);
    brain.set('eyes', { yaw: 0, pitch: 0 });
    step(1, pixels(100, 100));
    expect([brain.get('eyes')!.yaw, brain.get('eyes')!.pitch].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([-12, -12]);
  });

  it('zoomed in, it turns less by as much as the picture is enlarged', () => {
    const { brain, step } = scene({ yaw: 0, yawAction: 'look', fovY: 60 });
    brain.set('eyes', { fovY: 20 });
    step(1, pixels(100));
    expect(brain.get('eyes')!.yaw).toBeCloseTo((-6 * Math.tan(10 * DEG)) / Math.tan(30 * DEG), 9);
  });

  it('a follow camera turns by pixels too once it has a pointer speed', () => {
    const body = new Body();
    const brain = new CameraBrain(HZ, LENS);
    brain.add([{ id: 'eyes', components: { transform: {}, virtualCamera: { rig: 'follow', target: 'hero', yaw: 0, yawAction: 'look', pointerSpeed: 6 } } }]);
    brain.step(BASE, { stepIndex: 0, actions: pixels(100) } as unknown as ActionFrame, body.world);
    expect(brain.get('eyes')!.yaw).toBeCloseTo(-6, 9);
  });
});

describe('leaning', () => {
  const lean = (v: number): Record<string, ActionValue> => ({ lean: { v } as ActionValue });

  it('moves the eyes to the side, lowers and tilts them, and comes back', () => {
    const { brain, step } = scene({ yaw: 0, leanAction: 'lean' });
    let v = step(HZ, lean(1));
    // Looking along −Z, right is +X; twelve degrees over to the right.
    expect(v.position[0]).toBeCloseTo(0.4, 9);
    expect(v.position[1]).toBeCloseTo(1.7 - 0.4 * Math.tan(6 * DEG), 9);
    const up = rotateVec(v.rotation, 0, 1, 0);
    expect(Math.atan2(up[0]!, up[1]!) / DEG).toBeCloseTo(12, 6);
    expect(brain.get('eyes')!.lean).toBeCloseTo(1, 9);
    v = step(HZ, lean(-1));
    expect(v.position[0]).toBeCloseTo(-0.4, 9);
    v = step(HZ);
    expect(v.position[0]).toBeCloseTo(0, 9);
    // The way it looks is not changed by it.
    expect(brain.get('eyes')!.yaw).toBe(0);
  });

  it('stops where a wall leaves no room, and eases out where the wall ends', () => {
    const { body, step } = scene({ yaw: 0, leanAction: 'lean' });
    body.wall = 0.1;
    expect(step(HZ, lean(1)).position[0]).toBeCloseTo(0.1, 9);
    body.wall = null;
    const next = step(1, lean(1)).position[0];
    expect(next).toBeGreaterThan(0.1);
    expect(next).toBeLessThan(0.14);
    expect(step(HZ, lean(1)).position[0]).toBeCloseTo(0.4, 9);
    // A wall that comes nearer (the character walks past it) takes the room at once.
    body.wall = 0.05;
    expect(step(1, lean(1)).position[0]).toBeCloseTo(0.05, 9);
  });

  it('a script holds a lean, and gives it back to the action', () => {
    const { brain, step } = scene({ yaw: 0, leanAction: 'lean' });
    expect(brain.set('eyes', { lean: 0.5 })).toBe(true);
    step(HZ, lean(-1));
    expect(brain.get('eyes')!.lean).toBeCloseTo(0.5, 9);
    brain.set('eyes', { lean: null });
    step(HZ, lean(-1));
    expect(brain.get('eyes')!.lean).toBeCloseTo(-1, 9);
  });
});

describe('kicks', () => {
  const pitchOf = (v: { rotation: readonly number[] }): number => Math.asin(forward(v)[1]!) / DEG;

  it('push the view and let it swing back, without turning the camera or the walk', () => {
    const { brain, step } = scene({ yaw: 0 });
    step();
    expect(brain.impulses.kick(4, 1, 0.4, 2)).toBe(true);
    // At its height an eighth of the way in.
    let v = step(6);
    expect(pitchOf(v)).toBeCloseTo(4, 2);
    expect(forward(v)[0]).toBeGreaterThan(0.015);
    expect(v.heading).toBe(0);
    expect(brain.get('eyes')!.pitch).toBe(0);
    // What a script aims through the middle of the view goes where the kicked view looks.
    expect(brain.screenToRay(0.5, 0.5).direction[1]).toBeCloseTo(Math.sin(4 * DEG), 3);
    v = step(42);
    expect(pitchOf(v)).toBe(0);
  });

  it('add up while more are on their way, refuse a wrong argument, and are gone with a new run', () => {
    const { brain, step } = scene({ yaw: 0 });
    step();
    for (let i = 0; i < 2; i += 1) brain.impulses.kick(2, 0, 0.4);
    expect(pitchOf(step(6))).toBeCloseTo(4, 2);
    for (const wrong of [[Number.NaN], [1, Number.NaN], [1, 0, 0], [1, 0, -1], ['1']] as unknown as number[][]) expect(brain.impulses.kick(...(wrong as [number]))).toBe(false);
    for (let i = 0; i < MAX_VIEW_KICKS + 8; i += 1) brain.impulses.kick(1, 0, 0.4);
    expect(pitchOf(step(6))).toBeLessThan(MAX_VIEW_KICKS + 1);
    brain.impulses.reset();
    expect(pitchOf(step(1))).toBe(0);
  });
});

describe('what a view inside its character shows', () => {
  it('leaves the target out while the view is in its head, and shows it when told to or from outside', () => {
    const { brain, step } = scene();
    expect(step().leftOut).toEqual(['hero']);
    // Another camera takes over with a blend: the body shows once the view is out of it.
    brain.activate('far', { blend: 'linear', time: 1 });
    expect(step().leftOut).toEqual(['hero']);
    expect(step(HZ / 2).leftOut).toBeUndefined();
    step(HZ);
    // And back: left out as the view reaches the eyes.
    brain.deactivate('far', { blend: 'linear', time: 1 });
    expect(step().leftOut).toBeUndefined();
    expect(step(HZ).leftOut).toEqual(['hero']);
    expect(scene({ showTarget: true }).step().leftOut).toBeUndefined();
  });

  it('leaves out what rides on the target\'s sockets too', () => {
    const { body, step } = scene();
    body.riders = ['rifle', 'scope'];
    expect(step().leftOut).toEqual(['hero', 'rifle', 'scope']);
    body.riders = [];
    expect(step().leftOut).toEqual(['hero']);
  });

  it('has no point of focus of its own, and gives no heading during a blend', () => {
    const { brain, step } = scene();
    const v = step();
    expect(v.focus).toBeUndefined();
    expect(v.heading).toBeDefined();
    brain.activate('far', { time: 0.5 });
    expect(step().heading).toBeUndefined();
  });
});
