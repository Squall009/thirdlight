/**
 * The meshes carved faces are drawn with: a square lattice of 2^level stretches a side for each level up to
 * {@link RELIEF_MESH_LEVEL}, all in one vertex and one index buffer.
 */
import { RELIEF_MESH_LEVEL } from './voxel-relief-shape';

export interface ReliefLattices {
  /** Each vertex's place in its lattice (two values). */
  readonly places: Uint16Array;
  readonly indices: Uint16Array;
  /** By level: where its triangles start, how many indices they are, and where its vertices start. */
  readonly levels: readonly { readonly firstIndex: number; readonly indexCount: number; readonly baseVertex: number }[];
}

/** The even bits of `v` closed up. */
const everyOther = (v: number): number => {
  let out = 0;
  for (let b = 0; b < 8; b++) out |= ((v >> (2 * b)) & 1) << b;
  return out;
};

/**
 * The lattices. The squares follow one another along a curve that stays near itself (Morton's), so a vertex is mostly
 * still at hand when the next square needs it; their diagonals alternate, so a ridge is as well followed one way as the
 * other. First × second axis looks out of the face, and so do the triangles.
 */
export function reliefLattices(): ReliefLattices {
  const places: number[] = [];
  const indices: number[] = [];
  const levels: { firstIndex: number; indexCount: number; baseVertex: number }[] = [];
  for (let level = 0; level <= RELIEF_MESH_LEVEL; level++) {
    const n = 2 ** level;
    const [firstIndex, baseVertex] = [indices.length, places.length / 2];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) places.push(i, j);
    for (let k = 0; k < n * n; k++) {
      const i = everyOther(k);
      const j = everyOther(k >> 1);
      const a = j * (n + 1) + i;
      const [b, c, d] = [a + 1, a + n + 1, a + n + 2];
      if (((i + j) & 1) === 0) indices.push(a, b, d, a, d, c);
      else indices.push(a, b, c, b, d, c);
    }
    levels.push({ firstIndex, indexCount: indices.length - firstIndex, baseVertex });
  }
  return { places: Uint16Array.from(places), indices: Uint16Array.from(indices), levels };
}
