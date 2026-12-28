/**
 * What a construction material turns into as it is damaged
 * (`MaterialDef.voxel.damage`): the stages a built cell goes through from
 * its first crack to its rubble.
 *
 * A built cell's shape is its integrity (15 intact, 1–14 damaged, air
 * broken); what lowers it is the game's. A material that says nothing here
 * shows it as its kit's three stages (voxel damage-stages.ts: cracks, a hole
 * with many pieces, a hole with few). One that names looks shows:
 *
 * 1. **cracks** over its own look, from integrity `cracks` down, stronger
 *    the lower;
 * 2. **looks**: from each look's `from` down the cell is drawn in that other
 *    voxel material (broken concrete with its rebar bare, then worse),
 *    blended into its neighbours by weight and height as any two voxel
 *    materials are. The cell keeps its own material, so the game still reads
 *    concrete, and mends by raising its integrity;
 * 3. **a hole**, if `hole` says so: from there down the cell is not drawn and
 *    the faces round it carry its kit's pieces. It is still solid: left out
 *    (the default), the last look stays until the cell is air;
 * 4. **rubble**: when a hit breaks it (`ctx.voxels.damage`), `rubble.share`
 *    of its volume falls and lies as ground of the material `rubble.material`
 *    names.
 *
 * `edge` says how what is left of it ends round a hole: `square`, the cells'
 * own cubes; cut along ragged chunks, `rebar` with steel bars left in the
 * break (voxel carved-break.ts); or `sheet`, torn thin sheets with a hollow
 * between them, for sheet metal. A material that names looks is cut unless it
 * says `square`; one without looks is cut only where it says so, by its kit's
 * stages. A cut wall is never drawn as a hole: from `hole` down hardly
 * anything of the cell is left. `inside` is what the broken faces show, the
 * stuff the wall is made of (of torn sheets, their backs).
 *
 * Looks, the inside and rubble name project materials with a voxel part of
 * the construction or terrain use. An instance takes its parent's field by
 * field, so a painted concrete breaks as the bare one does. Pure value rules.
 */
import { isPlainObjectStrict } from '@thirdlight/shared';
import { DAMAGE_CRACKS_DEFAULT, DAMAGE_EDGES, DAMAGE_LOOKS_MAX, damageEdgeOf, damageLooksProblems, SHAPE_FULL, type DamageEdge, type DamageLooksSource } from '@thirdlight/voxel';
import type { ModelErrorV2 } from './errors';
import { fieldMissing, fieldType, fieldValue, idInvalid, ID_RE, unexpectedField } from './validate';

export { DAMAGE_EDGES, type DamageEdge };

/** One look of a damaged cell: the material it is drawn in from integrity `from` down. */
export interface VoxelDamageLook {
  /** A materialId of the project (one with a voxel part). */
  material: string;
  /** The highest integrity that wears it, 1–14: below the look before it. */
  from: number;
}

/** What a broken cell leaves. */
export interface VoxelRubble {
  /** A materialId of the project (one with a voxel part): what the rubble's ground is. */
  material: string;
  /** The share of the broken cell's volume that lies as rubble, 0–1 (absent: {@link VOXEL_DAMAGE_LIMITS.rubbleShareDefault}). */
  share?: number;
}

export interface VoxelDamage {
  /** The highest integrity that shows cracks, above the first look's (absent: 14; 0: none). Read with `looks`: without any, its kit's stages show. */
  cracks?: number;
  /** What its cells are drawn in as they break, in order, at most {@link VOXEL_DAMAGE_LIMITS.looksMax}. */
  looks?: VoxelDamageLook[];
  /** The highest integrity drawn as a hole, below the last look's (absent or 0: none); on a cut wall, the one from which hardly anything is left. Read with `looks`. */
  hole?: number;
  /** How what is left of it ends round a hole (absent: `ragged` with looks, `square` without). */
  edge?: DamageEdge;
  /** What the broken faces of a cut wall, or the backs of its torn sheets, show: a materialId of the project, one with a voxel part (absent: its first look, without looks itself). A square edge has none to show it on. */
  inside?: string;
  /** What it leaves when it breaks (absent: nothing). */
  rubble?: VoxelRubble;
}

export const VOXEL_DAMAGE_LIMITS = Object.freeze({
  looksMax: DAMAGE_LOOKS_MAX,
  /** The damaged integrities: 15 is intact, 0 is air. */
  integrityMin: 1,
  integrityMax: SHAPE_FULL - 1,
  cracksDefault: DAMAGE_CRACKS_DEFAULT,
  /** Broken masonry spreads and is partly carried off: a third of the wall's volume makes a heap that reads as its rubble without walling the hole up again. */
  rubbleShareDefault: 0.35,
});

