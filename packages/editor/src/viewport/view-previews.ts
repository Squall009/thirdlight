/**
 * The Scene view's previews and debug views: what the View and Gizmos
 * menus switch on in this view only, never saved and never in Play or an
 * export. Today the See-through and Cut-away previews (with their pin), the
 * occlusion views, the selected objects' effects, the sprites' playback, the
 * world map (a mode of the view's camera) and the voxel debug views (Regions, Walk graph, Roles,
 * built by the view's worker: scene-voxel-views.ts); each is
 * its own module, and this one wires them to the view (its adapter, canvas,
 * selection and redraws), so a new preview or view is added here rather
 * than to the viewport.
 */
import { occlusionFromUrl, pageSearch, type EffectComponentLike, type EffectDefLike } from '@thirdlight/three-adapter';
import type { AnimatorControllerLike, SeeThroughSettings } from '@thirdlight/runtime';
import type * as THREE from 'three';
import type { ProjectedEntity } from '../session/projection';
import { EffectPreview, type EffectPreviewHost } from './effect-preview';
import { SceneViewOcclusion, type OcclusionViewState } from './occlusion-view';
import { PreviewPin } from './preview-pin';
import type { SceneSprites } from './scene-sprites';
import { SeeThroughPreview } from './see-through-preview';
import type { VoxelViewsOn } from '../voxel-world/scene-voxels-wire';
import { WorldMap, type WorldMapHost } from './world-map';

/** What the previews read of their Scene view. */
export interface ViewPreviewsHost extends EffectPreviewHost {
  /** The object selected now (null: none). */
  selected(): string | null;
  /** The entities the view draws, as last synced. */
  projected(): readonly ProjectedEntity[];
  /** The sprites of the scenes it draws. */
  sprites(): SceneSprites;
  /** What the world map reads of the view besides (its camera's orbit, its voxel worlds, where objects stand, a selection). */
  readonly map: Omit<WorldMapHost, 'camera' | 'canvas' | 'overlay' | 'projected' | 'requestRender'>;
}

export class ViewPreviews {
  /** The See-through preview (the view's own, never saved). */
  readonly seeThrough = new SeeThroughPreview();
  /** Occlusion culling in this view: the View menu's switches, and what is never culled. */
  readonly occlusion: SceneViewOcclusion;
  /** The edit-mode effect preview. */
  readonly effects: EffectPreview;
  /** The world map (the View menu's Map, M): the view's camera over the whole world. */
  readonly map: WorldMap;
  /** The previews' pin: the voxel point under the cursor, the subject while pinned. */
  private readonly pin: PreviewPin;
  private readonly pinListeners = new Set<(pinned: readonly [number, number, number] | null) => void>();

  constructor(private readonly host: ViewPreviewsHost) {
    this.occlusion = new SceneViewOcclusion(() => host.adapter(), () => host.canvas(), occlusionFromUrl(pageSearch()));
    this.effects = new EffectPreview(host);
    this.map = new WorldMap({ ...host.map, camera: () => host.camera() as THREE.PerspectiveCamera, canvas: () => host.canvas() as HTMLCanvasElement, overlay: host.overlay, projected: () => host.projected(), requestRender: () => host.requestRender() });
    this.pin = new PreviewPin({ root: () => host.canvas(), camera: () => host.camera(), voxels: () => host.map.voxels() });
  }

  /** The See-through preview on or off, with the project's see-through settings (view only: nothing is saved). */
  setSeeThrough(on: boolean, settings: Readonly<SeeThroughSettings>): void {
    this.pin.track();
    this.seeThrough.set(on, settings);
    this.applySeeThrough();
  }

  /** The Cut-away preview on or off: what stands above the subject round its voxel room is left out, as Play's cut-away. */
  setCutAway(on: boolean): void {
    this.pin.track();
    this.seeThrough.setCut(on);
    this.applySeeThrough();
  }

  /**
   * Pins the previews' subject at the voxel point under the cursor, or (pinned already, or `off`) lets it follow the
   * selection again. Answers the pin, or why there is none.
   */
  async togglePin(off = this.seeThrough.pinnedAt !== null): Promise<{ readonly pinned: readonly [number, number, number] | null } | { readonly refused: string }> {
    if (off) {
      this.pinAt(null);
      return { pinned: null };
    }
    this.pin.track();
    const p = await this.pin.point();
    if ('refused' in p) return p;
    this.pinAt(p.at);
    return { pinned: p.at };
  }

  /** The previews' subject pinned at a point (world metres: where it stands; null: the selection again). */
  pinAt(at: readonly [number, number, number] | null): void {
    this.seeThrough.pin(at);
    this.applySeeThrough();
    for (const l of this.pinListeners) l(this.seeThrough.pinnedAt);
  }

  /** Hear of the pin as it changes; returns the unsubscribe. */
  listenPin(l: (pinned: readonly [number, number, number] | null) => void): () => void {
    this.pinListeners.add(l);
    return () => this.pinListeners.delete(l);
  }

  /** The View menu's voxel debug views (the view's worker builds them round where the view looks). */
  setVoxelViews(views: VoxelViewsOn): void {
    this.host.map.voxels().views.set(views);
  }

  /** The view goes: the map and the pin let their listeners go. */
  dispose(): void {
    this.map.dispose();
    this.pin.dispose();
    this.pinListeners.clear();
  }

  private applySeeThrough(): void {
    if (this.seeThrough.apply(this.host.adapter(), this.host.selected(), this.host.projected())) this.host.requestRender();
  }

  /** The View menu's occlusion switches (culling on or off here, the culled boxes, the depth pyramid). */
  setOcclusion(state: OcclusionViewState): void {
    if (this.occlusion.set(state)) this.host.requestRender();
  }

  /**
   * Play the selected object's effect in the Scene view (the Gizmos menu's
   * toggle): the same player Play uses, on this view's renderer (WebGPU
   * compute or the CPU executor). A finished one-shot starts again. Off (or
   * no effect on the selection): nothing plays.
   */
  setEffect(on: boolean, defs: readonly EffectDefLike[], target: { id: string; component: EffectComponentLike } | null, loadTexture: ((assetId: string) => Promise<THREE.Texture | null>) | null): void {
    this.effects.set(on, defs, target, loadTexture);
  }

  /** The Gizmos menu's Play sprites, with the project's animators: what a sprite's own has it play. */
  setSprites(playing: boolean, animators: readonly AnimatorControllerLike[]): void {
    this.host.sprites().set(playing, animators);
    this.host.requestRender();
  }
}
