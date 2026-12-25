/** The loaded objects' sprites: what each shows, where it faces, the script handle, and saves. */
import { describe, expect, it } from 'vitest';
import type { EntityV3, SpriteTiming } from '@thirdlight/project-model';
import type { Mat4 } from '@thirdlight/shared';

import { SpriteSystem } from './sprite-system';
import type { AnimatorEventRecord } from './types-behavior-world';

const SHEETS: SpriteTiming[] = [
  {
    sheetId: 'hero',
    animations: [
      { name: 'attack', steps: [[50], [50, 'strike'], [50]] },
      { name: 'idle', steps: [[100], [100]], loop: true },
      { name: 'walk', steps: [[100, 'left'], [100], [100, 'right'], [100]], loop: true },
    ],
  },
  { sheetId: 'cape', animations: [{ name: 'idle', steps: [[100], [100], [100]], loop: true }] },
  { sheetId: 'props', animations: [] },
];

const object = (id: string, sprite?: Record<string, unknown>): EntityV3 => ({ id, components: { ...(sprite !== undefined ? { sprite } : {}) } }) as unknown as EntityV3;

function world(entities: readonly EntityV3[], seed = 1) {
  const places = new Map<string, [number, number]>();
  const warnings: string[] = [];
  const off = new Set<string>();
  let stepIndex = 0;
  const system = new SpriteSystem(SHEETS, {
    hz: 120,
    seed,
    inactive: () => off,
    stepIndex: () => stepIndex,
    worldMatrix: (id: string, out: Mat4) => {
      const at = places.get(id) ?? [0, 0];
      out[12] = at[0];
      out[14] = at[1];
      return true;
    },
    warn: (m) => warnings.push(m),
  });
  system.add(entities);
  const steps = (n: number): AnimatorEventRecord[] => {
    const fired: AnimatorEventRecord[] = [];
    for (let i = 0; i < n; i += 1) {
      stepIndex += 1;
      system.step(fired);
    }
    return fired;
  };
  const load = (saved: Parameters<SpriteSystem['restoreState']>[0]): void => {
    system.restoreState(saved);
    system.resume(system.pictures.keys());
  };
  return { system, warnings, off, places, steps, load, picture: (id: string) => system.pictures.get(id), sprite: (id: string) => system.handle(id)! };
}

