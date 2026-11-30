/**
 * The stored copies of block layers and terrains as the stored scatter's
 * view takes them (`stored-scatter.ts`): a source's rules, the side of its
 * cells, its streaming rings and its cells by key ("x,z"), a block layer's
 * chunk carrying its copies as text, a terrain's tile naming a scatter blob.
 */
import { storedScatterRules, type BlockChunk, type BlockLayerComponent, type ScatterRule, type StreamingRings, type TerrainComponent } from '@thirdlight/project-model';

/** A source's cells as handed over: what each cell names (text or a digest; null: none). */
export interface ScatterSourceCells {
  readonly rules: readonly ScatterRule[];
  readonly cellSize: number;
  readonly streaming: StreamingRings | undefined;
  readonly cells: readonly (readonly [string, string | null])[];
}

/** A block layer's scatter: its rules and every chunk's stored copies (as text). */
export function blockLayerScatter(component: BlockLayerComponent, chunks: Iterable<BlockChunk>): ScatterSourceCells {
  return { rules: storedScatterRules(component.scatter), cellSize: 16 * component.cellSize[0], streaming: component.streaming, cells: [...chunks].map((c) => [`${c.cx},${c.cz}`, c.scatter ?? null]) };
}

/** Some chunks of a block layer replaced (null: emptied): their stored copies (as text). */
export function replacedChunkScatter(chunks: readonly { cx: number; cz: number; chunk: BlockChunk | null }[]): [string, string | null][] {
  return chunks.map((c) => [`${c.cx},${c.cz}`, c.chunk?.scatter ?? null]);
}

/** A terrain's scatter: its rules and every tile's scatter blob (a digest). */
export function terrainScatter(component: TerrainComponent): ScatterSourceCells {
  return { rules: storedScatterRules(component.scatter), cellSize: (component.tileSamples - 1) * component.spacing, streaming: component.streaming, cells: component.tiles.map((t) => [`${t.x},${t.z}`, t.scatter ?? null]) };
}
