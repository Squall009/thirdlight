/**
 * The guards of the last part: how one moves (its animator), what one is
 * made of (a prefab: the character with a vest, a helmet, a lit visor and a
 * rifle, that walks, sees and hears), and where they stand and walk their
 * rounds. Drag another out of the assets into the scene, and it fights along.
 */
import type { Vec3 } from '../../starter-motion/tools/math.mts';
import { SCENE, script, type Command } from './commands.mts';
import { ASIDE_SPEED, BACK_SPEED, CROUCHED_SPEED, WEAPON_HAND } from './figure.mts';
import { hangs } from './guard.mts';
import type { Piece } from './kit.mts';
import { DEPOT } from './level.mts';
import { held, rigOf, short } from './soldier.mts';
import { UPPER, after, go, going, is, once, over, state, under, type Clips, type Json } from './states.mts';
import { ammunition, copy, gate, prefab } from './things.mts';

/** Faster to a side than this, it steps sideways (m/s); slower than that, no longer. */
const [ASIDE, AHEAD] = [0.7, 0.35];
/** Faster ahead or back than this, its feet go that way. */
const ON = 1.1;

export function guardAnimator(clip: Clips): Command {
  const hands = (id: string, name: string, clipName: string, position: readonly [number, number], loop = true): Json => state(id, name, once(clip, clipName), position, loop);
  return {
    op: 'setAnimator',
    args: {
      controller: {
        controllerId: 'guard', name: 'Guard',
        parameters: [
          { name: 'speed', type: 'float', default: 0 }, { name: 'velocityX', type: 'float', default: 0 }, { name: 'velocityZ', type: 'float', default: 0 },
          { name: 'low', type: 'bool', default: false }, { name: 'aiming', type: 'bool', default: false }, { name: 'down', type: 'bool', default: false },
        ],
        entry: 'ground',
        states: [
          state('ground', 'Ahead and back', going(clip, 'velocityZ', [-BACK_SPEED, 'Step back'], [0, 'Idle'], [1.5, 'Walk'], [4, 'Run']), [320, 40]),
          state('aside', 'To a side', going(clip, 'velocityX', [-ASIDE_SPEED, 'Step left'], [0, 'Idle'], [ASIDE_SPEED, 'Step right']), [560, 40]),
          state('low', 'On one knee', going(clip, 'speed', [0, 'Crouch'], [CROUCHED_SPEED, 'Crouch walk']), [320, 180]),
          state('down', 'Shut down', once(clip, 'Shut down'), [560, 180], false),
        ],
        transitions: [
          go('*', 'down', 0.12, is('down', true)),
          go('ground', 'low', 0.28, is('low', true)), go('aside', 'low', 0.28, is('low', true)), go('low', 'ground', 0.26, is('low', false), is('down', false)),
          go('ground', 'aside', 0.16, over('velocityX', ASIDE), under('velocityZ', ON), over('velocityZ', -ON)), go('ground', 'aside', 0.16, under('velocityX', -ASIDE), under('velocityZ', ON), over('velocityZ', -ON)),
          go('aside', 'ground', 0.18, under('velocityX', AHEAD), over('velocityX', -AHEAD)), go('aside', 'ground', 0.18, over('velocityZ', ON)), go('aside', 'ground', 0.18, under('velocityZ', -ON)),
        ],
        events: [],
        layers: [{
          name: 'Hands', mask: UPPER, weight: 1, entry: 'carry',
          states: [
            hands('carry', 'Carry', 'Carry', [320, 40]), hands('aim', 'Aim', 'Aim', [560, 40]),
            // Its script plays these by name.
            hands('fire', 'Fire', 'Fire', [800, 40], false), hands('hit', 'Hit', 'Hit', [800, 110], false), hands('reload', 'Reload', 'Reload', [800, 180], false), hands('strike', 'Strike', 'Strike', [800, 250], false),
            state('none', 'As the body falls', { kind: 'empty' }, [320, 250]),
          ],
          transitions: [
            go('*', 'none', 0.12, is('down', true)),
            go('carry', 'aim', 0.2, is('aiming', true)), go('aim', 'carry', 0.3, is('aiming', false)),
            ...['fire', 'hit', 'reload', 'strike'].flatMap((from) => [after(from, 'aim', is('aiming', true)), after(from, 'carry', is('aiming', false))]),
          ],
        }],
      },
    },
  };
}

