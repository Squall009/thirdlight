/**
 * The post stack's stages as passes a GPU measurement hides one at a time
 * (gpu-pass-hides.ts, project-model `GPU_PASS_POST_STAGES`, inside `post`): a
 * stage hidden is left out of the plan the stack is built from (the stack is
 * built again, as any change of what it holds rebuilds it), so the frame it
 * saves is that stage's own time. The exposure meter is no stage of the graph:
 * hidden, the picture is not metered (the exposure holds where it was).
 *
 * A stage is present while the stack built last holds it (by the pass names
 * the stack reports), or while it is hidden (so a measurement can show it
 * again). Hiding changes no setting of the project or the level: shown again,
 * the next frame builds the stack it had.
 */
import { GPU_PASS_POST_STAGES, type GpuPassPostStage } from '@thirdlight/project-model';

import type { PostPlan } from './environment-nodes';
import { gpuPassHides } from './gpu-pass-hides';

/** The stack's pass names (`PostPipeline.passes`) each stage shows as. */
const STAGE_PASSES: Readonly<Record<Exclude<GpuPassPostStage, 'exposureMeter'>, readonly string[]>> = {
  fogMarch: ['fogMarch'],
  fogVolumes: ['fogVolumes'],
  underwater: ['underwater'],
  screen: ['gtao', 'ssao', 'contactShadows', 'reflections'],
  antialias: ['taau', 'smaa', 'fxaa'],
  // The scene pass's motion target is there while the temporal upscale is.
  motionTarget: ['taau'],
  grading: ['grading'],
  bloom: ['bloom'],
  dof: ['dof'],
};

/** `plan` with the `hidden` stages left out (the plan itself when none is). */
export function planWithoutStages(plan: PostPlan, hidden: ReadonlySet<GpuPassPostStage>): PostPlan {
  if (hidden.size === 0) return plan;
  const out: PostPlan = { ...plan };
  if (hidden.has('fogMarch')) out.fogMarch = null;
  if (hidden.has('fogVolumes')) out.fogVolumes = false;
  if (hidden.has('underwater')) out.underwater = null;
  if (hidden.has('screen')) {
    out.ao = null;
    out.contactShadows = false;
    out.reflections = null;
  }
  // Without its anti-aliasing (and the temporal upscale's motion target in the scene pass) a scaled frame is still
  // upscaled, by the plain filter at the same scale.
  if (hidden.has('antialias')) out.aa = 'none';
  if (hidden.has('motionTarget')) out.motionTarget = false;
  if (hidden.has('grading')) out.grading = null;
  if (hidden.has('bloom')) out.bloom = null;
  if (hidden.has('dof')) out.dof = null;
  return out;
}

export class PostStageHides {
  private readonly hidden = new Set<GpuPassPostStage>();
  private readonly offs: (() => void)[];

  /**
   * `passes`: the pass names of the stack built last; `metering`: whether the exposure meter reads the picture now;
   * `rebuild`: the stack is to be built again at the next frame.
   */
  constructor(passes: () => readonly string[], metering: () => boolean, rebuild: () => void) {
    this.offs = GPU_PASS_POST_STAGES.map((stage) =>
      gpuPassHides.register({
        category: 'post',
        stage,
        name: `post stage: ${stage}`,
        present: () => this.hidden.has(stage) || (stage === 'exposureMeter' ? metering() : STAGE_PASSES[stage].some((p) => passes().includes(p))),
        hide: (h) => {
          if (h === this.hidden.has(stage)) return;
          if (h) this.hidden.add(stage);
          else this.hidden.delete(stage);
          if (stage !== 'exposureMeter') rebuild();
        },
      }),
    );
  }

  /** What the stack's key holds of the stages (the hidden ones, in the list's order). */
  key(): string {
    return GPU_PASS_POST_STAGES.filter((s) => this.hidden.has(s) && s !== 'exposureMeter').join(',');
  }

  /** The plan the stack is built from, without the hidden stages. */
  plan(plan: PostPlan): PostPlan {
    return planWithoutStages(plan, this.hidden);
  }

  /** Whether the exposure meter reads the picture (not hidden). */
  get metered(): boolean {
    return !this.hidden.has('exposureMeter');
  }

  dispose(): void {
    for (const off of this.offs.splice(0)) off();
    this.hidden.clear();
  }
}
