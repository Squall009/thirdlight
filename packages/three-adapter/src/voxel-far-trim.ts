/**
 * The far brick atlas given back to what the far view holds (voxel-far-mesh.ts owns the view; this module its
 * atlas's change of size). Once the far field has rested a moment, the atlas's unused end is given back: a flight
 * hands regions out and back every second, and a smaller atlas is a copy of it. A jump (a map, a teleport) is the case
 * that needs more: the new view's nodes arrive while the old ones are still drawn, so they are handed regions at
 * the atlas's grown end, and when the old ones go those few keep the whole atlas at the old view's size. The trim
 * then moves them (and their brick tables) into the free regions of the size that holds them, copied on the GPU a few
 * megabytes a frame, and once the smaller atlas is whole the view takes their new origins: its regions and pages by
 * node, the feedback's owners, each moved node's brick table written again, its group's draw rebuilt (a draw carries
 * its nodes' pages).
 *
 * A move needs every region's holder known: with an upload staged ahead of its change, a fine build or a held
 * change in flight, it waits; one that comes before the smaller atlas is whole ends the trim, tried again at the next
 * rest.
 */
import type * as THREE from 'three';
import type { FarBricks, MipNode } from '@thirdlight/voxel';

import { regionKey, type FarAtlasMoves, type FarBrickAtlas } from './voxel-far-bricks';
import type { FarRegionOwners } from './voxel-far-feedback';
import type { VoxelGridRenderer } from './voxel-grid-store';

/** What the trims read and change of the far view. */
export interface FarTrimHost {
  atlas(): FarBrickAtlas | null;
  renderer(): VoxelGridRenderer;
  /** No upload staged, no fine build or held change in flight: every region's holder is a drawn node. */
  settled(): boolean;
  /** Each brick node's atlas regions, its page and its masked octants, by node key. */
  readonly regions: Map<string, THREE.Vector3[]>;
  readonly pages: Map<string, THREE.Vector3>;
  readonly masks: ReadonlyMap<string, number>;
  /** A drawn node (its bricks) and how to mark its group's draw for a rebuild (undefined: not drawn). */
  node(key: string): { readonly node: MipNode & { readonly bricks?: FarBricks }; dirty(): void } | undefined;
  readonly owners: FarRegionOwners;
  /** Rebuilds the groups marked. */
  rebuild(): void;
}

/** Frames the far field rests before its unused space is given back (a second at 60 Hz). */
export const FAR_TRIM_REST_FRAMES = 60;

export class FarAtlasTrimmer {
  /** Times the atlas gave space back. */
  trims = 0;
  /** Bricks and pages a trim moved into the atlas's kept part since made. */
  readonly moved = { bricks: 0, pages: 0 };
  /** Frames since the last change (null: what it left has been given back). */
  private rested: number | null = null;

  constructor(private readonly host: FarTrimHost) {}

  /** A change is applied: what it left unused is given back once the far field rests. */
  changed(): void {
    this.rested = 0;
  }

  /** Once a frame: about `bytes` more copied of an atlas that grows or shrinks, a trim begun once the far field rests; the bytes copied. */
  frame(bytes: number): number {
    const h = this.host;
    const atlas = h.atlas();
    if (atlas === null) return 0;
    const step = atlas.frame(h.renderer(), bytes);
    // Out of any frame's stack: a throw here would end the world's frames, so it is reported and the trim let go.
    try {
      if (step.trimmed !== null) this.take(atlas, step.trimmed);
    } catch (e) {
      console.warn(`far atlas trim: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (this.rested !== null && !atlas.changing && ++this.rested > FAR_TRIM_REST_FRAMES && h.settled() && !atlas.beginTrim(true)) this.rested = null;
    return step.bytes;
  }

  /** The smaller atlas is drawn from now: what it moved is where `moved` says. */
  private take(atlas: FarBrickAtlas, moved: FarAtlasMoves): void {
    const h = this.host;
    this.trims++;
    if (moved.bricks.size === 0 && moved.pages.size === 0) return;
    // Rounds of the feedback read before the move speak for the old origins: they are left out as stale.
    h.owners.version++;
    for (const [key, regions] of h.regions) {
      const page = h.pages.get(key);
      const pageTo = page === undefined ? undefined : moved.pages.get(regionKey(page));
      const now = regions.map((r) => moved.bricks.get(regionKey(r)) ?? r);
      const n = now.filter((r, i) => r !== regions[i]).length;
      if (n === 0 && pageTo === undefined) continue;
      const drawn = h.node(key);
      if (drawn === undefined) throw new Error(`far bricks: node ${key} holds atlas regions but is not drawn`);
      if (n > 0) {
        const { level, nx, ny, nz } = drawn.node;
        h.owners.take(regions);
        h.owners.give({ level, nx, ny, nz }, now);
        h.regions.set(key, now);
        this.moved.bricks += n;
      }
      if (pageTo !== undefined) {
        h.pages.set(key, pageTo);
        this.moved.pages++;
      }
      // A brick table names its bricks' regions: written again where they moved (a moved page's own was copied).
      if (n > 0 && drawn.node.bricks !== undefined) atlas.writePage(h.renderer(), h.pages.get(key)!, drawn.node.bricks, now, h.masks.get(key) ?? 0);
      drawn.dirty();
    }
    h.rebuild();
  }

  /** The view let go of its atlas: nothing left to give back. */
  stop(): void {
    this.rested = null;
  }
}
