/**
 * The stored copies of terrains as the stored scatter's view takes them
 * (`stored-scatter.ts`): a source's rules, the side of its cells, its
 * streaming rings and its cells by key ("x,z"), a terrain's tile naming a
 * scatter blob.
 */
import { storedScatterRules, type ScatterRule, type StreamingRings, type TerrainComponent } from '@thirdlight/project-model';

/** A source's cells as handed over: what each cell names (a digest; null: none). */
export interface ScatterSourceCells {
  readonly rules: readonly ScatterRule[];
  readonly cellSize: number;
  readonly streaming: StreamingRings | undefined;
  readonly cells: readonly (readonly [string, string | null])[];
}

/** A terrain's scatter: its rules and every tile's scatter blob (a digest). */
export function terrainScatter(component: TerrainComponent): ScatterSourceCells {
  return { rules: storedScatterRules(component.scatter), cellSize: (component.tileSamples - 1) * component.spacing, streaming: component.streaming, cells: component.tiles.map((t) => [`${t.x},${t.z}`, t.scatter ?? null]) };
}
