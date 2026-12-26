/** Which textures a material draws with. */
import type * as THREE from 'three';

/** Material user data key: textures a node graph samples (they are not material properties). */
export const SAMPLED_TEXTURES_KEY = 'sampledTextures';

/** The textures `material` draws with: its own properties', and what its node graph samples (one may come twice). */
export function* texturesOf(material: THREE.Material): Generator<THREE.Texture, void> {
  for (const k in material) {
    const v = (material as unknown as Record<string, { readonly isTexture?: boolean } | null | undefined>)[k];
    if (v?.isTexture === true) yield v as unknown as THREE.Texture;
  }
  const sampled = (material.userData as Record<string, unknown> | undefined)?.[SAMPLED_TEXTURES_KEY];
  if (Array.isArray(sampled)) yield* sampled as THREE.Texture[];
}
