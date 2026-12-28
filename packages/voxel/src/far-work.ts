/**
 * What a far field draws now and what it has still to make, in order: the
 * state its passes over the selection share (far-field.ts).
 *
 * A selection wants thousands of nodes, and what is drawn changes many times
 * a second while they come in, so what a pass asks of every node is kept
 * instead of looked for: whether the children of a node are drawn
 * ({@link FarShown.closesOver}), and the level of what is drawn in a node's
 * place ({@link FarWork.standIns}).
 */
import type { FarDrawn } from './far-tree';
import { mipNodeKey, type MipNode } from './voxel-mips';

/** The nodes drawn now, by key. */
export class FarShown extends Map<string, MipNode> {
  /** How many children of a node are drawn, by the node's key (absent: none). */
  private children: Map<string, number> | undefined;

  override set(key: string, n: MipNode): this {
    if (!this.has(key)) this.count(n, 1);
    return super.set(key, n);
  }

  override delete(key: string): boolean {
    const n = this.get(key);
    if (n !== undefined) this.count(n, -1);
    return super.delete(key);
  }

  override clear(): void {
    this.children?.clear();
    super.clear();
  }

  /** Whether children of the node with this key are drawn (made, it closes over finer nodes). */
  closesOver(key: string): boolean {
    return this.children?.has(key) === true;
  }

  private count(n: MipNode, by: number): void {
    const children = (this.children ??= new Map());
    const parent = mipNodeKey({ level: n.level + 1, nx: n.nx >> 1, ny: n.ny >> 1, nz: n.nz >> 1 });
    const count = (children.get(parent) ?? 0) + by;
    if (count > 0) children.set(parent, count);
    else children.delete(parent);
  }
}

/** The nodes a far field has still to make, in the order it makes them. */
export class FarWork {
  /** In order (null: to be put in order), and how far the far field got through them. */
  todo: FarDrawn[] | null = null;
  cursor = 0;
  /** Each one's place in the order (its job's among the far field's). */
  rank = new Map<string, number>();
  /** Those that refine a drawn coarser node (more GPU bytes for detail): held while over the budget. */
  refines = new Set<string>();
  /** The level of the coarser node drawn in a target node's place, by the target's key (absent: none is). */
  standIns = new Map<string, number>();
  /** Whether the drawn and made nodes were over the GPU budget when the order was made. */
  over = false;
  /** When it was made, and whether what is drawn has changed since. */
  at = -Infinity;
  old = false;
}
