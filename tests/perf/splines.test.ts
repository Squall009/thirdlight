/**
 * Opt-in (TL_PERF=1): what a spline change costs the backend, without a browser.
 *
 *   TL_PERF=1 npx vitest run tests/perf/splines.test.ts
 *
 * What the host makes along a 1 km road (a surface swept 1 m apart) and a 1 km river (water, nine points
 * across): the mesh made, its levels simplified (meshoptimizer), the blob encoded — and the triangles per level.
 * The numbers go to ~/.cache/thirdlight-perf/splines.jsonl and the phase plan's progress table.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { SplineCurve, decodeSplineMade, type SplineComponent } from '@thirdlight/project-model';

import { loadMeshSimplifier } from '@thirdlight/asset-pipeline';

import { splineMadeBlob } from '../../packages/workspace/src/spline-follows';

const ON = process.env['TL_PERF'] === '1';
function record(line: string): void {
  console.log(line);
  const dir = join(process.env['TL_PERF_ROOT'] ?? join(homedir(), '.cache', 'thirdlight-perf'));
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'splines.jsonl'), `${new Date().toISOString()} ${line}\n`);
}
const ms = (t0: number): number => Math.round((performance.now() - t0) * 100) / 100;

describe.skipIf(!ON)('spline mesh costs', () => {

  it('the meshes made along a 1 km road and a 1 km river, with their levels', async () => {
    const simplifier = await loadMeshSimplifier();
    const core = { content: { meshSimplifier: { current: simplifier } } } as unknown as Parameters<typeof splineMadeBlob>[0];
    const points: SplineComponent['points'] = [];
    for (let k = 0; k <= 10; k++) points.push({ at: [k * 90, 3 * Math.sin(k / 2), 120 * Math.sin(k / 1.7)] });
    for (const [label, c] of [
      ['road', { points, width: 8, mesh: { tiling: 8 } }],
      ['river', { points, width: 14, mesh: { kind: 'water' as const, offset: -0.4, tiling: 14 } }],
    ] as const) {
      const t0 = performance.now();
      const blob = splineMadeBlob(core, c as SplineComponent);
      const totalMs = ms(t0);
      const made = decodeSplineMade(blob.bytes);
      const tris = [0, 1, 2, 3].map((l) => made.pieces.reduce((a, p) => a + (p.levels[l]?.indices.length ?? 0) / 3, 0));
      record(`spline mesh: ${label} ${Math.round(SplineCurve.of(c as SplineComponent, [0, 0, 0]).length)} m: made, simplified and encoded in ${totalMs} ms; ${made.pieces.length} pieces; triangles per level ${tris.join(' / ')}; blob ${Math.round(blob.bytes.length / 1024)} KB`);
      expect(tris[1]).toBeLessThan(tris[0]!);
    }
  }, 120_000);
});
