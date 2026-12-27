/**
 * What a town is put together with, as commands: somebody who lives there,
 * and the places of it. The pack makes its prefabs of these; the street
 * starter makes its town of the same.
 */
import type { Command, Vec3 } from '../../../templates/starter-motion/tools/pieces.mts';
import { SEAT, heldBy } from './clips.mts';
import { BENCH, BENCH_SHAPE, DOORWAY, LAMP } from './props.mts';

type Json = Record<string, unknown>;

/** Everybody's model. Its origin is its middle: this much over the ground it stands on. */
export const CHARACTER = 'town-character';
export const STANDS = 0.91;
/** Their back and their head turn to what they look at. */
const LOOKS = { chest: { bone: 'chest', yaw: 24, pitch: 30 }, head: { bone: 'head', yaw: 60, pitch: 25 }, turnSpeed: 300 };

/** What makes a model somebody who lives in a town, besides the script. Walking into somebody only moves them; from this speed on it is a bump they feel (m/s). */
export const PERSON: Readonly<Record<string, Json>> = {
  animator: { controller: 'town-person', randomStart: true, lookAt: LOOKS },
  // The recorded staggers lean by themselves.
  characterBody: { impactSpeed: 2.5, impactSound: 'town-bump', sway: 0.3 },
  walker: { speed: 1.35, acceleration: 6, turnSpeed: 300 },
  senses: { sight: 14, angle: 170, near: 1.5, notices: 0.4, remembers: 20 },
};

/** Where a right hand holds something long, whose palm faces this way (in the hand's own bone). */
export const RIGHT_HAND = 'hand_R';
export function inRightHand(palm: Vec3): { position: readonly number[]; rotation: readonly number[] } {
  const { at, up } = heldBy(palm);
  // From +Y to `up` the short way.
  const w = Math.sqrt((1 + up[1]) / 2);
  const round = (v: number): number => Number(v.toFixed(5));
  return { position: at.map(round), rotation: [up[2] / (2 * w), 0, -up[0] / (2 * w), w].map(round) };
}

/** Values of the scripts of the pack's own places. */
export const PLACES = {
  meeting: { what: 'talks', people: 3, circle: true, gap: 1.25 },
  bench: { what: 'sits', people: 2, gap: BENCH.apart, before: SEAT.behind },
  stroll: { what: 'walks', people: 8, circle: true, gap: 0.6 },
} as const;

/** An object of the project's start scene: on its own, or under another one. */
export const make = (ref: string, name: string, at: Vec3, components: Json, more: { model?: string; parent?: string; rotation?: readonly number[] } = {}): Command => ({
  op: 'createEntity',
  args: {
    sceneId: '$ref:scene', kind: more.model !== undefined ? 'model' : 'group', name,
    ...(more.model !== undefined ? { model: { asset: { assetId: more.model } } } : {}),
    ...(more.parent !== undefined ? { parentId: `$ref:${more.parent}` } : {}),
    transform: { position: at, ...(more.rotation !== undefined ? { rotation: more.rotation } : {}) }, components,
  },
  ref,
});
export const script = (on: string, behaviorId: string, values: Json = {}): Command => ({ op: 'setBehaviorProperties', args: { entityId: `$ref:${on}`, behaviorId, values } });

/** A prefab made of what `make` puts under the object `prefabId`; that one itself goes again. */
const prefab = (prefabId: string, displayName: string, make: readonly Command[]): Command[] => [
  ...make,
  { op: 'createPrefab', args: { prefabId, displayName, sourceEntityId: `$ref:${prefabId}` } },
  { op: 'deleteEntity', args: { entityId: `$ref:${prefabId}` } },
];
const ASIDE: Vec3 = [0, 0, 0];
const things = { materials: { '*': 'town-things' } };

