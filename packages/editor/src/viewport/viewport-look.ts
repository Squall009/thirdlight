/**
 * The Scene view's look: the lighting mode (the editor's key + fill rig, or
 * the scene's own lights, look and lightmaps as Play shows them), the
 * project environment and bakes, the preset-blend preview, and the project's
 * render settings (LOD tuning, ambient occlusion, sharp pixels, occlusion
 * culling). Kept here so an adapter made again (another renderer) is given
 * them all.
 *
 * Browser-only (the scene adapter).
 */
import type { EnvironmentLike, LightingBakeLike, SceneAdapter } from '@thirdlight/three-adapter';
import { renderSettingsOf, type RenderSettings } from '@thirdlight/project-model/limits';
import type { EnvironmentBlendView } from '@thirdlight/runtime';
import type { ProjectedEntity } from '../session/projection';
import type { SceneSource } from './scene-source';

export interface ViewportLookHost {
  readonly adapter: () => SceneAdapter;
  readonly source: SceneSource;
  /** The last synced entities. */
  readonly projected: () => readonly ProjectedEntity[];
  readonly requestRender: () => void;
}

export type LightingMode = 'editor' | 'game';

/** The project's render settings the Scene view follows. Not its render scale or dynamic resolution: it is for editing, at full resolution. */
export type SceneViewRenderSettings = Pick<RenderSettings, 'ambientOcclusion' | 'sharpPixels' | 'occlusionCulling'>;

export function sceneViewRenderSettingsOf(settings: unknown): SceneViewRenderSettings {
  const { ambientOcclusion, sharpPixels, occlusionCulling } = renderSettingsOf(settings);
  return { ambientOcclusion, sharpPixels, occlusionCulling };
}

/** What the editor rig still draws with of the project environment: its quality levels and starting level (null: neither). */
function qualityOnly(env: EnvironmentLike | null): EnvironmentLike | null {
  const quality = env?.quality;
  const qualityLevels = env?.qualityLevels;
  return quality !== undefined || qualityLevels !== undefined ? { ...(quality !== undefined ? { quality } : {}), ...(qualityLevels !== undefined ? { qualityLevels } : {}) } : null;
}

/** An environment blend previewed in the view (null: the authored look). */
export type EnvironmentPreview = { readonly weights: readonly (readonly [string, number])[]; readonly overrides?: EnvironmentBlendView['overrides'] } | null;

export class ViewportLook {
  /** The project's LOD bias and hysteresis (null: the defaults). */
  private lodTuning: { bias: number; hysteresis: number } | null = null;
  private render: SceneViewRenderSettings = sceneViewRenderSettingsOf({});
  /** The project environment, the bakes and the lighting mode as last set. */
  private environmentValue: EnvironmentLike | null = null;
  private environmentSet = false;
  private bakes: Readonly<Record<string, LightingBakeLike>> | null = null;
  private lighting: { mode: LightingMode; chosen: boolean } = { mode: 'editor', chosen: false };
  private envPreview: EnvironmentBlendView | null = null;
  private envPreviewTags: ReadonlyMap<string, number> | undefined;
  /** The mode the adapter's look was last set for (null: not yet, or a new adapter). */
  private lookApplied: LightingMode | null = null;

  constructor(private readonly host: ViewportLookHost) {}

  /** What a new adapter is made with (the render settings as last set). */
  adapterOptions(): { lod?: { bias: number; hysteresis: number }; render: SceneViewRenderSettings & { fixedScale: true } } {
    return {
      ...(this.lodTuning !== null ? { lod: this.lodTuning } : {}),
      // Full resolution whatever the quality level's render scale.
      render: { ...this.render, fixedScale: true },
    };
  }

  /** A new adapter takes the look, the lighting mode and the environment again. */
  adapterReplaced(): void {
    this.lookApplied = null;
    this.applyLightingMode();
    if (this.environmentSet) this.setEnvironment(this.environmentValue);
  }

  get mode(): LightingMode {
    return this.lighting.mode;
  }

  /** The adapter's world, environment, bakes and block layers follow the current state (a new adapter, a lighting mode). */
  private applyLook(): void {
    const adapter = this.host.adapter();
    const game = this.lighting.mode === 'game';
    adapter.setEnvironment?.(game ? this.environmentValue : qualityOnly(this.environmentValue));
    adapter.setBakes?.(game ? this.bakes : null);
    adapter.previewEnvironmentBlend?.(game ? this.envPreview : null, this.envPreviewTags);
  }

  setLodTuning(tuning: { bias: number; hysteresis: number }): void {
    if (this.lodTuning !== null && this.lodTuning.bias === tuning.bias && this.lodTuning.hysteresis === tuning.hysteresis) return;
    this.lodTuning = tuning;
    this.host.adapter().setLodTuning?.(tuning);
    this.host.requestRender();
  }

  setRenderSettings(next: SceneViewRenderSettings): void {
    const { render } = this;
    if (next.ambientOcclusion === render.ambientOcclusion && next.sharpPixels === render.sharpPixels && next.occlusionCulling === render.occlusionCulling) return;
    this.render = next;
    this.host.adapter().setRenderSettings?.(next);
    this.host.requestRender();
  }

  setLightmaps(bakes: Readonly<Record<string, LightingBakeLike>> | null): void {
    this.bakes = bakes;
    if (this.lighting.mode === 'game') this.host.adapter().setBakes?.(bakes);
    this.host.requestRender();
  }

  setLighting(mode: LightingMode): void {
    this.lighting = { mode, chosen: true };
    this.applyLightingMode();
  }

  /** Automatic until chosen: game lighting as soon as the scene has a light. */
  applyLightingMode(): void {
    const projected = this.host.projected();
    if (!this.lighting.chosen) this.lighting.mode = projected.some((e) => e.light !== undefined) ? 'game' : 'editor';
    const rig = this.lighting.mode === 'editor';
    if (rig === this.host.source.rigOn && this.lookApplied === this.lighting.mode) return;
    this.lookApplied = this.lighting.mode;
    this.host.source.setRig(rig, projected);
    this.applyLook();
    this.host.requestRender();
  }

  setEnvironment(value: EnvironmentLike | null): void {
    this.environmentValue = value;
    this.environmentSet = true;
    this.host.adapter().setEnvironment?.(this.lighting.mode === 'game' ? value : qualityOnly(value));
    this.host.requestRender();
  }

  previewEnvironmentBlend(view: { weights: readonly (readonly [string, number])[]; overrides?: EnvironmentBlendView['overrides'] } | null, tagBits?: ReadonlyMap<string, number>): EnvironmentPreview {
    const before = this.envPreview;
    this.envPreview = view === null ? null : { weights: view.weights, overrides: view.overrides ?? {}, target: null, progress: 1 };
    if (tagBits !== undefined) this.envPreviewTags = tagBits;
    this.host.adapter().previewEnvironmentBlend?.(this.lighting.mode === 'game' ? this.envPreview : null, this.envPreviewTags);
    this.host.requestRender();
    return before;
  }
}
