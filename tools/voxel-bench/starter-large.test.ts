/**
 * The Basic Kit's starter large plants as a project receives them: the
 * Woodland dressing valid and canonical, its large species naming the kit's
 * tree, bush and rock and no voxel material id (a kit cannot know a
 * project's ids), spacings inside the scatter core's bound; and each model's
 * import-time stamp, made from the pack's own file by the engine's
 * voxelizer and resampled into world cells as a placement is: the tree's
 * trunk whole from its foot up (its `_COL`), its crown partly covered cells
 * only, the bush's stems whole under partly covered leaves, the rock whole.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalDressing, DRESSING_LIMITS, dressingModels, validateDressing, type DressingDef } from '@thirdlight/project-model';
import { SHAPE_FULL, valueShape } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { cellsOf, GROUND_ROWS, M, parse, placeAt, stampOf } from './prop-world';

const REPO = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const KIT = join(REPO, 'packs', 'basic-kit');
const PACK = JSON.parse(readFileSync(join(KIT, 'pack.json'), 'utf8')) as { assets: { assetId: string; file: string }[]; commands: { op: string; args: Record<string, unknown> }[] };
const WOODLAND = PACK.commands.filter((c) => c.op === 'setDressing').map((c) => c.args['dressing'] as DressingDef).find((d) => d.dressingId === 'basic-woodland')!;
const glb = (assetId: string): Uint8Array => new Uint8Array(readFileSync(join(KIT, 'assets', PACK.assets.find((a) => a.assetId === assetId)!.file)));

/** A model stamped standing on the ground at (8, 8) m, unturned: its cells, and its whole and partial ones by row. */
function stamped(assetId: string) {
  const cells = cellsOf(stampOf(glb(assetId)), placeAt([8, GROUND_ROWS * M, 8], 0, 1));
  const whole = [...cells].filter(([, v]) => valueShape(v) === SHAPE_FULL).map(([k]) => parse(k));
  const partial = [...cells].filter(([, v]) => valueShape(v) > 0 && valueShape(v) < SHAPE_FULL).map(([k]) => parse(k));
  const rows = (list: [number, number, number][]): Set<number> => new Set(list.map((c) => c[1]));
  return { whole, partial, wholeRows: rows(whole), partialRows: rows(partial) };
}

describe("the Basic Kit's starter large plants", () => {
  it('Woodland: valid, canonical, grass as cover and the tree, bush and rock as large species, no voxel material id', () => {
    const errors: unknown[] = [];
    validateDressing(WOODLAND, '/dressing', errors as never);
    expect(errors).toEqual([]);
    expect(canonicalDressing(WOODLAND)).toEqual(WOODLAND);
    expect(WOODLAND.species.map((s) => [s.model, s.class])).toEqual([['basic-grass', 'cover'], ['basic-tree', 'large'], ['basic-bush', 'large'], ['basic-rock', 'large']]);
    expect(dressingModels(WOODLAND)).toEqual(['basic-bush', 'basic-grass', 'basic-rock', 'basic-tree']);
    for (const s of WOODLAND.species) {
      expect(s.conditions?.material, s.model).toBeUndefined();
      expect(s.spacing ?? 0).toBeLessThanOrEqual(s.class === 'large' ? DRESSING_LIMITS.spacingMax : DRESSING_LIMITS.coverSpacingMax);
    }
    // Trees far apart, bushes between them, a rock here and there.
    const [, tree, bush, rock] = WOODLAND.species;
    expect(tree!.spacing).toBeGreaterThan(bush!.spacing!);
    expect(rock!.density).toBeLessThan(tree!.density);
  });

  it('the tree stamps a whole trunk from its foot and a crown of partly covered cells over it', () => {
    const t = stamped('basic-tree');
    const foot = GROUND_ROWS;
    // The trunk (its _COL, 2.6 m) is whole in every row from the ground to under the crown.
    for (let y = foot; y < foot + 2.4 / M; y++) expect(t.wholeRows.has(y), `trunk row ${y}`).toBe(true);
    // Whole cells only near the trunk: within a cell or two of the middle (the collider is 0.2 m round).
    for (const [x, , z] of t.whole) expect(Math.max(Math.abs(x + 0.5 - 16), Math.abs(z + 0.5 - 16))).toBeLessThanOrEqual(2);
    // The crown: partly covered cells, far more of them than whole ones, above the trunk's top.
    expect(t.partial.length).toBeGreaterThan(t.whole.length * 4);
    expect(Math.max(...t.partialRows)).toBeGreaterThan(foot + 4.5 / M);
  });

  it('the bush stamps whole stems under partly covered leaves; the rock stamps whole', () => {
    const b = stamped('basic-bush');
    expect(b.whole.length).toBeGreaterThan(0);
    expect(Math.max(...b.wholeRows)).toBeLessThan(GROUND_ROWS + 0.5 / M + 1);
    expect(b.partial.length).toBeGreaterThan(b.whole.length);
    const r = stamped('basic-rock');
    expect(r.whole.length).toBeGreaterThan(20);
    expect(r.wholeRows.has(GROUND_ROWS)).toBe(true);
  });
});
