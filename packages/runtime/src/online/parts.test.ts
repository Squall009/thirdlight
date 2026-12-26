/**
 * What an object's animator and its sprite tell of themselves, and what the
 * ones of another machine make of it: they go where they are told, not where
 * their own parameters would lead, and one that comes late stands where the
 * others are by now.
 */
import type { EntityV3 } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import type { AnimatorControllerLike } from '../animator';
import { AnimatorSystem } from '../animator-system';
import { onlineState } from './parts';
import type { ObjectPart } from './replica';
import { WireError, WireReader, WireWriter } from './wire';

const HZ = 60;
const clip = (name: string, duration: number): { assetId: string; clip: string; duration: number } => ({ assetId: 'body', clip: name, duration });
const BODY: AnimatorControllerLike = {
  controllerId: 'body',
  parameters: [{ name: 'speed', type: 'float' }, { name: 'armed', type: 'bool' }, { name: 'swing', type: 'trigger' }],
  events: [{ assetId: 'body', clip: 'run', time: 0.25, name: 'step' }],
  states: [
    { id: 'idle', name: 'Idle', motion: { kind: 'clip', clip: clip('idle', 2) }, speed: 1, loop: true },
    { id: 'run', name: 'Run', motion: { kind: 'clip', clip: clip('run', 0.5) }, speed: 1, loop: true },
    { id: 'swing', name: 'Swing', motion: { kind: 'clip', clip: clip('swing', 0.4) }, speed: 1, loop: false },
  ],
  transitions: [
    { from: 'idle', to: 'run', conditions: [{ parameter: 'speed', op: 'greater', value: 0.1 }], duration: 0.1 },
    { from: 'run', to: 'idle', conditions: [{ parameter: 'speed', op: 'less', value: 0.1 }], duration: 0.1 },
    { from: '*', to: 'swing', conditions: [{ parameter: 'swing', op: 'trigger' }], duration: 0 },
    { from: 'swing', to: 'idle', conditions: [], duration: 0.1, exitTime: 1 },
  ],
  entry: 'idle',
};
const SHEETS = [{ sheetId: 'figure', animations: [{ name: 'idle', loop: true, steps: [[200], [200]] }, { name: 'open', steps: [[100], [100], [100]] }] }];

