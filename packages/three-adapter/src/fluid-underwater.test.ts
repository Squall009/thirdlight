/**
 * The view under a fluid's surface (its waterline's height against the CPU's waves: tests/fluid-underwater-waterline.test.ts):
 * the eye taken from the views that draw liquid, the pass's numbers by the eye, its fluid, the tier and the sun, the
 * pass compiled into the post stack's program, and the surface seen from below compiled with Snell's window.
 */
import { FLUID_DEFAULTS, LIGHTING_TIER_SETTINGS, resolveVoxelFluid } from '@thirdlight/project-model';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import type { N } from './effects-tsl';
import { applyFluidShader, FLUID_SNELL_COS, FluidUniforms } from './fluid-shader';
import { UNDERWATER_SHAFT_SAMPLES, UNDERWATER_SHAFT_STRENGTH, Underwater, type FluidEyeAnswer } from './fluid-underwater';
import { litScene, testTexture, wgslOf, wgslRenderer } from './test-wgsl';
import { voxelFluidSurface } from './voxel-liquid-draw';
import type { LightingTier } from '@thirdlight/project-model';

const TSL: N = TSLTyped;

const stillEnv = (): { time: N; wind: (p: N) => N } => ({ time: TSL.uniform(0), wind: () => TSL.vec4(1, 0, 0.5, 0) });

/** A camera at `at` looking along −z (horizontally). */
function cameraAt(at: readonly [number, number, number]): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  c.position.set(...at);
  c.updateMatrixWorld(true);
  return c;
}

