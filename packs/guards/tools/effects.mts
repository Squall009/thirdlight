/**
 * What is seen of a shot: its streak, the flash at the muzzle, sparks from
 * somebody who is hit, dust and a hole from a wall. The scripts play them by
 * these ids and say which way things fly.
 */
import { OUT, bits, block, burst, colour, dust, effect, fade, life, light, size, sparks, thrown } from '../../../templates/starter-shooter/tools/effects.mts';
import type { Command } from '../../../templates/starter-motion/tools/pieces.mts';

const [PUFF, GLOW] = ['guard-dust-picture', 'guard-glow'];

export const EFFECTS: readonly Command[] = [
  effect('guard-tracer', 'Tracer', 11, 160, [{ key: 'velocity', type: 'vec3', default: [0, 0, 60], label: 'Velocity' }, { key: 'life', type: 'float', default: 0.5, label: 'Seconds' }], [{
    id: 'streak', name: 'Streak', most: 1,
    chains: {
      spawn: [burst(1)],
      initialize: [block('init.position.point'), block('init.velocity', { min: [0, 0, 0], max: [0, 0, 0] }, { min: ['velocity', 1], max: ['velocity', 1] }), block('init.lifetime', { min: 0.1, max: 0.1 }, { min: ['life', 1], max: ['life', 1] }), size(2.4), colour('#ffffff')],
      output: [block('output.mesh', { model: 'guard-streak', orient: 'velocity', blend: 'additive', shading: 'material', material: 'guard-streak' })],
    },
  }]),
  effect('guard-flash', 'Flash at a muzzle', 14, 8, [OUT], [
    light('#ffb55e', 4.5, 6, 0.05),
    { id: 'flash', name: 'Flash', most: 3, chains: { spawn: [burst(3)], initialize: [...thrown(1, 3, 0.2), life(0.03, 0.05), size(0.16, 0.3), colour('#ffd08a'), block('init.rotation', { angleMin: -180, angleMax: 180 })], update: [fade(0.5)], output: [block('output.billboard', { texture: GLOW, blend: 'additive' })] } },
  ]),
  effect('guard-dust', 'Dust of a hit', 21, 3, [OUT], [dust(PUFF, 7, '#b9b2a6', 0.5, 0.42, 2.6), bits(9, '#8d877c', 0.006, 0.018, 4)]),
  effect('guard-sparks', 'Sparks of a hit', 23, 3, [OUT], [sparks(GLOW, 16, 6), dust(PUFF, 2, '#9b9a98', 0.22, 0.24, 1.4), light('#ffb050', 1.9, 2.5, 0.07)]),
];