describe('what a sprite shows', () => {
  it('starts as its component says, and an object without one has neither picture nor handle', () => {
    const w = world([object('a', { sheet: 'hero' }), object('b', { sheet: 'hero', animation: 'walk' }), object('c', { sheet: 'props', frame: 'barrel' }), object('d')]);
    expect(w.picture('a')).toEqual({ sheet: 'hero', animation: 'attack', step: 0, frame: null, direction: 'object' });
    expect(w.picture('b')).toMatchObject({ animation: 'walk' });
    expect(w.picture('c')).toMatchObject({ sheet: 'props', animation: null, frame: 'barrel' });
    expect(w.system.pictures.size).toBe(3);
    expect(w.system.handle('d')).toBeNull();
  });

  it('gives a new record only when the picture changed', () => {
    const w = world([object('a', { sheet: 'hero', animation: 'idle' }), object('b', { sheet: 'props', frame: 'barrel' })]);
    const [a, b] = [w.picture('a'), w.picture('b')];
    w.steps(12);
    expect(w.picture('a')).toBe(a);
    w.steps(1);
    expect(w.picture('a')).not.toBe(a);
    expect(w.picture('a')).toMatchObject({ step: 1 });
    w.steps(100);
    expect(w.picture('b')).toBe(b);
  });

  it('holds the sheet\'s first picture when the animation is not there, and says so once', () => {
    const w = world([object('a', { sheet: 'hero', animation: 'dance' })]);
    w.steps(50);
    expect(w.picture('a')).toMatchObject({ animation: 'attack', step: 0 });
    expect(w.sprite('a').play('dance')).toBe(false);
    expect(w.sprite('a').play('dance')).toBe(false);
    expect(w.warnings).toHaveLength(1);
    expect(w.warnings[0]).toContain('no animation "dance"');
  });

  it('leaves out a sprite whose sheet the game does not have, and says so', () => {
    const w = world([object('a', { sheet: 'gone' })]);
    expect(w.system.size).toBe(0);
    expect(w.warnings).toEqual(['sprite "a": the sprite sheet "gone" is not in the game']);
  });

  it('starts a crowd at different pictures, the same ones for the same seed', () => {
    const crowd = Array.from({ length: 40 }, (_, i) => object(`npc-${i}`, { sheet: 'hero', animation: 'walk', randomStart: true }));
    const shown = (seed: number): number[] => [...world(crowd, seed).system.pictures.values()].map((p) => p.step);
    expect(new Set(shown(1)).size).toBe(4);
    expect(shown(1)).toEqual(shown(1));
    expect(shown(2)).not.toEqual(shown(1));
  });

  it('goes on in the same place of a sheet that was edited, whoever wears it', () => {
    const w = world([object('a', { sheet: 'hero', animation: 'walk' }), object('b', { sheet: 'cape' }), object('c', { sheet: 'hero', animation: 'idle' })]);
    w.sprite('b').setSheet('hero');
    w.sprite('b').play('walk');
    w.steps(30);
    const [hero, cape] = SHEETS;
    const slower = { ...hero!, animations: hero!.animations.map((a) => (a.name === 'walk' ? { ...a, steps: a.steps.map(() => [400] as [number]) } : a)).filter((a) => a.name !== 'idle') };
    w.system.setSheet(slower);
    expect(['a', 'b', 'c'].map((id) => w.picture(id))).toMatchObject([{ animation: 'walk', step: 2 }, { animation: 'walk', step: 2 }, { animation: 'attack', step: 0 }]);
    w.steps(40);
    expect(w.picture('a')).toMatchObject({ step: 2 });
    // Another sheet's edit is none of theirs, and who comes in later wears the edited one.
    const before = w.picture('a');
    w.system.setSheet({ ...cape!, animations: [] });
    expect(w.picture('a')).toBe(before);
    w.system.add([object('d', { sheet: 'hero', animation: 'walk' })]);
    w.steps(20);
    expect(w.picture('d')).toMatchObject({ animation: 'walk', step: 0 });
  });

  it('stays while its object is switched off, and is gone with it', () => {
    const w = world([object('a', { sheet: 'hero', animation: 'walk' })]);
    w.steps(20);
    w.off.add('a');
    const held = w.picture('a');
    expect(w.steps(200)).toEqual([]);
    expect(w.picture('a')).toBe(held);
    w.system.remove(new Set(['a']));
    expect(w.system.pictures.size).toBe(0);
    expect(w.system.handle('a')).toBeNull();
  });
});

describe('where a figure faces', () => {
  const HALF = Math.PI / 2;

  it('is the way it last moved: taken after a centimetre, kept while it stands, not taken from being placed', () => {
    const w = world([object('a', { sheet: 'hero', direction: 'movement' })]);
    const go = (x: number, z: number): unknown => {
      w.places.set('a', [x, z]);
      w.steps(1);
      return w.picture('a')!.direction;
    };
    expect(go(5, 5)).toBe('object');
    expect(go(5.004, 5)).toBe('object');
    expect(go(5.008, 5)).toBe('object');
    expect(go(5.02, 5)).toBeCloseTo(HALF);
    expect(go(5.02, 5)).toBeCloseTo(HALF);
    expect(go(5.02, 5.05)).toBeCloseTo(0);
    expect(go(5, 5.05)).toBeCloseTo(3 * HALF);
    expect(go(50, 50)).toBeCloseTo(3 * HALF);
    expect(go(50, 49.95)).toBeCloseTo(Math.PI);
  });

  it('is what a script says: a side, a way in the world, or the object again', () => {
    const w = world([object('a', { sheet: 'hero' })]);
    const s = w.sprite('a');
    const now = (): unknown => {
      w.steps(1);
      return w.picture('a')!.direction;
    };
    expect(s.setDirection('left')).toBe(true);
    expect(now()).toBe('left');
    expect(s.face(0, -3)).toBe(true);
    expect(now()).toBeCloseTo(Math.PI);
    expect(s.setDirection('object')).toBe(true);
    expect(now()).toBe('object');
    expect(s.setDirection('sideways')).toBe(false);
    expect(s.face(0, 0)).toBe(false);
    expect(s.face(Number.NaN, 1)).toBe(false);
    expect(now()).toBe('object');
  });
});

