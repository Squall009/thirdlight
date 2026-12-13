/**
 * The bind rule of a part on its rig, on plain matrices (column-major, the
 * file's own numbers), so the page's prepare (three.js) and the build's
 * check (no three.js) apply the one rule.
 *
 * A part binds to its rig's bones by name. Its bind pose fits when one
 * matrix C makes every joint's inverse bind the rig's times C
 * (IBM_part[i] = IBM_rig[i] · C): a part exported with its whole bind moved,
 * turned or scaled from the rig's still fits, and C goes into the part
 * mesh's bind matrix. No single C within {@link PART_BIND_TOLERANCE}:
 * `part_bind_mismatch`, naming the bone that fits worst.
 *
 * The rig's palette is the union of its skins, skin by skin in the file's
 * skin order, then joint order; a bone bound two ways (two skins with
 * different inverse binds) has two entries, and each part joint takes the
 * entry of its name that fits best.
 */
import { invertMat4, mulMat4 } from '@thirdlight/shared';

import { PART_BONES_LISTED, type ModelSkinJoints } from './parts';

/**
 * How far a part's inverse bind may be from the rig's times the common
 * transform: the largest element difference over the larger of 1 and the
 * part matrix's largest element. Float32 binds exported by different tools
 * agree to about 1e-6; a joint placed elsewhere differs by centimetres.
 */
export const PART_BIND_TOLERANCE = 1e-3;

/** The largest element difference of two matrices, over the larger of 1 and `b`'s largest element. */
export function bindError(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let diff = 0;
  let size = 1;
  for (let i = 0; i < 16; i += 1) {
    diff = Math.max(diff, Math.abs(a[i]! - b[i]!));
    size = Math.max(size, Math.abs(b[i]!));
  }
  return diff / size;
}

/** A rig's palette as the rule reads it: each entry's inverse bind, and the entries by bone name. */
export interface PartBindPalette {
  readonly inverses: readonly ArrayLike<number>[];
  readonly byName: ReadonlyMap<string, readonly number[]>;
}

export type PartBindFit = { readonly ok: true; readonly c: number[]; readonly map: number[] } | { readonly ok: false; readonly bone: string; readonly error: number };

/**
 * The one C with part inverse bind = rig inverse bind × C for every joint,
 * and each joint's palette entry (the one of its name that fits best); else
 * the joint that fits worst. Every joint's name is in the palette (the
 * bone check comes first).
 */
export function solvePartBind(joints: readonly { readonly name: string; readonly inverse: ArrayLike<number> }[], palette: PartBindPalette): PartBindFit {
  const m: number[] = new Array<number>(16).fill(0);
  const fitWith = (c: readonly number[]): { map: number[]; worst: number; worstBone: string } => {
    const map: number[] = [];
    let worst = 0;
    let worstBone = '';
    for (const j of joints) {
      let best = -1;
      let bestErr = Infinity;
      for (const e of palette.byName.get(j.name) ?? []) {
        const err = bindError(mulMat4(m, palette.inverses[e]!, c), j.inverse);
        if (err < bestErr) {
          bestErr = err;
          best = e;
        }
      }
      map.push(Math.max(0, best));
      if (bestErr > worst) {
        worst = bestErr;
        worstBone = j.name;
      }
    }
    return { map, worst, worstBone };
  };
  const first = joints[0];
  if (first === undefined) return { ok: true, c: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], map: [] };
  // C from the first joint (each of its entries tried), checked on all.
  let bestFit: { c: number[]; map: number[]; worst: number; worstBone: string } | null = null;
  for (const e of palette.byName.get(first.name) ?? []) {
    const c = mulMat4(new Array<number>(16).fill(0), invertMat4(new Array<number>(16).fill(0), palette.inverses[e]!), first.inverse);
    const fit = fitWith(c);
    if (bestFit === null || fit.worst < bestFit.worst) bestFit = { c, ...fit };
  }
  if (bestFit === null) return { ok: false, bone: first.name, error: Infinity };
  if (bestFit.worst > PART_BIND_TOLERANCE) return { ok: false, bone: bestFit.worstBone, error: bestFit.worst };
  return { ok: true, c: bestFit.c, map: bestFit.map };
}

/** The message of a part with bones its rig lacks (the first ones named). */
export function partBonesMissingMessage(missing: readonly string[]): string {
  const more = missing.length > PART_BONES_LISTED ? ` and ${missing.length - PART_BONES_LISTED} more` : '';
  return `the rig has no bone ${missing.slice(0, PART_BONES_LISTED).map((n) => `'${n}'`).join(', ')}${more} (${missing.length} missing)`;
}

/** The message of a part whose binds no one transform fits. */
export function partBindMismatchMessage(bone: string, error: number): string {
  return `no one transform of the rig's binds fits the part's: bone '${bone}' is off by ${error.toExponential(2)} (relative; at most ${PART_BIND_TOLERANCE})`;
}

/** A skin as a file holds it: its joints' names and inverse binds (16 numbers a joint; null: unreadable). */
export interface PartSkinBinds extends ModelSkinJoints {
  readonly inverseBinds: readonly number[] | null;
}

/** A rig's palette from its file's skins (null: a skin's binds could not be read). */
export function partBindPaletteOf(rigSkins: readonly PartSkinBinds[]): PartBindPalette | null {
  const inverses: number[][] = [];
  const byName = new Map<string, number[]>();
  for (const skin of rigSkins) {
    if (skin.inverseBinds === null) return null;
    skin.joints.forEach((name, j) => {
      const inverse = skin.inverseBinds!.slice(j * 16, j * 16 + 16);
      const list = byName.get(name) ?? [];
      if (list.some((e) => bindError(inverses[e]!, inverse) <= PART_BIND_TOLERANCE)) return;
      list.push(inverses.length);
      inverses.push(inverse);
      byName.set(name, list);
    });
  }
  return { inverses, byName };
}

export interface PartBindProblem {
  readonly code: 'part_bones_missing' | 'part_bind_mismatch' | 'part_not_skinned';
  readonly message: string;
  readonly bone?: string;
}

/**
 * Whether a part's file fits its rig's (both as read from the files): its
 * bones by name, then the common transform of each of its skins. Null: it
 * fits, or a skin's binds could not be read (the page checks them).
 */
export function partBindProblem(partSkins: readonly PartSkinBinds[], rigSkins: readonly PartSkinBinds[]): PartBindProblem | null {
  if (partSkins.length === 0) return { code: 'part_not_skinned', message: 'the part has no skinned mesh: a part is drawn by the rig\'s bones' };
  const palette = partBindPaletteOf(rigSkins);
  if (palette === null) return null;
  const missing = [...new Set(partSkins.flatMap((s) => s.joints))].filter((n) => !palette.byName.has(n));
  if (missing.length > 0) return { code: 'part_bones_missing', message: partBonesMissingMessage(missing), bone: missing[0]! };
  for (const skin of partSkins) {
    if (skin.inverseBinds === null) continue;
    const fit = solvePartBind(skin.joints.map((name, j) => ({ name, inverse: skin.inverseBinds!.slice(j * 16, j * 16 + 16) })), palette);
    if (!fit.ok) return { code: 'part_bind_mismatch', message: partBindMismatchMessage(fit.bone, fit.error), bone: fit.bone };
  }
  return null;
}
