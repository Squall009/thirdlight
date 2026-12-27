/**
 * Level 0 (the only level that draws kit pieces) round a camera that swings
 * between two places 1.5 m apart, the player standing still: the level
 * choice keeps every chunk within 5 m of either place at level 0, whichever
 * place it was made for and in whatever order; and the swing, at camera
 * speeds and with steps arriving at uneven ticks (two a fraction of a
 * millisecond apart), never holds level 0 back for speed.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid } from './coords';
import { chooseLevels, type DrawnLevels, type LevelNode } from './lod-select';
import { StreamReadPlan } from './stream-reads';
import { DEFAULT_LEVEL_RINGS, DEFAULT_STREAM_RING, VOXEL_RING_SCALES, type Focus } from './stream-ring';
import { VOXEL_SIZE_M } from './coords';

const grid = chunkGrid(32);
/** Cells in 5 m and 1.5 m. */
const NEAR = 5 / VOXEL_SIZE_M;
const SWING = 1.5 / VOXEL_SIZE_M;
/** The two camera places, beside a chunk corner (cell 32, 32 on x and z) so the chunks round it all count. */
const A: Focus = { x: 30, y: 40, z: 29 };
const B: Focus = { x: A.x + SWING, y: 40, z: 29 };

/** The chunks (cy 1) within `NEAR` cells of `f` horizontally. */
function chunksNear(f: Focus): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let cx = -2; cx <= 3; cx++) for (let cz = -2; cz <= 3; cz++) {
    const dx = Math.max(0, cx * 32 - f.x, f.x - (cx * 32 + 32));
    const dz = Math.max(0, cz * 32 - f.z, f.z - (cz * 32 + 32));
    if (Math.hypot(dx, dz) <= NEAR) out.push([cx, cz]);
  }
  return out;
}

describe('level 0 round a swinging camera', () => {
  for (const [tier, scale] of Object.entries(VOXEL_RING_SCALES)) {
    it(`keeps every chunk within 5 m of either place at level 0, whichever place the choice was made for (${tier} rings)`, () => {
      const rings = { radii: DEFAULT_LEVEL_RINGS.radii.map((r) => Math.round(r * scale)), hysteresis: DEFAULT_LEVEL_RINGS.hysteresis };
      const roots: LevelNode[] = [];
      for (let nx = -4; nx <= 4; nx++) for (let nz = -4; nz <= 4; nz++) for (const ny of [0, 1]) roots.push({ level: 2, nx, ny, nz });
      let previous: DrawnLevels | null = null;
      const near = [...chunksNear(A), ...chunksNear(B)];
      expect(near.length).toBeGreaterThanOrEqual(4);
      for (const f of [A, B, A, B, A]) {
        const { drawn } = chooseLevels({ grid, maxLevel: 2, rings, foci: [f], roots, ready: () => true, previous });
        for (const [cx, cz] of near) expect(drawn.drawn(0, cx, 1, cz), `chunk ${cx},1,${cz} at level 0 (focus at x ${f.x})`).toBe(true);
        previous = drawn;
      }
    });
  }

  it('never holds level 0 back for speed while the camera swings 1.5 m back and forth, at any pace a camera swings', () => {
    const plan = new StreamReadPlan<never>(grid, DEFAULT_STREAM_RING, 1);
    let t = 1000;
    let held = 0;
    // A swing of 1.5 m in 0.75 s (the owner's clip), then in 0.25 s, then a snap in a tenth of a second; frames at 60 Hz,
    // each step reaching the streamer twice: at the frame and at a simulation tick 0.2 ms later (a smaller step).
    for (const swingS of [0.75, 0.25, 0.1]) {
      for (let swing = 0; swing < 8; swing++) {
        const from = swing % 2 === 0 ? A : B;
        const to = swing % 2 === 0 ? B : A;
        const frames = Math.max(1, Math.round(swingS * 60));
        for (let i = 1; i <= frames; i++) {
          const k = i / frames;
          const mid = { x: from.x + (to.x - from.x) * (k - 0.5 / frames), y: 40, z: 29 };
          const at = { x: from.x + (to.x - from.x) * k, y: 40, z: 29 };
          plan.moved([mid], t);
          plan.moved([at], t + 0.2);
          plan.update(t + 0.2);
          if (plan.first.detailHeld || plan.first.detailFast) held++;
          t += 1000 / 60;
        }
      }
    }
    expect(held).toBe(0);
  });
});
