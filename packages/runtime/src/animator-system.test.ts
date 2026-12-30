/**
 * The animators of the loaded objects: start times (authored, or random
 * from the game's seed) and the script handle's play().
 */
import { CHARACTER_FEEDS, type AnimatorFed, type EntityV3 } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import type { AnimatorControllerLike } from './animator';
import { AnimatorSystem, type BodyAnimatorFeed } from './animator-system';
import type { CharacterParkourState } from './ports';

const CONTROLLER: AnimatorControllerLike = {
  controllerId: 'npc',
  parameters: [],
  states: [
    { id: 'idle', name: 'Idle', motion: { kind: 'clip', clip: { assetId: 'asset-0001', clip: 'idle', duration: 2 } }, speed: 1, loop: true },
    { id: 'talk', name: 'Talk', motion: { kind: 'clip', clip: { assetId: 'asset-0001', clip: 'talk', duration: 4 } }, speed: 1, loop: true },
  ],
  transitions: [],
  entry: 'idle',
  events: [],
};

const entity = (id: string, animator: Record<string, unknown>): EntityV3 => ({ id, name: id, components: { transform: { position: [0, 0, 0] }, animator: { controller: 'npc', ...animator } } }) as unknown as EntityV3;

function system(seed: number, entities: EntityV3[]): AnimatorSystem {
  const s = new AnimatorSystem([CONTROLLER], { hz: 60, seed, characterIds: () => [], transformOf: () => undefined, grounded: () => true, inactive: () => new Set(), stepIndex: () => 0, rigOf: () => null, worldMatrix: () => false, warn: () => undefined });
  s.add(entities);
  return s;
}
const timeOf = (s: AnimatorSystem, id: string): number => s.poseOf(id)!.clips[0]!.time;

