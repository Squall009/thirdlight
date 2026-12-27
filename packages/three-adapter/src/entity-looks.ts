/**
 * The looks scripts put on objects (`ctx.look`), as the frame shows them. Each is applied when it changes, again when
 * the object's meshes change (a model that finished loading after it was set), and again when its materials do: an
 * object with a look wears its own copy of a shared material, and a texture that arrives afterwards goes on the
 * shared one only (a game that starts at night with its windows lit). A cleared look gives the object its materials'
 * own back.
 */
import type * as THREE from 'three';

import { entityLookBehind, releaseEmissiveLooks, setEntityLook } from './node-materials';

/** One object's look (a field left out keeps the material's own value). */
export interface EntityLook {
  readonly emissive?: string;
  readonly emissiveIntensity?: number;
  readonly tint?: string;
}

/** What the looks are put on. */
export interface EntityLooksHost {
  /** An object's node (undefined: it has none now). */
  node(entityId: string): THREE.Object3D | undefined;
  /** Its draws are grouped again (it wears other materials). */
  regroup(entityId: string): void;
  /** A number that moves whenever a material changed in place or objects were given other ones. */
  materialChanges(): number;
}

const sameLook = (a: EntityLook, b: EntityLook): boolean => a.emissive === b.emissive && a.emissiveIntensity === b.emissiveIntensity && a.tint === b.tint;
const meshCount = (root: THREE.Object3D): number => {
  let n = 0;
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh === true) n += 1;
  });
  return n;
};

export class EntityLooks {
  /** The looks shown, with the mesh count they were put on. */
  private readonly shown = new Map<string, { readonly look: EntityLook; readonly meshes: number }>();
  /** The objects whose look was cleared: they keep wearing their own copies (a look that comes and goes builds nothing again). */
  private readonly cleared = new Set<string>();
  private materialsAt = 0;

  constructor(private readonly host: EntityLooksHost) {}

  /** An object left the scene. */
  forget(entityId: string): void {
    this.shown.delete(entityId);
    this.cleared.delete(entityId);
  }

  /** Show `looks` (each frame, before the draw; undefined: a runtime without any). */
  sync(looks: ReadonlyMap<string, EntityLook> | undefined): void {
    const { host, shown, cleared } = this;
    if (looks === undefined || (looks.size === 0 && shown.size === 0 && cleared.size === 0)) return;
    for (const id of [...shown.keys()]) {
      if (looks.has(id)) continue;
      const obj = host.node(id);
      if (obj !== undefined) setEntityLook(obj, null);
      shown.delete(id);
      cleared.add(id);
      host.regroup(id);
    }
    const changes = host.materialChanges();
    const materialsMoved = changes !== this.materialsAt;
    this.materialsAt = changes;
    for (const [id, look] of looks) {
      const obj = host.node(id);
      if (obj === undefined) continue;
      const was = shown.get(id);
      const meshes = meshCount(obj);
      if (was !== undefined && sameLook(was.look, look) && was.meshes === meshes && !(materialsMoved && entityLookBehind(obj))) continue;
      setEntityLook(obj, look);
      shown.set(id, { look, meshes });
      cleared.delete(id);
      host.regroup(id);
    }
    if (!materialsMoved) return;
    // Own copies left from looks that went are not kept up to date: the shared materials are worn again.
    for (const id of cleared) {
      const obj = host.node(id);
      if (obj !== undefined && !entityLookBehind(obj)) continue;
      if (obj !== undefined) releaseEmissiveLooks(obj);
      cleared.delete(id);
      host.regroup(id);
    }
  }
}
