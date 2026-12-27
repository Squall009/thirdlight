/** The player: the controls, the character that walks and the camera at its eyes. */
import { DEFAULT_INPUT_3D } from '@thirdlight/project-model';

import type { Vec3 } from '../../starter-motion/tools/math.mts';
import type { Command } from './commands.mts';
import { SCENE, object, script } from './commands.mts';
import { START } from './level.mts';
import { LOOKS } from './soldier.mts';

const key = (code: string): Record<string, unknown> => ({ kind: 'key', code });
const pad = (button: number): Record<string, unknown> => ({ kind: 'gamepadButton', button });
/** A finger over the touchpad of a gamepad that tells of it. */
const swipe = (direction: 'left' | 'right'): Record<string, unknown> => ({ kind: 'gamepadSwipe', direction });
const button = (name: string, ...bindings: Record<string, unknown>[]): Record<string, unknown> => ({ name, type: 'button', map: 'gameplay', bindings });

/** Walking, running and jumping as every 3D project has them, and what this one adds. */
export const CONTROLS: Command = {
  op: 'setInput',
  args: {
    input: {
      actions: [
        ...DEFAULT_INPUT_3D.actions,
        { name: 'look', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'pointerDelta', unit: 'pixels' }, { kind: 'gamepadStick', x: 2, y: 3 }] },
        { name: 'lean', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'keys1d', negative: 'KeyQ', positive: 'KeyE' }] },
        // (It goes by how far the trigger is pulled: past half way it fires, where the weapon's trigger gives way.)
        { name: 'fire', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'pointerButton', button: 'left' }, pad(7)] },
        button('aim', { kind: 'pointerButton', button: 'right' }, pad(6)),
        button('reload', key('KeyR'), pad(2)),
        button('strike', key('KeyF'), pad(11)),
        button('weapon1', key('Digit1')), button('weapon2', key('Digit2')), button('weapon3', key('Digit3')),
        button('nextWeapon', pad(3), swipe('right')), button('previousWeapon', swipe('left')),
        { name: 'wheel', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'pointerAxis', axis: 'wheel' }] },
        button('crouch', key('KeyC'), pad(1)),
        button('prone', key('KeyZ'), pad(13)),
        button('again', key('Enter'), pad(9)),
        button('skip', key('KeyN'), pad(8)),
      ],
      cursor: { gameplay: 'locked' },
    },
  },
};

/** Where the player starts, and where it is put back on its feet: at the last of these it came by. Its yaw is the way it faces (0: +z). */
const STARTS: readonly (readonly [name: string, at: Vec3, yaw: number])[] = [
  ['Start', START, 180], ['Start again, lane', [-1.4, START[1], 3.9], 90], ['Start again, doorway', [13.2, START[1], 3.4], 180],
  ['Start again, boards', [7.4, START[1], -1.2], -90], ['Start again, yard', [3, START[1], -9.4], 180], ['Start again, depot', [-7.2, START[1], -32.6], -129],
];

export const player = (): Command[] => [
  {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name: 'Player', tags: ['player'], model: { asset: { assetId: 'starter-character' } }, transform: { position: START },
      components: { controller: { walkSpeed: 3, runSpeed: 5.6, acceleration: 22, deceleration: 26, faceView: true, crouch: true, crouchSpeed: 1.5, crouchToggle: true, prone: true, proneSpeed: 0.8, airControl: 0.3, jumpSpeed: 4.2 }, health: { max: 100 }, animator: { controller: 'player', lookAt: LOOKS } },
    },
    ref: 'player',
  },
  ...STARTS.map(([name, at, yaw]) => object(name, at, { playerSpawn: { yaw } }, { ref: name })),
  object('Eyes', [START[0], 1.7, START[2]], { virtualCamera: { rig: 'firstPerson', target: '$ref:player', yaw: 0, yawAction: 'look', leanAction: 'lean', leanDistance: 0.5, fovY: 60, near: 0.05, priority: 10 } }, { ref: 'eyes' }),
  script('player', 'soldier', { eyes: '$ref:eyes' }),
];
