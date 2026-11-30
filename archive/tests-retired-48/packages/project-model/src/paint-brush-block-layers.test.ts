/**
 * Archived in 48.2 (block layers removed): the block-layer case of paint-brush.test.ts (a block
 * layer's paint, dab by dab against one command). Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';

const TYPES: BlockType[] = [{ blockId: 'soil', name: 'Soil', variants: [{ color: '#886644' }], shape: 'full' }];
const ctx = { types: new Map(TYPES.map((t) => [t.blockId, t])), stamps: new Map() };
const LAYER: BlockLayerComponent = { cellSize: [2, 1, 2], bounds: { min: [0, 0, 0], max: [32, 8, 16] }, wallPaint: true };

/** Two chunks of soil, two rows high, a step up in the middle (walls to paint). */
function ground(): BlockGrid {
  const g = new BlockGrid(LAYER);
  const r = applyBlockEdits(g, [{ kind: 'fill', box: [0, 0, 0, 32, 1, 16], cell: { block: 'soil' } }, { kind: 'fill', box: [10, 1, 0, 22, 2, 16], cell: { block: 'soil' } }], ctx);
  if (!r.ok) throw new Error(r.message);
  g.takeDirty();
  return g;
}

/** Every chunk's stored form (paint and wall paint included). */
const bytes = (g: BlockGrid): string => JSON.stringify(g.chunkKeys().sort().map((k) => g.encodeChunk(k)));

describe('preview and command paint the same bytes (block layers, retired)', () => {
  const dabs: BlockEdit[] = [];
  for (let i = 0; i < 14; i++) dabs.push({ kind: 'paint', at: [8 + i * 1.1, 7 + (i % 3) * 0.4], radius: 3.5, strength: 0.6, channel: 2, opacity: 0.55, mask: MASK, falloff: 'curve', hardness: 0.3 });
  const walls: BlockEdit[] = dabs.map((d) => ({ ...d, target: 'both', y: 1.4 }) as BlockEdit);

  for (const [name, stroke] of [['tops', dabs], ['tops and walls', walls]] as const) {
    it(`block layer ${name}: dab by dab with one stroke's coverage, as one command`, () => {
      const command = ground();
      const r = applyBlockEdits(command, stroke, ctx);
      expect(r.ok).toBe(true);
      const preview = ground();
      const coverages = new Map();
      for (const d of stroke) expect(applyBlockEdits(preview, [d], { ...ctx, coverages }).ok).toBe(true);
      expect(bytes(preview)).toBe(bytes(command));
      // Without the stroke's coverage the dabs pass the opacity: the coverage is what holds it.
      const loose = ground();
      for (const d of stroke) applyBlockEdits(loose, [d], ctx);
      expect(bytes(loose)).not.toBe(bytes(command));
      // The mask held paint back somewhere the unmasked stroke paints.
      const plain = ground();
      applyBlockEdits(plain, stroke.map((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== 'mask')) as BlockEdit), ctx);
      expect(bytes(plain)).not.toBe(bytes(command));
    });
  }

});