/** The fields, in their canonical order. */
export const VOXEL_DAMAGE_FIELDS = ['cracks', 'looks', 'hole', 'edge', 'inside', 'rubble'] as const;
const LOOK_FIELDS = ['material', 'from'] as const;
const RUBBLE_FIELDS = ['material', 'share'] as const;

/** Reports the keys of `v` that `known` does not name. */
function onlyFields(v: Readonly<Record<string, unknown>>, known: readonly string[], path: string, errors: ModelErrorV2[]): void {
  for (const k of Object.keys(v)) if (!known.includes(k)) errors.push(unexpectedField(`${path}/${k}`, k, known.join(', ')));
}

function materialId(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (v === undefined) errors.push(fieldMissing(path, 'material'));
  else if (typeof v !== 'string') errors.push(fieldType(path, v, 'string (a materialId)'));
  else if (!ID_RE.test(v)) errors.push(idInvalid(path, v));
}

/** A damaged integrity, or 0 where `from` says so (none). */
function integrity(v: unknown, from: number, path: string, errors: ModelErrorV2[]): void {
  const to = VOXEL_DAMAGE_LIMITS.integrityMax;
  if (typeof v !== 'number') errors.push(fieldType(path, v, 'number'));
  else if (!Number.isInteger(v) || v < from || v > to) errors.push(fieldValue(path, v, `${from}-${to}`, 'a damaged cell has a whole integrity: 15 is intact, 0 is gone'));
}

/** A material's damage part, field by field (how its integrities follow each other and what it names are checked with instances folded in: {@link voxelDamageProblems}, {@link voxelDamageRefs}). */
export function validateVoxelDamage(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObjectStrict(value)) return void errors.push(fieldType(path, value, `object { ${VOXEL_DAMAGE_FIELDS.map((k) => `${k}?`).join(', ')} }`));
  onlyFields(value, VOXEL_DAMAGE_FIELDS, path, errors);
  const { looks, edge, inside, rubble } = value;
  for (const k of ['cracks', 'hole'] as const) if (value[k] !== undefined) integrity(value[k], 0, `${path}/${k}`, errors);
  if (edge !== undefined && !(DAMAGE_EDGES as readonly unknown[]).includes(edge)) errors.push(fieldValue(`${path}/edge`, edge, DAMAGE_EDGES.join(', '), 'how its damaged cells end round a hole'));
  if (inside !== undefined) materialId(inside, `${path}/inside`, errors);
  if (looks !== undefined) {
    if (!Array.isArray(looks)) return void errors.push(fieldType(`${path}/looks`, looks, 'array of { material, from }'));
    looks.forEach((l: unknown, i) => {
      const at = `${path}/looks/${i}`;
      if (!isPlainObjectStrict(l)) return void errors.push(fieldType(at, l, 'object { material, from }'));
      onlyFields(l, LOOK_FIELDS, at, errors);
      materialId(l['material'], `${at}/material`, errors);
      if (l['from'] === undefined) errors.push(fieldMissing(`${at}/from`, 'from'));
      else integrity(l['from'], VOXEL_DAMAGE_LIMITS.integrityMin, `${at}/from`, errors);
    });
  }
  if (rubble === undefined) return;
  if (!isPlainObjectStrict(rubble)) return void errors.push(fieldType(`${path}/rubble`, rubble, 'object { material, share? }'));
  onlyFields(rubble, RUBBLE_FIELDS, `${path}/rubble`, errors);
  materialId(rubble['material'], `${path}/rubble/material`, errors);
  const share = rubble['share'];
  if (share !== undefined && (typeof share !== 'number' || !(share >= 0 && share <= 1))) errors.push(fieldValue(`${path}/rubble/share`, share, '0-1', 'the rubble is a share of the broken volume'));
}

/**
 * What is wrong with how a damage part's integrities follow each other,
 * instances folded in (an instance may give `cracks` alone over its parent's
 * looks): the engine's own rule.
 */
export function voxelDamageProblems({ cracks, looks, hole, edge }: VoxelDamage): string[] {
  if (looks !== undefined) return damageLooksProblems({ cracks, looks, hole, edge });
  return Object.entries({ cracks, hole }).filter(([, v]) => v !== undefined).map(([k]) => `${k} is read with looks: without any, the kit's stages show`);
}

