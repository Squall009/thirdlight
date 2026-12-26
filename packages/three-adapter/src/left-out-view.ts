/**
 * What the view leaves out of the picture because it is inside of it: the
 * character a first person camera looks out of, everything below it, and what
 * rides on its sockets (the runtime names them each step). Hidden from the
 * view alone (`view-hidden.ts`): the shadow cameras still draw them, so the
 * player casts a shadow.
 *
 * A batch draws several objects at once, so what is left out is taken out of
 * its batch first ({@link ISOLATED_DRAW_KEY}) and hidden once the batches are
 * grouped. Each frame while on, the objects' few meshes are read again: a
 * model that arrives or a level of detail that is switched in is left out too.
 */
import type * as THREE from 'three';

import { ISOLATED_DRAW_KEY } from './batching';
import { heldSightOf } from './held-sight';
import { HIDDEN_BY_OWN_VIEW, hideFromView } from './view-hidden';

export interface LeftOutHost {
  /** The nodes of an object and of every object below it, as far as they are realized. */
  nodes(entityId: string): readonly THREE.Object3D[];
  /** The meshes under `o` are grouped again (they became batchable or not). */
  regroup(o: THREE.Object3D): void;
}

const NOTHING: readonly string[] = Object.freeze([]);
/** Whether three draws an object itself (a mesh, sprite, line or points). */
export const drawsItself = (o: THREE.Object3D): boolean => {
  const d = o as Partial<Record<'isMesh' | 'isSprite' | 'isLine' | 'isPoints', boolean>>;
  return d.isMesh === true || d.isSprite === true || d.isLine === true || d.isPoints === true;
};

export class LeftOutView {
  /** What is left out now (its marks set), and what the last frame left out. */
  private now = new Set<THREE.Object3D>();
  private before = new Set<THREE.Object3D>();

  constructor(private readonly host: LeftOutHost) {}

  /** Before the batches are grouped: leave these objects out of the view, and let go what no longer is. */
  beforeBatch(ids: readonly string[] | undefined): void {
    const list = ids ?? NOTHING;
    if (list.length === 0 && this.now.size === 0) return;
    [this.now, this.before] = [this.before, this.now];
    this.now.clear();
    for (const id of list) {
      for (const node of this.host.nodes(id)) {
        node.traverse((o) => {
          // What the character carries in its own view is to be seen there.
          if (!drawsItself(o) || heldSightOf(o) !== undefined) return;
          this.now.add(o);
          if (o.userData[ISOLATED_DRAW_KEY] === true) return;
          o.userData[ISOLATED_DRAW_KEY] = true;
          this.host.regroup(o);
        });
      }
    }
    for (const o of this.before) {
      if (this.now.has(o)) continue;
      hideFromView(o, HIDDEN_BY_OWN_VIEW, false);
      delete o.userData[ISOLATED_DRAW_KEY];
      this.host.regroup(o);
    }
  }

  /** After the batches are grouped (each of them draws on its own now): out of the view. */
  hide(): void {
    for (const o of this.now) hideFromView(o, HIDDEN_BY_OWN_VIEW, true);
  }

  /** How many drawables are left out now. */
  get size(): number {
    return this.now.size;
  }

  dispose(): void {
    this.beforeBatch(NOTHING);
  }
}
