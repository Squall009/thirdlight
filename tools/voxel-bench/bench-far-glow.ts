/**
 * A glowing structure seen from far at night as bench data (the `glow-far` camera's, run `farGlow`): the town's roof
 * tile material made to glow (a warm emissive on its record, its texture set kept), so every roof the far field draws
 * carries the material's far glow, G32's case of a night town seen from afar. A record edit only: no voxel is written
 * and the far cache is not rebuilt (its look words are the same), so what the picture shows is the far draws' glow.
 * Set through the commands before Play and taken out after by the project's undo.
 *
 * Engine-owned test data for the picture set, not a product feature.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The material made to glow and its glow (sRGB colour, strength). */
export const BENCH_FAR_GLOW = Object.freeze({ materialId: 'voxel-roof-tile', emissive: '#ffb060', emissiveIntensity: 3 } as const);

/** A material record with the bench's glow on it, everything else as it was. */
export function farGlowRecord(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const params = (record['params'] ?? {}) as Record<string, unknown>;
  return { ...record, params: { ...params, emissive: BENCH_FAR_GLOW.emissive, emissiveIntensity: BENCH_FAR_GLOW.emissiveIntensity } };
}

/** Sets the glow through `raw` (a command answered as JSON) from the record on disk; what was set and the undo. */
export async function placeBenchFarGlow(b: { readonly raw: (op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>; readonly projectDir: string }): Promise<{ readonly facts: Record<string, unknown>; undo(): Promise<void> }> {
  const file = join(b.projectDir, 'assets', 'materials', `${BENCH_FAR_GLOW.materialId}.material.json`);
  const record = (JSON.parse(readFileSync(file, 'utf8')) as { data: Record<string, unknown> }).data;
  const r = await b.raw('setMaterial', { material: farGlowRecord(record) });
  if (r['ok'] !== true) throw new Error(`the bench far glow's setMaterial: ${JSON.stringify(r).slice(0, 400)}`);
  return {
    facts: { ...BENCH_FAR_GLOW, voxelId: (record['voxel'] as { id?: number } | undefined)?.id ?? null },
    undo: async () => {
      const u = await b.raw('undo', {});
      if (u['ok'] !== true) throw new Error(`the bench far glow: undo not taken (${JSON.stringify(u).slice(0, 300)})`);
    },
  };
}
