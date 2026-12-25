/**
 * The Scene view's sprites: at rest, playing, edited while they play, and at
 * the playhead of a timeline.
 */
import { describe, expect, it } from 'vitest';

import type { SpriteSheet, TimelineAsset } from '@thirdlight/project-model';
import type { AnimatorControllerLike } from '@thirdlight/runtime';
import { composeMat4 } from '@thirdlight/shared';

import { createFigures, FIGURE_HZ } from './figures';
import { SceneSprites, type SceneObject } from './scene-sprites';

/** Two pictures of `idle` (200 ms each) and four of `walk` (100 ms each), and a `wave` that ends. */
const sheet = (over: Partial<SpriteSheet> = {}): SpriteSheet => ({
  spriteSheetFormat: 1,
  sheetId: 'hero',
  name: 'Hero',
  pixelsPerMetre: 32,
  pages: [{ color: 'steps', size: [64, 64] }],
  frames: [['a', 0, 0, 0, 16, 24], ['b', 0, 16, 0, 16, 24], ['c', 0, 32, 0, 16, 24], ['d', 0, 48, 0, 16, 24]],
  animations: [
    { name: 'idle', loop: true, steps: [[200], [200]], directions: { front: ['a', 'b'] } },
    { name: 'walk', loop: true, steps: [[100], [100], [100], [100]], directions: { front: ['a', 'b', 'c', 'd'], right: ['b', 'c', 'd', 'a'] } },
    { name: 'wave', steps: [[100], [100]], directions: { front: ['c', 'd'] } },
  ],
  ...over,
});

const MOVES: AnimatorControllerLike = {
  controllerId: 'moves',
  parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'hail', type: 'trigger' }],
  states: [
    { id: 'stand', name: 'Stand', motion: { kind: 'sprite', animation: 'idle' }, speed: 1, loop: true },
    { id: 'go', name: 'Go', motion: { kind: 'sprite', animation: 'walk' }, speed: 1, loop: true },
    { id: 'hail', name: 'Hail', motion: { kind: 'sprite', animation: 'wave' }, speed: 1, loop: false },
  ],
  transitions: [
    { from: 'stand', to: 'go', conditions: [{ parameter: 'speed', op: 'greater', value: 0.5 }], duration: 0 },
    { from: 'go', to: 'stand', conditions: [{ parameter: 'speed', op: 'less', value: 0.5 }], duration: 0 },
    { from: '*', to: 'hail', conditions: [{ parameter: 'hail', op: 'trigger' }], duration: 0 },
    { from: 'hail', to: 'stand', conditions: [], duration: 0, exitTime: 1 },
  ],
  entry: 'stand',
  events: [],
};

interface Placed extends SceneObject {
  readonly at?: readonly [number, number, number];
  /** Turned about Y, degrees. */
  readonly turned?: number;
}
const figure = (id: string, sprite: Record<string, unknown> = {}, more: Partial<Placed> & { animator?: unknown } = {}): Placed => {
  const { animator, components, ...rest } = more;
  return { id, ...rest, components: { ...components, sprite: { sheet: 'hero', ...sprite }, ...(animator !== undefined ? { animator } : {}) } };
};
const thing = (id: string, more: Partial<Placed> = {}): Placed => ({ id, components: {}, ...more });

/** A view of these objects, and what tells it of changes. */
function view(...objects: Placed[]) {
  const all = new Map(objects.map((o) => [o.id, o]));
  const sheets = new Map([['hero', sheet()]]);
  const hidden = new Set<string>();
  const sprites = new SceneSprites({
    sheet: (id) => sheets.get(id),
    hidden: () => hidden,
    object: (id) => all.get(id),
    worldMatrix: (id, out) => {
      const o = all.get(id);
      if (o === undefined) return false;
      const half = ((o.turned ?? 0) * Math.PI) / 360;
      composeMat4(out, o.at ?? [0, 0, 0], [0, Math.sin(half), 0, Math.cos(half)], [1, 1, 1]);
      return true;
    },
  });
  for (const o of objects) sprites.put(o);
  let now = 1000;
  return {
    sprites,
    hidden,
    /** What a sprite shows: its animation (or frame) and step, and where it faces when that is said. */
    shows: (id: string): string => {
      const p = sprites.pictures().get(id);
      if (p === undefined) return 'nothing';
      const way = typeof p.direction === 'number' ? ` ${Math.round((p.direction * 180) / Math.PI)}°` : p.direction === 'object' ? '' : ` ${p.direction}`;
      return `${p.frame ?? p.animation ?? 'none'} ${p.step}${way}`;
    },
    put: (o: Placed): void => {
      all.set(o.id, o);
      sprites.put(o);
    },
    drop: (id: string): void => {
      all.delete(id);
      sprites.drop(id);
    },
    /** The sheet as edited (undefined: deleted), told to every object as the view does. */
    edit: (next: SpriteSheet | undefined): void => {
      if (next === undefined) sheets.delete('hero');
      else sheets.set('hero', next);
      for (const o of all.values()) sprites.put(o);
    },
    /** Frames of 20 ms for so long. */
    wait: (ms: number): boolean => {
      let busy = sprites.step(now);
      for (let t = 0; t < ms; t += 20) busy = sprites.step((now += 20));
      return busy;
    },
  };
}

