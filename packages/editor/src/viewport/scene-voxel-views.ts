/**
 * The Scene view's voxel debug views as the page draws them (the View menu's Voxels): Regions (rooms, portals;
 * outdoors not tinted), Walk graph, Roles (each near surface by its cell's role), Barriers (the cells walkers meet
 * but nothing draws; on by itself while the world or structure editor is open). The view's worker builds each with
 * the voxel world page's own builders and sends the arrays (scene-voxels-overlays.ts); here they are drawn by the
 * page's own overlay meshes (debug-overlay-mesh.ts) in the view's overlay group: unlit, never in Play or an export,
 * nothing saved. A view switched off is gone at once; a world closed takes its overlays with it.
 *
 * And the rooms the view's see-through subjects stand in (`rooms`, the see-through view's `SeeThroughRooms`, as a
 * game page's): where they stand goes to the worker, whose worlds' batches answer from their open regions.
 *
 * Browser-only (three.js).
 */
import type * as THREE from 'three';
import { VoxelFocusRooms } from '@thirdlight/three-adapter';
import { roleTintLegend } from '../voxel-world/debug-overlay-geometry';
import { DebugOverlayMesh, REGION_LOOK, ROLE_LOOK, WALK_LOOK, type OverlayLook } from '../voxel-world/debug-overlay-mesh';
import { VOXEL_VIEW_KINDS, type SceneVoxelsIn, type SceneVoxelsOut, type VoxelViewKind, type VoxelViewsOn } from '../voxel-world/scene-voxels-wire';

export const VOXEL_VIEWS_OFF: VoxelViewsOn = Object.freeze({ regions: false, walk: false, roles: false, barriers: false });

const LOOKS: Readonly<Record<VoxelViewKind, OverlayLook>> = { regions: REGION_LOOK, walk: WALK_LOOK, roles: ROLE_LOOK, barriers: ROLE_LOOK };

/** The page query naming the voxel views on from the start (`?voxelViews=regions,walk,roles,barriers`: a bench's or a link's). */
export const VOXEL_VIEWS_URL_PARAM = 'voxelViews';

/** The views a page query turns on (none when absent). */
export function voxelViewsFromUrl(search: string): VoxelViewsOn {
  const named = new Set((new URLSearchParams(search).get(VOXEL_VIEWS_URL_PARAM) ?? '').split(',').map((s) => s.trim()));
  return { regions: named.has('regions'), walk: named.has('walk'), roles: named.has('roles'), barriers: named.has('barriers') };
}

/** What each view drew, by world (`data-voxel-views` on the view: tests and benches read it). */
export interface VoxelViewsDrawn {
  readonly on: VoxelViewsOn;
  readonly worlds: Readonly<Record<string, Partial<Record<VoxelViewKind, { readonly faces: number; readonly counts: Readonly<Record<string, number>> }>>>>;
}

export class SceneVoxelViews {
  private on: VoxelViewsOn = VOXEL_VIEWS_OFF;
  private readonly meshes = new Map<string, Map<VoxelViewKind, { mesh: DebugOverlayMesh; counts: Readonly<Record<string, number>> }>>();
  private stamped = '';
  /** Where the see-through subjects stood when last told (told again to a worker started later). */
  private roomFocus: { readonly n: number; readonly cells: readonly number[] } | null = null;
  /** The rooms the view's see-through subjects stand in (the adapter's see-through reads them; the worlds' batches answer). */
  readonly rooms = new VoxelFocusRooms((n, cells) => {
    this.roomFocus = { n, cells: [...cells] };
    this.post({ t: 'roomFocus', n, cells });
  });

  constructor(
    private readonly parent: () => THREE.Object3D | null,
    private readonly post: (m: SceneVoxelsIn) => void,
    private readonly redraw: () => void,
  ) {}

  /** The views on from now on (each the worker builds round where the view looks). True when it changed. */
  set(views: VoxelViewsOn): boolean {
    if (VOXEL_VIEW_KINDS.every((k) => views[k] === this.on[k])) return false;
    this.on = { ...views };
    for (const byKind of this.meshes.values()) for (const [k, m] of byKind) m.mesh.show(this.on[k]);
    this.post({ t: 'views', views: this.on });
    this.redraw();
    return true;
  }

  get views(): VoxelViewsOn {
    return this.on;
  }

  /** The Roles view's legend: the roles it tints and their colours (the role traits table's). */
  readonly legend = roleTintLegend();

  /** A view of a world as the worker built it. */
  received(m: Extract<SceneVoxelsOut, { t: 'overlay' }>): void {
    const parent = this.parent();
    if (parent === null) return;
    let byKind = this.meshes.get(m.world);
    if (byKind === undefined) this.meshes.set(m.world, (byKind = new Map()));
    let held = byKind.get(m.kind);
    if (held === undefined) byKind.set(m.kind, (held = { mesh: new DebugOverlayMesh(parent, LOOKS[m.kind]), counts: {} }));
    held.mesh.set({ positions: m.positions, colours: m.colours, ...(m.lines !== undefined ? { lines: m.lines } : {}) }, this.on[m.kind]);
    held.counts = m.counts;
    this.redraw();
  }

  /** The worker (re)started: it is told the views on and where the subjects stand. */
  started(post: (m: SceneVoxelsIn) => void): void {
    if (VOXEL_VIEW_KINDS.some((k) => this.on[k])) post({ t: 'views', views: this.on });
    if (this.roomFocus !== null) post({ t: 'roomFocus', n: this.roomFocus.n, cells: this.roomFocus.cells });
  }

  /** A world closed (or every world, for a new adapter): its overlays go. */
  drop(world?: string): void {
    for (const [name, byKind] of [...this.meshes]) {
      if (world !== undefined && name !== world) continue;
      for (const m of byKind.values()) m.mesh.dispose();
      this.meshes.delete(name);
    }
  }

  /** What each view drew (the worlds' overlays shown now). */
  drawn(): VoxelViewsDrawn {
    const worlds: Record<string, Partial<Record<VoxelViewKind, { faces: number; counts: Readonly<Record<string, number>> }>>> = {};
    for (const [name, byKind] of this.meshes) for (const [k, m] of byKind) if (this.on[k]) (worlds[name] ??= {})[k] = { faces: m.mesh.count, counts: m.counts };
    return { on: this.on, worlds };
  }

  /** `data-voxel-views` on the view's root when it changed. */
  stamp(root: HTMLElement): void {
    const any = VOXEL_VIEW_KINDS.some((k) => this.on[k]);
    const mark = any ? JSON.stringify(this.drawn()) : '';
    if (mark === this.stamped) return;
    this.stamped = mark;
    if (mark === '') root.removeAttribute('data-voxel-views');
    else root.setAttribute('data-voxel-views', mark);
  }

  dispose(): void {
    this.drop();
  }
}
