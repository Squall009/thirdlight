/**
 * The ripple field on the GPU side (its step against the CPU reference:
 * tests/fluid-ripples-parity.test.ts): when its pass runs and what it holds,
 * the pass three builds (one compute program reading the interaction field
 * and the splashes' rings), and the fluid programs reading it: the built-in
 * look's normal and a graph's `fluid` node ripple outputs.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import type { N } from './effects-tsl';
import { RIPPLE_QUIET_S, RIPPLE_TEXELS, RippleField } from './fluid-ripples';
import { applyFluidShader, FLUID_TERMS_BY_TIER, fluidGraphInputs, FluidUniforms } from './fluid-shader';
import { InteractionField, STAMP_FLOATS, type InteractionStamps } from './interaction-field';
import { computeWgsl, litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { voxelFluidSurface } from './voxel-liquid-draw';

const TSL: N = TSLTyped;
const EYE: [number, number, number] = [0, 1.7, 0];

function fakeRenderer(webgl = false): { backend: { isWebGLBackend: boolean }; computes: number; compute(): void; copyTextureToTexture(): void } {
  const r = { backend: { isWebGLBackend: webgl }, computes: 0, compute: () => void (r.computes += 1), copyTextureToTexture: () => undefined };
  return r;
}

/** A walker's stamp at (x, 0), moving along x. */
function walker(x: number): InteractionStamps {
  const packed = new Float32Array(STAMP_FLOATS);
  packed.set([x - 0.025, 0, x, 0, 0, 1.8, 0.4, 1, 1.5, 0, 1, 0]);
  return { packed, count: 1, longestRecovery: 1 };
}
/** Whether node `n` (a TSL node graph) reads texture `t` anywhere under it. */
function reaches(n: unknown, t: THREE.Texture, seen = new Set<unknown>()): boolean {
  if (n === null || typeof n !== 'object' || seen.has(n)) return false;
  seen.add(n);
  if ((n as { value?: unknown }).value === t) return true;
  for (const v of Object.values(n as Record<string, unknown>)) {
    if (Array.isArray(v) ? v.some((x) => reaches(x, t, seen)) : (v as { isNode?: boolean } | null)?.isNode === true && reaches(v, t, seen)) return true;
  }
  return false;
}

const NONE: InteractionStamps = { packed: new Float32Array(STAMP_FLOATS), count: 0, longestRecovery: 0 };