/** The damage part in canonical form: fields in their order; null when it says nothing. */
export function canonicalVoxelDamage(d: VoxelDamage): VoxelDamage | null {
  const out: VoxelDamage = {
    ...(d.cracks !== undefined ? { cracks: d.cracks } : {}),
    ...(d.looks !== undefined ? { looks: d.looks.map((l) => ({ material: l.material, from: l.from })) } : {}),
    ...(d.hole !== undefined ? { hole: d.hole } : {}),
    ...(d.edge !== undefined ? { edge: d.edge } : {}),
    ...(d.inside !== undefined ? { inside: d.inside } : {}),
    ...(d.rubble !== undefined ? { rubble: { material: d.rubble.material, ...(d.rubble.share !== undefined ? { share: d.rubble.share } : {}) } } : {}),
  };
  return Object.keys(out).length > 0 ? out : null;
}

/** The materials a damage part names, each with its path under the part. */
export function voxelDamageRefs(d: VoxelDamage | undefined): { readonly path: string; readonly material: string }[] {
  if (d === undefined) return [];
  return [
    ...(d.looks ?? []).map((l, i) => ({ path: `looks/${i}/material`, material: l.material })),
    ...(d.inside !== undefined ? [{ path: 'inside', material: d.inside }] : []),
    ...(d.rubble !== undefined ? [{ path: 'rubble/material', material: d.rubble.material }] : []),
  ];
}

/** A damage part as the runtime and the piece table read it: voxel ids for the materials it names, what it leaves out filled in. */
export interface VoxelDamageInfo {
  /** The highest integrity that shows cracks (0: none). */
  readonly cracks: number;
  /** What its cells are drawn in as they break: voxel material ids, each from an integrity down. Empty: its kit's stages show. */
  readonly looks: readonly { readonly material: number; readonly from: number }[];
  /** The highest integrity drawn as a hole, or from which hardly anything is left of a cut wall (0: none). */
  readonly hole: number;
  /** How what is left of it ends round a hole. */
  readonly edge: DamageEdge;
  /** The voxel material the broken faces of a cut wall show (0: a square edge has none). */
  readonly inside: number;
  /** What it leaves when it breaks: a voxel material id and the share of the broken volume (null: nothing). */
  readonly rubble: { readonly material: number; readonly share: number } | null;
}

/**
 * The damage part of voxel material `material` resolved with `voxelIdOf` (a materialId's voxel id; undefined: it has
 * none, and what names it is left out).
 */
export function voxelDamageInfo(material: number, d: VoxelDamage, voxelIdOf: (materialId: string) => number | undefined): VoxelDamageInfo {
  const looks = (d.looks ?? []).flatMap((l) => {
    const id = voxelIdOf(l.material);
    return id === undefined ? [] : [Object.freeze({ material: id, from: l.from })];
  });
  const rubble = d.rubble === undefined ? undefined : voxelIdOf(d.rubble.material);
  const shown = looks.length > 0;
  const edge = damageEdgeOf({ looks, edge: d.edge });
  const inside = (d.inside === undefined ? undefined : voxelIdOf(d.inside)) ?? looks[0]?.material ?? material;
  return Object.freeze({
    cracks: shown ? (d.cracks ?? VOXEL_DAMAGE_LIMITS.cracksDefault) : 0,
    looks: Object.freeze(looks),
    hole: shown ? (d.hole ?? 0) : 0,
    edge,
    inside: edge === 'square' ? 0 : inside,
    rubble: rubble === undefined ? null : Object.freeze({ material: rubble, share: d.rubble!.share ?? VOXEL_DAMAGE_LIMITS.rubbleShareDefault }),
  });
}

/** A resolved damage part as the piece table reads it (null: it names no looks and its cells stay square). What its broken faces show is the drawing's alone ({@link voxelBreakInsides}). */
export function damageLooksOf(material: number, info: VoxelDamageInfo): DamageLooksSource | null {
  const { looks, cracks, hole, edge } = info;
  if (looks.length === 0 && edge === 'square') return null;
  return { material, looks, ...(looks.length > 0 ? { cracks, hole } : {}), edge };
}

/**
 * What the broken faces show (a voxel material), by the one a cut cell is drawn in: the wall's own, for a break runs
 * on into the whole cells round it, and each of its looks. The first wall that names a look decides for it.
 */
export function voxelBreakInsides(damage: ReadonlyMap<number, VoxelDamageInfo>): Map<number, number> {
  const out = new Map<number, number>();
  for (const [material, { looks, inside }] of damage) {
    if (inside === 0) continue;
    for (const m of [material, ...looks.map((l) => l.material)]) if (!out.has(m)) out.set(m, inside);
  }
  return out;
}
