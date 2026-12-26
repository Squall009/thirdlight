/**
 * The Animator's wiring: saving and deleting controllers, a controller's
 * live preview, a model's clips, skeleton and node names, "clips for" a
 * rig and the bones a rig is missing, and the sheet of a sprite's controller.
 */
import * as THREE from 'three';
import { useCallback, useRef, useState } from 'react';
import { AnimatorOnTheSpot, RigPoser, type AnimatorControllerLike } from '@thirdlight/runtime';
import { createAnimatorPlayer } from '@thirdlight/three-adapter';
import type { AnimatorController } from '@thirdlight/project-model';
import { animatorMatches, motionClips } from '@thirdlight/project-model/animator-graph';
import type { AnimatorControllersProps, AnimatorPreview } from '../animator/parts';
import type { GraphOp } from '../../graph/model';
import { refusal, type ClientRef, type ModelsRef, type ReportFailure } from './commands';
import { DIGEST_RE } from '@thirdlight/project-model/content-helpers';

export interface AnimatorToolsDeps {
  clientRef: ClientRef;
  modelFilesRef: ModelsRef;
  reportFailure: ReportFailure;
  animators: AnimatorController[];
  openDocument: (kind: string, id: string) => void;
  sendGraphEdit: (owner: { kind: string; id: string }, ops: GraphOp[]) => Promise<string | null>;
}

