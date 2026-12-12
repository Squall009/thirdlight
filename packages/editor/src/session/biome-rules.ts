/**
 * The Rules rail's biome section, apart from its drawing: which biome a
 * world's biome layer gives the column under the cursor, the rule that won
 * there and why each earlier rule did not.
 *
 * The answer is the backend's (a fold job reading the composite below the
 * layer, as the compile does: `biomeProbeAt`); this module asks for the
 * column under a point and puts the answer into words, a rule's failing
 * condition worded as the scatter's species are (`whyNotText`).
 *
 * Pure.
 */
import type { BiomeDef, MaterialDef } from '@thirdlight/project-model';
import { VOXEL_SIZE_M, type BiomeProbe } from '@thirdlight/voxel';
import { whyNotText } from './world-rules';

/** The backend's answer for one column (`GET …/voxels/<world>/layers/biome`). */
export interface BiomeProbeRead {
  readonly world: string;
  /** The biome layer read (null: the world has none switched on). */
  readonly layer: number | null;
  readonly x: number;
  readonly z: number;
  /** The biome the layer's map names at the column's sample, and the one the border blend gave it (null: none). */
  readonly own: string | null;
  readonly biome: string | null;
  readonly probe: BiomeProbe | null;
}

/** The world column (cells) under a point given in metres: the query the rail sends. */
export function biomeProbeColumn(xM: number, zM: number): { readonly x: number; readonly z: number } {
  return { x: Math.floor(xM / VOXEL_SIZE_M), z: Math.floor(zM / VOXEL_SIZE_M) };
}

/** One rule of the biome, as the rail lists it. */
export interface BiomeRuleLine {
  readonly index: number;
  readonly won: boolean;
  readonly text: string;
}

/** The section's words: the biome here (null: none), a note, the rules read in order. */
export interface BiomeRulesAnswer {
  readonly biome: string | null;
  readonly note: string;
  readonly rules: readonly BiomeRuleLine[];
}

const pct = (v: number): string => `${Math.round(v * 100)} %`;

/** The answer in words, the project's biomes and materials naming what the ids are. */
export function biomeRulesText(read: BiomeProbeRead, biomes: readonly BiomeDef[], materials: readonly MaterialDef[]): BiomeRulesAnswer {
  const byVoxel = new Map(materials.flatMap((m) => (m.voxel !== undefined ? [[m.voxel.id, m.name] as const] : [])));
  const materialName = (id: number): string => byVoxel.get(id) ?? `voxel material ${id}`;
  const biomeName = (id: string | null): string => (id === null ? 'no biome' : (biomes.find((b) => b.biomeId === id)?.name ?? id));
  const p = read.probe;
  if (read.layer === null || p === null) return { biome: null, note: 'The world has no biome layer switched on: the ground here is its other layers\' alone.', rules: [] };
  const blended = read.own !== read.biome ? ` (the map says ${biomeName(read.own)}; the border blend gives this column ${biomeName(read.biome)})` : '';
  const def = read.biome === null ? undefined : biomes.find((b) => b.biomeId === read.biome);
  if (read.biome === null) return { biome: null, note: `No biome here${blended}: the layer leaves the ground as the layers below made it.`, rules: [] };
  if (def === undefined) return { biome: read.biome, note: `The layer names the biome "${read.biome}" here${blended}, which the project does not hold: the ground is left as it is.`, rules: [] };
  if (p.masked) return { biome: read.biome, note: `${def.name} here${blended}, but the layer's mask keeps it off this column.`, rules: [] };
  if (p.point === null || p.won === null) return { biome: read.biome, note: `${def.name} here${blended}, over no top surface: nothing to give a material.`, rules: [] };
  const xm = (read.x + 0.5) * VOXEL_SIZE_M;
  const zm = (read.z + 0.5) * VOXEL_SIZE_M;
  const point = p.point;
  const rules = p.rules.map((r): BiomeRuleLine => {
    const head = `gives ${materialName(r.material)}`;
    if (r.why === null) return { index: r.index, won: true, text: `${head}: it won here (its share ${pct(r.share)}, the column needed over ${pct(p.threshold)})` };
    if (r.why === 'thinned') return { index: r.index, won: false, text: `${head}: its conditions hold, but it is fading here (its share ${pct(r.share)} did not beat the column's ${pct(p.threshold)})` };
    return { index: r.index, won: false, text: `${head}: not here, ${whyNotText(r.why, def.rules[r.index]?.conditions ?? {}, point, xm, zm, materialName)}` };
  });
  const result = p.won < 0 ? `no rule won: the fallback gives ${materialName(p.material)}` : `rule ${p.won + 1} gives ${materialName(p.material)}`;
  return { biome: read.biome, note: `${def.name} here${blended}: ${result}.`, rules };
}
