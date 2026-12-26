/**
 * The descriptor of the `senses` component (its own file, beside the format
 * in `senses.ts`). The registry (`descriptors.ts`) lists it with every other
 * component.
 *
 * Pure data.
 */
import { bool, list, num, obj, str, vec3 } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { SENSES_DEFAULTS, SENSES_EYES_MAX, SENSES_LIMITS, SENSES_TAGS_MAX } from './senses';

const L = SENSES_LIMITS;
const D = SENSES_DEFAULTS;

export const senses: ComponentDescriptor = {
  name: 'senses',
  label: 'Senses',
  tooltip: 'Notices others by itself: it sees who comes into its view and is not behind anything, hears the noises scripts make, and remembers for a while where they were. A script reads what it knows (ctx.senses) and decides what it does about it.',
  category: 'Gameplay',
  value: obj('senses', 'Senses', 'How well it sees and hears, and whom it looks out for (empty: a person who looks out for the players).', [
    num('sight', 'Sees as far as', 'How far it sees (0: it is blind).', { group: 'Eyes', min: L.sight.min, max: L.sight.max, step: 1, unit: 'm', default: D.sight, handle: 'view' }),
    num('angle', 'Sees as wide as', 'How wide it sees, from one side to the other. People notice what is within some 130° without turning the head, many animals nearly all round.', { group: 'Eyes', min: L.angle.min, max: L.angle.max, step: 5, unit: 'deg', default: D.angle, handle: 'view' }),
    num('notices', 'Notices after', 'How long somebody halfway to the end of its sight has to be in view until it is sure of them. Nearer is quicker; further off, at the edge of its view, or with only a head to be seen takes longer.', { group: 'Eyes', min: L.notices.min, max: L.notices.max, step: 0.1, unit: 's', default: D.notices }),
    num('near', 'Feels as near as', 'This near it notices anybody at once, whichever way it looks, unless a wall is between them.', { group: 'Eyes', min: L.near.min, max: L.near.max, step: 0.1, unit: 'm', default: D.near }),
    vec3('eyes', 'Eyes', 'Where its eyes are, from the object\'s origin and as it is turned. Empty: as high as the eyes of its character body, or at its origin when it has none (a camera, a lamp).', { group: 'Eyes', min: -SENSES_EYES_MAX, max: SENSES_EYES_MAX, step: 0.05, unit: 'm' }),
    num('hearing', 'Hears', 'How well it hears: a noise reaches it from so many times as far as it carries (0: it is deaf). Behind something solid it is heard half as far.', { group: 'Ears and memory', min: L.hearing.min, max: L.hearing.max, step: 0.1, unit: '×', default: D.hearing }),
    num('remembers', 'Remembers for', 'How long it knows where somebody was after it saw or heard them last.', { group: 'Ears and memory', min: L.remembers.min, max: L.remembers.max, step: 1, unit: 's', default: D.remembers }),
    bool('players', 'Looks out for players', 'It notices the players.', { group: 'Whom', default: D.players }),
    list('tags', 'And for these tags', 'It notices the objects with one of these tags too (people, animals, a ball).', str('*', 'Tag', 'A tag of the project.', { format: 'identifier', minLength: 1, maxLength: 32 }), { group: 'Whom', minItems: 1, maxItems: SENSES_TAGS_MAX, unique: true }),
  ]),
  add: { kind: 'menu', value: {} },
  // Somebody who walks and notices: what a script needs of them to let them act.
  create: [{ label: 'Person who notices others', menu: 'Gameplay', box: { size: [0.5, 1.8, 0.3], color: '#d9a05b' }, with: { characterBody: {}, walker: {} } }],
  presets: [
    { label: 'Person', value: {} },
    { label: 'On the lookout', value: { sight: 45, angle: 140, notices: 0.35, remembers: 45 } },
    { label: 'Lost in thought', value: { sight: 8, angle: 90, notices: 2, near: 0.8, hearing: 0.4, remembers: 6 } },
    { label: 'Wild animal', value: { sight: 40, angle: 300, notices: 0.4, near: 3, hearing: 2.5, remembers: 30 } },
    { label: 'Camera', value: { sight: 20, angle: 60, notices: 1, near: 0, hearing: 0, remembers: 0 } },
  ],
  handles: [{ kind: 'view', label: 'What it sees', bind: { range: 'sight', angle: 'angle' }, space: 'local', follows: 'rotation' }],
  excludes: [],
  prefab: true,
  rules: [
    'It looks to where the object faces: along its +Z, or the way a model on it faces that turns to where it goes (Face movement).',
    'Whatever holds a character hides one: walls, crates, terrain and voxels. A collider with "Eyes: See through it" and voxels that let light through do not. People and animals hide nobody.',
    'With only a head or an arm to be seen, somebody is noticed later than in full view; somebody crouched is as low as their capsule is then.',
  ],
};
