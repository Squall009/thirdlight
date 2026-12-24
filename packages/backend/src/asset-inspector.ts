/**
 * The backend's asset inspector: asset-pipeline's importers bound to the
 * pinned profiles, recipes and toolchains. The workspace is given it for its
 * own inspections; the import's worker threads (`asset-jobs.ts`) make their own.
 */
import { AUDIO_TOOLCHAIN, FONT_TOOLCHAIN, IMAGE_TOOLCHAIN, M2_GLTF_TOOLCHAIN, inspectAudio, inspectFont, inspectGlb, inspectImage } from '@thirdlight/asset-pipeline';
import type { StageInspector } from '@thirdlight/workspace';

/**
 * Build the workspace-injected inspector: asset-pipeline's
 * `inspectGlb`/`inspectAudio` bound to the pinned profile/recipe/toolchain.
 * The workspace supplies the job port (clock, cancellation, proposal identity) and forwards
 * the caller's typed request; the importer never reads a clock, PRNG or
 * environment variable itself.
 *
 * `request.kind === 'audio'` selects the audio header inspector;
 * `request.animation` requests the role-aware animated GLB profile.
 * Without either, the static model proposal is byte-unchanged.
 */
export function createAssetInspector(): StageInspector {
  return (bytes, job, request) => {
    if (request?.kind === 'font') {
      return inspectFont(bytes, { profile: 'font', recipeVersion: 1, toolchain: FONT_TOOLCHAIN, job });
    }
    if (request?.kind === 'texture') {
      return inspectImage(bytes, { profile: 'image', recipeVersion: 1, toolchain: IMAGE_TOOLCHAIN, job });
    }
    if (request?.kind === 'audio') {
      return inspectAudio(bytes, { profile: 'audio', recipeVersion: 1, toolchain: AUDIO_TOOLCHAIN, job });
    }
    return inspectGlb(bytes, {
      profile: 'gltf-glb',
      recipeVersion: 1,
      toolchain: M2_GLTF_TOOLCHAIN,
      job,
      ...(request?.animation !== undefined ? { animation: request.animation } : {}),
    });
  };
}
