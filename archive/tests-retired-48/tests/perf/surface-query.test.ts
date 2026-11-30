/**
 * Opt-in (TL_PERF=1): what `ctx.surface` costs the simulation, without a browser.
 *
 *   TL_PERF=1 npx vitest run tests/perf/surface-query.test.ts
 *
 * - The tiles' hand-over: a decoded tile copied to the simulation's worker (structured clone, as `postMessage`
 *   copies it), heights and holes only (collision) against heights, holes, baked weights and hand paint (the surface
 *   query's layers), for 257² and 1,025² tiles; the bytes the worker then holds per tile.
 *
 * The numbers go to ~/.cache/thirdlight-perf/surface-query.jsonl and the phase plan's progress table.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { TERRAIN_PAINT_BYTES, TERRAIN_WEIGHT_BYTES } from '@thirdlight/project-model';

const ON = process.env['TL_PERF'] === '1';
function record(line: string): void {
  console.log(line);
  const dir = join(process.env['TL_PERF_ROOT'] ?? join(homedir(), '.cache', 'thirdlight-perf'));
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'surface-query.jsonl'), `${new Date().toISOString()} ${line}\n`);
}
const round = (v: number): number => Math.round(v * 1000) / 1000;
const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

function tileData(digest: string, samples: number, painted: boolean): { digest: string; samples: number; heights: Uint16Array; holes: Uint8Array | null; weights: Uint8Array; paint: Uint8Array | null } {
  const n = samples * samples;
  const heights = new Uint16Array(n);
  const weights = new Uint8Array(n * TERRAIN_WEIGHT_BYTES);
  for (let i = 0; i < n; i++) {
    const x = i % samples;
    const z = Math.floor(i / samples);
    heights[i] = 30000 + Math.round(2000 * Math.sin(x / 17) * Math.cos(z / 23));
    weights[i * TERRAIN_WEIGHT_BYTES] = (x >> 5) % 4;
    weights[i * TERRAIN_WEIGHT_BYTES + 1] = 1;
    weights[i * TERRAIN_WEIGHT_BYTES + 4] = 200;
    weights[i * TERRAIN_WEIGHT_BYTES + 5] = 55;
  }
  return { digest, samples, heights, holes: null, weights, paint: painted ? new Uint8Array(n * TERRAIN_PAINT_BYTES) : null };
}

describe.runIf(ON)('surface query cost', () => {
  it('the tiles handed to the simulation: clone time and bytes with and without the layers', () => {
    for (const samples of [257, 1025]) {
      const t = tileData('t', samples, true);
      const runs = (fn: () => unknown): number => {
        const out: number[] = [];
        for (let k = 0; k < 9; k++) {
          const t0 = performance.now();
          fn();
          out.push(performance.now() - t0);
        }
        return round(median(out));
      };
      const collision = runs(() => structuredClone({ heights: t.heights, holes: t.holes }));
      const weights = runs(() => structuredClone({ heights: t.heights, holes: t.holes, weights: t.weights, paint: null }));
      const all = runs(() => structuredClone({ heights: t.heights, holes: t.holes, weights: t.weights, paint: t.paint }));
      record(JSON.stringify({ case: 'hand-over', samples, cloneMs: { heightsHoles: collision, withWeights: weights, withWeightsAndPaint: all }, bytes: { heights: t.heights.byteLength, weights: t.weights.byteLength, paint: t.paint!.byteLength } }));
    }
  });

});
