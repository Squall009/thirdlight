/**
 * The far nodes' rows for several pictures: a node the near field of every picture hides is no copy at all, one that
 * some pictures' hides says which, and the test after the pyramid leaves it out of those. With one picture the rows
 * and the program are as they were without any others.
 */
import * as THREE from 'three';
import { StorageBufferAttribute } from 'three/webgpu';
import { chunkGrid, FloatingOrigin, NEAR_COVER_HIDDEN, VOXEL_SIZE_M, type NearCoverWire } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { InstanceOcclusion } from './occlusion-instances';
import { COPY_LEFT_OUT_FLOAT } from './occlusion-instances-rule';
import { computeWgsl, wgslRenderer } from './test-wgsl';
import { kernelsOf } from './two-pass-fixture';
import { FarCover } from './voxel-far-common';
import { FAR_NODE_FLOATS, FarNodeCopies } from './voxel-far-cull';
import { NearParts } from './voxel-near-parts';

const grid = chunkGrid(32);
const CHUNK_M = grid.edge * VOXEL_SIZE_M;

/** A near field that hides `size` chunks along x from `at` on. */
const hides = (at: number, size: number): NearCoverWire => ({ min: [at, 0, 0], size: [size, 1, 1], cells: new Uint8Array(size).fill(NEAR_COVER_HIDDEN), levels: new Uint8Array(size) });

describe('the far nodes of a world several pictures show', () => {
  /** Four nodes, each a chunk, from x 0 on. */
  function world() {
    const parts = new NearParts();
    const cover = new FarCover(grid, new FloatingOrigin({ grid }), undefined, parts);
    const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(4 * FAR_NODE_FLOATS), FAR_NODE_FLOATS);
    // (A hair inside its chunk, as a node of the ground's own height is.)
    const boxes = Float32Array.from([0, 1, 2, 3].flatMap((k) => [k * CHUNK_M + 0.1, 0.1, 0.1, (k + 1) * CHUNK_M - 0.1, CHUNK_M - 0.1, CHUNK_M - 0.1]));
    const mesh = new THREE.Mesh(new THREE.InstancedBufferGeometry(), new THREE.MeshBasicMaterial());
    const nodes = new FarNodeCopies(mesh, buffer, boxes, 4, cover);
    const tell = (...covers: readonly NearCoverWire[]): void => {
      const told = covers.map((nearCover, i) => ({ view: `p${i}`, at: [0, 0] as const, reach: 100, nearCover }));
      parts.seat(told.map(({ view }, slot) => ({ slot, name: view })));
      parts.tell(told);
      cover.setParts(told);
    };
    /** The nodes drawn, by their number, and the pictures (bits) each is left out of. */
    const drawn = (): number[][] => {
      const view = nodes.viewDraw()!;
      return Array.from({ length: view.count }, (_, place) => [view.order[place]!, view.drawn[place * FAR_NODE_FLOATS + COPY_LEFT_OUT_FLOAT]!]).sort((a, b) => a[0]! - b[0]!);
    };
    return { cover, nodes, tell, drawn };
  }

  it('are left out of the rows only where every picture\'s near ground hides them; what some hide says in which', () => {
    const { cover, nodes, tell, drawn } = world();
    expect(drawn()).toEqual([[0, 0], [1, 0], [2, 0], [3, 0]]);
    // One picture: what its near ground hides is in no row, and nothing is left out of one.
    cover.set(hides(0, 2));
    expect([drawn(), nodes.covered]).toEqual([[[2, 0], [3, 0]], 2]);
    // Two: the first's near ground over 0 and 1, the second's over 1 and 2 (the numbers no picture has count with either).
    tell(hides(0, 2), hides(1, 2));
    expect([drawn().map(([node, bits]) => [node, bits! & 0b11]), nodes.covered]).toEqual([[[0, 0b01], [2, 0b10], [3, 0]], 1]);
    // The second walks to where the first is.
    tell(hides(0, 2), hides(0, 2));
    expect([drawn().map(([node, bits]) => [node, bits! & 0b11]), nodes.covered]).toEqual([[[2, 0], [3, 0]], 2]);
    nodes.dispose();
  });

  it('are left out of a picture by the test after the pyramid, in a split screen\'s program only', () => {
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    const pyramid = { storage: () => new StorageBufferAttribute(new Float32Array(16), 1), generation: 0 };
    const late = (leavesOut: boolean): string => computeWgsl(kernelsOf(occ)('late', pyramid, false, false, true, true, true, leavesOut).node);
    // A far row whose copy says so (the float behind its box): neither seen nor off the screen.
    const leaves = /if \( \( \w+ && \( \( u32\( [^;{]*\]\.w \) & object\.\w+ \) != 0u \) \) \) \{\s*\w+ = false;\s*\w+ = false;\s*\}/;
    expect(leaves.test(late(true))).toBe(true);
    expect(late(false).includes('].w ) &')).toBe(false);
    occ.dispose();
  });
});
