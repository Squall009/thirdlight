/**
 * Swappable character parts: the `parts` component, the shared-skeleton
 * option of a model, and a skinned model version's joint lists.
 *
 * - `parts` (on an object with `model`, the rig): `slots` maps a slot name
 *   (the game's: `chest`, `boots`) to the part asset worn there (null: none)
 *   and its shadow setting (`castShadow: false` stored only when off). Any
 *   part of the rig fits any slot; a part is a model asset whose `partFor`
 *   names the object's model asset (checked against the catalog with the
 *   scene). A prefab carries it like any component: its slots are the
 *   defaults of every copy.
 * - `model.skeleton: 'shared'`: the model's skinned meshes draw from one bone
 *   palette (one skeleton) instead of a skeleton copy each. Absent: a copy
 *   each, as models always drew. A model that wears parts draws from one
 *   palette whatever this says (the parts bind to it).
 * - A model version's `skin` (recorded at import): the joint names of each
 *   skin, in skin order then joint order, as three.js names the nodes
 *   (`model-rig.ts`). The part check compares these names, so a command can
 *   refuse a part whose bones the rig lacks without reading the files.
 */
import { isPlainObject } from '@thirdlight/shared';

import { ID_RE, fieldType, fieldValue, pointerSegment, unexpectedField } from './validate';
import type { ModelErrorV2 } from './errors';

/**
 * The most slots one object wears. A slot is a skinned draw per material per
 * pass for every character that wears it: the bound is what a character may
 * cost to draw, not a count of the project's parts (a game has any number).
 */
export const PARTS_MAX_SLOTS = 32;

/** A slot name: a letter, then letters, digits or `_` (32 characters at most). */
export const PART_SLOT_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

/**
 * Skins a model file may hold and joints a skin may have: the importer's
 * caps, so every stored joint list fits them.
 */
export const MODEL_MAX_SKINS = 4;
export const MODEL_MAX_SKIN_JOINTS = 128;
/** A joint's name as the file names it (three.js's sanitized node name). */
export const SKIN_JOINT_NAME_MAX = 256;

/** The bone names listed in a part's refusal (the count says how many more). */
export const PART_BONES_LISTED = 8;

export const PARTS_FIELDS = ['slots'] as const;

/** The model component's skeleton modes (absent: a skeleton copy per skinned mesh). */
export const MODEL_SKELETON_MODES = ['shared'] as const;
export type ModelSkeletonMode = (typeof MODEL_SKELETON_MODES)[number];

export interface PartSlot {
  /** The part asset worn here (null: nothing). */
  asset: string | null;
  /** false: the part casts no shadow (absent: it does). */
  castShadow?: false;
}

export interface PartsComponent {
  slots: Record<string, PartSlot>;
}

/** One skin of a model version: its joints' names in joint order. */
export interface ModelSkinJoints {
  joints: string[];
}

export function validatePartsComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return void errors.push(fieldType(path, value, 'object { slots }'));
  for (const k of Object.keys(value)) if (k !== 'slots') errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, 'slots'));
  const slots = value['slots'];
  if (!isPlainObject(slots)) return void errors.push(fieldType(`${path}/slots`, slots, 'object { <slot>: { asset, castShadow? } }'));
  const names = Object.keys(slots);
  if (names.length > PARTS_MAX_SLOTS) errors.push(fieldValue(`${path}/slots`, names.length, `at most ${PARTS_MAX_SLOTS} slots`, `an object wears at most ${PARTS_MAX_SLOTS} parts (PARTS_MAX_SLOTS)`));
  for (const name of names) {
    const p = `${path}/slots/${pointerSegment(name)}`;
    if (!PART_SLOT_RE.test(name)) errors.push(fieldValue(p, name, 'a letter, then letters, digits or _ (at most 32)', 'a slot name is an identifier'));
    const slot = slots[name];
    if (!isPlainObject(slot)) {
      errors.push(fieldType(p, slot, 'object { asset, castShadow? }'));
      continue;
    }
    for (const k of Object.keys(slot)) if (k !== 'asset' && k !== 'castShadow') errors.push(unexpectedField(`${p}/${pointerSegment(k)}`, k, 'asset, castShadow'));
    const asset = slot['asset'];
    if (asset !== null && (typeof asset !== 'string' || !ID_RE.test(asset))) errors.push(fieldValue(`${p}/asset`, asset, 'a model assetId or null', 'a slot wears a part asset (null: nothing)'));
    if (slot['castShadow'] !== undefined && slot['castShadow'] !== false) errors.push(fieldValue(`${p}/castShadow`, slot['castShadow'], 'false (absent: it casts)', 'castShadow is stored only when off'));
  }
}

/** Slots in name order, each field by field. */
export function canonicalParts(c: PartsComponent): PartsComponent {
  const slots: Record<string, PartSlot> = {};
  for (const name of Object.keys(c.slots).sort()) {
    const s = c.slots[name]!;
    slots[name] = { asset: s.asset, ...(s.castShadow === false ? { castShadow: false as const } : {}) };
  }
  return { slots };
}

export function validateModelSkeleton(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (value !== undefined && !(MODEL_SKELETON_MODES as readonly unknown[]).includes(value)) errors.push(fieldValue(path, value, '"shared" (absent: a skeleton copy per skinned mesh)', 'skeleton is "shared" or absent'));
}

/** A version's `skin` record: 1–4 skins of 1–128 named joints. */
export function validateSkinJoints(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!Array.isArray(value) || value.length < 1 || value.length > MODEL_MAX_SKINS) return void errors.push(fieldValue(path, value, `1-${MODEL_MAX_SKINS} skins`, 'skin lists each skin of the file with its joint names'));
  value.forEach((s, i) => {
    const p = `${path}/${i}`;
    if (!isPlainObject(s)) return void errors.push(fieldType(p, s, 'object { joints }'));
    for (const k of Object.keys(s)) if (k !== 'joints') errors.push(unexpectedField(`${p}/${pointerSegment(k)}`, k, 'joints'));
    const joints = s['joints'];
    if (!Array.isArray(joints) || joints.length < 1 || joints.length > MODEL_MAX_SKIN_JOINTS || !joints.every((j) => typeof j === 'string' && j.length <= SKIN_JOINT_NAME_MAX)) {
      errors.push(fieldValue(`${p}/joints`, joints, `1-${MODEL_MAX_SKIN_JOINTS} joint names (each at most ${SKIN_JOINT_NAME_MAX} characters)`, 'joints are the skin\'s joint names in joint order'));
    }
  });
}

export function canonicalSkinJoints(skin: readonly ModelSkinJoints[]): ModelSkinJoints[] {
  return skin.map((s) => ({ joints: [...s.joints] }));
}

/** Every joint name of a version's skins (the union, each once). */
export function skinJointNames(skin: readonly ModelSkinJoints[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const s of skin) for (const j of s.joints) out.add(j);
  return out;
}

/** The part's joints its rig lacks by name, in the part's order (each once). */
export function missingPartBones(part: readonly ModelSkinJoints[], rig: readonly ModelSkinJoints[]): string[] {
  const have = skinJointNames(rig);
  return [...skinJointNames(part)].filter((j) => !have.has(j));
}
