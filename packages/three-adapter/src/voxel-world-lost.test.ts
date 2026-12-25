/**
 * A page's voxel worlds when its graphics device is lost: every draw goes at
 * the loss, what still arrives for the old draws is dropped, and the worlds
 * are asked for once another device draws, from their start.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { chunkGrid, type ChunkDrawBatch, type NearCoverWire } from '@thirdlight/voxel';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { VoxelWorldDraws } from './voxel-world-draws';

function page(): { draws: VoxelWorldDraws; asked: string[]; roots(): string[]; give(world: string, extra?: Partial<ChunkDrawBatch>): void } {
  const renderer = { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined } as VoxelGridRenderer;
  const scene = new THREE.Scene();
  const asked: string[] = [];
  const draws = new VoxelWorldDraws({ scene: () => scene, renderer: () => renderer, report: () => undefined, again: (n) => void asked.push(`again ${n}`), walkFeed: (feed) => void asked.push(`walk ${feed}`) });
  return {
    draws,
    asked,
    roots: () => scene.children.filter((c) => c.name.startsWith('voxel-world ')).map((c) => c.name).sort(),
    give: (world, extra = {}) => draws.receive({ world, edge: chunkGrid(32).edge, chunks: [], swaps: [], sentAt: 0, joinMs: 0, ...extra }),
  };
}

describe('voxel worlds on a page whose graphics device is lost', () => {
  it('let go of every draw, take nothing until asked for again, and are drawn from the answer on', () => {
    const p = page();
    p.give('town');
    p.give('town#7', { place: { world: 'town', grid: 7, position: [4, 0, 2], yawRad: 0.5, box: { minX: 0, minY: 0, minZ: 0, maxX: 15, maxY: 15, maxZ: 15 } } });
    expect(p.roots()).toEqual(['voxel-world town', 'voxel-world town#7']);
    p.draws.lost();
    expect(p.roots()).toEqual([]);
    expect(p.draws.stats().worlds).toEqual({});
    // A change of the draws that went (an edit, the camera moving on) arrives before the new device does.
    p.give('town');
    expect(p.roots()).toEqual([]);
    expect(p.asked).toEqual([]);
    p.draws.restored();
    expect(p.asked).toEqual(['again 1']);
    // Asked, not answered: still the old draws' changes.
    p.give('town');
    expect(p.roots()).toEqual([]);
    p.draws.anew(1);
    p.give('town');
    expect(p.roots()).toEqual(['voxel-world town']);
    // The renderer says it is ready again (another surface, say): nothing was lost, nothing is asked.
    p.draws.restored();
    expect(p.asked).toEqual(['again 1']);
    p.draws.dispose();
  });

  it('lost again before the answer: the answer to the first asking begins nothing', () => {
    const p = page();
    p.give('town');
    p.draws.lost();
    p.draws.restored();
    p.draws.lost();
    p.draws.anew(1);
    p.give('town');
    expect(p.roots()).toEqual([]);
    p.draws.restored();
    expect(p.asked).toEqual(['again 1', 'again 2']);
    p.draws.anew(2);
    p.give('town');
    expect(p.roots()).toEqual(['voxel-world town']);
    p.draws.dispose();
  });

  it('are whole once each is drawn with its near field complete: its cover comes with the last of it', () => {
    const p = page();
    const nearCover: NearCoverWire = { min: [0, 0, 0], size: [1, 1, 1], cells: new Uint8Array(1), levels: new Uint8Array(1) };
    // Nothing was lost.
    expect(p.draws.whole()).toBe(true);
    p.give('town', { nearCover });
    p.give('mine', { nearCover });
    expect(p.draws.whole()).toBe(true);
    p.draws.lost();
    expect(p.draws.whole()).toBe(false);
    // Lost again with nothing drawn yet: still those two.
    p.draws.lost();
    p.draws.restored();
    p.draws.anew(2);
    expect(p.draws.whole()).toBe(false);
    p.give('town');
    p.give('mine', { nearCover });
    expect(p.draws.whole()).toBe(false);
    p.give('town', { nearCover });
    expect(p.draws.whole()).toBe(true);
    p.draws.dispose();
  });

  it("a reader of the walk is given it whole again, under a new number, after the worlds are asked for", () => {
    const p = page();
    p.draws.readWalk();
    p.give('town');
    p.draws.lost();
    p.draws.restored();
    expect(p.asked).toEqual(['walk 1', 'again 1', 'walk 2']);
    expect(p.draws.walkFeed).toBe(2);
    p.draws.dispose();
  });
});
