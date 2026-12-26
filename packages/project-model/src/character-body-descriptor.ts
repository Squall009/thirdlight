/**
 * The descriptor of the `characterBody` component (its own file, beside the
 * format in `character-body.ts`). The registry (`descriptors.ts`) lists it
 * with every other component.
 *
 * Pure data.
 */
import { CHARACTER_BODY_DEFAULTS, CHARACTER_BODY_LIMITS } from './character-body';
import { CAPSULE_LIMITS, DEFAULT_CONTROLLER_CAPSULE } from './components';
import { bool, num, obj, vec3 } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { impactFieldDescriptors } from './impact-descriptor';
import { heldInViewExcludes } from './view-attach-descriptor';

const L = CHARACTER_BODY_LIMITS;
const D = CHARACTER_BODY_DEFAULTS;
const C = DEFAULT_CONTROLLER_CAPSULE;

export const characterBody: ComponentDescriptor = {
  name: 'characterBody',
  label: 'Character body',
  tooltip: 'Makes this object a person or an animal that can be bumped into: players and other characters push it aside, it staggers when the bump was hard, and it goes back to where it was. It may stand, walk a patrol or be moved by a script all the same.',
  category: 'Physics',
  value: obj('characterBody', 'Character body', 'How big and how heavy it is, and what it does when somebody bumps into it (empty: an adult).', [
    obj('capsule', 'Capsule', `How wide and how tall it is (absent: ${C.radius} m radius, ${C.height} m tall round the object's origin — an adult human).`, [
      num('radius', 'Radius', 'Half its width.', { required: true, min: CAPSULE_LIMITS.minRadius, max: CAPSULE_LIMITS.maxRadius, step: 0.01, unit: 'm', default: C.radius, handle: 'capsule' }),
      num('height', 'Height', 'How tall it is (at least twice the radius).', { required: true, min: CAPSULE_LIMITS.minHeight, max: CAPSULE_LIMITS.maxHeight, step: 0.01, unit: 'm', default: C.height, handle: 'capsule' }),
      vec3('offset', 'Offset', 'Its middle from the object origin (a model that has its origin between its feet: half its height up; z absent: 0).', { min: -CAPSULE_LIMITS.maxOffset, max: CAPSULE_LIMITS.maxOffset, step: 0.01, unit: 'm', default: [...C.offset], handle: 'capsule', optionalLast: true }),
    ], { group: 'Shape', rules: ['height ≥ 2 × radius'] }),
    num('length', 'Length', 'How long it is along the object\'s Z axis, for what is longer than it is wide: a dog, a cow (absent: as long as it is wide).', { group: 'Shape', min: L.length.min, max: L.length.max, step: 0.05, unit: 'm' }),
    num('weight', 'Weight', 'What has to be moved. A player who can shove 100 kg (Player controller, Pushing) walks on at over half speed pushing an adult, and hardly moves a cow of 600 kg.', { group: 'Bump', min: L.weight.min, max: L.weight.max, step: 1, unit: 'kg', default: D.weight }),
    bool('givesWay', 'Gives way', 'A push moves it aside. Off: it stands like a post, and others go round it.', { group: 'Bump', default: D.givesWay }),
    num('balance', 'Balance', 'A bump faster than this throws it back and makes it stagger; a slower one only moves it aside (0: every bump throws it).', { group: 'Bump', min: L.balance.min, max: L.balance.max, step: 0.1, unit: 'm/s', default: D.balance }),
    num('sway', 'Sway', 'How far it leans and turns with a bump (0: it stays upright, 2: twice as far). Only the picture sways: rays, triggers and scripts find it upright.', { group: 'Bump', min: L.sway.min, max: L.sway.max, step: 0.1, unit: '×', default: D.sway }),
    num('stepAside', 'Steps aside', 'How long before a player would run into it it starts to make room (0: it does not see them coming).', { group: 'Bump', min: L.stepAside.min, max: L.stepAside.max, step: 0.05, unit: 's', default: D.stepAside }),
    bool('returns', 'Goes back', 'It goes back to where it was pushed from, or to its way if it is walking one. Off: it stays where it was pushed to.', { group: 'Way back', default: D.returns }),
    num('returnDelay', 'After', 'How long after the last push it starts back (while it goes back at all).', { group: 'Way back', min: L.returnDelay.min, max: L.returnDelay.max, step: 0.1, unit: 's', default: D.returnDelay }),
    num('returnSpeed', 'Speed', 'How fast it goes back.', { group: 'Way back', min: L.returnSpeed.min, max: L.returnSpeed.max, step: 0.1, unit: 'm/s', default: D.returnSpeed }),
    bool('animate', 'Drives animators', 'The animators on it and on what is below it get "speed", "velocityX", "velocityY", "velocityZ" and "grounded" as a player\'s do, and the trigger "bumped" with "bumpX" and "bumpZ" (where it was pushed to, from its own point of view: 1 is right and 1 is forward). Off: scripts set them.', { group: 'Animation', default: D.animate }),
    ...impactFieldDescriptors({
      speed: 'A bump in which the two come together at least this fast is heard, and sends the "impact" event to both (scripts, event sounds).',
      full: 'A bump this fast or faster is at full volume, a softer one quieter in proportion.',
    }),
  ]),
  add: { kind: 'menu', value: {} },
  // As big as the default capsule.
  create: [
    { label: 'Bystander', menu: 'Gameplay', box: { size: [0.5, 1.8, 0.3], color: '#7f9bb8' } },
  ],
  // Adult animals of a common size; "Fit to model" gives an object's own.
  presets: [
    { label: 'Adult', value: {} },
    { label: 'Child', value: { capsule: { radius: 0.2, height: 1.2 }, weight: 30 } },
    { label: 'Passer-by who steps aside', value: { stepAside: 0.5 } },
    { label: 'Guard who stands firm', value: { givesWay: false } },
    { label: 'Dog', value: { capsule: { radius: 0.17, height: 0.7 }, length: 1, weight: 30 } },
    { label: 'Cow', value: { capsule: { radius: 0.35, height: 1.5 }, length: 2.3, weight: 600 } },
    { label: 'Horse', value: { capsule: { radius: 0.3, height: 1.7 }, length: 2.4, weight: 500 } },
    { label: 'Chicken', value: { capsule: { radius: 0.12, height: 0.4 }, weight: 2.5, stepAside: 0.6 } },
  ],
  handles: [{ kind: 'capsule', label: 'Capsule', bind: { radius: 'capsule/radius', height: 'capsule/height', offset: 'capsule/offset' }, space: 'local' }],
  excludes: [
    { component: 'controller', reason: 'a player\'s size, weight and strength are its controller\'s' },
    { component: 'physicsBody', reason: 'physics moves it' },
    { component: 'socketAttach', reason: 'a socket poses the object every step' },
    heldInViewExcludes('characterBody'),
  ],
  prefab: true,
  rules: [
    'It needs no collider: players, other characters and loose objects push it aside with or without one. With one, rays hit it too.',
    'Characters that already overlap when the game starts (two people hugging, a rider) are left as they are until they have come apart.',
  ],
};
