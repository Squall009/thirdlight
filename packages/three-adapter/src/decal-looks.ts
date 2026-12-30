/**
 * What the projected decals' frame looks for (`decal-projectors.ts`): which of them are somewhere else now, and whether
 * an image of a material they wear arrived or changed. A fast display's frames share it (`frame-turns.ts`): a decal at
 * rest is looked at in its turn, one that said it moved, moved lately or lies on an object in every frame.
 */
import type * as THREE from 'three/webgpu';
import { frameTurns, RESTLESS_FRAMES } from '@thirdlight/shared';

import { decalSourceOf, type DecalSource } from './material-library';

/** What is looked at of a decal. */
export interface LookedAtDecal {
  readonly node: THREE.Object3D;
  readonly material: THREE.Material | null;
  /** The world matrix the table holds. */
  readonly seen: Float64Array;
  readonly seq: number;
  readonly spawn: { readonly parent: THREE.Object3D | null } | null;
  /** In how many frames more its place is looked at in every one (0: in its turn). */
  restless: number;
}

/** Add to `moved` those of `entries` that are somewhere else than the table has them. */
export function lookWhoMoved<E extends LookedAtDecal>(entries: Iterable<E>, moved: Set<E>): void {
  for (const e of entries) {
    if (e.restless > 0) e.restless -= 1;
    else if ((e.spawn === null || e.spawn.parent === null) && !frameTurns.has(e.seq)) continue;
    // Before the draw updates the scene's matrices: a decal moved this frame is indexed where it is drawn.
    if (e.spawn === null) e.node.updateWorldMatrix(true, false);
    const w = e.node.matrixWorld.elements;
    for (let k = 0; k < 16; k += 1) {
      if (e.seen[k] === w[k]) continue;
      e.seen.set(w);
      e.restless = RESTLESS_FRAMES;
      moved.add(e);
      break;
    }
  }
}

/** What a decal's source looks like now (its images arriving or changing change it). */
function sourceKey(s: DecalSource | null): string {
  if (s === null) return '-';
  const i = s.images;
  const img = (x: { texture: THREE.Texture; layer: number | null } | null): string => (x === null ? '0' : `${x.texture.uuid}/${x.layer ?? 'v'}`);
  return `${img(i.albedo)},${img(i.normal)},${img(i.orm)},${img(i.emissive)},${i.albedoComing ? 1 : 0},${s.place.rect.join(':')},${s.place.mip ?? 'n'},${s.place.size[0]}`;
}

/** The few materials the decals wear, and what their images looked like when they were last asked. */
export class WornMaterials {
  private worn: Set<THREE.Material> | null = null;
  private images = '';

  /** A decal came, went or wears another: they are gathered and asked in the next frame. */
  drop(): void {
    this.worn = null;
  }

  /** Whether an image of what `entries` wear arrived or changed since they were last asked (once in a turn). */
  changed(entries: Iterable<LookedAtDecal>): boolean {
    if (this.worn === null) {
      this.worn = new Set();
      for (const { material } of entries) if (material !== null) this.worn.add(material);
    } else if (!frameTurns.has(0)) return false;
    let images = '';
    for (const m of this.worn) images += sourceKey(decalSourceOf(m));
    if (images === this.images) return false;
    this.images = images;
    return true;
  }
}
