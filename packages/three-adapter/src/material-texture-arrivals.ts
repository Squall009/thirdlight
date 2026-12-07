/**
 * Textures still on their way to the materials that will draw with them.
 * A material drawn now without its texture draws its colour alone (white
 * for the engine's project materials, whose colour multiplies the map); a
 * draw kept for good, an impostor's atlas, waits until they are in.
 */
import type * as THREE from 'three';

export class TextureArrivals {
  private readonly count = new WeakMap<THREE.Material, number>();

  /** Count `load` as on its way to `m` until it settles (it arrives or cannot be made); returns it. */
  track<T>(m: THREE.Material, load: Promise<T>): Promise<T> {
    this.count.set(m, (this.count.get(m) ?? 0) + 1);
    return load.finally(() => {
      const n = (this.count.get(m) ?? 1) - 1;
      if (n > 0) this.count.set(m, n);
      else this.count.delete(m);
    });
  }

  /** Whether a texture tracked for `m` is still on its way. */
  waiting(m: THREE.Material): boolean {
    return (this.count.get(m) ?? 0) > 0;
  }
}

/** Whether any material worn by a mesh under `root` still `waits`. */
export function texturesArrivingUnder(root: THREE.Object3D, waits: (m: THREE.Material) => boolean): boolean {
  let waiting = false;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (waiting || mesh.isMesh !== true) return;
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (waits(m)) waiting = true;
  });
  return waiting;
}
