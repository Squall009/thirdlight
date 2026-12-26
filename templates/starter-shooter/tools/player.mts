/** The player: the controls, the character that walks and the camera at its eyes. */
import { DEFAULT_INPUT_3D } from '@thirdlight/project-model';

import type { Command } from './commands.mts';
import { SCENE, object, script } from './commands.mts';
import { START } from './level.mts';

const key = (code: string): Record<string, unknown> => ({ kind: 'key', code });
const pad = (button: number): Record<string, unknown> => ({ kind: 'gamepadButton', button });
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
        button('fire', { kind: 'pointerButton', button: 'left' }, pad(7)),
        button('aim', { kind: 'pointerButton', button: 'right' }, pad(6)),
        button('reload', key('KeyR'), pad(2)),
        button('strike', key('KeyF'), pad(11)),
        button('weapon1', key('Digit1')), button('weapon2', key('Digit2')), button('weapon3', key('Digit3')),
        button('nextWeapon', pad(3)),
        { name: 'wheel', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'pointerAxis', axis: 'wheel' }] },
        button('crouch', key('KeyC'), pad(1)),
        button('prone', key('KeyZ'), pad(13)),
        button('again', key('Enter'), pad(9)),
      ],
      cursor: { gameplay: 'locked' },
    },
  },
};

export const player = (): Command[] => [
  {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name: 'Player', tags: ['player'], model: { asset: { assetId: 'starter-character' } }, transform: { position: START },
      components: { controller: { walkSpeed: 3, runSpeed: 5.6, acceleration: 22, deceleration: 26, faceView: true, crouch: true, crouchSpeed: 1.5, crouchToggle: true, prone: true, proneSpeed: 0.8, airControl: 0.3, jumpSpeed: 4.2 }, health: { max: 100 }, animator: { controller: 'player' } },
    },
    ref: 'player',
  },
  script('player', 'soldier'),
  object('Start', START, { playerSpawn: {} }),
  object('Eyes', [START[0], 1.7, START[2]], { virtualCamera: { rig: 'firstPerson', target: '$ref:player', yaw: 0, yawAction: 'look', leanAction: 'lean', leanDistance: 0.5, fovY: 60, near: 0.05, priority: 10 } }, { ref: 'eyes' }),
];
