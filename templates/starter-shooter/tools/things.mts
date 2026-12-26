/**
 * What the player meets on the course: targets, training guns, boards to
 * break, the dummy, the gate, ammunition, and the places that say what to
 * do. Targets and training guns are prefabs: change the prefab and every one
 * follows, drag another into the scene and the course counts it. The guards
 * of the last part are in `depot.mts`.
 */
import type { Vec3 } from '../../starter-motion/tools/math.mts';
import { SCENE, folder, heading, object, placer, script, solid, type Command } from './commands.mts';
import { SENTRY, type Piece } from './kit.mts';
import { MADE } from './level.mts';

const ASIDE: Vec3 = [0, 0, 0];

/** A prefab made of the objects `make` puts under one with `ref`; that one itself goes again. */
export const prefab = (prefabId: string, displayName: string, ref: string, make: readonly Command[]): Command[] => [
  ...make,
  { op: 'createPrefab', args: { prefabId, displayName, sourceEntityId: `$ref:${ref}` } },
  { op: 'deleteEntity', args: { entityId: `$ref:${ref}` } },
];

/** A copy of a prefab in the scene, with its script's `values` on the part that has it. */
export const copy = (prefabId: string, name: string, parent: string, at: Vec3, turn: number, part: string, values: Record<string, unknown>, ref = name): Command[] => [
  { op: 'instantiatePrefab', args: { prefabId, sceneId: SCENE, parentId: `$ref:${parent}`, transform: { position: at, rotation: heading(turn) }, overrides: Object.entries(values).map(([key, value]) => ({ localId: `$ref:${part}`, key, value })) }, ref },
  { op: 'updateEntity', args: { entityId: `$ref:${ref}`, name } },
];

/** A place where the screen says something new. */
export const spot = (name: string, signal: string, at: Vec3, size: Vec3, more: Record<string, unknown> = {}): Command => object(`Place: ${name}`, at, { trigger: { shape: 'box', size, signal, ...more } }, { parent: 'places' });

/** A gate in a wall, standing at `at` and turned as the wall is; it slides behind the wall when all of a group are down. */
export const gate = (kit: Readonly<Record<string, Piece>>, name: string, at: Vec3, turn: number, slides: Vec3, group: string, parent: string): Command =>
  placer(kit, MADE)('kit-gate', at, { name, turn, moves: true, parent, components: { collider: solid(kit['kit-gate']!), mover: { waypoints: [slides], speed: 1.3, mode: 'once', easing: 'smooth', startOn: `${group}-down` } } });

/** Boxes of ammunition one walks up to. */
export const ammunition = (kit: Readonly<Record<string, Piece>>, ref: string, at: Vec3, turn: number, parent: string): Command[] => [
  placer(kit, MADE)('kit-ammunition', at, { moves: true, turn, parent, ref, components: { trigger: { shape: 'box', size: [2.4, 2, 2.4], signal: 'ammunition' } } }),
  script(ref, 'ammunition'),
];

