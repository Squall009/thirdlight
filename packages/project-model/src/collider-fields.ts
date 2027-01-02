/**
 * What a `collider` says beside its shape: the names of its optional fields,
 * and those for follow cameras and for the eyes of others.
 *
 * A follow camera moves in front of what comes between it and its target.
 * That is right for what stands there (a wall, a hill, a lift): the camera
 * would be behind it for as long as the player is. It is wrong for what only
 * passes by: a crate flying past or somebody crossing the street would throw
 * the view onto the player's back and out again. So a camera looks past
 * people, animals and loose objects, and stops at everything else, and
 * `camera` decides for one collider: a boulder that fills the view stops it,
 * a lamp post, a pane of glass or a curtain does not.
 *
 * Eyes (`senses`) are another matter: what a camera looks past may hide
 * somebody all the same (a curtain), and what holds a body may be seen
 * through (a pane of glass, a fence). Absent, nobody sees through it.
 *
 * And sound (`muffle`, acoustics.ts): a curtain hides somebody and muffles
 * little, a pane of glass the other way round.
 *
 * Pure data.
 */
import type { ModelErrorV2 } from './errors';
import type { ColliderCameraMode, ColliderSightMode } from './types-v2';
import { fieldValue, isPlainObject } from './validate';

/** A collider's fields beside its shape, in canonical order (each can be edited alone, and `null` removes it). */
export const COLLIDER_OPTIONAL_FIELDS = Object.freeze(['oneWay', 'layers', 'plane', 'depth', 'camera', 'sight', 'muffle', 'echo'] as const);
const OPTIONAL: readonly string[] = COLLIDER_OPTIONAL_FIELDS;

export const isColliderOptionalField = (name: string): boolean => OPTIONAL.includes(name);

/** What a follow camera does at a collider: it stops in front of it, or looks past it. */
export const COLLIDER_CAMERA_MODES = Object.freeze(['stop', 'pass'] as const satisfies readonly ColliderCameraMode[]);

const isMode = (v: unknown): v is ColliderCameraMode => (COLLIDER_CAMERA_MODES as readonly unknown[]).includes(v);

/** The `camera` field's errors. */
export function validateColliderCamera(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isMode(v)) errors.push(fieldValue(path, v, COLLIDER_CAMERA_MODES.join(' | '), 'camera says what a follow camera does at the collider: stop in front of it, or pass (look past it)'));
}

/** What a collider says about follow cameras (null: nothing, so it goes by what the object is). */
export function colliderCameraOf(collider: unknown): ColliderCameraMode | null {
  const v = isPlainObject(collider) ? collider['camera'] : undefined;
  return isMode(v) ? v : null;
}

/** A collider's canonical `camera` (absent when it names none, so it keeps its old canonical bytes). */
export function colliderCameraField(collider: unknown): { camera?: ColliderCameraMode } {
  const camera = colliderCameraOf(collider);
  return camera === null ? {} : { camera };
}

/** What eyes do at a collider: they stop at it, or see through it. */
export const COLLIDER_SIGHT_MODES = Object.freeze(['stop', 'pass'] as const satisfies readonly ColliderSightMode[]);

const isSight = (v: unknown): v is ColliderSightMode => (COLLIDER_SIGHT_MODES as readonly unknown[]).includes(v);

/** The `sight` field's errors. */
export function validateColliderSight(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isSight(v)) errors.push(fieldValue(path, v, COLLIDER_SIGHT_MODES.join(' | '), 'sight says whether others see through the collider: they stop at it, or pass (see through it)'));
}

/** Whether eyes see through a collider. */
export function colliderSeenThrough(collider: unknown): boolean {
  return isPlainObject(collider) && collider['sight'] === 'pass';
}

/** A collider's canonical `sight` (absent when it names none, so it keeps its old canonical bytes). */
export function colliderSightField(collider: unknown): { sight?: ColliderSightMode } {
  const v = isPlainObject(collider) ? collider['sight'] : undefined;
  return isSight(v) ? { sight: v } : {};
}
