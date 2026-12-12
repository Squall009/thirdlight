/**
 * The Biome card's edits, apart from its drawing: each returns the biome as
 * the next `setBiome` sends it (the card holds no copy of its own: it shows
 * the project's record and sends a whole new one).
 *
 * Pure.
 */
import type { BiomeDef, BiomeRule, DressingConditions, MaterialDef } from '@thirdlight/project-model';
import { BIOME_FORMAT, BIOME_LIMITS, biomeGroundIds } from '@thirdlight/project-model/biome';
import { DRESSING_CONDITIONS_ABOVE_TAIL, type DressingConditionName } from '@thirdlight/voxel';
import { resolvedVoxelParts } from '@thirdlight/project-model/voxel-materials';

import { conditionsWith } from './dressing-edits';

/** The key colour a new biome starts with. */
export const BIOME_COLOUR_START = '#7fa35a';

/** The conditions a biome rule cannot read, which the card leaves out. */
export const BIOME_LEFT_OUT: readonly DressingConditionName[] = DRESSING_CONDITIONS_ABOVE_TAIL;

/** A new biome: no rules, the fallback everywhere. */
export function newBiome(biomeId: string, name: string, fallback: number): BiomeDef {
  return { biomeFormat: BIOME_FORMAT, biomeId, name, colour: BIOME_COLOUR_START, depthM: BIOME_LIMITS.depthDefault, rules: [], fallback };
}

/** The biome with `patch` over its own fields (name, colour, depth, fallback). */
export function biomeWith(b: BiomeDef, patch: Partial<Pick<BiomeDef, 'name' | 'colour' | 'depthM' | 'fallback'>>): BiomeDef {
  return { ...b, ...patch };
}

const withRules = (b: BiomeDef, rules: BiomeRule[]): BiomeDef => ({ ...b, rules });

/** A rule added at the end (the earlier rules keep winning where they held). */
export function withRuleAdded(b: BiomeDef, material: number): BiomeDef {
  return withRules(b, [...b.rules, { material }]);
}

export function withRuleRemoved(b: BiomeDef, index: number): BiomeDef {
  return withRules(b, b.rules.filter((_, i) => i !== index));
}

/** Rule `index` moved to place `to` (null: no such move): an earlier rule wins where both hold. */
export function withRuleMoved(b: BiomeDef, index: number, to: number): BiomeDef | null {
  if (index < 0 || index >= b.rules.length || to < 0 || to >= b.rules.length || to === index) return null;
  const rules = [...b.rules];
  const [r] = rules.splice(index, 1);
  rules.splice(to, 0, r!);
  return withRules(b, rules);
}

export function withRuleMaterial(b: BiomeDef, index: number, material: number): BiomeDef {
  return withRules(b, b.rules.map((r, i) => (i === index ? { ...r, material } : r)));
}

/** Rule `index` with condition `name` set (undefined: taken off; with none left the rule holds everywhere). */
export function withRuleCondition<K extends DressingConditionName>(b: BiomeDef, index: number, name: K, value: DressingConditions[K] | undefined): BiomeDef {
  return withRules(b, b.rules.map((r, i) => {
    if (i !== index) return r;
    const conditions = conditionsWith(r.conditions, name, value);
    return conditions === undefined ? { material: r.material } : { material: r.material, conditions };
  }));
}

/** The materials a biome may give (terrain or construction, instances folded in), as the card's pickers list them: by id, each once. */
export function biomeGroundOptions(materials: readonly MaterialDef[]): { id: number; label: string }[] {
  const ground = biomeGroundIds(materials);
  const parts = resolvedVoxelParts(materials);
  const out = new Map<number, string>();
  for (const m of materials) {
    const v = parts.get(m.materialId);
    if (v !== undefined && ground.has(v.id) && !out.has(v.id)) out.set(v.id, `${m.name} · ${v.id}`);
  }
  return [...out].map(([id, label]) => ({ id, label })).sort((a, b) => a.id - b.id);
}
