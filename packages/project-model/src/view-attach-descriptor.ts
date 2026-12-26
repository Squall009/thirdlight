/**
 * The descriptor of the `viewAttach` component (its own file, beside the
 * format in `view-attach.ts`). The registry (`descriptors.ts`) lists it with
 * every other component.
 *
 * Pure data.
 */
import { entity, num, obj, vec3 } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { VIEW_ATTACH_CONFLICTS, VIEW_ATTACH_LIMITS } from './view-attach';

const L = VIEW_ATTACH_LIMITS;

/** Why each of these cannot sit on a held object (each names the held one as its own conflict too). */
const REASONS: Readonly<Record<(typeof VIEW_ATTACH_CONFLICTS)[number], string>> = {
  collider: 'the view places a held object every step; a physics body is posed by physics',
  controller: 'the view places a held object every step; the player is moved by its controller',
  mover: 'a mover and the view would both place it',
  patrol: 'a patrol and the view would both place it',
  gravity: 'a held object does not fall',
  faceMovement: 'the view turns a held object; it does not face its movement',
  netTransform: 'its server and the view would both place it',
  socketAttach: 'a socket and the view would both place it',
  characterBody: 'what is held in the view is not pushed aside',
  walker: 'the view places a held object every step; it does not walk',
  virtualCamera: 'a camera is not held in a view',
};

/** The reason `component` and the held object exclude each other (both descriptors give it). */
export const heldInViewExcludes = (component: (typeof VIEW_ATTACH_CONFLICTS)[number]): { component: 'viewAttach'; reason: string } => ({ component: 'viewAttach', reason: REASONS[component] });

export const viewAttach: ComponentDescriptor = {
  name: 'viewAttach',
  label: 'Held in the view',
  tooltip: 'Goes wherever a camera looks, at a fixed place in its picture: a tool or a weapon in front of a first person camera, a cockpit, a lantern. It never trails behind the view, is drawn in front of everything that is not held (so it never cuts into a wall) and casts no shadow. Its own position in the scene is not used.',
  category: 'Object',
  value: obj('viewAttach', 'Held in the view', 'The camera it is held in and its place in the picture.', [
    entity('camera', 'Camera', 'The virtual camera it is held in: it shows only while the view is there (none: whichever camera is live).', { component: 'virtualCamera', anyScene: true }),
    vec3('position', 'Place', 'Metres to the right, up and ahead of the camera.', { min: -L.offset, max: L.offset, step: 0.01, unit: 'm', default: [0, 0, 0], labels: ['right', 'up', 'ahead'] }),
    { type: 'quat', key: 'rotation', label: 'Rotation', tooltip: 'How it is turned from facing ahead: an object faces its +Z, as models are made (the Inspector shows degrees).', default: [0, 0, 0, 1] },
    vec3('scale', 'Scale', 'Its size in the view (its own scale is not used).', { min: L.scaleMin, max: L.scaleMax, step: 0.05, default: [1, 1, 1] }),
    num('fovY', 'Own field of view', 'The vertical field of view it is drawn with, whatever the view\'s own is: it keeps its size while the view zooms, and its shape in a wide view (absent: the view\'s).', { min: L.fovY.min, max: L.fovY.max, step: 1, unit: 'deg' }),
  ]),
  // Where the right hand of someone looking ahead is: a hand's breadth to the side and down, half a metre away.
  add: { kind: 'menu', value: { position: [0.2, -0.2, 0.5] } },
  create: [
    // A placeholder the size of a hand tool with its handle toward the camera, until a model takes its place.
    { label: 'Object held in the view', menu: 'Cameras', box: { size: [0.05, 0.1, 0.4], color: '#4a4f57' }, value: { position: [0.2, -0.2, 0.5] } },
  ],
  handles: [],
  excludes: VIEW_ATTACH_CONFLICTS.map((c) => ({ component: c, reason: REASONS[c] })),
  prefab: true,
};
