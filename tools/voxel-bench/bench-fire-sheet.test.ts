/**
 * The flipbook fires' bench data (bench-fire-sheet.ts): the effect is a valid project effect whose billboards read
 * the sheet frame by frame over each flame's life; the sheet's frames fade as the flame rises; placing goes through
 * the commands (import, effect, fires) and the undo takes back exactly those steps and the folder.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalEffect, decodePngRgba, validateEffect, type EffectDef } from '@thirdlight/project-model';
import { testTempBase } from '@thirdlight/backend/testing';
import { describe, expect, it } from 'vitest';
import { BENCH_FIRE_PLACES, BENCH_FIRE_SHEET, fireSheetBuildProblems, fireSheetEffect, fireSheetPng, placeBenchFireSheet } from './bench-fire-sheet';

describe('the flipbook fires (bench data)', () => {
  it('is a valid effect reading the sheet 4 × 4 over each flame\'s life, its frames fading', () => {
    const e = fireSheetEffect('tex-flames') as unknown as EffectDef;
    const errors: unknown[] = [];
    validateEffect(e, '/effect', errors as never);
    expect(errors).toEqual([]);
    expect(canonicalEffect(e).effectId).toBe(BENCH_FIRE_SHEET.effectId);
    const billboard = (e.systems as unknown as Array<{ graph: { nodes: Array<{ type: string; data?: Record<string, unknown> }> } }>).flatMap((sys) => sys.graph.nodes).find((n) => n.type === 'output.billboard');
    expect(billboard?.data).toEqual({ blend: 'additive', texture: 'tex-flames', columns: 4, rows: 4, flipbook: 'overLife' });
    const decoded = decodePngRgba(fireSheetPng());
    if (!decoded.ok) throw new Error(decoded.message);
    const img = decoded.png;
    expect([img.width, img.height]).toEqual([256, 256]);
    // The brightest texel of the first frame and of the last: the flame fades as it rises.
    const peak = (fx: number, fy: number): number => {
      let m = 0;
      for (let y = fy * 64; y < fy * 64 + 64; y++) for (let x = fx * 64; x < fx * 64 + 64; x++) m = Math.max(m, img.rgba[(y * 256 + x) * 4]!);
      return m;
    };
    expect(peak(0, 0)).toBeGreaterThan(200);
    expect(peak(3, 3)).toBeLessThan(peak(0, 0));
  });

  it('the build check names each way a build differs from the picture\'s case: not v5, not in the catalog or not a texture there', () => {
    expect(fireSheetBuildProblems({ manifestVersion: 5, inStartAssets: true, inCatalog: true, kind: 'texture' })).toEqual([]);
    expect(fireSheetBuildProblems({ manifestVersion: 4, inStartAssets: false, inCatalog: false, kind: null })).toHaveLength(2);
    expect(fireSheetBuildProblems({ manifestVersion: 5, inStartAssets: false, inCatalog: true, kind: 'model' })).toEqual([expect.stringMatching(/catalog row is a model/)]);
  });

  it('places through the commands and the undo takes back its steps and the folder', async () => {
    const dir = mkdtempSync(join(testTempBase(), 'tl-fire-sheet-'));
    const calls: string[] = [];
    const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      calls.push(op);
      // The import writes the sidecar the asset id is read from.
      if (op === 'importAssets') writeFileSync(join(dir, ...BENCH_FIRE_SHEET.folder.split('/'), `${BENCH_FIRE_SHEET.file}.tlasset`), JSON.stringify({ record: { assetId: 'tex-flames' } }));
      if (op === 'pasteEntities') expect((args['entities'] as unknown[]).length).toBe(BENCH_FIRE_PLACES.length);
      return { ok: true };
    };
    try {
      const placed = await placeBenchFireSheet({ raw, projectDir: dir });
      expect(placed.facts['texture']).toBe('tex-flames');
      expect(existsSync(join(dir, ...BENCH_FIRE_SHEET.folder.split('/'), BENCH_FIRE_SHEET.file))).toBe(true);
      // A second run while the folder is there is refused.
      await expect(placeBenchFireSheet({ raw, projectDir: dir })).rejects.toThrow(/there already/);
      await placed.undo();
      expect(calls).toEqual(['importAssets', 'setEffect', 'pasteEntities', 'undo', 'undo', 'undo']);
      expect(existsSync(join(dir, ...BENCH_FIRE_SHEET.folder.split('/')))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
