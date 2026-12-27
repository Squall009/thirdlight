/**
 * What the player carries: the rifle, the pistol and the knife, each an
 * object held in the view with the clips of its hands and the numbers that
 * make it what it is, and the same again on the player's own body.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { AnimatorClipRef } from '@thirdlight/project-model';

import { clipsOf } from '../../starter-motion/tools/pieces.mts';
import { SCENE, folder, object, script, type Command } from './commands.mts';
import { START } from './level.mts';
import { CHARACTER, GUARDS, MOVEMENTS, bodyAnimator, carried } from './soldier.mts';
import { clipsBy } from './states.mts';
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
  /** The same in few triangles, for the hand of the player's body. */
  readonly carried: string;
  readonly hip: readonly number[];
  readonly moments: readonly Moment[];
  readonly values: Readonly<Record<string, unknown>>;
}
/** How wide the view is that a held weapon is drawn with: less than the game's, so that it is not stretched. */
const HELD_VIEW = 50;

const WEAPONS: readonly Weapon[] = [
  {
    id: 'rifle', name: 'Rifle', carried: 'guard-rifle', hip: [0.125, -0.138, 0.37],
    moments: [['Reload', 0.42, 'magazineOut'], ['Reload', 1.2, 'magazineIn'], ['ReloadEmpty', 0.42, 'magazineOut'], ['ReloadEmpty', 1.2, 'magazineIn'], ['ReloadEmpty', 1.76, 'bolt'], ['Strike', 0.19, 'lands']],
    values: { title: 'Rifle', slot: 1, works: 'automatic', muzzle: MUZZLES.rifle, pull: 0.5, shake: 0.45 },
  },
  {
    id: 'pistol', name: 'Pistol', carried: 'pistol-carried', hip: [0.09, -0.1, 0.42],
    moments: [['Reload', 0.1, 'magazineOut'], ['Reload', 0.96, 'magazineIn'], ['ReloadEmpty', 0.1, 'magazineOut'], ['ReloadEmpty', 0.96, 'magazineIn'], ['ReloadEmpty', 1.22, 'bolt'], ['Strike', 0.19, 'lands']],
    values: {
      title: 'Pistol', slot: 2, works: 'single', muzzle: MUZZLES.pistol, port: [0.012, 0.035, 0.03], damage: 30, rate: 420, range: 80, magazine: 15, spare: 45,
      aim_place: [0, -0.0515, 0.36], aim_time: 0.15, aim_view: 48, spread_hip: 1.1, spread_aimed: 0.12, spread_moving: 1.1, spread_shot: 0.9, spread_most: 4, kick: 1.3, climb: 0.35, drift: 0.4,
      strike_damage: 45, strike_reach: 1.6, shot_sound: 'pistol-shot', bolt_sound: 'slide', pull: 0.8, shake: 0.7,
    },
  },
  {
    id: 'knife', name: 'Knife', carried: 'knife-carried', hip: [0.12, -0.12, 0.3],
    moments: [['Strike', 0.16, 'lands'], ['StrikeBack', 0.16, 'lands']],
    values: { title: 'Knife', slot: 3, works: 'blade', magazine: 1, spare: 0, strike_damage: 75, strike_reach: 1.9, strike_sound: 'strike-blade', pull: 0, shake: 0.4 },
  },
];

/** The player's clips and the weapons', read from the files of the Guards pack and from those `build-assets.mts` made. */
export function animators(root: string): Command[] {
  const read = (id: string, ...path: readonly string[]): Map<string, AnimatorClipRef> => clipsOf(id, readFileSync(join(...path)));
  return [
    bodyAnimator(clipsBy(read(CHARACTER, GUARDS, 'Character.glb'), read(MOVEMENTS, GUARDS, 'movements.glb'))),
    ...WEAPONS.map((w) => hands(w.id, w.name, read(w.id, root, 'setup', 'assets', `${w.id}.glb`), w.moments)),
  ];
}

/** The weapons in the player's hands. Its script shows the one that is out. */
export const loadout = (): Command[] => [
  folder('Weapons', 'weapons'),
  ...carried(WEAPONS),
  ...WEAPONS.flatMap((w): Command[] => [
    {
      op: 'createEntity',
      args: {
        sceneId: SCENE, kind: 'model', name: w.name, parentId: '$ref:weapons', model: { asset: { assetId: w.id } }, transform: { position: [START[0], 1.6, START[2]] },
        components: { animator: { controller: w.id }, viewAttach: { camera: '$ref:eyes', position: w.hip, fovY: HELD_VIEW } },
      },
      ref: w.id,
    },
    script(w.id, 'weapon', { player: '$ref:player', eyes: '$ref:eyes', carried: `$ref:carried-${w.id}`, ...w.values }),
  ]),
  object('Arms', [START[0], 1, START[2]], {}, { ref: 'arms', parent: 'weapons' }),
  script('arms', 'arms', { first: 1, slots: WEAPONS.length }),
  object('Cover', [START[0], 1, START[2]], {}, { ref: 'cover', parent: 'weapons' }),
  script('cover', 'cover', { player: '$ref:player', eyes: '$ref:eyes' }),
  object('Surfaces', [START[0], 1, START[2]], {}, { ref: 'surfaces', parent: 'weapons' }),
  script('surfaces', 'surfaces'),
];
