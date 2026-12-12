/**
 * Biomes (`content.biomes`).
 *
 * `setBiome {biome}` creates or replaces one biome (by biomeId: its format,
 * name, colour, depth, ordered rules and fallback); `deleteBiome {biomeId}`
 * removes one. Each is one undo; the change records the biome before and
 * after (`setBiome {biomeId, previous, next}`, null = none).
 *
 * A rule naming a condition the layers below the media tail do not answer
 * is refused by the model (`biome_condition_refused`, the condition named).
 * A material id that is not one of the project's terrain or construction
 * materials is refused (`reference_missing`), but only an id the biome did
 * not name before: a biome left naming a material deleted since is still
 * edited, and Problems lists it. Deleting a biome a world's biome layer
 * names is not refused: the layer passes where it named it.
 */
import { biomeGroundIds, biomeMissingMaterials, canonicalBiome, canonicalBiomes, validateBiome, type BiomeDef, type BindableMaterial, type ModelErrorV2 } from '@thirdlight/project-model';

import { fieldValue, type CommandError } from './errors';
import { contentOf, type OpInput } from './content-ops';
import { deepClone, gateResultState, type OpOutcome } from './ops';
import type { ContentDocument, SetBiomeChange } from './types';
import { withListRecord } from './record-lists';

type WithBiomes = ContentDocument & { biomes?: BiomeDef[]; materials?: BindableMaterial[] };

function modelError(e: ModelErrorV2, prefix: string): CommandError {
  return { code: e.code, cls: 'validation', path: `${prefix}${e.path ?? ''}`, message: e.message, ...(e.found !== undefined ? { found: e.found } : {}), ...(e.expected !== undefined ? { expected: e.expected } : {}) } as unknown as CommandError;
}

/** The content with one biome set (or removed when null); the list stays canonical and is absent when empty. */
export function withBiome(content: ContentDocument, biomeId: string, biome: BiomeDef | null): ContentDocument {
  const c = { ...(content as WithBiomes) };
  const list = withListRecord(c.biomes, (b) => b.biomeId, biomeId, biome === null ? null : canonicalBiomes([deepClone(biome)])[0]!);
  if (list.length > 0) c.biomes = list;
  else delete c.biomes;
  return c as ContentDocument;
}

export const biomesOf = (content: ContentDocument): BiomeDef[] => (content as WithBiomes).biomes ?? [];

function commit(input: OpInput, next: ContentDocument, biomeId: string, previous: BiomeDef | null): OpOutcome {
  const catalog = contentOf(input.content);
  const resultScene = { ...input.scene, revision: input.scene.revision + 1 };
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, resultScene, next);
  if (!gate.ok) return gate;
  const stored = biomesOf((gate.content ?? next) as ContentDocument).find((b) => b.biomeId === biomeId) ?? null;
  const change: SetBiomeChange = { type: 'setBiome', biomeId, previous: previous === null ? null : deepClone(previous), next: stored === null ? null : deepClone(stored) };
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse: { kind: 'setBiome', biomeId, restore: previous === null ? null : deepClone(previous) } } };
}

/** `setBiome`: create or replace one biome. */
export function applySetBiome(input: OpInput, args: { biome: BiomeDef }): OpOutcome {
  const catalog = contentOf(input.content);
  const errors: ModelErrorV2[] = [];
  validateBiome(args.biome, '', errors);
  if (errors.length > 0) return { ok: false, error: modelError(errors[0]!, '/args/biome') };
  const biome = canonicalBiome(args.biome);
  const previous = biomesOf(catalog).find((b) => b.biomeId === biome.biomeId) ?? null;
  const named = new Set(previous === null ? [] : [...previous.rules.map((r) => r.material), previous.fallback]);
  const ground = biomeGroundIds((catalog as WithBiomes).materials ?? []);
  const missing = biomeMissingMaterials(biome, ground).find((m) => !named.has(m.material));
  if (missing !== undefined) {
    return { ok: false, error: { ...fieldValue(`/args/biome${missing.path}`, missing.material, 'a voxel material id of the project (terrain or construction)', `no terrain or construction material of the project has voxel id ${missing.material}`), code: 'reference_missing' } };
  }
  return commit(input, withBiome(catalog, biome.biomeId, biome), biome.biomeId, previous);
}

/** `deleteBiome`: remove one biome (a biome layer naming it passes there). */
export function applyDeleteBiome(input: OpInput, args: { biomeId: string }): OpOutcome {
  const catalog = contentOf(input.content);
  const previous = biomesOf(catalog).find((b) => b.biomeId === args.biomeId) ?? null;
  if (previous === null) return { ok: false, error: { ...fieldValue('/args/biomeId', args.biomeId, 'an existing biomeId', 'no biome with this id'), code: 'reference_missing' } };
  return commit(input, withBiome(catalog, args.biomeId, null), args.biomeId, previous);
}
