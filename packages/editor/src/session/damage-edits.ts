/**
 * The damage card's edits, apart from its drawing: each returns a material's
 * damage part as the next `setMaterial` sends it (undefined: it says nothing
 * of its own; an instance then takes its parent's, field by field).
 *
 * Looks go from the least broken to the most, each worn from a lower
 * integrity than the one before it: one that is added starts below the last,
 * and a number is held between its neighbours'. How a break ends and what is
 * inside it stand without looks too.
 *
 * Pure.
 */
import type { MaterialDef } from '@thirdlight/project-model';
import { VOXEL_DAMAGE_LIMITS, type DamageEdge, type VoxelDamage, type VoxelDamageLook } from '@thirdlight/project-model/voxel-damage';
import { resolvedVoxelParts, voxelUseTakesKit } from '@thirdlight/project-model/voxel-materials';
import { damageEdgeOf } from '@thirdlight/voxel';

const L = VOXEL_DAMAGE_LIMITS;

/** Where the first look starts: cracks show for three steps of integrity before it. */
const FIRST_LOOK_FROM = 11;

type Own = VoxelDamage | undefined;

/** The materials a damage part of `self` may name: the project's other voxel materials of the construction and terrain uses, by name. */
export function damageMaterials(materials: readonly MaterialDef[], self: string): MaterialDef[] {
  const parts = resolvedVoxelParts(materials);
  const takes = (m: MaterialDef): boolean => {
    const use = parts.get(m.materialId)?.use;
    return m.materialId !== self && use !== undefined && voxelUseTakesKit(use);
  };
  return materials.filter(takes).sort((a, b) => a.name.localeCompare(b.name));
}

/** The part without the fields that say nothing (undefined: none is left). */
function said(d: { [K in keyof VoxelDamage]: VoxelDamage[K] | undefined }): Own {
  const { cracks, looks, hole, edge, inside, rubble } = d;
  const out: VoxelDamage = {
    ...(cracks !== undefined ? { cracks } : {}),
    ...(looks !== undefined && looks.length > 0 ? { looks } : {}),
    ...(hole !== undefined ? { hole } : {}),
    ...(edge !== undefined ? { edge } : {}),
    ...(inside !== undefined ? { inside } : {}),
    ...(rubble !== undefined ? { rubble } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The integrities look `i` of `looks` may start from, between its neighbours, the cracks and the hole `shown` has. */
function rangeAmong(looks: readonly VoxelDamageLook[], shown: VoxelDamage, i: number): { min: number; max: number } {
  const cracks = shown.cracks ?? 0;
  const above = i > 0 ? looks[i - 1]!.from : cracks > 0 ? cracks : L.integrityMax + 1;
  return { min: (looks[i + 1]?.from ?? shown.hole ?? 0) + 1, max: above - 1 };
}

/** The integrities look `i` of the part may start from. */
export function lookRange(own: Own, inherited: Own, i: number): { min: number; max: number } {
  return rangeAmong(own?.looks ?? [], { ...inherited, ...own }, i);
}

/** Whether one more look fits under the last. */
export function lookFits(own: Own, inherited: Own): boolean {
  const n = own?.looks?.length ?? 0;
  const { min, max } = lookRange(own, inherited, n);
  return n < L.looksMax && min <= max;
}

/** Look `i` drawn in `material`: one more where the list ends, gone when it is ''. */
export function withLook(own: Own, inherited: Own, i: number, material: string): Own {
  const looks = [...(own?.looks ?? [])];
  if (material === '') looks.splice(i, 1);
  else if (i < looks.length) looks[i] = { ...looks[i]!, material };
  else if (!lookFits(own, inherited)) return own;
  else {
    const { min, max } = lookRange(own, inherited, looks.length);
    const from = looks.length === 0 ? FIRST_LOOK_FROM : Math.ceil(looks.at(-1)!.from / 2);
    looks.push({ material, from: Math.min(max, Math.max(min, from)) });
  }
  // Cracks and a hole are read with looks: they go with the last of them.
  return looks.length > 0 ? said({ ...own, looks }) : said({ edge: own?.edge, inside: own?.inside, rubble: own?.rubble });
}

export function withLookFrom(own: Own, i: number, from: number): Own {
  return said({ ...own, looks: own?.looks?.map((l, k) => (k === i ? { ...l, from } : l)) });
}

/** Cracks from `value` down (0: none; undefined: the parent's or the default), held above the first look it shows. */
export function withCracks(own: Own, inherited: Own, value: number | undefined): Own {
  const first = (own?.looks ?? inherited?.looks)?.[0]?.from ?? 0;
  return said({ ...own, cracks: value === undefined ? undefined : value < 1 ? 0 : Math.max(first + 1, value) });
}

/** A hole from `value` down (0: never; undefined: the parent's or none). */
export function withHole(own: Own, value: number | undefined): Own {
  return said({ ...own, hole: value });
}

/** How its breaks end: its own, its parent's or the default for the looks it shows. */
export function edgeShown(own: Own, inherited: Own): DamageEdge {
  return damageEdgeOf({ looks: own?.looks ?? inherited?.looks ?? [], edge: own?.edge ?? inherited?.edge });
}

/** Breaks that end as `edge` (undefined: the parent's or the default). */
export function withEdge(own: Own, edge: DamageEdge | undefined): Own {
  return said({ ...own, edge });
}

/** Breaks that show `material` inside ('': the parent's or the default). */
export function withInside(own: Own, material: string): Own {
  return said({ ...own, inside: material === '' ? undefined : material });
}

/** What it leaves when it breaks ('': nothing of its own). */
export function withRubble(own: Own, material: string): Own {
  return said({ ...own, rubble: material === '' ? undefined : { ...own?.rubble, material } });
}

/** The share of what breaks that lies as rubble (undefined: the default). */
export function withRubbleShare(own: Own, share: number | undefined): Own {
  return own?.rubble === undefined ? own : said({ ...own, rubble: { material: own.rubble.material, ...(share !== undefined ? { share } : {}) } });
}
