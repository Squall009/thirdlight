/**
 * The Scene view's previews and debug views: what the View and Gizmos
 * menus switch on in this view only, never saved and never in Play or an
 * export. Today the See-through preview, the occlusion views, the selected
 * objects' effects and the world map (a mode of the view's camera); each is
 * its own module, and this one wires them to the view (its adapter, canvas,
 * selection and redraws), so a new preview or view is added here rather
 * than to the viewport.
 */
import { occlusionFromUrl, pageSearch, type EffectComponentLike, type EffectDefLike } from '@thirdlight/three-adapter';
import type { SeeThroughSettings } from '@thirdlight/runtime';
import type * as THREE from 'three';
import type { ProjectedEntity } from '../session/projection';
import { EffectPreview, type EffectPreviewHost } from './effect-preview';
import { SceneViewOcclusion, type OcclusionViewState } from './occlusion-view';
import { SeeThroughPreview } from './see-through-preview';
import { WorldMap, type WorldMapHost } from './world-map';

/** What the previews read of their Scene view. */
export interface ViewPreviewsHost extends EffectPreviewHost {
  /** The object selected now (null: none). */
  selected(): string | null;
  /** The entities the view draws, as last synced. */
  projected(): readonly ProjectedEntity[];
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

  constructor(private readonly host: ViewPreviewsHost) {
    this.occlusion = new SceneViewOcclusion(() => host.adapter(), () => host.canvas(), occlusionFromUrl(pageSearch()));
    this.effects = new EffectPreview(host);
    this.map = new WorldMap({ ...host.map, camera: () => host.camera() as THREE.PerspectiveCamera, canvas: () => host.canvas() as HTMLCanvasElement, overlay: host.overlay, projected: () => host.projected(), requestRender: () => host.requestRender() });
  }

  /** The See-through preview on or off, with the project's see-through settings (view only: nothing is saved). */
  setSeeThrough(on: boolean, settings: Readonly<SeeThroughSettings>): void {
    this.seeThrough.set(on, settings);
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
}
