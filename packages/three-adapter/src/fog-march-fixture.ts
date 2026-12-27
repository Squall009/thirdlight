/**
 * Test-only: a fog march with a view's gas handed to it without a voxel world
 * — a window that says it holds gas of the materials given, each with its
 * look — and the presence field made by a walker pressing through it on a
 * renderer that records its computes. NOT part of the public surface —
 * imported only by .test.ts files.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { GAS_WINDOW_SLOTS } from '@thirdlight/voxel';
import type { FogTierSettings } from '@thirdlight/project-model';

import type { N } from './effects-tsl';
import type { FogDensityWindow } from './fog-density-window';
import { FogMarch, type FogMarchSource, type FogSlotLook } from './fog-march';
import { eyesAt } from './eyes-fixture';
import { InteractionField, STAMP_FLOATS, type InteractionStamps } from './interaction-field';
import { PerGroup } from './picture-groups';

const TSL: N = TSLTyped;

/** A renderer that runs nothing: it counts the computes it was asked for. */
export function countingRenderer(): { backend: { isWebGLBackend: boolean }; computes: number; compute(): void; copyTextureToTexture(): void } {
  const r = { backend: { isWebGLBackend: false }, computes: 0, compute: () => void (r.computes += 1), copyTextureToTexture: () => undefined };
  return r;
}

/** A walker's stamp at (x, 0) swept from 2.5 cm behind, moving along x at 1.5 m/s: feet at 0, 1.8 m tall, recovery 1 s. */
export function walkerAt(x: number, foot = 0): InteractionStamps {
  const packed = new Float32Array(STAMP_FLOATS);
  packed.set([x - 0.025, 0, x, 0, foot, foot + 1.8, 0.4, 1, 1.5, 0, 1, 0]);
  return { packed, count: 1, longestRecovery: 1 };
}

/** A view handing the march a window that holds gas of `looks`' materials (slots 1, 2, … in their order). */
export function gasSource(looks: ReadonlyMap<number, FogSlotLook>): FogMarchSource {
  const slotMaterials = new Uint16Array(GAS_WINDOW_SLOTS + 1);
  [...looks.keys()].forEach((m, k) => (slotMaterials[k + 1] = m));
  const texture = new THREE.Data3DTexture(new Uint8Array(2), 1, 1, 1);
  const window = {
    texture,
    gasChunks: 1,
    slotMaterials,
    size: [64, 32, 64],
    box: TSL.uniform(new THREE.Vector4(-32, -8, -32, 0)),
    phase: TSL.uniform(new THREE.Vector4(0, 0, 0, 1)),
    gasBounds: () => ({ lo: [-32, -8, -32], hi: [32, 24, 32] }),
  } as unknown as FogDensityWindow;
  return { window, root: new THREE.Object3D(), originM: () => [0, 0, 0], overlay: false, gasLook: (m) => looks.get(m)! };
}

/** The march at `row` with `source`'s gas (its world's records hold just that), on a page whose interaction field is `interaction`. */
export function marchWith(row: FogTierSettings, source: FogMarchSource, interaction = new InteractionField()): { march: FogMarch; interaction: InteractionField } {
  const march = new FogMarch(() => row, () => undefined, new PerGroup(interaction, () => new InteractionField()));
  const looks = [...source.window!.slotMaterials].filter((m) => m !== 0).map((m) => source.gasLook(m));
  march.watch(() => [source], { gas: () => true, interactive: () => looks.some((l) => l.regrowSeconds > 0) });
  return { march, interaction };
}

/** The eye the walker is seen from. */
export const EYE = eyesAt([0, 1.7, 0]);

/** Frames of a walker crossing at 1.5 m/s from x 0 (`frames` of 1/30 s from `t0` s): the interaction field's pass, then the presence field's. */
export function walkThrough(march: FogMarch, interaction: InteractionField, r: ReturnType<typeof countingRenderer>, frames: number, t0 = 0, foot = 0): number {
  let t = t0;
  for (let k = 0; k < frames; k++) {
    t += 1 / 30;
    interaction.update(r as never, walkerAt(k * 0.05, foot), [0, 1.7, 0], t, 1 / 30);
    march.presenceFrame(r as never, EYE, t, [0, 0]);
  }
  return t;
}
