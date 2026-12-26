/**
 * The descriptor of the `physicsBody` component (its own file, beside the
 * format in `physics-body.ts`). The registry (`descriptors.ts`) lists it with
 * every other component.
 *
 * Pure data.
 */
import { bool, enm, num, obj } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { impactFieldDescriptors } from './impact-descriptor';
import { ENGINE_MATERIAL_PROFILES } from './material-profiles';
import { PHYSICS_BODY_DEFAULTS, PHYSICS_BODY_LIMITS, PHYSICS_BODY_TURNS } from './physics-body';
import { walkerExcludes } from './walker-descriptor';

const L = PHYSICS_BODY_LIMITS;
const D = PHYSICS_BODY_DEFAULTS;

/** The solid materials a body is offered in, with the physics their profiles give them. */
const SOLIDS = ['wood', 'stone', 'metal', 'glass'].flatMap((id) => ENGINE_MATERIAL_PROFILES.filter((p) => p.profileId === id));
const heavy = SOLIDS.map((p) => `${String(p.density)} solid ${p.name.toLowerCase()}`).join(', ');

export const physicsBody: ComponentDescriptor = {
  name: 'physicsBody',
  label: 'Physics body',
  tooltip: 'Lets this object fall, roll, stack and be pushed: characters knock it over by their weight and shove it by their strength (Player controller, Pushing). Its shape is its collider\'s, with those of the colliders on its children.',
  category: 'Physics',
  value: obj('physicsBody', 'Physics body', 'What it weighs and how it moves (empty: a hollow wooden box of its size).', [
    num('mass', 'Mass', 'What it weighs (absent: its size times the density).', { group: 'Weight', min: L.mass.min, max: L.mass.max, step: 1, unit: 'kg' }),
    num('density', 'Density', `Its weight for its size, used while no mass is set: ${String(D.density)} a hollow crate, ${heavy}; water is 1000, and what is lighter floats.`, { group: 'Weight', min: L.density.min, max: L.density.max, step: 10, unit: 'kg/m³', default: D.density }),
    num('gravityScale', 'Gravity scale', 'Multiplies the project gravity for it (0: it hangs in the air; below 0: it rises like a balloon).', { group: 'Weight', min: L.gravityScale.min, max: L.gravityScale.max, step: 0.1, unit: '×', default: D.gravityScale }),
    num('friction', 'Friction', 'How it grips what it lies on: 0 slides as on ice, 0.5 is wood, 1 rubber. Where two bodies touch, the lower one counts.', { group: 'Surface', min: L.friction.min, max: L.friction.max, step: 0.05, default: D.friction }),
    num('bounce', 'Bounce', 'The share of its speed it keeps when it hits something: 0 stops dead, 0.8 is a rubber ball. Where two bodies touch, the higher one counts.', { group: 'Surface', min: L.bounce.min, max: L.bounce.max, step: 0.05, default: D.bounce }),
    num('drag', 'Drag', 'How quickly the air slows it down (10 makes it sink like a leaf).', { group: 'Motion', min: L.drag.min, max: L.drag.max, step: 0.05, unit: '/s', default: D.drag }),
    num('spinDrag', 'Spin drag', 'How quickly its spin fades: what brings a rolling ball to rest.', { group: 'Motion', min: L.spinDrag.min, max: L.spinDrag.max, step: 0.05, unit: '/s', default: D.spinDrag }),
    enm('turn', 'Turns', 'Any way; only about its upright axis (it never falls over); or not at all.', PHYSICS_BODY_TURNS, { group: 'Motion', default: D.turn, labels: { free: 'Any way', upright: 'Stays upright', fixed: 'Never' } }),
    bool('startAsleep', 'Start asleep', 'It stays exactly where it was placed until something touches it (a wall of bricks that waits, a rock on a ledge).', { group: 'Motion', default: D.startAsleep }),
    num('buoyancy', 'Buoyancy', 'How strongly water lifts it: 1 by the weight of what it pushes aside (its density decides whether it floats, and how deep), 0 not at all, more for what holds more air than its collider says.', { group: 'In water', min: L.buoyancy.min, max: L.buoyancy.max, step: 0.1, unit: '×', default: D.buoyancy }),
    num('fluidDrag', 'Water drag', 'How strongly water slows it down, and takes it along where it flows: 1 as a thing of its size and shape, 0 not at all.', { group: 'In water', min: L.fluidDrag.min, max: L.fluidDrag.max, step: 0.1, unit: '×', default: D.fluidDrag }),
    ...impactFieldDescriptors({
      speed: 'A knock that changes its speed by at least this is heard, and sends the "impact" event (scripts, event sounds).',
      full: 'A knock that changes its speed by this much or more is at full volume, a softer one quieter in proportion (a drop of one metre ends at 4.4 m/s in Earth\'s gravity).',
    }),
  ]),
  add: { kind: 'menu', value: {} },
  // 0.8 m of the default density weighs 51 kg: the default character shoves it about and feels it.
  create: [
    { label: 'Crate to push', name: 'Crate', menu: 'Gameplay', box: { size: [0.8, 0.8, 0.8], color: '#b98a52' }, with: { collider: { shape: { type: 'box', hx: 0.4, hy: 0.4, hz: 0.4 } } } },
  ],
  presets: [
    { label: 'Hollow (a crate, a barrel)', value: {} },
    ...SOLIDS.map((p) => ({ label: `Solid ${p.name.toLowerCase()}`, value: { density: p.density!, friction: p.friction!, bounce: p.restitution! } })),
    // A football weighs about 80 kg for each cubic metre of it.
    { label: 'Ball', value: { density: 80, friction: 1, bounce: 0.8 } },
  ],
  handles: [],
  requiresAnyOf: { components: ['collider'], reason: 'it moves the object\'s collision shape' },
  excludes: [
    { component: 'mover', reason: 'a mover follows its waypoints, whatever is in its way' },
    { component: 'netTransform', reason: 'its server moves it' },
    { component: 'faceMovement', reason: 'physics turns it' },
    { component: 'characterBody', reason: 'physics moves it: a character body is a person or an animal who stands and walks' },
    walkerExcludes('physicsBody'),
  ],
  prefab: true,
  rules: [
    'It needs a collider that is not a triangle mesh and not one-way.',
    'Colliders on its children become part of it, until they carry a physics body of their own.',
    'It may sit under a parent object, but only physics moves it: it does not follow its parent. An object a script or a timeline moves pushes what is in its way instead of being pushed.',
  ],
};