const timeline = (tracks: TimelineAsset['tracks'], more: Partial<TimelineAsset> = {}): TimelineAsset => ({
  timelineId: 'intro',
  name: 'Intro',
  duration: 4,
  slots: [{ name: 'hero', entity: 'hero' }, { name: 'cart', entity: 'cart' }],
  tracks,
  ...more,
});
type Keys = TimelineAsset['tracks'][number]['keys'];
const track = (type: TimelineAsset['tracks'][number]['type'], target: string, ...keys: Keys): TimelineAsset['tracks'][number] => ({ trackId: `${type}-${target}`, type, target, keys });

describe('at rest', () => {
  it('each shows what a game shows first', () => {
    const v = view(figure('plain'), figure('walker', { animation: 'walk', direction: 'left' }), figure('still', { frame: 'c' }), figure('moved', {}, { animator: { controller: 'moves' } }), thing('box'));
    v.sprites.set(false, [MOVES]);
    expect(['plain', 'walker', 'still', 'moved', 'box'].map(v.shows)).toEqual(['idle 0', 'walk 0 left', 'c 0', 'idle 0', 'nothing']);
    expect(v.wait(400)).toBe(false);
    expect(v.shows('walker')).toBe('walk 0 left');
  });

  it('one whose sheet is not here shows none until it is', () => {
    const v = view(figure('hero', { animation: 'walk' }));
    v.edit(undefined);
    expect(v.shows('hero')).toBe('nothing');
    v.edit(sheet());
    expect(v.shows('hero')).toBe('walk 0');
    v.drop('hero');
    expect(v.shows('hero')).toBe('nothing');
  });
});

describe('playing', () => {
  it('goes on in real time, and starts over once it is switched off', () => {
    const v = view(figure('hero', { animation: 'walk' }), figure('off', { animation: 'walk' }), figure('sure', {}, { animator: { controller: 'moves', parameters: { speed: 1 } } }));
    v.hidden.add('off');
    v.sprites.set(true, [MOVES]);
    expect(v.wait(260)).toBe(true);
    // The animator took a step to leave its entry state.
    expect(['hero', 'off', 'sure'].map(v.shows)).toEqual(['walk 2', 'walk 0', 'walk 2']);
    v.sprites.set(false, [MOVES]);
    expect(v.shows('hero')).toBe('walk 0');
    expect(view(thing('box')).wait(40)).toBe(false);
  });

  it('is not started over by another colour, by an edit of its sheet or by another object', () => {
    const v = view(figure('hero', { animation: 'walk' }));
    v.sprites.set(true, []);
    v.wait(260);
    v.put(figure('hero', { animation: 'walk', tint: '#ff0000' }));
    v.put(figure('other'));
    expect(v.shows('hero')).toBe('walk 2');
    v.edit(sheet({ animations: sheet().animations.map((a) => (a.name === 'walk' ? { ...a, steps: [[100], [100], [500], [100]] } : a)) }));
    expect(v.shows('hero')).toBe('walk 2');
    v.wait(300);
    expect(v.shows('hero')).toBe('walk 2');
    v.put(figure('hero', { animation: 'wave' }));
    expect(v.shows('hero')).toBe('wave 0');
  });
});