describe('animator start times', () => {
  it('an authored start time puts the entry state there', () => {
    const s = system(0, [entity('npc-a', { startTime: 0.25 })]);
    expect(timeOf(s, 'npc-a')).toBeCloseTo(0.5, 9);
  });

  it('random starts differ between copies, repeat with the seed and a reset, and change with another seed', () => {
    const ids = ['npc-a', 'npc-b', 'npc-c', 'npc-d'];
    const a = system(7, ids.map((id) => entity(id, { randomStart: true })));
    const times = ids.map((id) => timeOf(a, id));
    expect(new Set(times.map((t) => t.toFixed(6))).size).toBe(ids.length);
    for (const t of times) expect(t >= 0 && t < 2).toBe(true);
    // Same seed: the same starts (a replay, an export, the worker).
    const b = system(7, ids.map((id) => entity(id, { randomStart: true })));
    expect(ids.map((id) => timeOf(b, id))).toEqual(times);
    // A run restart starts them alike.
    for (let i = 0; i < 30; i++) a.step();
    a.reset();
    expect(ids.map((id) => timeOf(a, id))).toEqual(times);
    // Another seed: other starts.
    const c = system(8, ids.map((id) => entity(id, { randomStart: true })));
    expect(ids.map((id) => timeOf(c, id))).not.toEqual(times);
  });

  it("a player character's model animator gets its speed, grounding and vertical velocity each step: idle, run, airborne", () => {
    const clipState = (id: string, name: string): AnimatorControllerLike['states'][number] => ({ id, name, motion: { kind: 'clip', clip: { assetId: 'asset-0001', clip: id, duration: 1 } }, speed: 1, loop: true });
    const locomotion: AnimatorControllerLike = {
      controllerId: 'loco',
      parameters: [...['speed', 'velocityX', 'velocityY', 'velocityZ'].map((name) => ({ name, type: 'float' as const, default: 0 })), { name: 'grounded', type: 'bool', default: true }, { name: 'stance', type: 'int', default: 0 }],
      states: [clipState('idle', 'Idle'), clipState('run', 'Run'), clipState('air', 'Air')],
      transitions: [
        { from: '*', to: 'air', conditions: [{ parameter: 'grounded', op: 'false' }], duration: 0 },
        { from: 'idle', to: 'run', conditions: [{ parameter: 'speed', op: 'greater', value: 0.5 }], duration: 0 },
        { from: 'air', to: 'idle', conditions: [{ parameter: 'grounded', op: 'true' }], duration: 0 },
      ],
      entry: 'idle',
      events: [],
    };
    const pos: [number, number, number] = [0, 0, 0];
    let rotation: [number, number, number, number] = [0, 0, 0, 1];
    let facing: number | null = null;
    let grounded = true;
    let stance = 0;
    const s = new AnimatorSystem([locomotion], { hz: 60, stanceOf: (id) => (id === 'player' ? stance : 0), seed: 0, characterIds: () => ['player'], transformOf: (id) => (id === 'player' ? { position: [...pos], rotation, scale: [1, 1, 1] } : undefined), facing: () => facing, grounded: () => grounded, inactive: () => new Set(), stepIndex: () => 0, rigOf: () => null, worldMatrix: () => false, warn: () => undefined });
    // The model is a child of the player character, as on the starter player.
    s.add([{ id: 'player', name: 'player', components: { transform: { position: [0, 0, 0] } } } as unknown as EntityV3, { id: 'model', name: 'model', parentId: 'player', components: { transform: { position: [0, 0, 0] }, animator: { controller: 'loco' } } } as unknown as EntityV3]);
    const h = s.control.of('model')!;
    for (let i = 0; i < 5; i++) s.step();
    expect(h.state()).toBe('Idle');
    // 3 m/s on the ground: Run.
    for (let i = 0; i < 5; i++) {
      pos[0] += 3 / 60;
      s.step();
    }
    expect(h.state()).toBe('Run');
    expect(h.get('speed')).toBeCloseTo(3, 6);
    // Along +X at 3 m/s: to the left of one who faces +Z, straight on for one who faces +X, backward for a model of it that faces −X.
    const goes = (): readonly unknown[] => {
      pos[0] += 3 / 60;
      s.step();
      return [h.get('speed'), h.get('velocityX'), h.get('velocityZ')].map((v) => Math.round(Number(v) * 1e6) / 1e6 + 0);
    };
    expect(goes()).toEqual([3, -3, 0]);
    rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    expect(goes()).toEqual([3, 0, 3]);
    facing = -Math.PI / 2;
    expect(goes()).toEqual([3, 0, -3]);
    // Off the ground and rising.
    grounded = false;
    pos[1] += 0.1;
    s.step();
    expect(h.state()).toBe('Air');
    expect(h.get('grounded')).toBe(false);
    expect(h.get('velocityY')).toBeCloseTo(6, 6);
    expect(h.get('stance')).toBe(0);
    stance = 2;
    s.step();
    expect(h.get('stance')).toBe(2);
  });

  it('a script that asks for an animator at every step holds one object, for as long as that animator is in the game', () => {
    const still: AnimatorControllerLike = {
      controllerId: 'still',
      parameters: [{ name: 'speed', type: 'float', default: 0 }],
      states: [{ id: 'idle', name: 'Idle', motion: { kind: 'clip', clip: { assetId: 'asset-0001', clip: 'idle', duration: 1 } }, speed: 1, loop: true }],
      transitions: [],
      entry: 'idle',
      events: [],
    };
    const s = new AnimatorSystem([still], { hz: 60, seed: 0, characterIds: () => [], transformOf: () => undefined, grounded: () => true, inactive: () => new Set(), parentPath: () => null } as never);
    const one = (id: string): EntityV3 => ({ id, name: id, components: { transform: { position: [0, 0, 0] }, animator: { controller: 'still' } } }) as unknown as EntityV3;
    s.add([one('a'), one('b')]);
    const held = s.control.of('a')!;
    expect(s.control.of('a')).toBe(held);
    expect(s.control.of('b')).not.toBe(held);
    held.set('speed', 2);
    expect(s.control.of('a')!.get('speed')).toBe(2);
    // One that comes again under the same id is another, with what was set forgotten.
    s.remove(new Set(['a']));
    expect(s.control.of('a')).toBeNull();
    s.add([one('a')]);
    expect(s.control.of('a')).not.toBe(held);
    expect(s.control.of('a')!.get('speed')).toBe(0);
  });

  it('the animators of somebody who is bumped into hear of it once, with the way it sends them, and of how they move', () => {
    const clipState = (id: string, name: string): AnimatorControllerLike['states'][number] => ({ id, name, motion: { kind: 'clip', clip: { assetId: 'asset-0001', clip: id, duration: 0.05 } }, speed: 1, loop: true });
    const passerBy: AnimatorControllerLike = {
      controllerId: 'passer-by',
      parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'grounded', type: 'bool', default: true }, { name: 'velocityY', type: 'float', default: 0 }, { name: 'bumpX', type: 'float', default: 0 }, { name: 'bumpZ', type: 'float', default: 0 }, { name: 'bumped', type: 'trigger' }, { name: 'landed', type: 'trigger' }],
      states: [clipState('idle', 'Idle'), clipState('reel', 'Reel'), clipState('down', 'Down')],
      transitions: [
        { from: 'idle', to: 'reel', conditions: [{ parameter: 'bumped', op: 'trigger' }], duration: 0 },
        { from: 'reel', to: 'idle', conditions: [], exitTime: 1, duration: 0 },
        { from: 'idle', to: 'down', conditions: [{ parameter: 'landed', op: 'trigger' }], duration: 0 },
      ],
      entry: 'idle',
      events: [],
    };
    let feed: BodyAnimatorFeed = { pace: 1.5, grounded: true, velocityX: 0, velocityY: 0, velocityZ: 1.5, landed: false, bumped: false, bumpX: 0, bumpZ: 0 };
    const s = new AnimatorSystem([passerBy], { hz: 60, seed: 0, characterIds: () => [], transformOf: () => undefined, grounded: () => true, bodyFeeds: () => new Map([['npc', feed]]), inactive: () => new Set(), stepIndex: () => 0, rigOf: () => null, worldMatrix: () => false, warn: () => undefined });
    // Its model is a child of it; another one is nobody's.
    const animated = (id: string, parentId?: string): EntityV3 => ({ id, name: id, ...(parentId !== undefined ? { parentId } : {}), components: { transform: { position: [0, 0, 0] }, animator: { controller: 'passer-by' } } }) as unknown as EntityV3;
    s.add([{ id: 'npc', name: 'npc', components: { transform: { position: [0, 0, 0] } } } as unknown as EntityV3, animated('model', 'npc'), animated('other')]);
    const [h, other] = [s.control.of('model')!, s.control.of('other')!];
    s.step();
    expect(h.get('speed')).toBe(1.5);
    expect(h.state()).toBe('Idle');
    feed = { ...feed, bumped: true, bumpX: -0.6, bumpZ: 0.8 };
    s.step();
    feed = { ...feed, bumped: false, bumpX: 0, bumpZ: 0, grounded: false, velocityY: -3 };
    s.step();
    expect(h.state()).toBe('Reel');
    // The way it was bumped stays for as long as the clips need it.
    expect([h.get('bumpX'), h.get('bumpZ'), h.get('grounded'), h.get('velocityY')]).toEqual([-0.6, 0.8, false, -3]);
    for (let i = 0; i < 10; i += 1) s.step();
    expect(h.state()).toBe('Idle');
    feed = { ...feed, landed: true, grounded: true };
    s.step();
    feed = { ...feed, landed: false };
    s.step();
    expect(h.state()).toBe('Down');
    expect([other.state(), other.get('speed')]).toEqual(['Idle', 0]);
  });

  it("a player character's animator is told what its hands do: the move by its number, how far it is and how fast it goes", () => {
    const hands: AnimatorControllerLike = {
      ...CONTROLLER,
      controllerId: 'hands',
      parameters: [{ name: 'parkour', type: 'int', default: 0 }, ...['parkourProgress', 'parkourAlong', 'parkourUp'].map((name) => ({ name, type: 'float' as const, default: 0 }))],
    };
    let parkour: CharacterParkourState | null = null;
    const s = new AnimatorSystem([hands], { hz: 60, parkourOf: (id) => (id === 'player' ? parkour : null), seed: 0, characterIds: () => ['player'], transformOf: () => undefined, grounded: () => true, inactive: () => new Set(), stepIndex: () => 0, rigOf: () => null, worldMatrix: () => false, warn: () => undefined });
    s.add([{ id: 'player', name: 'player', components: { animator: { controller: 'hands' } } } as unknown as EntityV3]);
    const told = (now: CharacterParkourState | null): unknown[] => {
      parkour = now;
      s.step();
      return ['parkour', 'parkourProgress', 'parkourAlong', 'parkourUp'].map((name) => s.control.of('player')!.get(name));
    };
    const moves = ['grab', 'hang', 'corner', 'climbUp', 'jumpUp', 'leap', 'wall', 'vault'] as const;
    expect(told(null)).toEqual([0, 1, 0, 0]);
    expect(moves.map((move) => told({ move, object: 'crate', progress: 0.5, along: -1, up: 2 }))).toEqual(moves.map((_, i) => [i + 1, 0.5, -1, 2]));
    expect(told(null)).toEqual([0, 1, 0, 0]);
  });

  it('sets every parameter the editor says it sets, on whom it says', () => {
    const unset = { float: 99, int: 99, bool: false, trigger: false };
    const told: AnimatorControllerLike = { ...CONTROLLER, controllerId: 'told', parameters: CHARACTER_FEEDS.map(({ name, type }) => ({ name, type, ...(type === 'trigger' ? {} : { default: unset[type] }) })) };
    let grounded = false;
    const feed = (): BodyAnimatorFeed => ({ pace: 1, grounded, velocityX: 1, velocityY: 0, velocityZ: 0, landed: grounded, bumped: true, bumpX: 1, bumpZ: 0 });
    const s = new AnimatorSystem([told], { hz: 60, seed: 0, characterIds: () => ['player'], transformOf: () => undefined, grounded: () => grounded, bodyFeeds: () => new Map([['npc', feed()]]), inactive: () => new Set(), stepIndex: () => 0, rigOf: () => null, worldMatrix: () => false, warn: () => undefined });
    s.add(['player', 'npc', 'nobody'].map((id) => ({ id, name: id, components: { animator: { controller: 'told' } } }) as unknown as EntityV3));
    s.step();
    grounded = true;
    s.step();
    const set = (id: string): string[] => CHARACTER_FEEDS.filter(({ name, type }) => s.control.of(id)!.get(name) !== unset[type]).map((f) => f.name);
    const fed = (who: AnimatorFed): string[] => CHARACTER_FEEDS.filter((f) => f.fed === who || f.fed === 'both').map((f) => f.name);
    expect(set('player')).toEqual(fed('player'));
    expect(set('npc')).toEqual(fed('body'));
    expect(set('nobody')).toEqual([]);
  });

  it('the script handle plays a state from a normalized time', () => {
    const s = system(0, [entity('npc-a', {})]);
    const h = s.control.of('npc-a')!;
    expect(h.play('Talk', 0, 0, 0.5)).toBe(true);
    expect(h.state()).toBe('Talk');
    expect(timeOf(s, 'npc-a')).toBeCloseTo(2, 9);
    expect(h.play('Talk', 0, 3)).toBe(false);
    expect(h.play('Nope')).toBe(false);
  });

  it('a play with no layer plays the base layer, as state() reads it', () => {
    const s = system(0, [entity('npc-a', {})]);
    const h = s.control.of('npc-a')!;
    expect(h.state()).toBe('Idle');
    expect(h.play('Talk', 0.2)).toBe(true);
    expect(h.play('Talk')).toBe(true);
    expect(h.state()).toBe('Talk');
    expect(h.play('Idle', 0, -1)).toBe(false);
    expect(h.play('Idle', 0, 0.5)).toBe(false);
  });
});
