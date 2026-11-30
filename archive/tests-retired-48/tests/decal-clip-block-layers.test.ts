/**
 * Archived in 48.2 (block layers removed): cases moved out of decal-clip.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as THREE from 'three';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import { describe, expect, it } from 'vitest';
import { clipDecal, type DecalClipMesh, type DecalClipReceiver } from '../packages/project-model/src/decal-clip';
import { generateArchitecture } from '../packages/project-model/src/arch-generate';
import { defaultTrimSheet } from '../packages/project-model/src/trim-sheet';
import { BlockGrid } from '../packages/project-model/src/block-grid';
import { meshBlockChunk, shapeSource, type BlockLookResolver } from '../packages/project-model/src/block-mesh';
import type { BlockType } from '../packages/project-model/src/block-layers';
import { testArchitecture } from './arch-test-style';

describe('decal-clip.test.ts: block layers (retired)', () => {
  it('a box over a block chunk corner (steps, a ramp, stairs, a pit)', () => {
    const chunk = blockChunk();
    // Across the pit's rim, looking down and a little sideways, so walls and tops are both cut.
    parity(looking([6.2, 4, 6.3], [0.3, -1, 0.2], [2.5, 2, 3]), chunk);
    // Over a ramp and a stair from the side.
    parity(looking([3.5, 4, 1.5], [0.1, -0.6, 1], [2, 2, 3]), chunk);
  });
});

/** A block layer chunk: sloped ground with steps and a pit, every shape's stand-in. */
function blockChunk(): DecalClipReceiver[] {
  const types: BlockType[] = [
    { blockId: 'stone', name: 'Stone', variants: [{ color: '#888888' }], shape: 'full' },
    { blockId: 'ramp', name: 'Ramp', variants: [{ color: '#777777' }], shape: 'ramp', rotations: [0, 90, 180, 270] },
    { blockId: 'stairs', name: 'Stairs', variants: [{ color: '#666666' }], shape: 'stairs', rotations: [0, 90, 180, 270] },
  ];
  const byId = new Map(types.map((t) => [t.blockId, t]));
  const looks: BlockLookResolver = { source: (t, v, fm) => ({ key: `${t.blockId}:${v}`, source: shapeSource(t.shape, fm[0], fm[1], fm[2], t.boxes) }) };
  const g = new BlockGrid({ cellSize: [1, 0.5, 1], bounds: { min: [0, 0, 0], max: [16, 24, 16] } });
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
    if (x >= 6 && x < 8 && z >= 6 && z < 8) continue;
    const top = 6 + Math.floor(x / 4) + ((x + z) % 3 === 0 ? 1 : 0);
    for (let y = 0; y < top; y++) g.set(x, y, z, { block: 'stone' });
  }
  g.set(3, g.columnTop(3, 3)! + 1, 3, { block: 'ramp', rot: 90 });
  g.set(4, g.columnTop(4, 3)! + 1, 3, { block: 'stairs', rot: 180 });
  return meshBlockChunk(g, 0, 0, byId, looks).map((part) => ({ positions: part.positions, normals: part.normals, index: part.indices }));
}