/** One machine's animators and sprites: `led` ones go where another machine's go. */
function machine(led: readonly string[] = []) {
  const moving = new Map<string, readonly [number, number, number]>();
  const fired: string[] = [];
  const animators = new AnimatorSystem(
    [BODY],
    { hz: HZ, seed: 1, characterIds: () => ['player'], transformOf: (id) => ({ position: moving.get(id) ?? [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }), grounded: () => true, inactive: () => new Set(), led: () => new Set(led), stepIndex: () => 0, rigOf: () => null, worldMatrix: () => false, warn: () => undefined },
    SHEETS as never,
  );
  const object = (id: string, components: Record<string, unknown>): EntityV3 => ({ id, components: { transform: { position: [0, 0, 0] }, ...components } }) as unknown as EntityV3;
  animators.add([object('player', { animator: { controller: 'body', lookAt: { head: { bone: 'head', yaw: 60, pitch: 40 } } } }), object('door', { sprite: { sheet: 'figure', animation: 'idle' } })]);
  const parts = onlineState({ sim: { hz: HZ }, chars: { controllers: { has: () => false } }, animators, blocks: () => null } as never).objects;
  return {
    animators,
    fired,
    part: (name: string): ObjectPart => parts.find((p) => p.name === name)!,
    run(steps: number, speed = 0): void {
      for (let i = 0; i < steps; i += 1) {
        const at = moving.get('player') ?? [0, 0, 0];
        moving.set('player', [at[0] + speed / HZ, 0, 0]);
        animators.step();
        fired.push(...animators.events.map((e) => `${e.entityId}:${e.name}`));
      }
    },
  };
}
type M = ReturnType<typeof machine>;

/** One machine's part of an object, told to another `late` ms after it came to be so. */
function tell(from: M, to: M, name: string, id: string, late = 0): number {
  const w = new WireWriter();
  from.part(name).write(id, w);
  const bytes = w.take();
  to.part(name).apply(id, to.part(name).read(new WireReader(bytes)), late);
  return bytes.byteLength;
}
const clipsOf = (m: M): Record<string, number> => Object.fromEntries(m.animators.poseOf('player')!.clips.map((c) => [c.clip, Math.round(c.weight * 100) / 100]));

describe('an animator another machine leads', () => {
  it('goes to the states it is told, over the same time, whatever its own parameters say', () => {
    const [here, there] = [machine(), machine(['player'])];
    const part = here.part('animator');
    here.run(5);
    there.run(5);
    expect([part.has('player'), part.has('door'), part.plain('player')]).toEqual([true, false, true]);
    // Its motion alone tells it nothing new: every machine sees that.
    const before = part.mark('player');
    here.run(1);
    expect(part.mark('player')).toBe(before);
    // It runs here; there the same motion is seen, and it waits to be told.
    here.run(3, 3);
    there.run(3, 3);
    expect(part.mark('player')).not.toBe(before);
    expect([here.animators.control.of('player')!.get('speed'), clipsOf(there)]).toEqual([expect.closeTo(3, 6), { idle: 1 }]);
    expect(tell(here, there, 'animator', 'player')).toBeLessThan(80);
    there.run(1, 3);
    const fading = clipsOf(there);
    expect(fading['run']).toBeGreaterThan(0.2);
    expect(fading['run']).toBeLessThan(0.7);
    there.run(20, 3);
    expect(clipsOf(there)).toEqual({ run: 1 });
    // What its clips send is heard there too, and it does not leave by itself.
    expect(there.fired).toContain('player:step');
    there.run(20, 0);
    expect(there.animators.control.of('player')!.state()).toBe('Run');
  });

  it('takes over what scripts set, and nothing that every machine works out by itself', () => {
    const [here, there] = [machine(), machine(['player'])];
    const h = here.animators.control.of('player')!;
    const t = there.animators.control.of('player')!;
    here.run(2, 2);
    h.set('armed', true);
    h.setSpeed(1.5);
    h.setMorph('smile', 0.4);
    h.setLookPoint([1, 2, 3]);
    h.setLookWeight(0.5);
    there.run(1);
    tell(here, there, 'animator', 'player');
    expect([t.get('armed'), t.speed(), t.morph('smile'), t.get('speed')]).toEqual([true, 1.5, 0.4, 0]);
    expect(there.animators.told('player')).toMatchObject({ t: [1, 2, 3], w: 0.5 });
    // Setting it to what it is is no news; back at the start it is told so.
    const mark = here.part('animator').mark('player');
    h.set('armed', true);
    h.setSpeed(1.5);
    expect(here.part('animator').mark('player')).toBe(mark);
    h.set('armed', false);
    h.setSpeed(1);
    tell(here, there, 'animator', 'player');
    expect([t.get('armed'), t.speed()]).toEqual([false, 1]);
  });

  it('comes late to where the others are by now', () => {
    const here = machine();
    here.run(10);
    here.animators.control.of('player')!.trigger('swing');
    here.run(6);
    expect(here.animators.control.of('player')!.state()).toBe('Swing');
    // Told at once it swings on from there; told much later it has long swung.
    const [soon, later] = [machine(['player']), machine(['player'])];
    tell(here, soon, 'animator', 'player');
    tell(here, later, 'animator', 'player', 5000);
    const time = (m: M): number => m.animators.poseOf('player')!.clips[0]!.time;
    expect(time(soon)).toBeCloseTo(time(here), 1);
    expect(time(later)).toBeCloseTo(0.4, 6);
    // The next swing is another one, though it is the same state.
    here.run(60);
    here.animators.control.of('player')!.trigger('swing');
    here.run(2);
    tell(here, later, 'animator', 'player');
    expect(time(later)).toBeLessThan(0.1);
  });

  it('goes on by itself where nobody decides its object, from where the server\'s stood', () => {
    const [here, there] = [machine(), machine()];
    here.animators.control.of('player')!.play('Swing');
    here.run(3);
    tell(here, there, 'animator', 'player');
    expect(there.animators.control.of('player')!.state()).toBe('Swing');
    there.run(40);
    expect(there.animators.control.of('player')!.state()).toBe('Idle');
  });
});

describe('a sprite another machine leads', () => {
  it('shows what it is told, from where that one is, and goes on by itself', () => {
    const [here, there] = [machine(), machine()];
    const part = here.part('sprite');
    here.run(5);
    there.run(5);
    expect([part.has('door'), part.has('player'), part.plain('door')]).toEqual([true, false, true]);
    const s = here.animators.control.sprite('door')!;
    const quiet = part.mark('door');
    // Asked for in every step, it plays once.
    for (let i = 0; i < 5; i += 1) {
      s.play('open');
      here.run(1);
    }
    expect(part.mark('door')).not.toBe(quiet);
    const mark = part.mark('door');
    s.play('open');
    expect(part.mark('door')).toBe(mark);
    tell(here, there, 'sprite', 'door');
    const picture = (m: M): unknown[] => [m.animators.sprites.pictures.get('door')!.animation, m.animators.sprites.pictures.get('door')!.step];
    expect(picture(there)).toEqual(['open', 0]);
    there.run(4);
    expect(picture(there)).toEqual(['open', 1]);
    // Turned while it plays, it plays on from where it is.
    s.setDirection('left');
    tell(here, there, 'sprite', 'door');
    expect([picture(there), there.animators.sprites.pictures.get('door')!.direction]).toEqual([['open', 1], 'left']);
    const late = machine();
    tell(here, late, 'sprite', 'door', 3000);
    expect(picture(late)).toEqual(['open', 2]);
  });
});

describe('what another machine wrote', () => {
  it('is refused when it is not what the part is', () => {
    const m = machine();
    for (const [name, value] of [['animator', { l: [[1, 2, 3]] }], ['animator', { l: [], p: { speed: 'fast' } }], ['sprite', { at: -1 }], ['shown', [1, 0]], ['health', 'much'], ['attached', { target: 'hand' }], ['character', { stance: 'sits' }]] as const) {
      const w = new WireWriter();
      w.json(value);
      expect(() => m.part(name).read(new WireReader(w.take())), name).toThrow(WireError);
    }
  });
});
