/**
 * The last part: its gate, ammunition, and the guards with their posts and
 * rounds. A guard is a prefab of the Guards pack (`packs/guards`), which
 * knows how to walk, look, hide and fight by itself; here it is told whom it
 * belongs to and when it wakes. Drag another out of the assets into the
 * scene, and it fights along.
 */
import type { Vec3 } from '../../starter-motion/tools/math.mts';
import { SCENE, heading, type Command } from './commands.mts';
import type { Piece } from './kit.mts';
import { DEPOT } from './level.mts';
import { ammunition, gate } from './things.mts';

/** Its object's middle over the floor. */
const UP = 0.91;
/** They wake as the gate opens. What a bullet does to what it hits is for the script `surfaces` to say, whoever fired it. */
const VALUES = { group: 'guards', wakes: 'yard-down', marks: false };

/** A guard at its post, turned by `turn` degrees, or on a round (metres from there). */
const stands = (name: string, x: number, z: number, turn: number, round: readonly Vec3[] = []): Command[] => [
  { op: 'instantiatePrefab', args: { prefabId: 'guard', name, sceneId: SCENE, parentId: '$ref:depot', transform: { position: [x, UP, z], rotation: heading(turn) }, overrides: Object.entries(VALUES).map(([key, value]) => ({ key, value })) }, ref: name },
  ...(round.length > 0 ? [{ op: 'setComponent', args: { entityId: `$ref:${name}`, component: 'patrol', value: { mode: 'waypoints', waypoints: round, loop: true, speed: 1.35, wait: 1.6 } } }] : []),
];

export const depot = (kit: Readonly<Record<string, Piece>>): Command[] => [
  gate(kit, 'Gate to the depot', [-11.4, 0, DEPOT], 0, [2.42, 0, 0], 'yard', 'yard-walls'),
  ...ammunition(kit, 'ammunition-gate', [-14.2, 0, -38.6], 90, 'depot'), ...ammunition(kit, 'ammunition-depot', [14.2, 0, -47.2], -90, 'depot'),
  // One walks across before the containers, one between them; one stands at the counter with its back to the depot, one watches it from the far end.
  ...stands('Guard 1', -6.4, -46.8, 20, [[5.4, 0, -1.2], [10.4, 0, -3]]),
  ...stands('Guard 2', 9.6, -40.6, -90, [[0.2, 0, -8.6], [-6.8, 0, -8.8], [-5.4, 0, 0.6]]),
  ...stands('Guard 3', -3.4, -53.6, 180),
  ...stands('Guard 4', 9.2, -55, -30),
];
