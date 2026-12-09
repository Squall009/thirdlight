/**
 * The bench's tall tree as the engine reads it: three levels with fewer triangles each, about 20 m tall, and its
 * import-time stamp resampled into world cells as a placement is: the trunk whole from its foot to the crown (its
 * `_COL`), the crown partly covered cells only, at under half cover on the mean.
 */
import { decodePngRgba, materialMeanAlpha, modelColourSources, modelLevelFacts, readModelGeometry } from '@thirdlight/project-model';
import { SHAPE_FULL, valueShape } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { TALL_TREE, tallTreeGlb, tallTreeTriangles } from './bench-tall-tree';
import { cellsOf, GROUND_ROWS, M, parse, placeAt, stampOf } from './prop-world';

describe("the bench's tall tree", () => {
  it('has three levels, each fewer triangles than the one before, its file read as the renderer groups it', () => {
    const glb = tallTreeGlb();
    const facts = modelLevelFacts(glb, null)!;
    expect(facts.triangles).toEqual(tallTreeTriangles());
    expect(facts.triangles).toHaveLength(3);
    expect(facts.triangles[0]!).toBeGreaterThan(facts.triangles[1]!);
    expect(facts.triangles[1]!).toBeGreaterThan(facts.triangles[2]!);
    // About 20 m tall from its foot, its crown about 6 m across.
    const read = readModelGeometry(glb);
    if (!read.ok) throw new Error('unreadable');
    const ys = read.geometry.primitives.filter((p) => !p.collision).flatMap((p) => p.positions.map((v) => v[1]!));
    expect(Math.min(...ys)).toBeCloseTo(0, 5);
    expect(Math.max(...ys)).toBeCloseTo(TALL_TREE.height, 0);
    expect(read.geometry.primitives.some((p) => p.collision)).toBe(true);
  });

  it('stamps a whole trunk from its foot to the crown and a crown of partly covered cells under half cover', () => {
    const cells = cellsOf(stampOf(tallTreeGlb()), placeAt([8, GROUND_ROWS * M, 8], 0, 1));
    const whole = [...cells].filter(([, v]) => valueShape(v) === SHAPE_FULL).map(([k]) => parse(k));
    const partial = [...cells].filter(([, v]) => valueShape(v) > 0 && valueShape(v) < SHAPE_FULL);
    const wholeRows = new Set(whole.map((c) => c[1]));
    for (let y = GROUND_ROWS; y < GROUND_ROWS + (TALL_TREE.crownBase - 0.5) / M; y++) expect(wholeRows.has(y), `trunk row ${y}`).toBe(true);
    // No whole cell above the collider's top.
    expect(Math.max(...wholeRows)).toBeLessThan(GROUND_ROWS + TALL_TREE.crownBase / M + 1);
    // The crown: many more partly covered cells than whole ones, reaching near the top, under half covered on the mean.
    expect(partial.length).toBeGreaterThan(whole.length * 4);
    expect(Math.max(...partial.map(([k]) => parse(k)[1]))).toBeGreaterThan(GROUND_ROWS + (TALL_TREE.height - 3) / M);
    const meanShare = partial.reduce((n, [, v]) => n + valueShape(v) / SHAPE_FULL, 0) / partial.length;
    expect(meanShare).toBeLessThan(0.5);
  });

  it('cuts its leaves out under half at full size, while its mask\'s mean alpha, what its mips average to, stays over the cutoff', () => {
    const sources = modelColourSources(tallTreeGlb());
    if (typeof sources === 'string') throw new Error(sources);
    const leaves = sources.find((s) => s.name === 'leaves')!;
    const r = decodePngRgba(leaves.image!.bytes);
    if (!r.ok) throw new Error(r.message);
    const png = r.png;
    // What the stamp and the near cards keep: the texels at or over the cutoff.
    expect(materialMeanAlpha({ ...leaves.alpha, image: leaves.image }, png.rgba)).toBeCloseTo(TALL_TREE.leafCover, 2);
    // A coarse mip's texel is the mean of the texels under it: over the cutoff, so the far cards are still drawn.
    let sum = 0;
    for (let i = 3; i < png.rgba.length; i += 4) sum += png.rgba[i]! / 255;
    expect(sum / (png.rgba.length / 4)).toBeGreaterThan(leaves.alpha.cutoff);
  });
});
