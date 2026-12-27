/**
 * How somebody with a rifle moves: a guard, an ally, or a player. The legs go
 * the way they are taken, the hands carry, aim, fire and reload over that.
 * The scripts say `aiming`, `low` (on one knee) and `down`, and start what
 * the hands do by the names of the states; the rest an animator is told by
 * itself.
 */
import { ASIDE_SPEED, BACK_SPEED, CRAWLED_SPEED, CROUCHED_SPEED } from '../../../templates/starter-shooter/tools/figure.mts';
import { UPPER, after, go, going, is, once, over, state, under, type Clips, type Json } from '../../../templates/starter-shooter/tools/states.mts';
import type { Command } from '../../../templates/starter-motion/tools/pieces.mts';

/** Faster to a side than this, it steps sideways (m/s); slower than that, no longer. */
const [ASIDE, AHEAD] = [0.7, 0.35];
/** Faster ahead or back than this, its feet go that way. */
const ON = 1.1;
/** Whoever goes this fast has got up. */
const GOES = 0.5;
/** Going up or down as fast as this, somebody off the ground is seen to be: not at every kerb. */
const [LEAPS, FALLS] = [1.5, -2.5];

/** A player's `stance`. */
const [STANDING, CROUCHED, LYING] = [0, 1, 2];
const stance = (value: number, op: 'equals' | 'notEquals' = 'equals'): Json => ({ parameter: 'stance', op, value });

export function figureAnimator(clip: Clips): Command {
  const hands = (id: string, name: string, clipName: string, position: readonly [number, number], loop = true): Json => state(id, name, once(clip, clipName), position, loop);
  const number = (name: string): Json => ({ name, type: 'float', default: 0 });
  const yes = (name: string, by = false): Json => ({ name, type: 'bool', default: by });
  const upright = ['ground', 'aside'];
  return {
    op: 'setAnimator',
    args: {
      controller: {
        controllerId: 'guard-figure', name: 'Somebody with a rifle',
        parameters: [number('speed'), number('velocityX'), number('velocityY'), number('velocityZ'), yes('grounded', true), { name: 'stance', type: 'int', default: STANDING }, yes('low'), yes('aiming'), yes('down')],
        entry: 'ground',
        states: [
          state('ground', 'Ahead and back', going(clip, 'velocityZ', [-BACK_SPEED, 'Step back'], [0, 'Idle'], [1.5, 'Walk'], [4, 'Run']), [320, 40]),
          state('aside', 'To a side', going(clip, 'velocityX', [-ASIDE_SPEED, 'Step left'], [0, 'Idle'], [ASIDE_SPEED, 'Step right']), [560, 40]),
          state('low', 'On one knee', going(clip, 'speed', [0, 'Crouch'], [CROUCHED_SPEED, 'Crouch walk']), [320, 180]),
          state('lying', 'Lying down', going(clip, 'speed', [0, 'Prone'], [CRAWLED_SPEED, 'Crawl']), [80, 180]),
          state('air', 'In the air', once(clip, 'Airborne'), [560, 180]),
          state('down', 'Shut down', once(clip, 'Shut down'), [800, 40], false),
          state('up', 'Starts up', once(clip, 'Start up'), [800, 180], false),
        ],
        transitions: [
          go('*', 'down', 0.12, is('down', true)),
          go('down', 'up', 0.1, is('down', false)), after('up', 'ground'), go('up', 'ground', 0.25, over('speed', GOES)),
          ...upright.flatMap((from) => [
            go(from, 'air', 0.15, is('grounded', false), over('velocityY', LEAPS)), go(from, 'air', 0.15, is('grounded', false), under('velocityY', FALLS)),
            go(from, 'low', 0.28, is('low', true)), go(from, 'low', 0.28, stance(CROUCHED)), go(from, 'lying', 0.4, stance(LYING)),
          ]),
          go('air', 'ground', 0.15, is('grounded', true)),
          go('low', 'ground', 0.26, is('low', false), stance(STANDING)), go('low', 'lying', 0.4, stance(LYING)),
          go('lying', 'low', 0.4, stance(CROUCHED)), go('lying', 'ground', 0.4, stance(STANDING)),
          go('ground', 'aside', 0.16, over('velocityX', ASIDE), under('velocityZ', ON), over('velocityZ', -ON)), go('ground', 'aside', 0.16, under('velocityX', -ASIDE), under('velocityZ', ON), over('velocityZ', -ON)),
          go('aside', 'ground', 0.18, under('velocityX', AHEAD), over('velocityX', -AHEAD)), go('aside', 'ground', 0.18, over('velocityZ', ON)), go('aside', 'ground', 0.18, under('velocityZ', -ON)),
        ],
        events: [],
        layers: [{
          name: 'Hands', mask: UPPER, weight: 1, entry: 'carry',
          states: [
            hands('carry', 'Carry', 'Carry', [320, 40]), hands('aim', 'Aim', 'Aim', [560, 40]),
            // The scripts play these by name.
            hands('fire', 'Fire', 'Fire', [800, 40], false), hands('hit', 'Hit', 'Hit', [800, 110], false), hands('reload', 'Reload', 'Reload', [800, 180], false), hands('strike', 'Strike', 'Strike', [800, 250], false),
            // The whole body falls, and lies.
            state('falls', 'As the body falls', { kind: 'empty' }, [320, 250]), state('lies', 'As the body lies', { kind: 'empty' }, [80, 180]),
            hands('starts', 'As it starts up', 'Start up', [560, 250], false),
          ],
          transitions: [
            go('*', 'falls', 0.12, is('down', true)), go('*', 'lies', 0.3, stance(LYING), is('down', false)),
            go('falls', 'starts', 0.1, is('down', false)), after('starts', 'carry'), go('starts', 'carry', 0.25, over('speed', GOES)),
            go('lies', 'carry', 0.3, stance(LYING, 'notEquals')),
            go('carry', 'aim', 0.2, is('aiming', true)), go('aim', 'carry', 0.3, is('aiming', false)),
            ...['fire', 'hit', 'reload', 'strike'].flatMap((from) => [after(from, 'aim', is('aiming', true)), after(from, 'carry', is('aiming', false))]),
          ],
        }],
      },
    },
  };
}