describe('a script\'s sprite', () => {
  it('plays, queues, holds, changes sheets, and its events name the object, the event and the animation', () => {
    const w = world([object('a', { sheet: 'hero', animation: 'idle' })]);
    const s = w.sprite('a');
    expect(w.sprite('a')).toBe(s);
    expect(s.play('attack')).toBe(true);
    expect(s.queue('walk')).toBe(true);
    const fired = w.steps(60);
    expect(fired.map((e) => [e.entityId, e.name, e.clip, e.stepIndex])).toEqual([
      ['a', 'strike', 'attack', 7],
      ['a', 'left', 'walk', 19],
      ['a', 'right', 'walk', 43],
    ]);
    expect(s.animation()).toBe('walk');
    expect(s.playing()).toBe(true);
    s.stop();
    const held = s.step();
    w.steps(100);
    expect(s.step()).toBe(held);
    expect(s.setSpeed(-1)).toBe(false);
    expect(s.setSpeed(2)).toBe(true);
    expect(s.speed()).toBe(2);
    expect(s.show('barrel')).toBe(true);
    w.steps(1);
    expect(w.picture('a')).toMatchObject({ frame: 'barrel' });
    expect(s.setSheet('gone')).toBe(false);
    expect(s.setSheet('cape')).toBe(true);
    expect(s.sheet()).toBe('cape');
    expect(s.play('attack')).toBe(false);
    expect(s.play('idle')).toBe(true);
    w.steps(1);
    expect(w.picture('a')).toMatchObject({ sheet: 'cape', animation: 'idle', frame: null });
  });
});

describe('saves', () => {
  it('leave out sprites that loop as their components start them', () => {
    const w = world([object('a', { sheet: 'hero', animation: 'walk' }), object('b', { sheet: 'props', frame: 'barrel' })]);
    w.steps(77);
    expect(w.system.saveState()).toEqual({});
  });

  it('bring every sprite back to its picture, and it goes on from there', () => {
    const scene = [object('a', { sheet: 'hero', animation: 'idle' }), object('b', { sheet: 'hero', animation: 'attack' }), object('c', { sheet: 'hero', animation: 'walk', direction: 'movement' })];
    const w = world(scene);
    const s = w.sprite('a');
    s.setSheet('cape');
    s.setSpeed(0.5);
    s.setDirection('back');
    s.play('idle');
    w.places.set('c', [0, 0]);
    w.steps(9);
    w.places.set('c', [1, 0]);
    w.steps(8);
    const saved = JSON.parse(JSON.stringify(w.system.saveState())) as never;
    expect(Object.keys(saved)).toEqual(['a', 'b', 'c']);
    const at = JSON.stringify([...w.system.pictures]);
    w.steps(31);
    const later = JSON.stringify([...w.system.pictures]);

    const other = world(scene);
    other.places.set('c', [1, 0]);
    expect(other.system.checkState(saved)).toBeNull();
    const held = other.sprite('a');
    other.load(saved);
    expect(JSON.stringify([...other.system.pictures])).toBe(at);
    other.steps(31);
    expect(JSON.stringify([...other.system.pictures])).toBe(later);
    // The handle a script took before the load still drives the sprite.
    expect(held.sheet()).toBe('cape');

    // A sprite a save does not name goes back to its component's start.
    w.load(undefined);
    expect(JSON.stringify([...w.system.pictures])).toBe(JSON.stringify([...world(scene).system.pictures]));
  });

  it('wait for an object whose scene loads later, and a save made before then keeps them', () => {
    const w = world([object('a', { sheet: 'hero', animation: 'walk' })]);
    w.sprite('a').show('barrel');
    w.steps(1);
    const saved = w.system.saveState();
    const other = world([]);
    other.load(saved);
    expect(other.system.saveState()).toEqual(saved);
    other.system.add([object('a', { sheet: 'hero', animation: 'walk' })]);
    other.system.resume(['a']);
    expect(other.picture('a')).toMatchObject({ frame: 'barrel' });
  });

  it('are refused by what is wrong with them', () => {
    const { system } = world([]);
    expect(system.checkState([])).toContain('sprites map objects');
    expect(system.checkState({ a: { direction: 'sideways' } })).toContain('the sprite of "a"');
    expect(system.checkState({ a: { sheet: 3 } })).toContain('names its sheet');
    expect(system.checkState({ a: { heading: 'north' } })).toContain('heading in radians');
    expect(system.checkState({})).toBeNull();
  });
});
