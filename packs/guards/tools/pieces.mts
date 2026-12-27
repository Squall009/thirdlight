/**
 * What is dragged into a level: a guard and an ally (the character with a
 * vest, a helmet, a lit visor and a rifle, that walks, sees, hears and can be
 * hurt), and a gun for a player to try them with.
 */
import { BodyRig } from '../../../templates/starter-climb/tools/body.mts';
import type { Command, Vec3 } from '../../../templates/starter-motion/tools/pieces.mts';
import { make, prefab, script, type Json } from '../../../templates/starter-motion/tools/prefabs.mts';
import { WEAPON_HAND, anglesOf, held, short } from '../../../templates/starter-shooter/tools/figure.mts';
import { hangs } from './outfit.mts';

/** Everybody's model. Its origin is its middle: this much over the ground it stands on. */
export const CHARACTER = 'guard-character';
export const STANDS = 0.91;
/** Its back and its head turn to what it looks at; the rifle goes with the back. */
const LOOKS = { chest: { bone: 'chest', yaw: 24, pitch: 35 }, head: { bone: 'head', yaw: 55, pitch: 25 }, turnSpeed: 420 };

/** Whom somebody is after, and what tells them from the others. */
interface Side {
  readonly tag: string;
  readonly senses: Json;
  /** What the paint on their vest and helmet is instead of the models' own. */
  readonly wears?: Json;
  readonly values: Json;
}

/** Somebody with a rifle. The parts they wear are made round the character at rest, so they stand where it does. */
function armed(rig: BodyRig, id: string, name: string, side: Side): Command[] {
  const { vest, helmet } = hangs(rig);
  const { on, seen } = held(rig);
  const rides = (node: string, at: Vec3, rotation: readonly number[]): Json => ({ socketAttach: { target: `$ref:${id}`, node, position: short(at), rotation } });
  const paint = side.wears !== undefined ? { materials: side.wears } : {};
  const FEET: Vec3 = [0, STANDS, 0];
  return prefab(id, name, [
    make(id, name, FEET, {
      animator: { controller: 'guard-figure', lookAt: LOOKS },
      characterBody: { weight: 95, returns: false },
      walker: { speed: 1.35, acceleration: 9, turnSpeed: 480 },
      // Somebody who creeps up gets within reach of a strike before it feels them.
      senses: { sight: 34, angle: 150, near: 0.9, notices: 0.5, remembers: 30, ...side.senses },
      health: { max: 100 },
      // For the rays of other scripts: the pack's own look at the bones.
      collider: { shape: { type: 'capsule', radius: 0.3, height: 1.8 } },
    }, { model: CHARACTER, tags: [side.tag] }),
    make(`${id}-vest`, 'Vest', [0, 0, 0], { ...paint, ...rides(vest.bone, vest.at, vest.turn) }, { model: 'guard-vest', parent: id }),
    make(`${id}-helmet`, 'Helmet', [0, 0, 0], { ...paint, ...rides(helmet.bone, helmet.at, helmet.turn) }, { model: 'guard-helmet', parent: id }),
    make(`${id}-visor`, 'Visor', [0, 0, 0], {}, { model: 'guard-visor', parent: `${id}-helmet` }),
    make(`${id}-rifle`, 'Rifle', short(seen.at) as unknown as Vec3, rides(WEAPON_HAND, on.at, on.turn), { model: 'guard-rifle', parent: id, rotation: seen.turn }),
    script(id, 'guard', { rifle: `$ref:${id}-rifle`, visor: `$ref:${id}-visor`, ...side.values }),
  ]);
}

export function prefabs(rig: BodyRig): Command[] {
  const { on } = held(rig);
  return [
    ...armed(rig, 'guard', 'Guard', { tag: 'foe', senses: { tags: ['ally'] }, values: {} }),
    ...armed(rig, 'guard-ally', 'Ally', { tag: 'ally', senses: { players: false, tags: ['foe'] }, wears: { paint: 'guard-paint-ally' }, values: { group: 'allies', follows: true, flanks: false, up_again: 12 } }),
    ...prefab('guard-gun', 'Gun for the player', [make('guard-gun', 'Gun', [0, 0, 0], {}, { model: 'guard-rifle' }), script('guard-gun', 'guard-gun', { held_at: short(on.at), held_turn: anglesOf(on.turn).map((degrees) => Math.round(degrees * 100) / 100) })]),
    ...prefab('guard-hole', 'Bullet hole', [make('guard-hole', 'Bullet hole', [0, 0, 0], { decal: { size: [0.12, 0.12, 0.08], material: 'guard-hole' } })]),
  ];
}
