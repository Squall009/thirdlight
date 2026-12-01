import { describe, expect, it } from 'vitest';
import {
  chunkGrid,
  composeSeaCells,
  createDenseChunk,
  createWorldStore,
  floodSeaMask,
  SeaChunkSource,
  seaOpenStart,
  seaTopChunk,
  VOXEL_ROLE,
  type ChunkCoord,
  type ChunkSource,
  type PaletteStore,
  type RegionChunkRead,
} from './index';

const grid = chunkGrid(32);
const SEA = { level: 6, material: 9 };
const ROCK = 3;

/**
 * Two chunks square of rock from row -40 up to row 3, the sea 6 m deep over it everywhere; a pocket of air in the
 * chunk under the sea bed's (x, z 20 … 23, rows -12 … -10). `opened`: a shaft at (21, 21) joins it to the sea above.
 */
function world(opened: boolean): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = 0; x < 64; x++) for (let z = 0; z < 64; z++) for (let y = -40; y < 4; y++) {
    const pocket = x >= 20 && x <= 23 && z >= 20 && z <= 23 && y >= -12 && y <= -10;
    const shaft = opened && x === 21 && z === 21 && y > -10;
    if (!pocket && !shaft) s.setVoxel(x, y, z, { material: ROCK, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  }
  return s;
}

const box = { x0: 0, z0: 0, width: 16, depth: 16 };
const mask = floodSeaMask(box, new Uint16Array(16 * 16).fill(0xffff), 1);

/** The sea composed into every chunk, each column from the top chunk down. */
function composeAll(s: PaletteStore): void {
  const d = createDenseChunk(grid);
  for (let cx = 0; cx < 2; cx++) for (let cz = 0; cz < 2; cz++) {
    const open = seaOpenStart(grid);
    for (let cy = seaTopChunk(grid, SEA.level); cy >= -2; cy--) {
      if (!s.exportChunk(cx, cy, cz, d)) d.material.fill(0), d.role.fill(0), d.shape.fill(0), d.wetness.fill(0);
      if (composeSeaCells(d, grid, cx, cy, cz, SEA, mask, open) > 0) s.importChunk(cx, cy, cz, d);
    }
  }
}

/** The store's chunks as a chunk source (codec bytes as stored, raw). */
function sourceOf(s: PaletteStore): ChunkSource & { asked: number } {
  return {
    asked: 0,
    async read(chunks: readonly ChunkCoord[]): Promise<RegionChunkRead[]> {
      this.asked += chunks.length;
      return chunks.map(({ cx, cy, cz }) => {
        const bytes = s.encodeChunk(cx, cy, cz);
        return bytes === null ? { cx, cy, cz, kind: 'air' as const } : { cx, cy, cz, kind: 'stored' as const, bytes, raw: true };
      });
    },
    memoryBytes: () => 0,
  };
}

const roleAt = (s: PaletteStore, x: number, y: number, z: number): number => s.voxelAt(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 }).role;

describe('the sea\'s column rule: a cell is sea only where its cell column is open up to the level', () => {
  it('a pocket sealed under the sea bed stays dry; the sea stands over the bed', () => {
    const s = world(false);
    composeAll(s);
    expect(roleAt(s, 10, 4, 10)).toBe(VOXEL_ROLE.liquid);
    expect(roleAt(s, 10, 11, 10)).toBe(VOXEL_ROLE.liquid);
    expect(roleAt(s, 10, 12, 10), 'nothing over the level').toBe(VOXEL_ROLE.air);
    expect(roleAt(s, 22, -11, 22)).toBe(VOXEL_ROLE.air);
  });

  it('the same pocket opened to the sea water above is sea, down the shaft and across the pocket\'s open columns', () => {
    const s = world(true);
    composeAll(s);
    expect(roleAt(s, 21, 0, 21)).toBe(VOXEL_ROLE.liquid);
    expect(roleAt(s, 21, -11, 21)).toBe(VOXEL_ROLE.liquid);
    // The rest of the pocket lies under rock in its own cell columns: dry until the settle fills it from the shaft.
    expect(roleAt(s, 22, -11, 22)).toBe(VOXEL_ROLE.air);
  });

  it('SeaChunkSource reads the chunks over a chunk asked alone and composes it as a whole pass does', async () => {
    for (const opened of [false, true]) {
      const s = world(opened);
      const inner = sourceOf(s);
      const src = new SeaChunkSource({ grid, inner, sea: () => ({ spec: SEA, mask }), decompress: (b) => b });
      const [r] = await src.read([{ cx: 0, cy: -1, cz: 0 }]);
      expect(r!.kind).toBe('stored');
      expect(inner.asked, 'the chunk and the one over it').toBe(2);
      const got = createWorldStore(grid);
      got.decodeChunk(0, -1, 0, (r as { bytes: Uint8Array }).bytes);
      const whole = world(opened);
      composeAll(whole);
      const a = createDenseChunk(grid);
      const b = createDenseChunk(grid);
      got.exportChunk(0, -1, 0, a);
      whole.exportChunk(0, -1, 0, b);
      expect(a.role).toEqual(b.role);
      expect(a.material).toEqual(b.material);
      expect(roleAt(got, 21, -11, 21)).toBe(opened ? VOXEL_ROLE.liquid : VOXEL_ROLE.air);
    }
  });

  it('stops at the world\'s floor: a column with no ground under it is sea down to the floor, not to the world\'s bottom', async () => {
    // No ground at all (a void inside the mask's box): the sea's top chunk (row 0) and the one under it (row -1) are
    // sea; with the floor at row -32 (a stacked world's lowest stack starting at chunk row -1), row -2 is left as read.
    const s = createWorldStore(grid);
    const inner = sourceOf(s);
    const floored = new SeaChunkSource({ grid, inner, sea: () => ({ spec: SEA, mask }), floor: -32, decompress: (b) => b });
    const reads = await floored.read([{ cx: 0, cy: 0, cz: 0 }, { cx: 0, cy: -1, cz: 0 }, { cx: 0, cy: -2, cz: 0 }]);
    expect(reads.map((r) => r.kind)).toEqual(['stored', 'stored', 'air']);
    const open = new SeaChunkSource({ grid, inner, sea: () => ({ spec: SEA, mask }), decompress: (b) => b });
    expect((await open.read([{ cx: 0, cy: -2, cz: 0 }]))[0]!.kind, 'without a floor: sea to the bottom').toBe('stored');
  });
});
