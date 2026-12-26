/**
 * The descriptor of the `walker` component (its own file, beside the format
 * in `walker.ts`). The registry (`descriptors.ts`) lists it with every other
 * component.
 *
 * Pure data.
 */
import { bool, num, obj } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { heldInViewExcludes } from './view-attach-descriptor';
import { WALKER_CONFLICTS, WALKER_DEFAULTS, WALKER_LIMITS } from './walker';

const L = WALKER_LIMITS;
const D = WALKER_DEFAULTS;

/** Why each of these cannot sit on a walker. */
const REASONS: Readonly<Record<(typeof WALKER_CONFLICTS)[number], string>> = {
  controller: 'a player walks by input, not by itself',
  mover: 'a mover follows its waypoints, whatever is in its way',
  physicsBody: 'physics moves it',
  socketAttach: 'a socket poses the object every step',
  netTransform: 'its server says where it is',
};

/** The reason `component` and a walker exclude each other (both descriptors give it). */
export const walkerExcludes = (component: (typeof WALKER_CONFLICTS)[number]): { component: 'walker'; reason: string } => ({ component: 'walker', reason: REASONS[component] });

export const walker: ComponentDescriptor = {
  name: 'walker',
  label: 'Walker',
  tooltip: 'Walks to places by itself: a script sends it somewhere (ctx.walker.go), or a patrol on the same object to its waypoints, and it finds the way round walls, through doors and up stairs, keeps out of other people\'s way and turns to where it goes. Its character body says how wide and tall it is.',
  category: 'Gameplay',
  value: obj('walker', 'Walker', 'How it walks (empty: an adult who is in no hurry).', [
    num('speed', 'Speed', 'How fast it walks, unless whoever sends it says otherwise. People walk at 1.4, jog at 3 and run at 5.', { min: L.speed.min, max: L.speed.max, step: 0.1, unit: 'm/s', default: D.speed }),
    num('acceleration', 'Acceleration', 'How quickly it gets up to its pace, stops and changes direction. The higher, the closer it keeps to a corner at a run.', { min: L.acceleration.min, max: L.acceleration.max, step: 0.5, unit: 'm/s²', default: D.acceleration }),
    num('turnSpeed', 'Turn speed', 'How fast it turns to where it goes, or to what it is told to face.', { min: L.turnSpeed.min, max: L.turnSpeed.max, step: 10, unit: 'deg/s', default: D.turnSpeed }),
    bool('avoids', 'Goes round others', 'It keeps out of the way of players, people and animals, and they of it when they walk too. Off: it walks straight on, whoever is before it.', { default: D.avoids }),
  ]),
  add: { kind: 'menu', value: {} },
  // An adult with a body, who walks when a script or a patrol sends them.
  create: [{ label: 'Person who walks', menu: 'Gameplay', box: { size: [0.5, 1.8, 0.3], color: '#6fae7a' }, with: { characterBody: {} } }],
  presets: [
    { label: 'Walks', value: {} },
    { label: 'Strolls', value: { speed: 0.9, acceleration: 3, turnSpeed: 200 } },
    { label: 'Runs', value: { speed: 4.5, acceleration: 9, turnSpeed: 540 } },
    { label: 'Heavy animal', value: { speed: 1.1, acceleration: 1.5, turnSpeed: 70 } },
  ],
  handles: [],
  excludes: [...WALKER_CONFLICTS.map((c) => ({ component: c, reason: REASONS[c] })), heldInViewExcludes('walker')],
  prefab: true,
  rules: [
    'It walks on what is solid: ground, floors and stairs with a collider, terrain and voxels. Steps up to 0.3 m are climbed; slopes up to the project\'s steepest.',
    'With a collider of its own it needs a character body too: that is what others meet, and what tells its own collider from a wall.',
    'A model that turns to where it goes (Face movement) faces the way it says; without one the object itself turns.',
  ],
};
