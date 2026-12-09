/**
 * Which of a far view's draws are hidden: the whole far field (a page's
 * switch), or one of its two rings on its own, the fine brick nodes (levels up
 * to the fine top) and every coarser node, for a GPU measurement that reads
 * the draw rings apart. Hiding sets the groups' draws' visibility and nothing
 * is rebuilt; a group made while its ring is hidden starts hidden.
 */
import { FAR_FINE_TOP_LEVEL } from '@thirdlight/voxel';
import type * as THREE from 'three';

/** A far group as the rings read it: its level, its draw and the nodes it holds. */
export interface FarRingGroup {
  readonly level: number;
  readonly mesh: THREE.Mesh | null;
  readonly drawnNodes: number;
}

export type FarRing = 'fine' | 'coarse';

export class FarRingHides {
  /** The whole far field hidden. */
  all = false;
  private readonly hidden: Record<FarRing, boolean> = { fine: false, coarse: false };

  constructor(private readonly groups: () => Iterable<FarRingGroup>) {}

  /** The ring a group of `level` is in. */
  static ringOf(level: number): FarRing {
    return level <= FAR_FINE_TOP_LEVEL ? 'fine' : 'coarse';
  }

  /** Hides or shows one ring's draws. */
  hide(ring: FarRing, hidden: boolean): void {
    this.hidden[ring] = hidden;
    for (const g of this.groups()) if (g.mesh !== null) g.mesh.visible = this.shown(g.level);
  }

  /** Whether a group of `level` is drawn as its ring is shown or hidden now (the whole field's switch is its root's). */
  shown(level: number): boolean {
    return !this.hidden[FarRingHides.ringOf(level)];
  }

  /** Whether the far field draws anything in a ring now. */
  drawn(ring: FarRing): boolean {
    for (const g of this.groups()) if (g.mesh !== null && g.drawnNodes > 0 && FarRingHides.ringOf(g.level) === ring) return true;
    return false;
  }
}
