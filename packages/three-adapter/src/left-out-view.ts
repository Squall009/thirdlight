/**
 * What some view leaves out of its picture: what it is inside of (the
 * character a first person camera looks out of, everything below it, and what
 * rides on its sockets; the runtime names them each step), and what is held
 * in the view of another player, where nobody else is to see it. Hidden from
 * those views alone (`view-hidden.ts`): the shadow cameras still draw them,
 * so the player casts a shadow, and so do the other players' views.
 *
 * A batch draws several objects at once, so what is left out is taken out of
 * its batch first ({@link ISOLATED_DRAW_KEY}) and hidden once the batches are
 * grouped. Each frame while on, the objects' few meshes are read again: a
 * model that arrives or a level of detail that is switched in is left out too.
 */
import type * as THREE from 'three';

import { ISOLATED_DRAW_KEY } from './batching';
import { heldSightOf } from './held-sight';
import { hideInViews } from './view-hidden';

export interface LeftOutHost {
  /** The nodes of an object and of every object below it, as far as they are realized. */
  nodes(entityId: string): readonly THREE.Object3D[];
  /** The meshes under `o` are grouped again (they became batchable or not). */
  regroup(o: THREE.Object3D): void;
}

/** A view by its number, and what it is inside of. */
export interface InsideOf {
  readonly slot: number;
  readonly view: { readonly leftOut?: readonly string[] } | null;
}

/** An object that is held in some view, and the others, which do not show it (bits by their numbers). */
export interface HeldElsewhere {
  readonly id: string;
  readonly views: number;
}

const NO_VIEWS: readonly InsideOf[] = Object.freeze([]);
export const NOTHING_HELD: readonly HeldElsewhere[] = Object.freeze([]);
/** Whether three draws an object itself (a mesh, sprite, line or points). */
export const drawsItself = (o: THREE.Object3D): boolean => {
  const d = o as Partial<Record<'isMesh' | 'isSprite' | 'isLine' | 'isPoints', boolean>>;
  return d.isMesh === true || d.isSprite === true || d.isLine === true || d.isPoints === true;
};

export class LeftOutView {
  /** What is left out now (its marks set) and of which views, and what the last frame left out. */
  private now = new Map<THREE.Object3D, number>();
  private before = new Map<THREE.Object3D, number>();

  constructor(private readonly host: LeftOutHost) {}

  /** Before the batches are grouped: leave what they do not show out of the views, and let go what is left out no longer. */
  beforeBatch(views: readonly InsideOf[], held: readonly HeldElsewhere[]): void {
    if (this.now.size === 0 && held.length === 0 && !views.some((q) => (q.view?.leftOut?.length ?? 0) > 0)) return;
    [this.now, this.before] = [this.before, this.now];
    this.now.clear();
    // (What the character carries in its own view is to be seen there.)
    for (const { slot, view } of views) for (const id of view?.leftOut ?? []) this.leave(id, 1 << slot, false);
    for (const h of held) this.leave(h.id, h.views, true);
    for (const o of this.before.keys()) {
      if (this.now.has(o)) continue;
      hideInViews(o, 0);
      delete o.userData[ISOLATED_DRAW_KEY];
      this.host.regroup(o);
    }
  }

  /** After the batches are grouped (each of them draws on its own now): out of the views. */
  hide(): void {
    for (const [o, views] of this.now) hideInViews(o, views);
  }

  /** How many drawables are left out now. */
  get size(): number {
    return this.now.size;
  }

  dispose(): void {
    this.beforeBatch(NO_VIEWS, NOTHING_HELD);
  }

  private leave(id: string, views: number, held: boolean): void {
    for (const node of this.host.nodes(id)) {
      node.traverse((o) => {
        if (!drawsItself(o) || (!held && heldSightOf(o) !== undefined)) return;
        this.now.set(o, (this.now.get(o) ?? 0) | views);
        if (o.userData[ISOLATED_DRAW_KEY] === true) return;
        o.userData[ISOLATED_DRAW_KEY] = true;
        this.host.regroup(o);
      });
    }
  }
}
