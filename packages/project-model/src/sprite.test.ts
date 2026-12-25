/** The `sprite` component: what it refuses, its stored form, and the lines about sheets that lack what objects show. */
import { describe, expect, it } from 'vitest';

import type { ModelErrorV2 } from './errors';
import { canonicalSprite, validateSpriteComponent, type SpriteComponent } from './sprite';
import type { SpriteSheet } from './sprite-sheet';
import { spriteUseProblems } from './sprite-sheet-check';

const problems = (v: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validateSpriteComponent(v, '/sprite', errors);
  return errors.map((e) => e.path!);
};

const SHEET: SpriteSheet = {
  spriteSheetFormat: 1,
  sheetId: 'hero',
  name: 'Hero',
  pixelsPerMetre: 32,
  pages: [{ color: 'hero-a', size: [64, 64] }],
  frames: [['hero-0', 0, 0, 0, 16, 32], ['hero-1', 0, 16, 0, 16, 32]],
  animations: [{ name: 'Idle', loop: true, steps: [[200], [200]], directions: { front: ['hero-0', 'hero-1'] } }],
};

describe('the sprite component', () => {
  it('needs a sheet, and shows an animation or one frame', () => {
    expect(problems({ sheet: 'hero' })).toEqual([]);
    expect(problems({ sheet: 'hero', frame: 'hero-0', direction: 'back-left', facing: 'fixed' })).toEqual([]);
    // A frame has the name its sheet gives it: a drawing program's, say.
    expect(problems({ sheet: 'hero', frame: 'Walk 01.png' })).toEqual([]);
    expect(problems({ sheet: 'hero', frame: '' })).toEqual(['/sprite/frame']);
    expect(problems({})).toEqual(['/sprite/sheet']);
    expect(problems({ sheet: 'Not an id' })).toEqual(['/sprite/sheet']);
    expect(problems({ sheet: 'hero', animation: 'Idle', frame: 'hero-0' })).toEqual(['/sprite/frame']);
    expect(problems({ sheet: 'hero', direction: 'up', facing: 'sideways', randomStart: false, paletteRow: 1.5, sheets: 1 })).toEqual(['/sprite/sheets', '/sprite/randomStart', '/sprite/direction', '/sprite/facing', '/sprite/paletteRow']);
  });

  it('is stored in one order with colours in lower case, and only what was set', () => {
    const c = canonicalSprite({ lightLayers: 3, tint: '#FF8800', sheet: 'hero', speed: 1 } as SpriteComponent);
    expect(JSON.stringify(c)).toBe('{"sheet":"hero","speed":1,"tint":"#ff8800","lightLayers":3}');
  });
});

describe('what objects show and their sheet lacks', () => {
  const guard = (id: string, sprite: Partial<SpriteComponent>, name?: string): unknown => ({ id, ...(name !== undefined ? { name } : {}), components: { sprite: { sheet: 'hero', ...sprite } } });
  const scene = (sceneId: string, entities: unknown[]): unknown => ({ sceneId, entities });

  it('is one line a name, with the first object that asks for it', () => {
    const scenes = [scene('town', [guard('a', {}), guard('b', { animation: 'Walk' }, 'Guard'), guard('c', { animation: 'Walk' }), guard('d', { animation: 'Idle' })]), scene('cave', [guard('e', { animation: 'Walk' }), guard('f', { frame: 'hero-9' })])];
    expect(spriteUseProblems({ spriteSheets: [SHEET] }, scenes).map((p) => p.line)).toEqual([
      'Sprite sheet "Hero" (hero): it has no animation "Walk", which "Guard" in the scene "town" shows (and 2 more objects): name one the sheet has',
      'Sprite sheet "Hero" (hero): it has no frame "hero-9", which "f" in the scene "cave" shows: name one the sheet has',
    ]);
  });

  it('includes what the states of an animator and the keys of a timeline have an object show', () => {
    const state = (animation: string): unknown => ({ id: animation.toLowerCase(), name: animation, motion: { kind: 'sprite', animation }, speed: 1, loop: true });
    const animators = [{ controllerId: 'moves', name: 'Hero moves', parameters: [], states: [state('Idle'), state('Walk'), state('Dash')], transitions: [], entry: 'idle', events: [] }] as never;
    const timelines = [
      { timelineId: 'intro', name: 'Intro', duration: 2, slots: [{ name: 'hero', entity: 'a' }, { name: 'guest' }], tracks: [{ trackId: 's', type: 'sprite', target: 'hero', keys: [{ time: 0, animation: 'Bow' }, { time: 1, frame: 'hero-1' }, { time: 1.5, frame: 'hero-7' }] }, { trackId: 'g', type: 'sprite', target: 'guest', keys: [{ time: 0, animation: 'Wave' }] }] },
    ] as never;
    const mover = (id: string): unknown => ({ id, components: { sprite: { sheet: 'hero' }, animator: { controller: 'moves' } } });
    expect(spriteUseProblems({ spriteSheets: [SHEET], animators, timelines }, [scene('town', [mover('a'), mover('b')])]).map((p) => p.line)).toEqual([
      'Sprite sheet "Hero" (hero): it has no animation "Walk", which the animator "Hero moves" of "a" in the scene "town" shows (and 1 more object): name one the sheet has',
      'Sprite sheet "Hero" (hero): it has no animation "Dash", which the animator "Hero moves" of "a" in the scene "town" shows (and 1 more object): name one the sheet has',
      'Sprite sheet "Hero" (hero): it has no animation "Bow", which the timeline "Intro" with "a" in the scene "town" shows: name one the sheet has',
      'Sprite sheet "Hero" (hero): it has no frame "hero-7", which the timeline "Intro" with "a" in the scene "town" shows: name one the sheet has',
    ]);
  });

  it('counts the parts of prefabs, and what a linked copy changes in its part', () => {
    const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
    const prefabs = [{ prefabId: 'guard', displayName: 'Guard', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'root', components: { transform: T, sprite: { sheet: 'hero', animation: 'Idle' } } }] }];
    const copy = { id: 'copy', name: 'Captain', components: { transform: T, prefab: { prefabId: 'guard', overrides: [{ part: 'root', path: 'components/sprite/animation', value: 'Salute' }] } } };
    expect(spriteUseProblems({ spriteSheets: [SHEET], prefabs }, [scene('town', [copy])]).map((p) => p.line)).toEqual([
      'Sprite sheet "Hero" (hero): it has no animation "Salute", which "Captain" in the scene "town" shows: name one the sheet has',
    ]);
    const asked = [{ ...prefabs[0], entities: [{ localId: 'root', components: { transform: T, sprite: { sheet: 'hero', animation: 'Rest' } } }] }];
    expect(spriteUseProblems({ spriteSheets: [SHEET], prefabs: asked }, []).map((p) => p.line)).toEqual(['Sprite sheet "Hero" (hero): it has no animation "Rest", which "root" in the prefab "Guard" shows: name one the sheet has']);
  });
});
