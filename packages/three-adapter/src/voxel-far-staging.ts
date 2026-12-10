/**
 * Far changes' brick nodes uploaded ahead of the batch that carries them: each node's bricks baked and written into
 * the shared atlas's regions and its brick table into a page, a node at a time within the batch's slice, hidden (no
 * draw reads them until the change is applied, which takes them instead of uploading). The bakes and uploads were the
 * batch commit's largest part (one task long enough to miss a frame at speed); a change dropped before it is applied gives them back.
 */
import type * as THREE from 'three';
import type { FarBricks, FarDrawWire, MipNode } from '@thirdlight/voxel';

/** A brick node's regions and brick table in the atlas, not drawn yet. */
export interface FarStagedNode {
  readonly regions: THREE.Vector3[];
  readonly page: THREE.Vector3 | null;
  /** The palette its samples were baked from (null: a fine node's look words, no palette). */
  readonly palette: Uint8Array | null;
}

export class FarStagedChanges {
  private readonly changes = new Map<FarDrawWire, { next: number; readonly made: Map<number, FarStagedNode> }>();

  constructor(
    /** Uploads a node's bricks and table (hidden). */
    readonly make: (node: MipNode, b: FarBricks) => FarStagedNode,
    /** Gives an uploaded node's regions and page back. */
    private readonly release: (n: FarStagedNode) => void,
    /** Whether the view can upload at all (a view without a renderer stages nothing). */
    private readonly canUpload: () => boolean,
  ) {}

  /** Uploads the next brick nodes of `far`, at least one, then more while `more()` is true; true once every one is. */
  prepare(far: FarDrawWire | undefined, more: () => boolean): boolean {
    if (far === undefined || !this.canUpload()) return true;
    let st = this.changes.get(far);
    if (st === undefined) this.changes.set(far, (st = { next: 0, made: new Map() }));
    const added = far.added;
    while (st.next < added.length) {
      const i = st.next++;
      const a = added[i]!;
      if (a.fine !== undefined || a.bricks === undefined) continue;
      st.made.set(i, this.make(a, a.bricks));
      if (!more()) break;
    }
    return st.next >= added.length;
  }

  /** The nodes uploaded for `far` (by their index in `added`), handed over to its apply. */
  take(far: FarDrawWire): Map<number, FarStagedNode> | undefined {
    const st = this.changes.get(far);
    this.changes.delete(far);
    return st?.made;
  }

  /** What `far`'s apply did not draw (or a dropped change's nodes) given back. */
  giveBack(made: Iterable<FarStagedNode>): void {
    for (const n of made) this.release(n);
  }

  /** A change never applied (its batch was dropped): its nodes given back. */
  discard(far: FarDrawWire | undefined): void {
    const made = far === undefined ? undefined : this.take(far);
    if (made !== undefined) this.giveBack(made.values());
  }

  /** Brick nodes uploaded and not applied yet. */
  get count(): number {
    let n = 0;
    for (const st of this.changes.values()) n += st.made.size;
    return n;
  }

  /** Forgets every change (the view let go of its atlas). */
  clear(): void {
    this.changes.clear();
  }
}