describe('the ripple field', () => {
  it('runs its pass only while something presses or splashed, then rests; nothing on the GPU before; off on WebGL 2', () => {
    const press = new InteractionField();
    const field = new RippleField(press);
    const r = fakeRenderer();
    // Nothing pressing, nothing splashed: no pass, nothing held, readers skip it.
    expect(field.update(r as never, EYE, 0)).toBe(false);
    expect([r.computes, field.bytes(), field.isLive()]).toEqual([0, 0, false]);
    // A walker moving: the interaction field changes, the ripples step each frame.
    let t = 0;
    for (let k = 0; k < 10; k++) {
      t += 1 / 60;
      press.update(r as never, walker(k * 0.025), EYE, t, 1 / 60);
      expect(field.update(r as never, EYE, t)).toBe(true);
    }
    const passes = field.passes;
    expect(passes).toBe(10);
    expect(field.isLive()).toBe(true);
    expect(field.bytes()).toBe(2 * RIPPLE_TEXELS * RIPPLE_TEXELS * 8 + 8 * 16);
    // It stops: the field still steps while the ripples die, then rests (readers skip it).
    t += 2;
    press.update(r as never, NONE, EYE, t, 2);
    expect(field.update(r as never, EYE, t)).toBe(true);
    t += RIPPLE_QUIET_S + 0.1;
    press.update(r as never, NONE, EYE, t, 1 / 60);
    expect(field.update(r as never, EYE, t)).toBe(false);
    expect(field.isLive()).toBe(false);
    // A splash alone wakes it.
    field.splash(1, 2, 0.7);
    expect(field.update(r as never, EYE, t + 0.02)).toBe(true);
    expect(field.isLive()).toBe(true);
    // No fluid drawn: a splash is let go, the field rests.
    field.splash(1, 2, 0.7);
    field.idle();
    expect(field.isLive()).toBe(false);
    expect(field.update(r as never, EYE, t + RIPPLE_QUIET_S + 1)).toBe(false);
    // WebGL 2 runs nothing.
    const gl = fakeRenderer(true);
    const other = new RippleField(press);
    other.splash(0, 0, 1);
    expect(other.update(gl as never, EYE, 0)).toBe(false);
    expect(gl.computes).toBe(0);
    field.dispose();
    other.dispose();
    press.dispose();
  });

  it('steps in one compute program: the state scrolled with its four neighbours, the interaction field read, the rings in a loop', () => {
    const press = new InteractionField();
    const field = new RippleField(press);
    field.splash(0, 0, 1);
    field.update(fakeRenderer() as never, EYE, 0);
    const wgsl = computeWgsl((field as unknown as { pass: N }).pass);
    expect((wgsl.match(/textureStore/g) ?? []).length).toBe(1);
    // The texel and its four neighbours, each from where it stood before the window moved.
    expect((wgsl.match(/textureLoad/g) ?? []).length).toBeGreaterThanOrEqual(5);
    // The interaction field's press at the texel's centre.
    expect((wgsl.match(/textureSampleLevel/g) ?? []).length).toBe(1);
    expect(wgsl).toMatch(/for \(/);
    expect(wgsl).toMatch(/rgba16float/);
    field.dispose();
    press.dispose();
  });

  it("is read by the fluid program's normal (one more texture), and by a graph's ripple outputs", () => {
    const field = new RippleField(new InteractionField());
    const scene = litScene();
    const r = wgslRenderer();
    const env = { time: TSL.uniform(0), wind: () => TSL.vec4(1, 0, 0.5, 0) };
    const program = (withRipples: boolean): string => {
      const m = new MeshStandardNodeMaterial();
      applyFluidShader(m, new FluidUniforms(), voxelFluidSurface(), withRipples ? { ...env, ripples: field } : env, FLUID_TERMS_BY_TIER.low);
      const geometry = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
      for (const [name, size] of [['tlFluid', 4], ['tlFluidFlow', 3]] as const) geometry.setAttribute(name, new THREE.Float32BufferAttribute(new Float32Array(geometry.attributes['position']!.count * size), size));
      const mesh = new THREE.Mesh(geometry, m);
      scene.add(mesh);
      return wgslOf(r, scene, mesh);
    };
    const plain = program(false);
    const rippled = program(true);
    const textures = (p: string): number => (p.match(/texture_2d<f32>/g) ?? []).length;
    expect(textures(rippled)).toBe(textures(plain) + 1);
    // The height and the four taps of its slope.
    expect((rippled.match(/textureSampleLevel/g) ?? []).length - (plain.match(/textureSampleLevel/g) ?? []).length).toBeGreaterThanOrEqual(4);
    // A graph's fluid node: its ripple outputs read the field's texture (flat constants without a field).
    const texture = (field as unknown as { targets: { read: THREE.Texture[] } }).targets.read[0]!;
    const withField = fluidGraphInputs(new FluidUniforms(), voxelFluidSurface(), { ...env, ripples: field }).graph;
    const without = fluidGraphInputs(new FluidUniforms(), voxelFluidSurface(), env).graph;
    for (const stage of ['vertex', 'fragment'] as const) {
      for (const k of ['rippleHeight', 'rippleNormal'] as const) {
        expect(reaches(withField[stage][k], texture), `${stage} ${k}`).toBe(true);
        expect(reaches(without[stage][k], texture)).toBe(false);
      }
    }
    field.dispose();
  });
});
