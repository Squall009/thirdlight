/**
 * What the player carries: the rifle, the pistol and the knife, each an
 * object held in the view with the clips of its hands and the numbers that
 * make it what it is; and what is seen of the player's own body (its
 * shadow).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AnimatorClipRef } from '@thirdlight/project-model';

import { clipsOf } from '../../starter-motion/tools/pieces.mts';
import { SCENE, folder, object, script, type Command } from './commands.mts';
import { START } from './level.mts';
import { MUZZLES } from './weapons.mts';

/** Moments in the clips the weapon's script waits for: [clip, seconds, what happens]. */
type Moment = readonly [clip: string, time: number, name: string];

/** Every clip a state of its own: the script plays them by name. */
function hands(id: string, name: string, clips: ReadonlyMap<string, AnimatorClipRef>, moments: readonly Moment[]): Command {
  const all = [...clips.values()];
  return {
    op: 'setAnimator',
    args: {
      controller: {
        controllerId: id, name, parameters: [], entry: 'idle',
        states: all.map((clip, i) => ({ id: clip.clip.toLowerCase(), name: clip.clip, motion: { kind: 'clip', clip }, speed: 1, loop: clip.clip === 'Idle' || clip.clip === 'Empty', position: [(i % 4) * 220, Math.floor(i / 4) * 120] })),
        transitions: [],
        events: moments.map(([clip, time, event]) => ({ assetId: id, clip, time, name: event })),
      },
    },
  };
}

interface Weapon {
  readonly id: string;
  readonly name: string;
  readonly hip: readonly number[];
  readonly moments: readonly Moment[];
  readonly values: Readonly<Record<string, unknown>>;
}
/** How wide the view is that a held weapon is drawn with: less than the game's, so that it is not stretched. */
const HELD_VIEW = 50;

const WEAPONS: readonly Weapon[] = [
  {
    id: 'rifle', name: 'Rifle', hip: [0.115, -0.125, 0.33],
    moments: [['Reload', 0.42, 'magazineOut'], ['Reload', 1.2, 'magazineIn'], ['ReloadEmpty', 0.42, 'magazineOut'], ['ReloadEmpty', 1.2, 'magazineIn'], ['ReloadEmpty', 1.76, 'bolt'], ['Strike', 0.19, 'lands']],
    values: { title: 'Rifle', slot: 1, works: 'automatic', muzzle: MUZZLES.rifle },
  },
  {
    id: 'pistol', name: 'Pistol', hip: [0.09, -0.1, 0.42],
    moments: [['Reload', 0.1, 'magazineOut'], ['Reload', 0.96, 'magazineIn'], ['ReloadEmpty', 0.1, 'magazineOut'], ['ReloadEmpty', 0.96, 'magazineIn'], ['ReloadEmpty', 1.22, 'bolt'], ['Strike', 0.19, 'lands']],
    values: {
      title: 'Pistol', slot: 2, works: 'single', muzzle: MUZZLES.pistol, port: [0.012, 0.035, 0.03], damage: 30, rate: 420, range: 80, magazine: 15, spare: 45,
      aim_place: [0, -0.0515, 0.36], aim_time: 0.15, aim_view: 48, spread_hip: 1.1, spread_aimed: 0.12, spread_moving: 1.1, spread_shot: 0.9, spread_most: 4, kick: 1.3, climb: 0.35, drift: 0.4,
      strike_damage: 45, strike_reach: 1.6, shot_sound: 'pistol-shot', bolt_sound: 'slide',
    },
  },
  {
    id: 'knife', name: 'Knife', hip: [0.12, -0.12, 0.3],
    moments: [['Strike', 0.16, 'lands'], ['StrikeBack', 0.16, 'lands']],
    values: { title: 'Knife', slot: 3, works: 'blade', magazine: 1, spare: 0, strike_damage: 75, strike_reach: 1.9, strike_sound: 'strike-blade' },
  },
];

/** The weapons' and the player's clips, read from the files `build-assets.mts` made. */
export function animators(root: string): Command[] {
  const read = (id: string, path: string): Map<string, AnimatorClipRef> => clipsOf(id, readFileSync(join(root, path)));
  const body = read('starter-character', 'assets/Character.glb');
  const at = (threshold: number, name: string): Record<string, unknown> => ({ threshold, clip: body.get(name), speed: threshold });
  return [
    {
      op: 'setAnimator',
      args: {
        controller: {
          controllerId: 'player', name: 'Player', parameters: [{ name: 'speed', type: 'float', default: 0 }], entry: 'ground',
          states: [{ id: 'ground', name: 'On foot', motion: { kind: 'blend1d', parameter: 'speed', children: [at(0, 'Idle'), at(1.5, 'Walk'), at(4, 'Run')] }, speed: 1, loop: true, position: [0, 0] }],
          transitions: [], events: [],
        },
      },
    },
    ...WEAPONS.map((w) => hands(w.id, w.name, read(w.id, `setup/assets/${w.id}.glb`), w.moments)),
  ];
}

/** The weapons in the player's hands. Its script shows the one that is out. */
export const loadout = (): Command[] => [
  folder('Weapons', 'weapons'),
  ...WEAPONS.flatMap((w): Command[] => [
    {
      op: 'createEntity',
      args: {
        sceneId: SCENE, kind: 'model', name: w.name, parentId: '$ref:weapons', model: { asset: { assetId: w.id } }, transform: { position: [START[0], 1.6, START[2]] },
        components: { animator: { controller: w.id }, viewAttach: { camera: '$ref:eyes', position: w.hip, fovY: HELD_VIEW } },
      },
      ref: w.id,
    },
    script(w.id, 'weapon', { player: '$ref:player', eyes: '$ref:eyes', ...w.values }),
  ]),
  object('Arms', [START[0], 1, START[2]], {}, { ref: 'arms', parent: 'weapons' }),
  script('arms', 'arms', { first: 1, slots: WEAPONS.length }),
  object('Cover', [START[0], 1, START[2]], {}, { ref: 'cover', parent: 'weapons' }),
  script('cover', 'cover', { player: '$ref:player', eyes: '$ref:eyes' }),
  object('Surfaces', [START[0], 1, START[2]], {}, { ref: 'surfaces', parent: 'weapons' }),
  script('surfaces', 'surfaces'),
];
