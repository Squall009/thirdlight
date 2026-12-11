/**
 * The large-plant set's override commands, voxel world ops on the project's
 * one undo line (a step each): `plantsErase` (no plant at a candidate, or an
 * added plant taken away), `plantsMove` (a plant's place, turn and size),
 * `plantsAdd` (a plant of a species where the rules put none) and
 * `plantsRestore` (a candidate's plant as its rules make it again). `plantsErase`
 * and `plantsAdd` also take a brush (`at` and `radius` in place of one plant's
 * name or pose): every plant standing in it erased, or the species grown in it
 * by its own density and spacing (brushPlantsOf), each plant kept as one erase
 * or one added plant of the overrides, so a brush is the hand edits it stands
 * for and outlives every regeneration as they do. Each
 * writes `plants/overrides.json` (the world's other files are not touched
 * here: the prop overlays follow from the records once the step is done,
 * plant-commands.ts). A plant is named by its candidate key
 * (`<dressing>:<species>:<ix>,<iz>`, large-plants.ts) or, added by hand, as
 * `+<n>` (its place in the added list).
 */
import { join } from 'node:path';
import { brushPlantsOf, canonicalPlantOverrides, effectivePlants, encodePlantOverrides, decodePlantOverrides, parsePlantKey, plantBrushError, plantPoseError, plantsWithin, type PlantOverrides, type PlantPose, type PointSurfaceSource, type VoxelCoverTable } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';
import { sha256HexNative } from './digest';
import { PLANTS_FOLDER, PLANT_OVERRIDES_FILE, readPlantLists, readPlantOverrideBytes } from './voxel-plants';
import { refuse, type VoxelWorldError } from './voxel-world-answers';

/** The plant override ops. */
export const PLANT_OPS = ['plantsErase', 'plantsMove', 'plantsAdd', 'plantsRestore'] as const;
export type PlantOp = (typeof PLANT_OPS)[number];

export function isPlantOp(op: unknown): op is PlantOp {
  return typeof op === 'string' && (PLANT_OPS as readonly string[]).includes(op);
}

/** Each op's arguments (unknown fields refused). */
export const PLANT_OP_FIELDS: Readonly<Record<PlantOp, readonly string[]>> = Object.freeze({
  plantsErase: ['world', 'plant', 'at', 'radius'],
  plantsMove: ['world', 'plant', 'at', 'yaw', 'scale'],
  plantsAdd: ['world', 'dressing', 'species', 'at', 'yaw', 'scale', 'radius'],
  plantsRestore: ['world', 'plant'],
});

/** An override file change: its bytes before and after (null: no file) and its hash before (what the write expects to replace). */
export interface PlantOverridesFlip {
  readonly before: Uint8Array | null;
  readonly after: Uint8Array | null;
}

/** Where the overrides file of a world lies. */
export const plantOverridesDir = (worldDir: string): string => join(worldDir, PLANTS_FOLDER);

/** The hash the staged write expects to find (null: no file). */
export const plantOverridesHash = (bytes: Uint8Array | null): string | null => (bytes === null ? null : sha256HexNative(bytes));


/** What a brush add reads, asked only when one is sent: the large species the materials grow, and the world's cells (no prop overlay). */
export type PlantBrushSource = () => { readonly table: VoxelCoverTable; readonly src: PointSurfaceSource };

const same = (a: PlantPose, b: PlantPose): boolean => a.yaw === b.yaw && a.scale === b.scale && a.at.every((v, i) => v === b.at[i]);

/**
 * The overrides an op leaves (its arguments checked against the world's lists and overrides as their files hold
 * them), as the file's bytes before and after; or its refusal (`no_change` when it changes nothing).
 */