describe('at the playhead of a timeline', () => {
  it('a figure is where its keys and the time between them have it, forward and back', () => {
    const v = view(figure('hero'), figure('other', { animation: 'walk' }));
    const tl = timeline([track('sprite', 'hero', { time: 0.5, animation: 'walk', direction: 'right' }, { time: 1, animation: 'wave' }, { time: 2, frame: 'd' })]);
    const at = (t: number): string => (v.sprites.look(tl, t), v.shows('hero'));
    expect([0, 0.3, 0.5, 0.75, 1.05, 1.5, 2.5, 9].map(at)).toEqual(['idle 0', 'idle 1', 'walk 0 right', 'walk 2 right', 'wave 0 right', 'wave 1 right', 'd 1 right', 'd 1 right']);
    expect(at(0.75)).toBe('walk 2 right');
    expect(v.shows('other')).toBe('walk 0');
    v.sprites.look(null);
    expect(v.shows('hero')).toBe('idle 0');
    const muted = timeline(tl.tracks.map((t) => ({ ...t, muted: true })));
    v.sprites.look(muted, 0.75);
    expect(v.shows('hero')).toBe('idle 0');
  });

  it('one that faces where it goes is turned by the tracks that move it or what it stands on', () => {
    const goes = { animation: 'walk', direction: 'movement' };
    const v = view(figure('hero', goes), thing('cart'), figure('rider', goes, { parentId: 'cart' }), thing('stage', { turned: 90 }), figure('walker', goes));
    const right: Keys = [{ time: 0, position: [0, 0, 0] }, { time: 1, position: [2, 0, 0], easing: 'linear' }, { time: 2, position: [2, 0, 0], easing: 'linear' }];
    const tl = timeline([track('transform', 'hero', ...right), track('transform', 'cart', { time: 0, position: [0, 0, 0] }, { time: 4, position: [0, 0, -4], easing: 'linear' })]);
    v.sprites.look(tl, 0.55);
    expect(['hero', 'rider', 'walker'].map(v.shows)).toEqual(['walk 1 90°', 'walk 1 180°', 'walk 0']);
    // It has stopped, and still faces that way.
    v.sprites.look(tl, 1.9);
    expect(v.shows('hero')).toBe('walk 3 90°');
    // On something turned a quarter, its own right is the world's back.
    v.put(figure('hero', goes, { parentId: 'stage' }));
    expect(v.shows('hero')).toBe('walk 3 180°');
  });

  it("an animator hears its track's keys, and a player character's how fast its object goes", () => {
    const animator = { controller: 'moves' };
    const v = view(figure('hero', {}, { animator }), thing('cart', { components: { controller: {} } }), thing('body', { parentId: 'cart' }), figure('driver', {}, { parentId: 'body', animator }));
    v.sprites.set(false, [MOVES]);
    const tl = timeline([
      track('animator', 'hero', { time: 1, kind: 'set', name: 'speed', value: 1 }, { time: 2, kind: 'trigger', name: 'hail' }),
      track('character', 'cart', { time: 0, position: [0, 0, 0], mode: 'teleport' }, { time: 1, position: [3, 0, 0], mode: 'walk' }, { time: 2, position: [3, 0, 0], mode: 'teleport' }),
    ]);
    const at = (t: number): string[] => (v.sprites.look(tl, t), ['hero', 'driver'].map(v.shows));
    expect(at(0.9)).toEqual(['idle 0', 'idle 0']);
    expect(at(1.15)).toEqual(['walk 1', 'walk 1']);
    expect(at(2.05)).toEqual(['wave 0', 'idle 0']);
  });

  it('it follows edits of the timeline, of the objects and of the sheet', () => {
    const v = view(figure('hero'));
    const at = (keys: Keys): string => (v.sprites.look(timeline([track('sprite', 'hero', ...keys)]), 1.15), v.shows('hero'));
    expect(at([{ time: 1, animation: 'walk' }])).toBe('walk 1');
    expect(at([{ time: 0.8, animation: 'walk' }])).toBe('walk 3');
    v.edit(sheet({ animations: sheet().animations.map((a) => (a.name === 'walk' ? { ...a, steps: [[400], [100], [100], [100]] } : a)) }));
    expect(v.shows('hero')).toBe('walk 0');
    v.put(figure('hero', { direction: 'back' }));
    expect(v.shows('hero')).toBe('walk 0 back');
    v.drop('hero');
    expect(v.shows('hero')).toBe('nothing');
  });
});

it('figures step as often as a game whose project says nothing else', () => {
  const f = createFigures([], [sheet()]);
  f.add([figure('hero', { animation: 'walk' })] as never);
  const shown = (): number => f.sprites.pictures.get('hero')!.step;
  // The first step shows the first picture: a tenth of a second later it is the second.
  for (let i = 0; i < FIGURE_HZ / 10; i += 1) f.step();
  const before = shown();
  f.step();
  expect([FIGURE_HZ, before, shown()]).toEqual([120, 0, 1]);
});
