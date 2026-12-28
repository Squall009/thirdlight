/**
 * A picture under other lights of the screen, or for another pass, is made ready while frames are drawn: everything in
 * view and one draw of each program besides, then what came meanwhile, and all of it again when the scene's lights
 * change. What compiles is a recorder: which draws are asked for, when, and when the picture may take over is this
 * engine's own.
 */
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PRECOMPILE_STALL_MS } from './adapter-types';
import { SETTLED_PRECOMPILE, type Precompile } from './environment-nodes';
import { NEXT_PICTURE_LEFT, NEXT_PICTURE_ROUNDS, NEXT_PICTURE_STALL_MS, NextPicture, type NextPictureHost, type NextWay } from './next-picture';
import { PrecompileGate } from './precompile-gate';

function stage(builds?: NextPictureHost['build']) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  const clock = { ms: 1_000 };
  const turns = { underway: false, holds: true, log: [] as string[], ahead: <T>(take: () => T): T => take(), aheadHolds: (): boolean => turns.holds, land: () => void turns.log.push('land'), noneAhead: () => void turns.log.push('none ahead') };
  const asked: { group: readonly THREE.Object3D[]; done: () => void }[] = [];
  const besides: THREE.Object3D[] = [];
  let landed = 0;
  const next = new NextPicture({ turns, build: builds ?? ((groups, done) => void asked.push(...groups.map((group) => ({ group, done })))), besides: () => besides, landed: () => (landed += 1), drawAgain: () => undefined, now: () => clock.ms });
  /** Each compile: what of, and whether the screen's lights were the picture's then. */
  const compiled: { names: string[]; lit: boolean }[] = [];
  let lit = false;
  const way: NextWay = {
    scene,
    camera,
    lit: (take) => {
      lit = true;
      try {
        return take();
      } finally {
        lit = false;
      }
    },
    compile: (objects): Precompile => {
      compiled.push({ names: objects.map((o) => o.name), lit });
      return SETTLED_PRECOMPILE;
    },
  };
  /** A mesh in view, or behind the camera; `kind` names its program. */
  const add = (name: string, kind: string, inView = true): THREE.Mesh => {
    const material = new THREE.MeshStandardMaterial();
    material.customProgramCacheKey = () => kind;
    const m = Object.assign(new THREE.Mesh(new THREE.BoxGeometry(), material), { name });
    m.position.z = inView ? -5 : 50;
    scene.add(m);
    m.updateMatrixWorld();
    return m;
  };
  /** What is asked for is compiled and there. */
  const build = (): string[][] => {
    compiled.length = 0;
    for (const a of asked.splice(0)) {
      next.take(a.group);
      a.done();
    }
    return compiled.map((c) => c.names);
  };
  return { scene, camera, clock, turns, asked, besides, next, way, compiled, add, build, landed: () => landed };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a picture made ready beside the frames', () => {
  it('has a draw of each program there is made for it, wherever it is, and every draw in view', () => {
    const s = stage();
    s.add('first', 'stone');
    s.add('second', 'stone');
    s.add('far', 'stone', false);
    s.add('hidden', 'glass').visible = false;
    s.add('only one', 'wood', false);
    s.besides.push(Object.assign(new THREE.Mesh(), { name: 'left the scene' }));
    expect(s.next.ready(), 'none is on its way').toBe(false);
    s.next.begin(s.way);
    expect(s.next.ready()).toBe(false);
    expect(s.build()).toEqual([['first', 'only one', 'left the scene', 'second']]);
    expect(s.compiled.every((c) => c.lit)).toBe(true);
    expect(s.next.ready()).toBe(true);
    s.next.land();
    expect([s.turns.log, s.landed(), s.next.counts]).toEqual([['land'], 1, { landed: 1, dropped: 0 }]);
    expect(s.next.ready()).toBe(false);
  });

  it('waits for what it asked for, and while draws on the screen still turn to other lights of the scene', () => {
    const s = stage();
    s.add('a', 'stone');
    s.turns.underway = true;
    s.next.begin(s.way);
    expect([s.next.ready(), s.asked.length]).toEqual([false, 0]);
    s.turns.underway = false;
    expect([s.next.ready(), s.asked.length]).toEqual([false, 1]);
    for (let i = 0; i < 5; i += 1) expect(s.next.ready()).toBe(false);
    expect(s.asked).toHaveLength(1);
    s.build();
    s.turns.underway = true;
    expect(s.next.ready()).toBe(false);
    s.turns.underway = false;
    expect(s.next.ready()).toBe(true);
  });

  it('has what came into view meanwhile made as well, but for the last few', () => {
    const s = stage();
    s.add('a', 'stone');
    s.next.begin(s.way);
    s.next.ready();
    s.build();
    for (let i = 0; i < NEXT_PICTURE_LEFT; i += 1) s.add(`few ${i}`, 'stone');
    expect(s.next.ready(), 'a few draws of programs that are there are made in its first frame').toBe(true);
    s.add('one more', 'stone');
    expect(s.next.ready()).toBe(false);
    expect(s.build().flat()).toHaveLength(NEXT_PICTURE_LEFT + 1);
    expect(s.next.ready()).toBe(true);
    // A program that is not there is never left to that frame.
    s.add('other', 'wood', false);
    expect(s.next.ready()).toBe(false);
    expect(s.build()).toEqual([['other']]);
    expect(s.next.ready()).toBe(true);
  });

  it('is made again whole where the scene has other lights since', () => {
    const s = stage();
    s.add('a', 'stone');
    s.add('b', 'wood');
    s.next.begin(s.way);
    s.next.ready();
    s.build();
    s.turns.holds = false;
    expect(s.next.ready()).toBe(false);
    s.turns.holds = true;
    expect(s.build()).toEqual([['a', 'b']]);
    expect(s.next.ready()).toBe(true);
  });

  it('comes all the same where something new is there every frame, or a program never comes', () => {
    const s = stage();
    s.next.begin(s.way);
    let frames = 0;
    for (let done = false; !done && frames < 100; frames += 1) {
      s.add(`new ${frames}`, `kind ${frames}`);
      done = s.next.ready();
      s.build();
    }
    expect(frames).toBe(NEXT_PICTURE_ROUNDS + 1);
    s.next.begin(s.way);
    s.next.ready();
    s.clock.ms += NEXT_PICTURE_STALL_MS - 1;
    expect(s.next.ready()).toBe(false);
    s.clock.ms += 1;
    expect(s.next.ready()).toBe(true);
  });

  it('comes as soon as its programs are there where the driver takes longer for some than the gate waits for them', async () => {
    vi.useFakeTimers({ toFake: ['performance'], now: 0 });
    const gate = new PrecompileGate(() => false);
    const s = stage((groups, done) => gate.wantBackground(groups, done, 'ahead', true));
    for (let i = 0; i < 20; i += 1) s.add(`draw ${i}`, `kind ${i}`);
    const made: (() => void)[] = [];
    const frame = async (ms: number): Promise<boolean> => {
      vi.advanceTimersByTime(ms);
      s.clock.ms += ms;
      const ready = s.next.ready();
      gate.holds(
        () => false,
        (objects) => {
          if (objects === undefined) return SETTLED_PRECOMPILE;
          s.next.take(objects);
          const startedAt = performance.now();
          return { ...SETTLED_PRECOMPILE, lastProgressAt: () => startedAt, done: new Promise((there) => void made.push(there)) };
        },
      );
      await Promise.resolve();
      await Promise.resolve();
      return ready;
    };
    await frame(16);
    gate.presented();
    s.next.begin(s.way);
    await frame(16);
    await frame(PRECOMPILE_STALL_MS);
    await frame(PRECOMPILE_STALL_MS);
    expect(s.compiled.map((c) => c.names.length)).toEqual([16, 4]);
    expect(gate.diagnostics()?.gaveUp).toBe(2);
    made[1]!();
    expect(await frame(16)).toBe(false);
    made[0]!();
    await Promise.resolve();
    expect(await frame(16)).toBe(true);
  });

  it('given up on, or in another\'s place, leaves nothing more to compile', () => {
    const s = stage();
    s.add('a', 'stone');
    s.next.begin(s.way);
    s.next.ready();
    const [old] = s.asked;
    s.next.begin(s.way);
    expect([s.turns.log, s.next.counts.dropped]).toEqual([['none ahead'], 1]);
    expect(s.next.take(old!.group)).toBe(SETTLED_PRECOMPILE);
    expect(s.compiled).toEqual([]);
    s.asked.length = 0;
    s.next.ready();
    // What is told of the one before says nothing of this one.
    old!.done();
    expect(s.next.ready()).toBe(false);
    s.build();
    expect(s.next.ready()).toBe(true);
    s.next.cancel();
    expect(s.next.ready()).toBe(false);
    // Whatever else is compiled is none of its business.
    expect(s.next.take([new THREE.Mesh()])).toBeNull();
  });
});