export function useAnimatorTools(deps: AnimatorToolsDeps) {
  const { clientRef, modelFilesRef, reportFailure, animators, openDocument, sendGraphEdit } = deps;
  const [animatorError, setAnimatorError] = useState<string | null>(null);
  // The Animator's live preview — the controller's model realized under the
  // preview pane's stage, posed every pane frame by the runtime's state machine
  // (a sprite's controller needs no file: its pane starts it itself).
  const previewAnimator = useCallback(async (controller: AnimatorController, parent: THREE.Object3D): Promise<AnimatorPreview | string> => {
    const c = clientRef.current;
    const m = modelFilesRef.current;
    if (!c || !m) return 'the editor is not ready';
    // The model the clips are for: the first clip's asset, or the rig of an animation-only asset.
    const clipAssets = new Set([controller, ...(controller.layers ?? [])].flatMap((g) => g.states.flatMap((s) => motionClips(s.motion).map((k) => k.assetId))));
    const first = [...clipAssets][0];
    if (first === undefined) return 'give a state a clip first';
    const assetId = c.content.getAsset(first)?.clipsFor ?? first;
    // Clips of animation-only assets marked "clips for" this model, loaded before the preview starts.
    const foreign = new Map<string, readonly THREE.AnimationClip[]>();
    for (const id of clipAssets) {
      if (id === assetId || c.content.getAsset(id)?.clipsFor !== assetId) continue;
      const r = await m.prepared(id);
      if (r !== null) foreign.set(id, r.animationClips());
    }
    const v = c.content.resolveVersion(assetId);
    if (!v || !DIGEST_RE.test(v.sourceDigest)) return 'the model has no published version';
    const res = await m.previewAsset({ assetId, version: v.version, sourceDigest: v.sourceDigest, sourceByteLength: v.sourceByteLength }, parent);
    if (!res.ok) return res.message;
    // A matching state goes by the model's bones, as in the game.
    const rig = animatorMatches(controller) ? await m.rig(assetId, [...foreign.keys()]) : null;
    const figure = new AnimatorOnTheSpot(controller as unknown as AnimatorControllerLike, rig === null ? null : new RigPoser(rig, assetId));
    const { machine } = figure;
    const player = createAnimatorPlayer(res.session.root, res.session.animationClips, assetId, { clipsOf: (id) => foreign.get(id) ?? null });
    let elapsed = 0;
    let done = false;
    return {
      root: res.session.root,
      step: (dt) => {
        if (done) return;
        elapsed += dt;
        figure.step(dt);
        player.apply(figure.pose());
      },
      set: (name, value) => void machine.set(name, value),
      trigger: (name) => void machine.trigger(name),
      state: () => machine.stateName(),
      layerStates: () => Array.from({ length: machine.layerCount() }, (_, i) => machine.stateName(i)),
      // The preview plays at the speed a script would set (the same machine the game steps).
      setSpeed: (speed) => void machine.setSpeed(speed),
      elapsed: () => elapsed,
      clipTime: () => {
        const clips = machine.pose().clips;
        let best = clips[0];
        for (const c of clips) if (best === undefined || c.weight > best.weight) best = c;
        return best?.time ?? 0;
      },
      problem: () => figure.problem,
      dispose: () => {
        if (done) return;
        done = true;
        player.dispose();
        // A later preview (the asset preview) already released this session when it replaced it.
        if (m.previewSession() === res.session) m.clearPreview();
      },
    };
  }, [clientRef, modelFilesRef]);
  const saveAnimator = useCallback(async (controller: AnimatorController) => {
    const c = clientRef.current;
    if (!c) return;
    setAnimatorError(refusal(await c.command('setAnimator', { controller }, c.projection.revision)));
  }, [clientRef]);
  const deleteAnimator = useCallback(async (controllerId: string) => {
    const c = clientRef.current;
    if (!c) return;
    setAnimatorError(refusal(await c.command('deleteAnimator', { controllerId }, c.projection.revision)));
  }, [clientRef]);
  const clipsOf = useCallback(async (assetId: string) => {
    const r = await modelFilesRef.current?.prepared(assetId);
    return (r?.clips ?? []).map((x) => ({ name: x.name, duration: x.durationSeconds }));
  }, [modelFilesRef]);
  // A model's skeleton (the Animator's bone mask picker).
  // The node names of the models socket targets carry (the Inspector's node list) and whether each is skinned
  // (a skinned model's absent decal layers are none), read once per version.
  const [modelRigFacts, setModelRigFacts] = useState<Readonly<Record<string, { nodes: readonly string[]; skinned: boolean } | 'failed'>>>({});
  const modelRigLoads = useRef(new Set<string>());
  /** The facts of an asset's current version: undefined when it has none or cannot be read, null while it is read. */
  const rigFactsOf = useCallback(
    (assetId: string): { nodes: readonly string[]; skinned: boolean } | null | undefined => {
      const version = clientRef.current?.content.resolveVersion(assetId)?.version;
      if (version === undefined) return undefined;
      const key = `${assetId}@${version}`;
      const have = modelRigFacts[key];
      if (have === 'failed') return undefined;
      if (have !== undefined) return have;
      if (!modelRigLoads.current.has(key)) {
        modelRigLoads.current.add(key);
        void (modelFilesRef.current?.rigFacts(assetId) ?? Promise.resolve(null)).then((facts) => setModelRigFacts((m) => ({ ...m, [key]: facts ?? 'failed' })));
      }
      return null;
    },
    [clientRef, modelFilesRef, modelRigFacts],
  );
  const modelNodesOf = useCallback((assetId: string): readonly string[] | null | undefined => {
    const f = rigFactsOf(assetId);
    return f === null || f === undefined ? f : f.nodes;
  }, [rigFactsOf]);
  const modelSkinnedOf = useCallback((assetId: string): boolean | null | undefined => {
    const f = rigFactsOf(assetId);
    return f === null || f === undefined ? f : f.skinned;
  }, [rigFactsOf]);
  const skeletonOf = useCallback(async (assetId: string) => {
    const r = await modelFilesRef.current?.prepared(assetId);
    return r === null || r === undefined ? [] : r.skeleton().map((b) => ({ name: b.name, parent: b.parent, depth: b.depth }));
  }, [modelFilesRef]);
  // Mark an animation-only file as clips for another model's rig (null clears it).
  const setAssetClipsFor = useCallback(async (assetId: string, rig: string | null) => {
    const c = clientRef.current;
    if (!c) return;
    reportFailure('Clips for rig', await c.command('setAssetOptions', { assetId, clipsFor: rig }, c.projection.revision));
  }, [clientRef, reportFailure]);
  /** The animated bones of `clipAssetId`'s clips that the rig `rigAssetId` does not have. */
  const missingBones = useCallback(async (clipAssetId: string, rigAssetId: string): Promise<string[] | null> => {
    const m = modelFilesRef.current;
    if (!m) return null;
    const [clipsRes, rigRes] = await Promise.all([m.prepared(clipAssetId), m.prepared(rigAssetId)]);
    if (clipsRes === null || rigRes === null) return null;
    const have = new Set(rigRes.skeleton().map((b) => b.name));
    const wanted = new Set<string>();
    for (const clip of clipsRes.animationClips()) {
      for (const t of clip.tracks) {
        try {
          wanted.add(THREE.PropertyBinding.parseTrackName(t.name).nodeName);
        } catch {
          /* an unparsable track binds nothing */
        }
      }
    }
    return [...wanted].filter((n) => n !== '' && !have.has(n)).sort();
  }, [modelFilesRef]);
  // The sheet a sprite controller's editors take the names of its animations from: the one picked in its
  // tab, else that of an object in the open scenes that plays it (a controller names no sheet).
  const [pickedSheets, setPickedSheets] = useState<Readonly<Record<string, string>>>({});
  const animatorSheet = (controllerId: string): string | null => {
    if (pickedSheets[controllerId] !== undefined) return pickedSheets[controllerId];
    for (const e of clientRef.current?.projection.listEntities() ?? []) {
      const { animator, sprite } = e.components as { animator?: { controller?: unknown }; sprite?: { sheet?: unknown } };
      if (animator?.controller === controllerId && typeof sprite?.sheet === 'string') return sprite.sheet;
    }
    return null;
  };
  const pickAnimatorSheet = (controllerId: string, sheetId: string): void => setPickedSheets((s) => ({ ...s, [controllerId]: sheetId }));
  const animatorProps: AnimatorControllersProps = {
    controllers: animators,
    clipsOf,
    skeletonOf,
    onSave: (controller) => void saveAnimator(controller),
    onDelete: (id) => void deleteAnimator(id),
    onOpen: (id) => openDocument('animator', id),
    error: animatorError,
  };
  const animatorGraphEdit = (ownerId: string, ops: GraphOp[]): Promise<string | null> => sendGraphEdit({ kind: 'animator', id: ownerId }, ops);

  return { animatorError, previewAnimator, saveAnimator, deleteAnimator, clipsOf, modelNodesOf, modelSkinnedOf, skeletonOf, setAssetClipsFor, missingBones, animatorProps, animatorGraphEdit, animatorSheet, pickAnimatorSheet };
}

export type AnimatorTools = ReturnType<typeof useAnimatorTools>;