/** Its back and its head turn to what it looks at; the rifle goes with the back. */
const LOOKS = { chest: { bone: 'chest', yaw: 24, pitch: 35 }, head: { bone: 'head', yaw: 55, pitch: 25 }, turnSpeed: 420 };

/** One guard as a prefab. The parts it wears are made round the character at rest, so they stand where it does. */
function guard(root: string): Command[] {
  const rig = rigOf(root);
  const { vest, helmet } = hangs(rig);
  const { on, seen } = held(rig);
  const wears = (ref: string, name: string, assetId: string, at: Vec3, turn: readonly number[] | undefined, components: Record<string, unknown>, parent = 'guard'): Command => ({
    op: 'createEntity',
    args: { sceneId: SCENE, kind: 'model', name, parentId: `$ref:${parent}`, model: { asset: { assetId } }, transform: { position: short(at), ...(turn !== undefined ? { rotation: turn } : {}) }, components },
    ref,
  });
  const rides = (node: string, at: Vec3, rotation: readonly number[]): Record<string, unknown> => ({ socketAttach: { target: '$ref:guard', node, position: short(at), rotation } });
  return prefab('guard', 'Guard', 'guard', [
    {
      op: 'createEntity',
      args: {
        sceneId: SCENE, kind: 'model', name: 'Guard', tags: ['guard', 'metal'], model: { asset: { assetId: 'starter-character' } }, transform: { position: [0, 0, 0] },
        components: {
          animator: { controller: 'guard', lookAt: LOOKS },
          characterBody: { weight: 95, returns: false },
          walker: { speed: 1.35, acceleration: 9, turnSpeed: 480 },
          // Somebody who creeps up gets within reach of a strike before it feels them.
          senses: { sight: 34, angle: 150, near: 0.9, notices: 0.5, remembers: 30 },
        },
      },
      ref: 'guard',
    },
    wears('guard-vest', 'Vest', 'kit-guard-vest', [0, 0, 0], undefined, rides(vest.bone, vest.at, vest.turn)),
    wears('guard-helmet', 'Helmet', 'kit-guard-helmet', [0, 0, 0], undefined, rides(helmet.bone, helmet.at, helmet.turn)),
    wears('guard-visor', 'Visor', 'kit-guard-visor', [0, 0, 0], undefined, {}, 'guard-helmet'),
    wears('guard-rifle', 'Its rifle', 'rifle-carried', seen.at, seen.turn, rides(WEAPON_HAND, on.at, on.turn)),
    script('guard', 'guard', { rifle: '$ref:guard-rifle', visor: '$ref:guard-visor' }),
  ]);
}

/** Its object's middle over the floor. */
const UP = 0.91;

export function depot(root: string, kit: Readonly<Record<string, Piece>>): Command[] {
  /** A guard at its post, turned by `turn` degrees, or on a round (metres from there). */
  const stands = (name: string, x: number, z: number, turn: number, round: readonly Vec3[] = []): Command[] => [
    ...copy('guard', name, 'depot', [x, UP, z], turn, 'guard', { group: 'guards', wakes: 'yard-down' }),
    ...(round.length > 0 ? [{ op: 'setComponent', args: { entityId: `$ref:${name}`, component: 'patrol', value: { mode: 'waypoints', waypoints: round, loop: true, speed: 1.35, wait: 1.6 } } }] : []),
  ];
  return [
    ...guard(root),
    gate(kit, 'Gate to the depot', [-11.4, 0, DEPOT], 0, [2.42, 0, 0], 'yard', 'yard-walls'),
    ...ammunition(kit, 'ammunition-gate', [-14.2, 0, -38.6], 90, 'depot'), ...ammunition(kit, 'ammunition-depot', [14.2, 0, -47.2], -90, 'depot'),
    // One walks across before the containers, one between them; one stands at the counter with its back to the depot, one watches it from the far end.
    ...stands('Guard 1', -6.4, -46.8, 20, [[5.4, 0, -1.2], [10.4, 0, -3]]),
    ...stands('Guard 2', 9.6, -40.6, -90, [[0.2, 0, -8.6], [-6.8, 0, -8.8], [-5.4, 0, 0.6]]),
    ...stands('Guard 3', -3.4, -53.6, 180),
    ...stands('Guard 4', 9.2, -55, -30),
  ];
}
