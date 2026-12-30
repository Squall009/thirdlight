/**
 * The light round the camera as a scene's readiness waits for it: the volume's own measure over its brick map, stale
 * set and queues (`volumeNearSettled`, what `VoxelLightVolume.progress().nearSettled` reads), and the page's draws'
 * answer for a store that is not the volume (nothing to wait for) or a volume not made yet (wait).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { VOLUME_NEAR_BRICKS, volumeNearSettled } from './voxel-light-volume-eye-round';
import { VOLUME_BLOCK_BRICKS, VOLUME_BRICK_CELLS, volumeBrickKey, volumeCellM } from './voxel-light-volume-layout';
import { drawnLevelsOf, VoxelWorldDraws } from './voxel-world-draws';

/** A brick of the shape the volume keeps (the measure reads only the map's keys and the stale set). */
interface B {
  readonly level: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  /** Its pool slot (< 0: waiting for one). */
  slot: number;
}

const BRICK_M = volumeCellM(0) * VOLUME_BRICK_CELLS;

describe('the light round the camera (a scene ready waits for it)', () => {
  /** Level-0 bricks over a 40-brick cube from the origin, and the eye in its middle. */
  const room = (): { bricks: Map<number, B>; eye: number[] } => {
    const bricks = new Map<number, B>();
    for (let x = 0; x < 40; x++) for (let y = 0; y < 40; y += 3) for (let z = 0; z < 40; z++) bricks.set(volumeBrickKey(x, y, z, 0), { level: 0, bx: x, by: y, bz: z, slot: 0 });
    // Coarse bricks over the same place: never what the measure asks.
    for (let x = 0; x < 20; x++) bricks.set(volumeBrickKey(x, 10, 10, 1), { level: 1, bx: x, by: 10, bz: 10, slot: 0 });
    return { bricks, eye: [20.5 * BRICK_M, 21.5 * BRICK_M, 20.5 * BRICK_M] };
  };
  const none = (): boolean => false;

  it.each([
    ['thousands of bricks', (): boolean => true],
    ['a few', (b: B): boolean => b.bx === 3],
  ])('is false while a kept brick within the reach of the eye is stale or a block beside the eye waits to be looked at, true once neither, whatever is stale farther off (%s)', (_, farOff) => {
    const { bricks, eye } = room();
    const stale = new Set<B>(bricks.values());
    expect(volumeNearSettled(eye, none, bricks, stale)).toBe(false);
    // Nothing waits to be looked at, which the volume may say at once.
    expect(volumeNearSettled(eye, null, bricks, stale)).toBe(false);
    // Every brick within the reach lit to its settle count: settled round the eye, though the rest of the window is stale.
    const e = eye.map((v) => Math.floor(v / BRICK_M));
    const near = (b: B): boolean => b.level === 0 && [b.bx, b.by, b.bz].every((v, a) => Math.abs(v - e[a]!) <= VOLUME_NEAR_BRICKS);
    for (const b of [...stale]) if (near(b) || !farOff(b)) stale.delete(b);
    expect(stale.size).toBeGreaterThan(100);
    expect(volumeNearSettled(eye, none, bricks, stale)).toBe(true);
    expect(volumeNearSettled(eye, null, bricks, stale)).toBe(true);
    // One brick at the reach's corner stale again: not settled; one just past it: settled.
    const corner = bricks.get(volumeBrickKey(e[0]! + VOLUME_NEAR_BRICKS, e[1]! + 3, e[2]! - VOLUME_NEAR_BRICKS, 0))!;
    stale.add(corner);
    expect(volumeNearSettled(eye, none, bricks, stale)).toBe(false);
    stale.delete(corner);
    stale.add(bricks.get(volumeBrickKey(e[0]! + VOLUME_NEAR_BRICKS + 1, e[1]!, e[2]!, 0))!);
    expect(volumeNearSettled(eye, none, bricks, stale)).toBe(true);
    // A coarse brick stale over the eye does not hold it either.
    stale.add(bricks.get(volumeBrickKey(10, 10, 10, 1))!);
    expect(volumeNearSettled(eye, none, bricks, stale)).toBe(true);
    // A block beside the eye's still to be looked at (queued, or its walk change not read): its bricks are not known yet.
    const blk = e.map((v) => Math.floor(v / VOLUME_BLOCK_BRICKS));
    const beside = `${blk[0]! + 1},${blk[1]!},${blk[2]! - 1}`;
    expect(volumeNearSettled(eye, (k) => k === beside, bricks, stale)).toBe(false);
    expect(volumeNearSettled(eye, (k) => k === `${blk[0]! + 2},${blk[1]!},${blk[2]!}`, bricks, stale)).toBe(true);
    // A brick within the reach waiting for a pool slot (the pool full round the eye) is never updated while it waits:
    // not waited for; once it has a slot and is stale, it is.
    const slotless = bricks.get(volumeBrickKey(e[0]! - 1, e[1]!, e[2]! + 2, 0))!;
    slotless.slot = -1;
    stale.add(slotless);
    expect(volumeNearSettled(eye, none, bricks, stale)).toBe(true);
    slotless.slot = 7;
    expect(volumeNearSettled(eye, none, bricks, stale)).toBe(false);
    stale.delete(slotless);
    // No eye yet (the volume has not followed the camera): not settled.
    expect(volumeNearSettled([NaN, 0, 0], null, bricks, new Set())).toBe(false);
    // Nothing kept round the eye (open air) and nothing queued: settled.
    expect(volumeNearSettled([1000, 1000, 1000], none, bricks, stale)).toBe(true);
  });

  it("the page's draws: nothing to wait for unless the volume is the store; with it, not settled until it is made and lit", () => {
    const scene = new THREE.Scene();
    // A lit page before its renderer decided the store (off), and a page that lights nothing (an editor view): settled.
    const lit = new VoxelWorldDraws({ lighting: true, scene: () => scene, renderer: () => null, report: () => undefined });
    const unlit = new VoxelWorldDraws({ scene: () => scene, renderer: () => null, report: () => undefined });
    expect(lit.nearLightSettled()).toBe(true);
    expect(unlit.nearLightSettled()).toBe(true);
    // The volume as the store, not made yet (no renderer, no walk on the GPU): wait.
    lit.setLightStore('volume');
    expect(lit.lightVolume()).toBeNull();
    expect(lit.nearLightSettled()).toBe(false);
    // With no world there is no light on its way either: the frames of a scene that comes in rest for none.
    expect(drawnLevelsOf(lit).arriving!()).toBe(false);
    // The light volume off (`?voxelLight=off`, a tier that draws none): nothing to wait for.
    lit.setLightStore('off');
    expect(lit.nearLightSettled()).toBe(true);
    unlit.setLightStore('volume');
    expect(unlit.nearLightSettled()).toBe(true);
    lit.dispose();
    unlit.dispose();
  });

  it("the page's draws: not settled over flat near materials (a set named, its pool not made or not filled); settled with no texture sets", () => {
    const scene = new THREE.Scene();
    const records = [{ materialId: 'brick', shader: 'standard', params: {}, voxel: { id: 15, use: 'construction', surfaces: { wall: { albedo: 'brick-a' } } } }] as unknown as NonNullable<ConstructorParameters<typeof VoxelWorldDraws>[0]['materials']>;
    // No light volume to wait for (an editor view): the textures alone decide.
    const textured = new VoxelWorldDraws({ scene: () => scene, renderer: () => null, report: () => undefined, materials: records, mapFile: () => Promise.resolve(null) });
    const flat = new VoxelWorldDraws({ scene: () => scene, renderer: () => null, report: () => undefined, materials: records });
    expect(textured.nearLightSettled()).toBe(true);
    expect(textured.nearSettled()).toBe(false);
    // No map files: every surface its flat colours, nothing streams: settled.
    expect(flat.nearSettled()).toBe(true);
    textured.dispose();
    flat.dispose();
  });
});