export function things(kit: Readonly<Record<string, Piece>>): Command[] {
  const place = placer(kit, MADE);
  const target = (name: string, parent: string, at: Vec3, turn: number, values: Record<string, unknown>): Command[] => copy('target', name, parent, at, turn, 'target-plate', values);
  const gun = (name: string, parent: string, at: Vec3, turn: number, values: Record<string, unknown>): Command[] => copy('training-gun', name, parent, at, turn, 'gun-head', values);
  const half = (id: string): Command[] => prefab(id, kit[`kit-${id}`]!.name, id, [
    place(`kit-${id}`, ASIDE, { moves: true, ref: id, tags: ['wood'], components: { physicsBody: { mass: 1.6 } } }),
  ]);

  return [
    // ---- the prefabs
    ...prefab('target', 'Target', 'target', [
      object('Target', ASIDE, {}, { ref: 'target' }),
      place('kit-target-foot', ASIDE, { moves: true, parent: 'target' }),
      place('kit-target-plate', [0, 0.12, 0], { moves: true, parent: 'target', ref: 'target-plate' }),
      script('target-plate', 'target', { group: 'range', wake: 0, again: 0 }),
    ]),
    ...prefab('training-gun', 'Training gun', 'gun', [
      object('Training gun', ASIDE, {}, { ref: 'gun' }),
      place('kit-sentry-foot', ASIDE, { moves: true, parent: 'gun', ref: 'gun-foot' }),
      place('kit-sentry-head', SENTRY.head, { moves: true, parent: 'gun', ref: 'gun-head', wears: { paint: 'paint-red' } }),
      place('kit-sentry-eye', SENTRY.eye, { moves: true, parent: 'gun-head', ref: 'gun-eye' }),
      script('gun-head', 'sentry', { group: 'sentries', foot: '$ref:gun-foot', eye: '$ref:gun-eye' }),
    ]),
    ...half('board-left'), ...half('board-right'),
    {
      op: 'createEntity',
      args: { sceneId: SCENE, kind: 'group', name: 'Bullet hole', transform: { position: ASIDE }, components: { decal: { size: [0.12, 0.12, 0.08], material: 'bullet-hole' } } },
      ref: 'bullet-hole',
    },
    { op: 'createPrefab', args: { prefabId: 'bullet-hole', displayName: 'Bullet hole', sourceEntityId: '$ref:bullet-hole' } },
    { op: 'deleteEntity', args: { entityId: '$ref:bullet-hole' } },

    // ---- 1: the range, and the gate out of it
    ...target('Target 1', 'range', [-11, 0, -8], 0, { group: 'range' }), ...target('Target 2', 'range', [-7, 0, -9.5], 0, { group: 'range' }),
    ...target('Target 3', 'range', [-9.5, 0, -14.5], 0, { group: 'range' }), ...target('Target 4', 'range', [-5.5, 0, -20.5], 0, { group: 'range' }),
    ...target('Target 5, moving', 'range', [-12, 0.07, -18.5], 0, { group: 'range' }),
    { op: 'setComponent', args: { entityId: '$ref:Target 5, moving', component: 'mover', value: { waypoints: [[5.4, 0, 0]], speed: 1.3, mode: 'pingpong', wait: 0.5, easing: 'smooth' } } },
    place('kit-track', [-9.3, 0, -18.5], { parent: 'range' }),
    gate(kit, 'Gate', [-3.11, 0, 3.6], -90, [0, 0, -2.42], 'range', 'house'),

    // ---- 3: two guns that watch the doorway
    ...gun('Training gun 1', 'house', [-1.6, 0, -3.5], 79, { group: 'sentries' }), ...gun('Training gun 2', 'house', [-1.6, 0, 1.3], 101, { group: 'sentries' }),

    // ---- 4: boards to break, a dummy to strike
    ...[0.25, 0.7, 1.15, 1.6].flatMap((y, i): Command[] => [
      place('kit-board', [0.6 + [0.02, -0.03, 0.01, -0.01][i]!, y, -4.71], { moves: true, name: `Board ${i + 1}`, parent: 'house', ref: `board-${i}` }),
      { op: 'setTransform', args: { entityId: `$ref:board-${i}`, transform: { rotation: [0, 0, Math.sin(([1.5, -2, 1, -1.5][i]! * Math.PI) / 360), Math.cos(([1.5, -2, 1, -1.5][i]! * Math.PI) / 360)] } } },
      script(`board-${i}`, 'board'),
    ]),
    place('kit-dummy', [0.6, 0, -6.4], { moves: true, parent: 'house', ref: 'dummy' }), script('dummy', 'dummy'),
    ...ammunition(kit, 'ammunition-house', [5.6, 0, -7.2], -90, 'house'), ...ammunition(kit, 'ammunition-yard', [-13.9, 0, -25.4], 90, 'yard'),

    // ---- 5: the yard
    ...target('Pop-up 1', 'yard', [-1.2, 0, -18.4], 14, { group: 'yard', wake: 9 }), ...target('Pop-up 2', 'yard', [8.4, 0, -18.6], -22, { group: 'yard', wake: 9 }),
    ...target('Pop-up 3', 'yard', [12.4, 0, -24], -12, { group: 'yard', wake: 10 }), ...target('Pop-up 4', 'yard', [5.4, 0, -28.4], 0, { group: 'yard', wake: 10 }),
    ...target('Pop-up 5', 'yard', [0.2, 0, -30.4], 24, { group: 'yard', wake: 10 }), ...target('Pop-up 6', 'yard', [11.4, 0, -34], -28, { group: 'yard', wake: 11 }),
    ...target('Pop-up 7', 'yard', [-7.4, 0, -30.2], 78, { group: 'yard', wake: 9 }),
    ...gun('Training gun 3', 'yard', [-1.6, 0, -25.4], 20, { group: 'yard', range: 13 }), ...gun('Training gun 4', 'yard', [6.4, 0, -34.6], 0, { group: 'yard', range: 14 }),
    ...gun('Training gun 5', 'yard', [-13.6, 0, -35.2], 48, { group: 'yard', range: 14 }),

    // ---- what the screen says where
    folder('Places', 'places'),
    spot('low opening', 'at-low', [-0.6, 1, 4.2], [4.4, 2, 3.4]), spot('crawl way', 'at-crawl', [4.2, 1, 4.2], [4.4, 2, 3.4]),
    spot('doorway', 'at-doorway', [13.1, 1, -0.6], [3.2, 2, 5.8]), spot('boards', 'at-boards', [1.6, 1, -2.6], [7, 2, 4]),
    spot('yard', 'at-yard', [3, 1, -12.4], [6, 2, 3]), spot('depot', 'at-depot', [-11.4, 1, -37.6], [5, 2, 3]), spot('finish', 'at-finish', [12.3, 1, -57.3], [3.5, 2, 3.5], { mode: 'stay' }),
    object('Course', [0, 1, 6.5], {}, { ref: 'course', parent: 'places' }), script('course', 'course', { player: '$ref:player', to_lane: '$ref:Start again, lane', to_boards: '$ref:Start again, boards', to_depot: '$ref:Start again, depot' }),
  ];
}
