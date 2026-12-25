/**
 * A controller whose states play a sprite's animations: cuts at the exact
 * step, one hand on the sprite at a time, and saves of animators of both
 * kinds.
 */
import { validateAnimatorController, type EntityV3, type SpriteTiming } from '@thirdlight/project-model';
import type { Mat4 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import type { AnimatorControllerLike } from './animator';
import { AnimatorSystem, type AnimationSave } from './animator-system';

const SHEETS: SpriteTiming[] = [
  {
    sheetId: 'hero',
    animations: [
      { name: 'attack', steps: [[50], [50, 'strike'], [100]] },
      { name: 'idle', steps: [[250], [250]], loop: true },
      { name: 'walk', steps: [[100, 'left'], [100], [100, 'right'], [100]], loop: true },
    ],
  },
  { sheetId: 'cape', animations: [{ name: 'idle', steps: [[100], [100]], loop: true }, { name: 'walk', steps: [[100], [100]], loop: true }] },
];

type State = AnimatorControllerLike['states'][number];
const state = (animation: string, loop: boolean, extra: Partial<State> = {}): State => ({ id: animation, name: animation, motion: { kind: 'sprite', animation }, speed: 1, loop, ...extra });
const HERO: AnimatorControllerLike = {
  controllerId: 'hero-moves',
  parameters: [
    { name: 'speed', type: 'float', default: 0 },
    { name: 'pace', type: 'float', default: 1 },
    { name: 'attack', type: 'trigger' },
  ],
  states: [state('idle', true), state('walk', true, { speedParameter: 'pace' }), state('attack', false)],
  transitions: [
    { from: 'idle', to: 'walk', conditions: [{ parameter: 'speed', op: 'greater', value: 0.1 }], duration: 0 },
    { from: 'walk', to: 'idle', conditions: [{ parameter: 'speed', op: 'less', value: 0.1 }], duration: 0 },
    { from: '*', to: 'attack', conditions: [{ parameter: 'attack', op: 'trigger' }], duration: 0 },
    { from: 'attack', to: 'idle', conditions: [], duration: 0, exitTime: 1 },
  ],
  entry: 'idle',
  events: [],
};
const clip = (name: string, duration: number): State['motion'] => ({ kind: 'clip', clip: { assetId: 'asset-0001', clip: name, duration } });
const NPC: AnimatorControllerLike = {
  controllerId: 'npc',
  parameters: [{ name: 'talks', type: 'bool', default: false }],
  states: [{ id: 'stand', name: 'Stand', motion: clip('stand', 2), speed: 1, loop: true }, { id: 'talk', name: 'Talk', motion: clip('talk', 1.3), speed: 1, loop: true }],
  transitions: [
    { from: 'stand', to: 'talk', conditions: [{ parameter: 'talks', op: 'true' }], duration: 0.4, interruption: 'source' },
    { from: 'stand', to: 'stand', conditions: [{ parameter: 'talks', op: 'false' }], duration: 0.2, exitTime: 1.5 },
  ],
  entry: 'stand',
  events: [],
};

const hero = (id: string, animator: Record<string, unknown> = {}, sprite: Record<string, unknown> = {}): EntityV3 =>
  ({ id, components: { sprite: { sheet: 'hero', ...sprite }, animator: { controller: 'hero-moves', ...animator } } }) as unknown as EntityV3;
const npc = (id: string, extra: Record<string, unknown> = {}): EntityV3 => ({ id, components: { model: {}, animator: { controller: 'npc', ...extra } } }) as unknown as EntityV3;

function world(entities: readonly EntityV3[], controllers: readonly AnimatorControllerLike[] = [HERO, NPC]) {
  const warnings: string[] = [];
  let stepIndex = 0;
  const system = new AnimatorSystem(
    controllers,
    { hz: 120, seed: 3, characterIds: () => [], transformOf: () => undefined, grounded: () => true, inactive: () => new Set(), stepIndex: () => stepIndex, rigOf: () => null, worldMatrix: (_id: string, _out: Mat4) => false, warn: (m) => warnings.push(m) },
    SHEETS,
  );
  system.add(entities);
  return {
    system,
    warnings,
    animator: (id: string) => system.control.of(id)!,
    sprite: (id: string) => system.control.sprite(id)!,
    picture: (id: string) => system.sprites.pictures.get(id)!,
    /** The pictures after each step, as runs: ["animation step", how many steps it was shown]; and the events. */
    steps(n: number, id = 'a') {
      const runs: [string, number][] = [];
      const heard: string[] = [];
      for (let i = 0; i < n; i += 1) {
        stepIndex += 1;
        system.step();
        heard.push(...system.events.filter((e) => e.entityId === id).map((e) => e.name));
        const p = system.sprites.pictures.get(id);
        const now = `${p?.animation} ${p?.step}`;
        const last = runs.at(-1);
        if (last?.[0] === now) last[1] += 1;
        else runs.push([now, 1]);
      }
      return { runs, heard };
    },
  };
}
const stored = (v: AnimationSave): AnimationSave => JSON.parse(JSON.stringify(v)) as AnimationSave;
const everything = (s: AnimatorSystem): string => JSON.stringify([[...s.poses()], [...s.sprites.pictures]]);

describe('a controller of sprite animations', () => {
  it('is one the format takes', () => {
    const errors: never[] = [];
    validateAnimatorController({ name: 'Hero', ...HERO }, '', errors);
    expect(errors).toEqual([]);
  });

  it('cuts between its states, and a state that ends gives its last picture all of its time', () => {
    const w = world([hero('a')]);
    expect(w.picture('a')).toMatchObject({ animation: 'idle', step: 0 });
    expect(w.steps(10).runs).toEqual([['idle 0', 10]]);
    w.animator('a').set('speed', 2);
    expect(w.steps(30)).toEqual({ runs: [['walk 0', 12], ['walk 1', 12], ['walk 2', 6]], heard: ['left', 'right'] });
    w.animator('a').set('speed', 0);
    w.animator('a').trigger('attack');
    // 50, 50 and 100 ms are 6, 6 and 12 steps; no picture flashes up between the end and the next state.
    expect(w.steps(40)).toEqual({ runs: [['attack 0', 6], ['attack 1', 6], ['attack 2', 12], ['idle 0', 16]], heard: ['strike'] });
    expect(w.system.poseOf('a')).toEqual({ state: 'idle', clips: [] });
  });

  it('plays at the state\'s speed, its parameter, the script\'s speed and the sprite\'s own, together', () => {
    const w = world([hero('a', { parameters: { speed: 1, pace: 2 } }, { speed: 0.5 })]);
    expect(w.steps(24).runs).toEqual([['walk 0', 12], ['walk 1', 12]]);
    w.animator('a').setSpeed(4);
    expect(w.steps(12).runs).toEqual([['walk 2', 3], ['walk 3', 3], ['walk 0', 3], ['walk 1', 3]]);
    // A picture cannot run backwards: it is held.
    w.animator('a').set('pace', -1);
    expect(w.steps(50).runs).toEqual([['walk 1', 50]]);
  });

  it('starts its entry state where the animator says, and a script plays a state from a share of it, without a fade', () => {
    const w = world([hero('a', { startTime: 0.5 })]);
    expect(w.picture('a')).toMatchObject({ animation: 'idle', step: 1 });
    expect(w.animator('a').play('walk', 0.5, 0, 0.75)).toBe(true);
    expect(w.picture('a')).toMatchObject({ animation: 'walk', step: 3 });
    expect(w.animator('a').state()).toBe('walk');
    expect(w.animator('a').play('dance')).toBe(false);
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const crowd = (): number[] => {
      const c = world(ids.map((id) => hero(id, { randomStart: true })));
      return ids.map((id) => c.sprite(id).time());
    };
    expect(new Set(crowd()).size).toBe(ids.length);
    expect(crowd()).toEqual(crowd());
  });

  it('says alone what the sprite plays: scripts are told so once, and still turn, dress and colour it', () => {
    const w = world([hero('a')]);
    const s = w.sprite('a');
    expect([s.play('walk'), s.play(), s.queue('walk'), s.show('barrel'), s.setSpeed(2)]).toEqual([false, false, false, false, false]);
    s.stop();
    expect(w.steps(40).runs).toEqual([['idle 0', 30], ['idle 1', 10]]);
    expect(w.warnings).toHaveLength(1);
    expect(w.warnings[0]).toContain('its animator says what it plays');
    expect([s.setDirection('left'), s.setSheet('cape')]).toEqual([true, true]);
    w.steps(1);
    expect(w.picture('a')).toMatchObject({ sheet: 'cape', animation: 'idle', direction: 'left' });
  });

  it('holds the picture in a state whose animation the sheet lacks, goes on past it, and plays it in a sheet that has it', () => {
    const w = world([hero('a', {}, { sheet: 'cape' })]);
    w.steps(5);
    w.animator('a').trigger('attack');
    // The state is over at once: its transition out fires in the step after.
    expect(w.steps(2).runs).toEqual([['idle 0', 2]]);
    expect(w.animator('a').state()).toBe('idle');
    expect(w.warnings).toEqual([expect.stringContaining('"cape" has no animation "attack"')]);
    w.animator('a').trigger('attack');
    w.steps(1);
    expect(w.sprite('a').playing()).toBe(false);
    expect(w.sprite('a').setSheet('hero')).toBe(true);
    expect(w.steps(7).runs).toEqual([['attack 0', 6], ['attack 1', 1]]);
  });

  it('starts over with its object, and leaves a sprite to scripts when its controller is not in the game', () => {
    const w = world([hero('a'), hero('b', { controller: 'gone' }, { animation: 'walk' })]);
    w.animator('a').trigger('attack');
    w.steps(9);
    w.system.reset();
    expect(w.picture('a')).toMatchObject({ animation: 'idle', step: 0 });
    expect(w.steps(31).runs).toEqual([['idle 0', 30], ['idle 1', 1]]);
    expect(w.system.control.of('b')).toBeNull();
    expect(w.sprite('b').play('attack')).toBe(true);
    // An object without a sprite: the states last a second each.
    const bare = world([{ id: 'a', components: { animator: { controller: 'hero-moves' } } } as unknown as EntityV3]);
    bare.animator('a').trigger('attack');
    bare.steps(120);
    expect(bare.animator('a').state()).toBe('attack');
    bare.steps(2);
    expect(bare.animator('a').state()).toBe('idle');
  });
});

describe('saves of animators', () => {
  const scene = [hero('a'), hero('b'), hero('c'), npc('n'), npc('m'), npc('l', { lookAt: { head: { bone: 'Head', yaw: 60, pitch: 30 } } })];

  it('keep only those that a fresh start does not bring there, with the sprites they play', () => {
    const w = world(scene);
    w.steps(77);
    expect(w.system.saveState()).toEqual({ animators: {} });
    w.animator('a').set('speed', 1);
    w.animator('m').setSpeed(0.5);
    w.animator('l').setLookPoint([1, 2, 3]);
    w.sprite('c').setDirection('back');
    w.steps(20);
    const saved = w.system.saveState();
    expect(Object.keys(saved.animators!)).toEqual(['a', 'l', 'm']);
    expect(saved.animators!['a']).toEqual({ parameters: { speed: 1 }, layers: [{ state: 'walk' }] });
    expect(saved.animators!['m']).toMatchObject({ speed: 0.5, layers: [{ state: 'stand' }] });
    expect(saved.animators!['l']).toMatchObject({ look: { target: [1, 2, 3], yaw: 0, pitch: 0 } });
    expect(Object.keys(saved.sprites!)).toEqual(['a', 'c']);
    expect(world([]).system.saveState()).toEqual({ animators: {} });
    expect(world([], []).system.saveState()).toEqual({});
  });

  it('bring every animator back to the step: pictures, a crossfade under way, parameters and triggers', () => {
    const w = world(scene);
    w.animator('a').set('speed', 1);
    w.steps(5);
    w.animator('b').trigger('attack');
    w.animator('n').set('talks', true);
    w.animator('m').play('Talk', 0.5, 0, 0.3);
    w.animator('l').setMorph('smile', 0.4);
    w.steps(8);
    // Set, and not yet seen by a step.
    w.animator('c').trigger('attack');
    const saved = stored(w.system.saveState());
    expect(saved.animators!['n']!.layers[0]!.into).toMatchObject({ state: 'talk', duration: 0.4, transition: 0 });
    expect(saved.animators!['m']!.layers[0]!.into).not.toHaveProperty('transition');
    const at = everything(w.system);
    const after: string[] = [];
    for (let i = 0; i < 90; i += 1) {
      w.steps(1);
      after.push(everything(w.system));
    }

    const other = world(scene);
    other.animator('n').play('Talk');
    other.sprite('b').setDirection('back');
    other.steps(50);
    expect(other.system.checkState(saved)).toBeNull();
    other.system.restoreState(saved);
    expect(everything(other.system)).toBe(at);
    for (let i = 0; i < 90; i += 1) {
      other.steps(1);
      expect(everything(other.system), `step ${i} after the load`).toBe(after[i]);
    }
    expect(other.animator('a').get('speed')).toBe(1);
    expect(stored(other.system.saveState())).toEqual(stored(w.system.saveState()));
  });

  it('wait for objects that load later, are kept by a save made before then, and a new run forgets them', () => {
    const w = world(scene);
    w.animator('a').set('speed', 1);
    w.animator('n').play('Talk', 0.5);
    w.steps(20);
    const saved = stored(w.system.saveState());
    const at = everything(w.system);
    const other = world([]);
    other.system.restoreState(saved);
    expect(other.system.saveState()).toEqual(saved);
    other.system.add(scene.slice(0, 1));
    expect(other.picture('a')).toEqual(w.picture('a'));
    other.system.remove(new Set(['a']));
    other.system.restoreState(saved);
    other.system.add(scene);
    expect(JSON.parse(everything(other.system))[1]).toEqual(expect.arrayContaining([['a', w.picture('a')]]));
    expect(other.animator('n').state()).toBe('Stand');
    expect(JSON.parse(at)[0]).toEqual(expect.arrayContaining([['n', other.system.poseOf('n')]]));
    const third = world([]);
    third.system.restoreState(saved);
    third.system.reset();
    third.system.add(scene);
    expect(third.animator('a').state()).toBe('idle');
  });

  it('start over what they do not name; one made before saves held animators leaves those as they are', () => {
    const w = world(scene);
    w.animator('a').set('speed', 1);
    w.animator('n').play('Talk');
    w.steps(15);
    w.system.restoreState({});
    expect([w.animator('a').state(), w.animator('n').state()]).toEqual(['walk', 'Talk']);
    expect(w.steps(3).runs).toEqual([['walk 1', 3]]);
    w.system.restoreState({ animators: {} });
    expect([w.animator('a').state(), w.animator('a').get('speed'), w.animator('n').state()]).toEqual(['idle', 0, 'Stand']);
    expect(w.picture('a')).toMatchObject({ animation: 'idle', step: 0 });
  });

  it('take a controller that has changed since: what it lost starts over or is left out', () => {
    const w = world([hero('a'), npc('n')]);
    w.animator('a').trigger('attack');
    w.animator('a').set('pace', 2);
    w.animator('n').set('talks', true);
    w.steps(4);
    const saved = stored(w.system.saveState());
    const smaller: AnimatorControllerLike = { ...HERO, parameters: HERO.parameters.filter((p) => p.name !== 'pace'), states: [state('idle', true), state('walk', true)], transitions: [] };
    const other = world([hero('a'), npc('n')], [smaller, { ...NPC, transitions: [] }]);
    other.system.restoreState(saved);
    expect(other.picture('a')).toMatchObject({ animation: 'idle', step: 0 });
    expect(other.steps(31).runs).toEqual([['idle 0', 30], ['idle 1', 1]]);
    other.steps(100);
    expect(other.animator('n').state()).toBe('Talk');
  });

  it('are refused by what is wrong with them', () => {
    const { system } = world([]);
    const row = (extra: Record<string, unknown>): string | null => system.checkState({ animators: { a: { layers: [{ state: 'idle' }], ...extra } } });
    expect(system.checkState({ animators: [] })).toContain('animators map objects');
    expect(system.checkState({ animators: { a: {} } })).toContain('the animator of "a" lists its layers');
    expect(row({ layers: [{ state: 1 }] })).toContain('a state and a time');
    expect(row({ layers: [{ state: 'idle', into: { state: 'walk', time: 0, elapsed: 0, duration: 0 } }] })).toContain('crossfade');
    expect(row({ parameters: { speed: 'fast' } })).toContain('parameters');
    expect(row({ speed: -1 })).toContain('speed from 0');
    expect(row({ morphs: { smile: null } })).toContain('morph targets');
    expect(row({ look: { yaw: 0 } })).toContain('two angles');
    expect(row({ look: { target: null, yaw: 0, pitch: 0 } })).toBeNull();
    expect(system.checkState({ sprites: { a: { rounds: 0.5 } } })).toContain('whole numbers');
  });
});
