/**
 * The scene pass's outputs (its MRT node), one per renderer and layout, kept across post stacks.
 *
 * three keys a draw's render context, and with it the node program built for the draw, by the MRT node's id. A
 * post stack rebuilt with a new node of the same layout (a pass added or dropped after the scene: the two-pass frame
 * taken, the underwater stage come in) gave every program of the scene a new key: all of them were built again,
 * those the start or a quality change had just built ahead included. With the same node, the programs built for
 * the last stack (kept a while after their last draw: node-builds.ts) are the new stack's.
 *
 * The render contexts drawn with a layout's node are let go (`releaseMrtContexts`) once no stack uses it; the node
 * stays for the next stack of that layout (a few small nodes a renderer at most).
 */
import { mrt, normalView, output } from 'three/tsl';
import { BlendMode, MaterialBlending } from 'three/webgpu';

import { releaseMrtContexts } from './dispose';
import type { N } from './effects-tsl';
import { MOTION_TARGET, motionVectorOutput } from './motion-vectors';
import { reflectionNormal } from './post-reflections-pass';
import { blendKeptNormals, NORMAL_TARGET, sceneNormalOutput } from './scene-normal';

/** What the scene pass writes beside its colour: a normal (the view's, or the reflections' with roughness, packed or not) and the motion. */
export interface SceneOutputsLayout {
  readonly normal: 'view' | 'reflections' | 'reflections-packed' | null;
  readonly motion: boolean;
}

/** A stack's hold on a layout's outputs. */
export interface SceneOutputs {
  readonly mrt: N;
  /** The stack is gone (its contexts are let go when no other stack holds the layout). */
  release(): void;
}

const kept = new WeakMap<object, Map<string, { readonly mrt: N; users: number }>>();

function outputsOf(renderer: object, layout: SceneOutputsLayout): N {
  const outputs: Record<string, N> = { output };
  if (layout.normal !== null) outputs[NORMAL_TARGET] = sceneNormalOutput(renderer, layout.normal === 'view' ? normalView : reflectionNormal(layout.normal === 'reflections-packed'));
  if (layout.motion) outputs[MOTION_TARGET] = motionVectorOutput();
  const node: N = mrt(outputs);
  // A blended draw keeps the motion behind it (its blend applied to the target: motion-vectors.ts).
  if (layout.motion) node.setBlendMode(MOTION_TARGET, new BlendMode(MaterialBlending));
  if (layout.normal !== null) blendKeptNormals(node);
  return node;
}

/** The outputs of `layout` for a stack drawn with `renderer` (null: colour only, no MRT). */
export function sceneOutputs(renderer: object, layout: SceneOutputsLayout): SceneOutputs | null {
  if (layout.normal === null && !layout.motion) return null;
  const key = `${layout.normal}|${layout.motion}`;
  let byLayout = kept.get(renderer);
  if (byLayout === undefined) kept.set(renderer, (byLayout = new Map()));
  let e = byLayout.get(key);
  if (e === undefined) byLayout.set(key, (e = { mrt: outputsOf(renderer, layout), users: 0 }));
  const entry = e;
  entry.users += 1;
  let held = true;
  return {
    mrt: entry.mrt,
    release() {
      if (!held) return;
      held = false;
      entry.users -= 1;
      if (entry.users === 0) releaseMrtContexts(renderer, entry.mrt);
    },
  };
}
