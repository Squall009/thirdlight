/**
 * The models' distance samples in the traced scene: each set's blocks land where the scene's words say, and a scene
 * whose instances only moved keeps its atlas.
 */
import { describe, expect, it } from 'vitest';
import { DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, type DistanceBrickSet } from '@thirdlight/project-model';

import type { TraceModelInstance } from './tracer-objects';
import { TraceScenePacker } from './tracer-scene-packer';

const S = DISTANCE_BRICK_SIDE;

/** A set of `blocks` sample blocks, every sample its own value (by `seed`). */
function set(blocks: number, seed: number): DistanceBrickSet {
  const samples = Uint8Array.from({ length: blocks * DISTANCE_BRICK_SAMPLES }, (_, i) => (i * 7 + seed) & 255);
  return { piece: '', min: [0, 0, 0], voxel: 0.1, band: 0.2, dims: [blocks, 1, 1], bricks: Int32Array.from({ length: blocks }, (_, i) => i), samples, surfels: null };
}
const at = (s: DistanceBrickSet, x: number): TraceModelInstance => ({ set: s, worldToLocal: [1, 0, 0, -x, 0, 1, 0, 0, 0, 0, 1, 0] });

describe('the traced models\' brick atlas', () => {
  it('holds every sample of every set, block after block', () => {
    const a = set(3, 1);
    const b = set(4, 100);
    const { brickAtlas } = new TraceScenePacker().pack({ bricks: [at(a, 0), at(b, 5), at(a, 9)] });
    const { data, size, blocksPerAxis: A } = brickAtlas;
    const all = [...a.samples, ...b.samples];
    let wrong = 0;
    for (let g = 0; g < 7; g += 1) {
      const [x0, y0, z0] = [(g % A) * S, (Math.floor(g / A) % A) * S, Math.floor(g / (A * A)) * S];
      for (let i = 0; i < DISTANCE_BRICK_SAMPLES; i += 1) {
        const [x, y, z] = [i % S, Math.floor(i / S) % S, Math.floor(i / (S * S))];
        if (data[((z0 + z) * size[1] + y0 + y) * size[0] + x0 + x] !== all[g * DISTANCE_BRICK_SAMPLES + i]) wrong += 1;
      }
    }
    expect(wrong).toBe(0);
  });

  it('is kept while the sets are the same, and made again for another set', () => {
    const [a, b] = [set(3, 1), set(2, 9)];
    const packer = new TraceScenePacker();
    const first = packer.pack({ bricks: [at(a, 0)] });
    expect(first.atlasChanged).toBe(true);
    // Moved, and more of them than the section had room for: laid out again, no samples copied.
    const moved = packer.pack({ bricks: Array.from({ length: 400 }, (_, i) => at(a, i)) });
    expect(moved.resized).toBe(true);
    expect(moved.atlasChanged).toBe(false);
    expect(moved.brickAtlas).toBe(first.brickAtlas);
    const more = packer.pack({ bricks: [at(a, 0), at(b, 4)] });
    expect(more.atlasChanged).toBe(true);
    expect(more.brickAtlas).not.toBe(first.brickAtlas);
  });
});
