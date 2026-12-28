/**
 * The table of moving water's surface: what it takes of what the simulation
 * tells, how its heights glide there, which water has a place two want, and
 * the fluid program that raises its vertices by it.
 */
import { LIGHTING_TIER_SETTINGS, MOVING_WATER_BYTES, MOVING_WATER_TEXELS } from '@thirdlight/project-model';
import { SETTLE_SURFACE_FLOATS, VOXEL_SIZE_M } from '@thirdlight/voxel';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import type { N } from './effects-tsl';
import { applyFluidShader, FluidUniforms } from './fluid-shader';
import { MOVING_WATER_GLIDE_S, MovingWater } from './moving-water';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { voxelFluidSurface } from './voxel-liquid-draw';

const TSL: N = TSLTyped;
const HERE = [[0, 0]] as const;

/** A tile at (x, z) (cells) whose every column stands at `level` cells (NaN: none held). */
function tile(x: number, z: number, level: number): Float32Array {
  const t = new Float32Array(SETTLE_SURFACE_FLOATS).fill(level);
  t[0] = x;
  t[1] = z;
  return t;
}

describe("the moving water's table", () => {
  it('shows new water where it is, glides to what is told next, and rests there', () => {
    const w = new MovingWater();
    expect(w.frame(0)).toBe(false);
    expect([w.holds, w.uploads, w.bytes()]).toEqual([false, 0, 0]);
    w.take([tile(-8, 16, 4)], HERE);
    w.frame(1);
    expect(w.heightAt(-8, 16)).toBeCloseTo(4 * VOXEL_SIZE_M, 5);
    expect(w.heightAt(-1, 23)).toBeCloseTo(4 * VOXEL_SIZE_M, 5);
    expect(w.heightAt(0, 16)).toBeNull();
    expect(w.bytes()).toBe(MOVING_WATER_BYTES);
    w.take([tile(-8, 16, 5)], HERE);
    expect(w.frame(1 + MOVING_WATER_GLIDE_S)).toBe(true);
    const mid = w.heightAt(-8, 16)!;
    expect(mid).toBeGreaterThan(4.5 * VOXEL_SIZE_M);
    expect(mid).toBeLessThan(5 * VOXEL_SIZE_M);
    for (let i = 0; i < 60; i++) w.frame(1.1 + i / 60);
    expect(w.heightAt(-8, 16)).toBeCloseTo(5 * VOXEL_SIZE_M, 5);
    // At rest nothing is sent any more.
    const { uploads } = w;
    expect(w.frame(3)).toBe(false);
    expect(w.uploads).toBe(uploads);
  });

  it('lets go of water that is no longer held', () => {
    const w = new MovingWater();
    w.take([tile(0, 0, 4), tile(8, 0, 4)], HERE);
    w.frame(0);
    w.take([tile(0, 0, NaN)], HERE);
    w.frame(0.1);
    expect([w.heightAt(0, 0), w.holds]).toEqual([null, true]);
    w.take([tile(8, 0, NaN)], HERE);
    expect([w.heightAt(8, 0), w.holds]).toEqual([null, false]);
  });

  it('gives a place two tiles want to the one nearer an eye, and never one for the other', () => {
    const w = new MovingWater();
    const far = MOVING_WATER_TEXELS;
    w.take([tile(far, 0, 9)], HERE);
    w.frame(0);
    expect(w.heightAt(far, 0)).toBeCloseTo(9 * VOXEL_SIZE_M, 5);
    expect(w.heightAt(0, 0)).toBeNull();
    w.take([tile(0, 0, 4)], HERE);
    w.frame(0.1);
    expect([w.heightAt(0, 0), w.heightAt(far, 0)]).toEqual([4 * VOXEL_SIZE_M, null]);
    // The far one is told of again, and turned away while the near one is there.
    w.take([tile(far, 0, 9)], HERE);
    w.frame(0.2);
    expect([w.heightAt(0, 0), w.heightAt(far, 0)]).toEqual([4 * VOXEL_SIZE_M, null]);
  });

  it('is read by the vertex stage of the near water, one texture more', () => {
    const w = new MovingWater();
    const scene = litScene();
    const r = wgslRenderer();
    const env = { time: TSL.uniform(0), wind: () => TSL.vec4(1, 0, 0.5, 0) };
    const program = (moving: boolean): string => {
      const m = new MeshStandardNodeMaterial();
      applyFluidShader(m, new FluidUniforms(), voxelFluidSurface(TSL.vec2(0, 0)), moving ? { ...env, moving: w } : env, LIGHTING_TIER_SETTINGS.low.fluid);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), m);
      scene.add(mesh);
      return wgslOf(r, scene, mesh);
    };
    const count = (p: string, what: RegExp): number => (p.match(what) ?? []).length;
    const plain = program(false);
    const moving = program(true);
    expect(count(moving, /texture_2d<f32>/g)).toBe(count(plain, /texture_2d<f32>/g) + 1);
    expect(count(moving, /textureLoad/g)).toBe(count(plain, /textureLoad/g) + 4);
  });
});