/** Everything a level of its own is furnished with. `palm`: which way the character's right palm faces. */
export function prefabs(palm: Vec3): Command[] {
  const holds = inRightHand(palm);
  const place = (id: string, name: string, values: Json): Command[] => prefab(id, name, [make(id, name, ASIDE, {}), script(id, 'town-place', values)]);
  /** Somebody with something in their hand. */
  const person = (id: string, name: string, values: Json = {}, inHand: readonly Command[] = []): Command[] => prefab(id, name, [make(id, name, [0, STANDS, 0], { ...PERSON }, { model: CHARACTER }), ...inHand, script(id, 'town-person', values)]);
  const held = (of: string, name: string, model: string): Command => make(`${of}-tool`, name, ASIDE, { ...things, socketAttach: { target: `$ref:${of}`, node: RIGHT_HAND, ...holds } }, { model, parent: of });
  return [
    ...prefab('town-day', 'Day of the town', [make('town-day', 'Day of the town', ASIDE, {}), script('town-day', 'town-day')]),
    ...person('town-person', 'Townsperson'),
    ...person('town-sweeper', 'Street sweeper', { day: '7 sweeps, 19 home', carries: true }, [held('town-sweeper', 'Broom', 'town-broom')]),
    ...person('town-lamplighter', 'Lamplighter', { day: '18 lights, 21:30 home', walks: 1.9, carries: true }, [
      held('town-lamplighter', 'Pole', 'town-pole'),
      make('town-lamplighter-flame', 'Flame', ASIDE, { materials: { '*': 'town-flame' } }, { model: 'town-flame', parent: 'town-lamplighter-tool' }),
    ]),
    ...place('town-meeting', 'Meeting point', PLACES.meeting),
    ...place('town-stroll', 'Stroll point', PLACES.stroll),
    ...prefab('town-bench', 'Bench', [make('town-bench', 'Bench', ASIDE, { ...things, collider: { shape: BENCH_SHAPE } }, { model: 'town-bench' }), script('town-bench', 'town-place', PLACES.bench)]),
    ...prefab('town-lamp', 'Street lamp', [
      make('town-lamp', 'Street lamp', ASIDE, { ...things, collider: { shape: { type: 'cylinder', radius: LAMP.radius, height: LAMP.flame, center: [0, LAMP.flame / 2, 0] } } }, { model: 'town-lamp-post' }),
      make('town-lamp-glass', 'Glass', ASIDE, { materials: { '*': 'town-glass' } }, { model: 'town-lamp-glass', parent: 'town-lamp' }),
      make('town-lamp-light', 'Light', [0, LAMP.flame, 0], { light: { type: 'point', color: '#ffc88c', intensity: 0, range: 11, decay: 2 } }, { parent: 'town-lamp' }),
      script('town-lamp', 'town-lamp', { glass: '$ref:town-lamp-glass', light: '$ref:town-lamp-light' }),
    ]),
    ...prefab('town-door', 'Front door', [
      make('town-door', 'Front door', ASIDE, {}),
      make('town-door-leaf', 'Door', [-DOORWAY.wide / 2 + 0.01, 0.01, 0], things, { model: 'town-door-leaf', parent: 'town-door' }),
      make('town-door-shuts', 'Keeps others out', [0, DOORWAY.high / 2, 0], { collider: { shape: { type: 'box', hx: DOORWAY.wide / 2, hy: DOORWAY.high / 2, hz: 0.06 } } }, { parent: 'town-door' }),
      { op: 'createEntity', args: { sceneId: '$ref:scene', kind: 'box', name: 'Dark', visible: false, parentId: '$ref:town-door', box: { size: [DOORWAY.wide, DOORWAY.high, 0.01] }, transform: { position: [0, DOORWAY.high / 2, 0.005] }, components: { materials: { '*': 'town-dark' } } }, ref: 'town-door-dark' },
      script('town-door', 'town-door', { leaf: '$ref:town-door-leaf', shuts: '$ref:town-door-shuts', dark: '$ref:town-door-dark' }),
    ]),
  ];
}
