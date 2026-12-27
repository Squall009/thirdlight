/** What is seen of a firecracker as it goes off: light for a moment, sparks, scraps of paper and a puff of smoke. */
import { dust, effect, light, sparks } from '../../starter-shooter/tools/effects.mts';
import type { Command } from '../../starter-motion/tools/pieces.mts';

export const FIRECRACKER: Command = effect('firecracker', 'Firecracker', 31, 8, [{ key: 'out', type: 'vec3', default: [0, 1, 0], label: 'Up' }], [light('#ffd08a', 9, 9, 0.09), sparks('glow', 46, 7), dust('dust', 12, '#d9d6cf', 0.55, 0.42, 2.2)]);
