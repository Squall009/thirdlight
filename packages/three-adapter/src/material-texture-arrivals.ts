/**
 * Textures still on their way to the materials that will draw with them.
 * A material drawn now without its texture draws its colour alone (the
 * engine's project materials through a white texel in the map's place); a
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

/**
 * Puts a texture on a material: `put` has it, `late` runs after it where it came only after the material was built.
 * `meanwhile` is put there until then (null: nothing is): the material then has the program it keeps from the start.
 */
export type DressMaterial = (m: THREE.Material, assetId: string, put: (t: THREE.Texture) => void, late: () => void, meanwhile?: THREE.Texture | null) => void;

/**
 * Textures handed to the materials that draw with them: one that is decoded already (`now`) at once, so that the
 * material's first program samples it and no frame draws it without; else when it comes (`coming`; null: it cannot be
 * made), unless the material is `gone` by then.
 */
export function textureDresser(o: {
  now(assetId: string, m: THREE.Material): THREE.Texture | undefined;
  coming(assetId: string, m: THREE.Material): Promise<THREE.Texture | null>;
  gone(m: THREE.Material): boolean;
}): DressMaterial {
  return (m, assetId, put, late, meanwhile = null) => {
    const here = o.now(assetId, m);
    if (here !== undefined) {
      put(here);
      return;
    }
    if (meanwhile !== null) put(meanwhile);
    void o.coming(assetId, m).then((t) => {
      if (t === null || o.gone(m)) return;
      put(t);
      late();
    });
  };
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
