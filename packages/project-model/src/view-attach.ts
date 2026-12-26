/**
 * The `viewAttach` component (v4 scenes) — the object is held in a camera's
 * view and goes wherever that looks: a tool or a weapon in front of a first
 * person camera, a cockpit, a lantern in the hand.
 *
 * - `camera`: the virtual camera it is held in (absent: whichever is live).
 *   It is in the picture only while the view is where that camera is; a view
 *   on its way to another camera leaves it out.
 * - `position`: metres to the right, up and ahead of the camera.
 * - `rotation`: how it is turned from facing ahead (an object faces its +Z,
 *   as models are made).
 * - `scale`: its size there (its own scale is not used).
 * - `fovY`: a vertical field of view of its own, in degrees (absent: the
 *   view's). It keeps its size and shape while the view zooms or is set wide.
 *
 * The simulation places it in every step, after the view (so page, worker,
 * export and replays agree and scripts read where it is); the renderer places
 * it once more by the camera a frame is drawn with, so it never trails. It is
 * drawn in front of everything that is not held, so it never cuts into a
 * wall, and casts no shadow.
 *
 * Pure: no I/O, no three.js.
 */
import { isPlainObject } from '@thirdlight/shared';

import { VIRTUAL_CAMERA_LIMITS } from './cameras';
import type { ModelErrorV2 } from './errors';
import { ID_RE } from './validate';

export interface ViewAttachComponent {
  camera?: string;
  position?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
  fovY?: number;
}

/** What scripts write of a held object while the game runs (`ctx.entity(id).set('viewAttach', …)`), over what is authored. */
export type ViewAttachOverride = Readonly<Pick<ViewAttachComponent, 'position' | 'rotation' | 'scale' | 'fovY'>>;

export const VIEW_ATTACH_FIELDS = ['camera', 'position', 'rotation', 'scale', 'fovY'] as const;

/**
 * Engine limits: within 100 m of the camera (a cockpit's walls, a sign across
 * the view; what is farther belongs to the scene); a scale as a socket's; a
 * field of view as a camera's.
 */
export const VIEW_ATTACH_LIMITS = Object.freeze({ offset: 100, scaleMin: 0.001, scaleMax: 1000, fovY: VIRTUAL_CAMERA_LIMITS.fovY });

/** The components a held object cannot carry: each places its object itself. */
export const VIEW_ATTACH_CONFLICTS = ['collider', 'controller', 'mover', 'patrol', 'gravity', 'faceMovement', 'netTransform', 'socketAttach', 'characterBody', 'walker', 'virtualCamera'] as const;

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown, expected?: string): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}), ...(expected !== undefined ? { expected } : {}) } as ModelErrorV2);
}
const num = (v: unknown, lo: number, hi: number): boolean => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const vec = (v: unknown, n: number, lo: number, hi: number): boolean => Array.isArray(v) && v.length === n && v.every((x) => num(x, lo, hi));

export function validateViewAttachComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, 'a viewAttach component is an object { camera?, position?, rotation?, scale?, fovY? }', value);
  for (const k of Object.keys(value)) {
    if (!(VIEW_ATTACH_FIELDS as readonly string[]).includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown field "${k}"`, k, VIEW_ATTACH_FIELDS.join(', '));
  }
  const camera = value['camera'];
  if (camera !== undefined && (typeof camera !== 'string' || !ID_RE.test(camera))) err(errors, 'field_value', `${path}/camera`, 'camera names a virtual camera (an entity id)', camera);
  const L = VIEW_ATTACH_LIMITS;
  if (value['position'] !== undefined && !vec(value['position'], 3, -L.offset, L.offset)) err(errors, 'field_value', `${path}/position`, `position is [right, up, ahead] metres from the camera, each ±${L.offset}`, value['position']);
  const r = value['rotation'];
  if (r !== undefined) {
    if (!vec(r, 4, -1.0001, 1.0001)) err(errors, 'field_value', `${path}/rotation`, 'rotation is a quaternion [x, y, z, w]', r);
    else if (Math.abs(Math.hypot(...(r as number[])) - 1) > 1e-4) err(errors, 'field_value', `${path}/rotation`, 'rotation quaternion must have unit length within 1e-4', r);
  }
  if (value['scale'] !== undefined && !vec(value['scale'], 3, L.scaleMin, L.scaleMax)) err(errors, 'field_value', `${path}/scale`, `scale is [x, y, z], each ${L.scaleMin}–${L.scaleMax}`, value['scale']);
  if (value['fovY'] !== undefined && !num(value['fovY'], L.fovY.min, L.fovY.max)) err(errors, 'field_value', `${path}/fovY`, `fovY is a vertical field of view in degrees, ${L.fovY.min}–${L.fovY.max}`, value['fovY']);
}

export function canonicalViewAttach(c: ViewAttachComponent): ViewAttachComponent {
  return {
    ...(c.camera !== undefined ? { camera: c.camera } : {}),
    ...(c.position !== undefined ? { position: [c.position[0], c.position[1], c.position[2]] as [number, number, number] } : {}),
    ...(c.rotation !== undefined ? { rotation: [c.rotation[0], c.rotation[1], c.rotation[2], c.rotation[3]] as [number, number, number, number] } : {}),
    ...(c.scale !== undefined ? { scale: [c.scale[0], c.scale[1], c.scale[2]] as [number, number, number] } : {}),
    ...(c.fovY !== undefined ? { fovY: c.fovY } : {}),
  };
}