describe('the view under a fluid', () => {
  it('takes the eye from the views that draw liquid: one holding it first, else the highest surface under it; none: the pass rests', () => {
    let tier: LightingTier = 'medium';
    const uw = new Underwater(stillEnv(), () => LIGHTING_TIER_SETTINGS[tier].fluid);
    expect(uw.present).toBe(false);
    const lake = resolveVoxelFluid({ underwater: { fogColor: '#103040', density: 0.2, muffle: 0.5 }, caustics: { strength: 0.8, scale: 3 } });
    let drawing = false;
    // A lake whose surface is at 10 m over x < 0, a pond at 4 m elsewhere, each answering only round its own surface.
    const answer = (surfaceY: number, fluid: typeof lake, material: number) => (p: THREE.Vector3): FluidEyeAnswer | null => (p.y < surfaceY ? { inside: true, material, surfaceY, fluid } : p.y - surfaceY <= 2 ? { inside: false, material, surfaceY, fluid } : null);
    // The pond's view asked first: at x < 0 the eye is just over its surface and in the lake's water.
    uw.watch((p) => answer(4, resolveVoxelFluid({}), 9)(p), () => false);
    const off = uw.watch((p) => (p.x < 0 ? answer(10, lake, 5)(p) : null), () => drawing);
    expect(uw.present).toBe(false);
    drawing = true;
    expect(uw.present).toBe(true);
    const diver = cameraAt([-5, 5, 0]);
    const inLake = { inside: true, material: 5, surfaceY: 10, muffle: 0.5 };
    uw.update(diver, [0, -1, 0]);
    expect(uw.eyeOf(diver)).toEqual(inLake);
    expect([uw.u.active.value, uw.u.inside.value, uw.u.level.value, uw.u.density.value, uw.u.caustics.value, uw.u.causticScale.value]).toEqual([1, 1, 10, 0.2, 0.8, 3]);
    expect((uw.u.fog.value as THREE.Color).getHexString()).toBe(new THREE.Color('#103040').getHexString());
    expect(uw.u.shafts.value).toBe(UNDERWATER_SHAFT_STRENGTH);
    // At noon the sun is straight up, behind a camera looking along the horizon: its shafts' share is nothing, full day.
    expect([uw.u.sunShare.value, uw.u.light.value]).toEqual([0, 1]);
    // Just over the pond (the lake's view answers nothing at x > 0): the eye over a surface, the pass on for the waterline.
    const wader = cameraAt([5, 4.5, 0]);
    uw.update(wader, [0, -1, 0]);
    expect(uw.eyeOf(wader)).toEqual({ inside: false, material: 9, surfaceY: 4, muffle: FLUID_DEFAULTS.underwater.muffle });
    expect([uw.u.active.value, uw.u.inside.value, uw.u.density.value]).toEqual([1, 0, FLUID_DEFAULTS.underwater.density]);
    // The other player's picture, drawn next: its own eye and its own fluid's numbers again.
    expect(uw.eyeOf(diver)).toEqual(inLake);
    uw.update(diver, [0, -1, 0]);
    expect([uw.u.inside.value, uw.u.level.value, uw.u.density.value]).toEqual([1, 10, 0.2]);
    // Under the lake at the low tier, the sun low ahead of the eye at dusk: no shafts at low, the light dimmer.
    tier = 'low';
    uw.update(cameraAt([-5, 8, 0]), [0, -0.1, 1]);
    expect(LIGHTING_TIER_SETTINGS.low.fluid.shafts).toBe(false);
    expect(uw.u.shafts.value).toBe(0);
    expect(uw.u.sunShare.value).toBeGreaterThan(0);
    expect(uw.u.light.value).toBeLessThan(1);
    // Far over every surface: no eye, the pass rests; the lake's view gone, the pond's alone (not drawing): not present.
    wader.position.y = 40;
    wader.updateMatrixWorld();
    uw.update(wader, [0, -1, 0]);
    expect(uw.eyeOf(wader)).toBeNull();
    expect(uw.u.active.value).toBe(0);
    off();
    expect(uw.present).toBe(false);
  });

  it("a fluid with its caustics off draws none under it; the caustics' strength is the fluid's", () => {
    const uw = new Underwater(stillEnv(), () => LIGHTING_TIER_SETTINGS.high.fluid);
    uw.watch((p) => ({ inside: true, material: 3, surfaceY: p.y + 1, fluid: resolveVoxelFluid({ caustics: { on: false } }) }), () => true);
    uw.update(cameraAt([0, 0, 0]), null);
    expect(uw.u.caustics.value).toBe(0);
    // No key light: the sun read straight overhead, full light.
    expect(uw.u.light.value).toBe(1);
  });

  it('compiles into the post stack\'s output pass: the scene\'s depth read, the waves summed, the shafts\' loop and the caustics\' cells', () => {
    const uw = new Underwater(stillEnv());
    const depth = new THREE.DepthTexture(4, 4);
    const node = uw.stage().node(TSL.texture(testTexture()), TSL.texture(depth), TSL.uniform(new THREE.Matrix4()), TSL.uniform(new THREE.Matrix4()), false);
    const m = new MeshBasicNodeMaterial();
    m.colorNode = node;
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
    scene.add(mesh);
    const wgsl = wgslOf(wgslRenderer(), scene, mesh);
    expect(wgsl).toContain('texture_depth_2d');
    // The shafts gather a fixed count of depth reads in a loop; the waves' sine terms; the cells' search.
    expect(wgsl).toMatch(new RegExp(`for \\( var \\w+ : i32 = 0; \\w+ < ${UNDERWATER_SHAFT_SAMPLES}`));
    // Four sums of the eight rows (the height over a world point: three steps back from the moved surface).
    expect((wgsl.match(/\b(?:sin|cos)\(/g) ?? []).length).toBeGreaterThanOrEqual(32);
    // Worley cells (MaterialX's, named by three's builder) for the caustics; the waterline's width in pixels.
    expect(wgsl).toMatch(/jitter : f32, metric : i32 \) -> vec2<f32>/);
    expect(wgsl).toContain('fwidth');
  });

  it("compiles the surface seen from below with Snell's window and the mirrored water outside it, at every tier", () => {
    expect(FLUID_SNELL_COS).toBeCloseTo(Math.cos(Math.asin(1 / 1.33)), 12);
    const scene = litScene();
    for (const tier of ['low', 'high'] as const) {
      const m = new MeshStandardNodeMaterial();
      const u = new FluidUniforms();
      applyFluidShader(m, u, voxelFluidSurface(TSL.vec2(0, 0)), stillEnv(), LIGHTING_TIER_SETTINGS[tier].fluid);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
      scene.add(mesh);
      const wgsl = wgslOf(wgslRenderer(), scene, mesh);
      // The window's edge, softened round the critical angle's cosine.
      expect(wgsl).toContain(String(FLUID_SNELL_COS - 0.04).slice(0, 8));
      expect((u.underFog.value as THREE.Color).getHexString()).toBe(new THREE.Color(FLUID_DEFAULTS.underwater.fogColor).getHexString());
    }
  });
});
