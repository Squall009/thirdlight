/**
 * The player's own body: how it stands, goes, leans and holds the weapon
 * that is out. In the first person it is seen by its shadow alone; with any
 * other camera it is the player.
 */
import { join } from 'node:path';

import type { AnimatorClipRef } from '@thirdlight/project-model';

import { BodyRig } from '../../starter-climb/tools/body.mts';
import { skeletonOf } from '../../starter-climb/tools/clip-file.mts';
import { SCENE, type Command } from './commands.mts';
import { CRAWLED_SPEED, CROUCHED_SPEED, WEAPON_HAND, inHand } from './figure.mts';
import { START } from './level.mts';

/** The bones over the hips: what the hands do goes on over how the legs go. */
const UPPER = ['spine', 'chest', 'neck', 'head', ...['L', 'R'].flatMap((side) => ['shoulder', 'upperarm', 'lowerarm', 'hand'].map((bone) => `${bone}_${side}`))];
/** The `stance` an animator hears of. */
const STANDING = 0;
const CROUCHED = 1;
const LYING = 2;

type Json = Record<string, unknown>;
type Clips = (name: string) => AnimatorClipRef;

/** The clips the body plays: the character's own, and the ones made for it with a weapon. */
export const clipsBy = (...files: readonly ReadonlyMap<string, AnimatorClipRef>[]): Clips => (name) => {
  const found = files.map((f) => f.get(name)).find((c) => c !== undefined);
  if (found === undefined) throw new Error(`no clip "${name}"`);
  return found;
};

export function bodyAnimator(clip: Clips): Command {
  const state = (id: string, name: string, motion: Json, position: readonly [number, number], loop = true): Json => ({ id, name, motion, speed: 1, loop, position });
  const going = (...at: readonly (readonly [speed: number, clip: string])[]): Json => ({ kind: 'blend1d', parameter: 'speed', children: at.map(([speed, name]) => ({ threshold: speed, clip: clip(name), speed })) });
  const leaning = (name: string): Json => ({ kind: 'blend1d', parameter: 'lean', children: [[-1, `${name} left`], [0, name], [1, `${name} right`]].map(([threshold, n]) => ({ threshold, clip: clip(String(n)) })) });
  const once = (name: string): Json => ({ kind: 'clip', clip: clip(name) });
  const is = (parameter: string, value: boolean): Json => ({ parameter, op: value ? 'true' : 'false' });
  const stance = (value: number, op: 'equals' | 'notEquals' = 'equals'): Json => ({ parameter: 'stance', op, value });
  const go = (from: string, to: string, duration: number, ...conditions: Json[]): Json => ({ from, to, conditions, duration });
  /** At the end of a movement, back to how a long weapon or a short one is held. */
  const back = (from: string, to: string, ...conditions: Json[]): Json => ({ ...go(from, to, 0.12, ...conditions), exitTime: 0.95 });
  return {
    op: 'setAnimator',
    args: {
      controller: {
        controllerId: 'player', name: 'Player',
        parameters: [
          { name: 'speed', type: 'float', default: 0 }, { name: 'grounded', type: 'bool', default: true }, { name: 'stance', type: 'int', default: STANDING },
          { name: 'lean', type: 'float', default: 0 }, { name: 'aiming', type: 'bool', default: false }, { name: 'short', type: 'bool', default: false },
        ],
        entry: 'ground',
        states: [
          state('ground', 'On foot', going([0, 'Idle'], [1.5, 'Walk'], [4, 'Run']), [320, 40]),
          state('air', 'In the air', once('Airborne'), [560, 40]),
          state('crouched', 'Crouched', going([0, 'Crouch'], [CROUCHED_SPEED, 'Crouch walk']), [320, 180]),
          state('lying', 'Lying down', going([0, 'Prone'], [CRAWLED_SPEED, 'Crawl']), [560, 180]),
        ],
        transitions: [
          go('*', 'ground', 0.22, stance(STANDING), is('grounded', true)), go('*', 'air', 0.15, stance(STANDING), is('grounded', false)),
          go('*', 'crouched', 0.22, stance(CROUCHED)), go('*', 'lying', 0.4, stance(LYING)),
        ],
        events: [],
        layers: [{
          name: 'Hands', mask: UPPER, weight: 1, entry: 'carry',
          states: [
            state('carry', 'Carry', leaning('Carry'), [320, 40]), state('aim', 'Aim', leaning('Aim'), [560, 40]),
            state('pistol', 'Short weapon', leaning('Pistol'), [320, 180]), state('pistol-aim', 'Short weapon, aimed', leaning('Pistol aim'), [560, 180]),
            // The weapon's script plays these three by name.
            state('reload', 'Reload', once('Reload'), [800, 40], false), state('strike', 'Strike', once('Strike'), [800, 110], false), state('stab', 'Stab', once('Stab'), [800, 180], false),
            // Lying down the whole body holds the weapon.
            state('lying-hands', 'As the body lies', { kind: 'empty' }, [320, 320]),
          ],
          transitions: [
            go('*', 'lying-hands', 0.3, stance(LYING)),
            go('lying-hands', 'pistol', 0.3, stance(LYING, 'notEquals'), is('short', true)), go('lying-hands', 'carry', 0.3, stance(LYING, 'notEquals')),
            go('carry', 'pistol', 0.25, is('short', true)), go('carry', 'aim', 0.16, is('aiming', true)), go('aim', 'pistol', 0.25, is('short', true)), go('aim', 'carry', 0.3, is('aiming', false)),
            go('pistol', 'carry', 0.25, is('short', false)), go('pistol', 'pistol-aim', 0.14, is('aiming', true)), go('pistol-aim', 'carry', 0.25, is('short', false)), go('pistol-aim', 'pistol', 0.3, is('aiming', false)),
            ...['reload', 'strike', 'stab'].flatMap((from) => [back(from, 'pistol', is('short', true)), back(from, 'carry', is('short', false))]),
          ],
        }],
      },
    },
  };
}

/** The back and the head go up and down with the view. */
export const LOOKS = { chest: { bone: 'chest', yaw: 0, pitch: 35 }, head: { bone: 'head', yaw: 0, pitch: 25 }, turnSpeed: 720 };

/** The weapons in the body's hand, `carried-<weapon>`; each weapon's script shows its own while it is out. */
export function carried(root: string, weapons: readonly { readonly id: string; readonly name: string }[]): Command[] {
  const { at, turn } = inHand(new BodyRig(skeletonOf(join(root, 'assets', 'Character.glb'))));
  const short = (values: readonly number[]): number[] => values.map((v) => Math.round(v * 1e5) / 1e5);
  return weapons.map(({ id, name }) => ({
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name: `${name} on the body`, parentId: '$ref:weapons', model: { asset: { assetId: `${id}-carried` } }, transform: { position: START },
      components: { socketAttach: { target: '$ref:player', node: WEAPON_HAND, position: short(at), rotation: turn } },
    },
    ref: `carried-${id}`,
  }));
}
