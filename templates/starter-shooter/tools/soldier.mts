/**
 * The player's own body: how it stands, goes, leans and holds the weapon
 * that is out. In the first person it is seen by its shadow alone; with any
 * other camera it is the player.
 */
import { join } from 'node:path';

import { BodyRig } from '../../starter-climb/tools/body.mts';
import { skeletonOf } from '../../starter-climb/tools/clip-file.mts';
import { about, add, rotate, turns } from '../../starter-motion/tools/math.mts';
import { SCENE, type Command } from './commands.mts';
import { CRAWLED_SPEED, CROUCHED_SPEED, WEAPON_HAND, bonesOf, inHand, type Hung } from './figure.mts';
import { START } from './level.mts';
import { UPPER, after, go, going, is, once, state, type Clips, type Json } from './states.mts';

/** The `stance` an animator hears of. */
const STANDING = 0;
const CROUCHED = 1;
const LYING = 2;

export function bodyAnimator(clip: Clips): Command {
  const leaning = (name: string): Json => ({ kind: 'blend1d', parameter: 'lean', children: [[-1, `${name} left`], [0, name], [1, `${name} right`]].map(([threshold, n]) => ({ threshold, clip: clip(String(n)) })) });
  const stance = (value: number, op: 'equals' | 'notEquals' = 'equals'): Json => ({ parameter: 'stance', op, value });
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
          state('ground', 'On foot', going(clip, 'speed', [0, 'Idle'], [1.5, 'Walk'], [4, 'Run']), [320, 40]),
          state('air', 'In the air', once(clip, 'Airborne'), [560, 40]),
          state('crouched', 'Crouched', going(clip, 'speed', [0, 'Crouch'], [CROUCHED_SPEED, 'Crouch walk']), [320, 180]),
          state('lying', 'Lying down', going(clip, 'speed', [0, 'Prone'], [CRAWLED_SPEED, 'Crawl']), [560, 180]),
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
            state('reload', 'Reload', once(clip, 'Reload'), [800, 40], false), state('strike', 'Strike', once(clip, 'Strike'), [800, 110], false), state('stab', 'Stab', once(clip, 'Stab'), [800, 180], false),
            // Lying down the whole body holds the weapon.
            state('lying-hands', 'As the body lies', { kind: 'empty' }, [320, 320]),
          ],
          transitions: [
            go('*', 'lying-hands', 0.3, stance(LYING)),
            go('lying-hands', 'pistol', 0.3, stance(LYING, 'notEquals'), is('short', true)), go('lying-hands', 'carry', 0.3, stance(LYING, 'notEquals')),
            go('carry', 'pistol', 0.25, is('short', true)), go('carry', 'aim', 0.16, is('aiming', true)), go('aim', 'pistol', 0.25, is('short', true)), go('aim', 'carry', 0.3, is('aiming', false)),
            go('pistol', 'carry', 0.25, is('short', false)), go('pistol', 'pistol-aim', 0.14, is('aiming', true)), go('pistol-aim', 'carry', 0.25, is('short', false)), go('pistol-aim', 'pistol', 0.3, is('aiming', false)),
            ...['reload', 'strike', 'stab'].flatMap((from) => [after(from, 'pistol', is('short', true)), after(from, 'carry', is('short', false))]),
          ],
        }],
      },
    },
  };
}

/** The back and the head go up and down with the view. */
export const LOOKS = { chest: { bone: 'chest', yaw: 0, pitch: 35 }, head: { bone: 'head', yaw: 0, pitch: 25 }, turnSpeed: 720 };

const DOWN = about([1, 0, 0], Math.PI / 2);
/** Short weapons, as the Scene view shows them: at the belt. */
const AT_THE_BELT: Readonly<Record<string, Hung>> = { pistol: { at: [-0.19, 0.01, 0.02], turn: DOWN }, knife: { at: [0.18, 0.06, 0.03], turn: DOWN } };

export const rigOf = (root: string): BodyRig => new BodyRig(skeletonOf(join(root, 'assets', 'Character.glb')));
export const short = (values: readonly number[]): number[] => values.map((v) => Math.round(v * 1e5) / 1e5);
/** Where a weapon rides on the hand, and where that is from the character's object at rest: the Scene view shows an object where it is by itself. */
export function held(rig: BodyRig): { readonly on: Hung; readonly seen: Hung } {
  const on = inHand(rig);
  const hand = bonesOf(rig).get(WEAPON_HAND)!;
  return { on, seen: { at: add(hand.at, rotate(hand.turn, on.at)), turn: turns(hand.turn, on.turn) } };
}

/** The weapons in the body's hand, `carried-<weapon>`; each weapon's script shows its own while it is out. */
export function carried(root: string, weapons: readonly { readonly id: string; readonly name: string }[]): Command[] {
  const { on: { at, turn }, seen: inTheHand } = held(rigOf(root));
  return weapons.map(({ id, name }) => {
    const seen = AT_THE_BELT[id] ?? inTheHand;
    return {
      op: 'createEntity',
      args: {
        sceneId: SCENE, kind: 'model', name: `${name} on the body`, parentId: '$ref:weapons', model: { asset: { assetId: `${id}-carried` } }, transform: { position: short(add(START, seen.at)), rotation: seen.turn },
        components: { socketAttach: { target: '$ref:player', node: WEAPON_HAND, position: short(at), rotation: turn } },
      },
      ref: `carried-${id}`,
    };
  });
}
