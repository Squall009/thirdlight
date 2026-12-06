/**
 * The card kit's bench data (bench-card-kit.ts): its file holds the three pieces by the engine's piece rule, the
 * dressing it places is one the format takes (one species naming the bloom piece, kept out of one box), and the rules
 * keep that species out of the box and nowhere else.
 */
import { modelPieceNames, validateDressing, type DressingDef } from '@thirdlight/project-model';
import { dressingRule, dressingWhyNot, type SurfacePoint } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { BENCH_CARD_KIT, cardKitDressing, cardKitGlb } from './bench-card-kit';

describe('the card kit (bench data)', () => {
  it('is one file of three pieces, the dressing naming one of them and keeping it out of the box', () => {
    expect(modelPieceNames(cardKitGlb())).toEqual(['fern', 'tuft', 'bloom']);
    const d = cardKitDressing('card-kit') as unknown as DressingDef;
    const errors: unknown[] = [];
    validateDressing(d, '', errors as never);
    expect(errors).toEqual([]);
    expect(d.species.map((s) => s.piece)).toEqual([BENCH_CARD_KIT.piece]);
    const rule = dressingRule(d.species[0]!.conditions);
    const ground = { material: 3, role: 0, slope: 0, height: 0, sky: 1, wetness: 0, waterDepth: 0, materialEdge: 8, construction: 8 } as SurfacePoint;
    expect(dressingWhyNot(rule, ground, -59, 5)).toBe('area');
    expect(dressingWhyNot(rule, ground, -52, 5)).toBeNull();
    expect(dressingWhyNot(rule, ground, -59, 0)).toBeNull();
  });
});
