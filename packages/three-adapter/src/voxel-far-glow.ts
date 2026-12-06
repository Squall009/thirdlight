/**
 * The far field's glow: what a glowing voxel material gives off past the
 * mesh rings, drawn as an unlit term so lit landmarks and night towns are
 * not flat colour from afar.
 *
 * - **One rule.** A material's far glow is the light volume's
 *   (voxel-light-volume-colours.ts `volumeLookGlow`): its glow colour ×
 *   strength × the mean of what its glow draws (its wall set's colour ×
 *   glow mask, or its flat colour without a set). The near surface draws the
 *   mask per pixel; past the rings a material's mean is what a pixel covers.
 * - **Fine bricks and far meshes** keep each cell's look word, so they read
 *   their material's glow from {@link FarGlowTable} (a read-only storage
 *   buffer: no texture unit, as the material table).
 * - **Coarse bricks** hold baked colours, not words: each sample carries
 *   its glow over its colour in a byte of its own (`@thirdlight/voxel`
 *   far-bricks-shade.ts `farGlowShare`), baked with the colours from the
 *   same palette.
 *
 * Run time only: the far cache stores look words, and the glow is baked at
 * upload, so a material's glow edit reaches the far field with no rebuild.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { FAR_GLOW_MATERIALS, type FarGlowPalette } from '@thirdlight/voxel';

import type { N } from './effects-tsl';
import { volumeLookGlow, type VolumeBounceMeans } from './voxel-light-volume-colours';
import type { VoxelMaterialLook } from './voxel-surface';

const TSL: N = TSLTyped;
const { int, storage } = TSL;

/** Every material's far glow by the light volume's rule (0 where it does not glow); `means` as the volume bounces them. */
export function farGlowPalette(look: (material: number) => VoxelMaterialLook, means: VolumeBounceMeans | null): FarGlowPalette {
  const out = new Float32Array(FAR_GLOW_MATERIALS * 3);
  for (let m = 1; m < FAR_GLOW_MATERIALS; m++) {
    const g = volumeLookGlow(look(m), means?.get(m) ?? null);
    if (g !== null) out.set(g, m * 3);
  }
  return out;
}

/** GPU bytes the far glow table holds: a vec4 of floats a material. */
export const FAR_GLOW_TABLE_BYTES = FAR_GLOW_MATERIALS * 16;

/** The far glows by material on the GPU: a read-only storage buffer, a vec4 a material (its glow in rgb). */
export class FarGlowTable {
  private readonly data = new Float32Array(FAR_GLOW_TABLE_BYTES / 4);
  private readonly attribute = new THREE.StorageBufferAttribute(this.data, 4);
  private readonly node: N = storage(this.attribute, 'vec4', FAR_GLOW_MATERIALS).toReadOnly();
  /** Writes that changed a value. */
  writes = 0;

  /** Bytes the buffer holds on the GPU. */
  get bytes(): number {
    return FAR_GLOW_TABLE_BYTES;
  }

  /** A material's glow (an int or float node holding its id): linear rgb. */
  glow(material: N): N {
    return this.node.element(int(material)).rgb;
  }

  /** The glows of `palette` to the GPU at the next draw (nothing when none changed); whether any changed. */
  set(palette: FarGlowPalette): boolean {
    let changed = false;
    for (let m = 0; m < FAR_GLOW_MATERIALS; m++) {
      for (let c = 0; c < 3; c++) {
        const v = palette[m * 3 + c]!;
        if (this.data[m * 4 + c] !== v) {
          this.data[m * 4 + c] = v;
          changed = true;
        }
      }
    }
    if (changed) {
      this.attribute.needsUpdate = true;
      this.writes++;
    }
    return changed;
  }

  dispose(): void {
    this.attribute.dispose();
  }
}