export function plantOpFlip(worldDir: string, op: PlantOp, a: Record<string, unknown>, brush?: PlantBrushSource): PlantOverridesFlip | { ok: false; error: VoxelWorldError } {
  const before = readPlantOverrideBytes(worldDir);
  let o: PlantOverrides;
  try {
    o = decodePlantOverrides(before);
  } catch (e) {
    return refuse('plants_unreadable', 'conflict', `the world's plant overrides cannot be read (${e instanceof Error ? e.message : String(e)}): mend or remove ${PLANTS_FOLDER}/${PLANT_OVERRIDES_FILE}`);
  }
  const erased = new Set(o.erased);
  const moved: Record<string, PlantPose> = { ...o.moved };
  const added = [...o.added];
  const pose = (): PlantPose | { ok: false; error: VoxelWorldError } => {
    const why = plantPoseError(a);
    if (why !== null) return refuse('invalid_args', 'validation', why, `/args/${why.split(' ')[0]}`);
    const at = a['at'] as number[];
    return { at: [at[0]!, at[1]!, at[2]!], yaw: a['yaw'] as number, scale: a['scale'] as number };
  };
  const brushed = 'radius' in a;
  const centre = (): [number, number, number] | { ok: false; error: VoxelWorldError } => {
    const why = plantBrushError(a);
    if (why !== null) return refuse('invalid_args', 'validation', why, `/args/${why.split(' ')[0]}`);
    const at = a['at'] as number[];
    return [at[0]!, at[1]!, at[2]!];
  };
  if (brushed && op === 'plantsErase') {
    if (a['plant'] !== undefined) return refuse('invalid_args', 'validation', 'a brush erase names no plant: at and radius, or plant alone', '/args/plant');
    const c = centre();
    if ('ok' in c) return c;
    const r = a['radius'] as number;
    const inside = plantsWithin(effectivePlants(readPlantLists(worldDir).values(), o).plants, c[0], c[2], r);
    if (inside.length === 0) return refuse('no_change', 'validation', `no large plant stands within ${r} m of (${c[0]}, ${c[2]})`);
    const gone = new Set<number>();
    for (const p of inside) {
      if (p.id.startsWith('+')) gone.add(Number(p.id.slice(1)));
      else {
        erased.add(p.id);
        delete moved[p.id];
      }
    }
    for (const n of [...gone].sort((x, y) => y - x)) added.splice(n, 1);
  } else if (op === 'plantsAdd') {
    if (typeof a['dressing'] !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(a['dressing'])) return refuse('invalid_args', 'validation', 'dressing names a dressing id', '/args/dressing');
    if (!Number.isInteger(a['species']) || (a['species'] as number) < 0) return refuse('invalid_args', 'validation', "species is the species' place in the dressing's list", '/args/species');
    if (brushed) {
      const extra = ['yaw', 'scale'].find((k) => a[k] !== undefined);
      if (extra !== undefined) return refuse('invalid_args', 'validation', `a brush add takes each plant's ${extra} from its species' range: send at and radius, or at, yaw and scale for one plant`, `/args/${extra}`);
      const c = centre();
      if ('ok' in c) return c;
      if (brush === undefined) return refuse('invalid_args', 'validation', 'this world cannot be read for a brush add here', '/args/radius');
      const { table, src } = brush();
      const pick = { dressing: a['dressing'], species: a['species'] as number };
      const r = a['radius'] as number;
      const grown = brushPlantsOf(src, table, pick, c[0], c[2], r, effectivePlants(readPlantLists(worldDir).values(), o).plants);
      if (grown === null) return refuse('invalid_args', 'validation', `no voxel material grows a large species ${pick.species} of dressing ${pick.dressing}: name the dressing on a ground material, and pick a species of class large`, '/args/species');
      if (grown.length === 0) return refuse('no_change', 'validation', `nothing to add within ${r} m of (${c[0]}, ${c[2]}): no ground there names dressing ${pick.dressing}, or every spot is within the species' spacing (or another's clearOthers) of a plant standing`);
      added.push(...grown);
    } else {
      const p = pose();
      if ('ok' in p) return p;
      added.push({ dressing: a['dressing'], species: a['species'] as number, ...p });
    }
  } else {
    const name = a['plant'];
    if (op === 'plantsErase' && a['at'] !== undefined) return refuse('invalid_args', 'validation', 'a brush erase takes at and radius together (no plant)', '/args/radius');
    if (typeof name !== 'string') return refuse('invalid_args', 'validation', 'plant names a plant: its candidate key <dressing>:<species>:<ix>,<iz>, or +<n> for an added one', '/args/plant');
    const hand = /^\+(\d{1,9})$/.exec(name);
    if (hand !== null) {
      const n = Number(hand[1]);
      if (n >= added.length) return refuse('plant_not_found', 'not_found', `the world has no added plant +${n} (it has ${added.length})`, '/args/plant');
      if (op === 'plantsRestore') return refuse('invalid_args', 'validation', 'an added plant has no rule plant to go back to: erase it', '/args/plant');
      if (op === 'plantsErase') added.splice(n, 1);
      else {
        const p = pose();
        if ('ok' in p) return p;
        if (same(p, added[n]!)) return refuse('no_change', 'validation', `added plant +${n} already stands there`);
        added[n] = { ...added[n]!, ...p };
      }
    } else {
      if (parsePlantKey(name) === null) return refuse('invalid_args', 'validation', `"${name}" is not a plant: a candidate key <dressing>:<species>:<ix>,<iz>, or +<n>`, '/args/plant');
      if (op === 'plantsRestore') {
        if (!erased.has(name) && moved[name] === undefined) return refuse('no_change', 'validation', `plant ${name} has no override: it stands as its rules make it`);
        erased.delete(name);
        delete moved[name];
      } else {
        const generated = effectivePlants(readPlantLists(worldDir).values(), { ...o, erased: [], moved: {}, added: [] }).plants.some((p) => p.id === name);
        if (!generated && moved[name] === undefined) return refuse('plant_not_found', 'not_found', `the world's plant lists hold no plant ${name}`, '/args/plant');
        if (erased.has(name)) return refuse(op === 'plantsErase' ? 'no_change' : 'plant_not_found', op === 'plantsErase' ? 'validation' : 'not_found', `plant ${name} is erased${op === 'plantsErase' ? ' already' : ': restore it first'}`);
        if (op === 'plantsErase') {
          erased.add(name);
          delete moved[name];
        } else {
          const p = pose();
          if ('ok' in p) return p;
          if (moved[name] !== undefined && same(p, moved[name]!)) return refuse('no_change', 'validation', `plant ${name} already stands there`);
          moved[name] = p;
        }
      }
    }
  }
  const after = encodePlantOverrides(canonicalPlantOverrides({ plantsFormat: 1, erased: [...erased], moved, added }));
  return { before, after };
}

/** Whether an op's arguments are a plain object of its fields only (the field refused, or null). */
export function plantOpExtraField(op: PlantOp, a: Record<string, unknown>): string | null {
  if (!isPlainObject(a)) return 'args';
  return Object.keys(a).find((k) => !PLANT_OP_FIELDS[op].includes(k)) ?? null;
}
