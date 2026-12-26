/**
 * A mutation on a v4 project, after the service resolved the project,
 * deduplicated the request and checked the pause: the pure command on the
 * scene it touches, the commit-time checks of the bytes it references, the
 * cross-scene rules over the resulting project, the write of the files that
 * changed, and the publish of the new state.
 */

import { applyFollows, applyMutation, contentInUse, FILE_MOVE_OPS } from '@thirdlight/commands';
import type { AdoptedScene, CommandError, DeletedKind, DeleteResourcesChange, CommandState, ContentDocument, HistoryEntry, HistoryState, MoveResourcesChange, MutationResult, MutationSuccess, SceneDocument, VertexPaintBlob } from '@thirdlight/commands';
import type { InstancePaint, ModelErrorV3, SceneEnvironment, SceneV4 } from '@thirdlight/project-model';
import { composeV4, INSTANCE_FLOATS, keptPartIds, prefabStageRootOf, RESOURCE_CREATING_OPS } from '@thirdlight/project-model';

import type { RetryRecord } from './envelope';
import { readBlob, readSourceBlob, verifyConvertedOriginal, verifyImported, verifyReferencedBlob } from './content-store';
import { checkAssetFolder, planPlacement, syncAssetFiles, type ConvertedLike } from './asset-files';
import { mintImportItems, mintUpdateItems } from './folder-import';
import { applyFileMoves, checkReplayedMoves, movedFileKeys, prepareFileMoves } from './file-moves';
import { applyFolderDeletes, prepareFileDeletes, prepareModelDelete, usesUnchecked } from './file-deletes';
import { contentCtx } from './service-content';
import { libraryStageFacts, preparedFactsOf } from './behavior';
import { externalChangeUnreadable, externalChangeUnresolved, pathRejected, writeFailed } from './errors';
import { MANIFEST_REL_V4, manifestV2Bytes, withUntrackedSidecars, writeTransaction, type KnownFile, type V4State } from './store-v4';
import { sha256HexNative } from './digest';
import { hasTrimMaterials, withTrimDataRecorded } from './trim-data-upgrade';
import { changedFiles, detectExternalChangeV4, gameRootOf, publishV4, setPendingUnreadableV4, type Placement } from './session-v4';
import { pendingInfo, type Core, type ProjectSession } from './session';
import { envelopeRequestId, failRequest } from './request-envelope';
import { scriptsNaming } from './script-names';
import { heldMaterialIds } from './plant-materials';
import { dressingModelPieces } from './dressing-pieces';
import { prepareInstanceStroke, prepareModelCollider, publishStrokeBuffer, type StrokeBuffer } from './instance-strokes';
import { followCopyPaint, prepareVertexPaint, publishPaintBlobs, verifyPaintBlobs } from './vertex-paint-host';
import { publishHeldBlobs, type HeldBlob } from './held-blobs';
import { verifySplineData, withSplineFollows } from './spline-follows';
import { planStructurePropFollows } from './structure-prop-follows';
import { planInstanceBounds, replaceSentBounds } from './instance-bounds-follows';
import { assembledChange, prefabViewOf } from './prefab-view';
import { pastedValues } from './copied-objects';
import { SCENE_ROUTED_ARG, SCENE_ROUTED_CREATES } from './scene-routing';
import { catalogV4Of, commandContentOf, crossSceneEntities, projectRuleError, sceneMissing, sceneNotEmpty, sceneRequired, sceneV4Of } from './content-shapes';

/**
 * The bytes a successful publication references (the new version's
 * digest/length and where they are), or null for a non-publication or a
 * history op. Commit-time verification uses it. Undo and redo restore a
 * version recorded (and verified) earlier: the workspace puts back the file
 * bytes it holds, a file changed since is reported by the file check, and
 * reads refuse it, but it never blocks the undo.
 */
function publishedBlobRefs(
  result: MutationSuccess,
): { digest: string; byteLength: number; sourcePath?: string; convertedFrom?: ConvertedLike }[] {
  const ch = result.change;
  if (ch.type === 'publishBehavior') {
    // A source publication references the immutable container blob
    // exactly like an asset version does.
    const src = ch.next === null ? null : ch.next.source;
    if (src === null) return [];
    return [{ digest: src.sourceDigest, byteLength: src.sourceByteLength }];
  }
  if (result.op === 'undo' || result.op === 'redo') return [];
  // Of an update's records the ones published by it: a record that only names its moved file has the version it had.
  const updated = ch.type === 'updateAssets' ? ch.updated.filter((r) => r.versions.at(-1)?.publishedRevision === result.revision) : [];
  const records = ch.type === 'publishAsset' ? (ch.next === null ? [] : [ch.next]) : ch.type === 'importAssets' ? ch.added : ch.type === 'updateAssets' ? [...updated, ...ch.added] : [];
  const out: { digest: string; byteLength: number; sourcePath?: string; convertedFrom?: ConvertedLike }[] = [];
  for (const record of records) {
    const last = record.versions[record.versions.length - 1];
    if (last === undefined) continue;
    const sourcePath = (last as { sourcePath?: string }).sourcePath;
    const convertedFrom = (last as { convertedFrom?: ConvertedLike }).convertedFrom;
    out.push({
      digest: last.sourceDigest,
      byteLength: last.sourceByteLength,
      ...(sourcePath !== undefined ? { sourcePath } : {}),
      ...(convertedFrom !== undefined ? { convertedFrom } : {}),
    });
  }
  return out;
}

/**
 * Steps 4–9 for a v4 project. The command runs on the one
 * scene it touches (found from its entity ids, or `args.sceneId` for a
 * create), with the other scenes' ids reserved; the resulting whole project
 * is checked against the cross-scene rules; only the changed files are
 * written (one `W`, or a journaled transaction for several).
 */
/** The delete ops a scene of the project can still need the record of, and the argument naming it. */
const DELETES: Readonly<Record<string, { kind: DeletedKind; key: string }>> = {
  deleteAsset: { kind: 'asset', key: 'assetId' },
  deletePrefab: { kind: 'prefab', key: 'prefabId' },
  deleteBehavior: { kind: 'behavior', key: 'behaviorId' },
  deleteSpriteSheet: { kind: 'sprite sheet', key: 'sheetId' },
};
/** Of those, the ones scripts name by id in a string literal (`ctx.spawn("crate")`, `ctx.sprite(id).setSheet("cape")`): such a name is a use too. */
const NAMED_BY_SCRIPTS: ReadonlySet<string> = new Set(['deleteAsset', 'deletePrefab', 'deleteSpriteSheet']);
/** The deletes of a record an object can name (its kind as a resource): a prefab's objects count too, which no rule of the project reads. */
const OBJECT_DELETES: Readonly<Record<string, { kind: string; key: string }>> = {
  ...DELETES,
  deleteMaterial: { kind: 'material', key: 'materialId' },
  deleteAnimator: { kind: 'animator', key: 'controllerId' },
  deleteEffect: { kind: 'effect', key: 'effectId' },
  deleteSpriteSheet: { kind: 'spritesheet', key: 'sheetId' },
};

export function runCommandV4(core: Core, s: ProjectSession, sent: unknown, D: string): MutationResult {
  const state = s.v4 as V4State;
  // A publish (or a folder import) the host prepared runs with its prepared args and revision (`D` stays the sent request's).
  let request = sent;
  const rid = (sent as { requestId?: unknown }).requestId;
  const prepared = ['publishAsset', 'importAssets'].includes((sent as { op?: string }).op ?? '') && typeof rid === 'string' ? s.preparedPublishes?.get(rid) : undefined;
  if (prepared !== undefined) {
    s.preparedPublishes!.delete(rid as string);
    request = { ...(sent as object), expectedRevision: prepared.expectedRevision, args: prepared.args };
  }
  const req = request as { op?: unknown; args?: unknown };
  const op = typeof req.op === 'string' ? req.op : '';
  const args = (req.args !== null && typeof req.args === 'object' && !Array.isArray(req.args) ? req.args : {}) as Record<string, unknown>;
  const target = targetSceneV4(state, s.history, op, args, partSceneOf(s, state));
  if (!target.ok) return failRequest(request, target.error);
  // `sceneId` on a create names the scene; the pure layer never sees it.
  let pureRequest = request;
  if (Object.hasOwn(SCENE_ROUTED_CREATES, op) && SCENE_ROUTED_ARG in args) {
    const { [SCENE_ROUTED_ARG]: _s, ...rest } = args;
    pureRequest = { ...(request as object), args: rest };
  }
  // Objects copied by id into another place than their own: the paste of the values they have where they are.
  const elsewhere = op === 'pasteEntities' && target.sceneId !== null ? pastedValues(state, prefabViewOf(s), args, target.sceneId, false) : null;
  if (elsewhere !== null) {
    if (!elsewhere.ok) return failRequest(request, elsewhere.error);
    pureRequest = { ...(request as object), args: elsewhere.args };
  }
  // A move within its own scene names no other scene.
  if (op === 'moveEntities' && 'sceneId' in args && target.otherSceneId === undefined) {
    const { sceneId: _s, ...rest } = args;
    pureRequest = { ...(request as object), args: rest };
  }
  const carrierId = target.sceneId ?? primarySceneIdV4(state);
  const carrier = state.scenes.get(carrierId);
  if (carrier === undefined) return failRequest(request, sceneMissing(carrierId));
  if (op === 'deleteScene') {
    const doomed = state.scenes.get(String(args['sceneId']));
    if (doomed !== undefined && doomed.entities.length > 0) {
      return failRequest(request, sceneNotEmpty(args['sceneId'], doomed.entities.length));
    }
  }
  const readSource = (digest: string): Uint8Array | null => {
    const r = readSourceBlob(core, contentCtx(s), { digest });
    return r.ok ? r.bytes : null;
  };
  const deleted = DELETES[op];
  if (deleted !== undefined && NAMED_BY_SCRIPTS.has(op) && typeof args[deleted.key] === 'string') {
    const id = args[deleted.key] as string;
    const named = scriptsNaming(readSource, commandContentOf(state.content), id);
    if (named.length > 0) return failRequest(request, contentInUse(deleted.kind, id, named));
  }
  const reserved = new Set<string>();
  for (const [id, sc] of state.scenes) {
    if (id === carrierId) continue;
    for (const e of sc.entities) reserved.add(e.id);
    for (const kept of keptPartIds(sc.entities)) reserved.add(kept);
  }
  const commandState: CommandState<SceneDocument> = {
    scene: { ...carrier, revision: state.revision },
    content: commandContentOf(state.content),
    history: s.history,
    reservedIds: reserved,
  };
  // A cross-scene move (or its undo or redo) edits a second scene.
  const otherId = target.otherSceneId;
  if (otherId !== undefined) {
    const other = state.scenes.get(otherId);
    if (other === undefined) return failRequest(request, sceneMissing(otherId));
    commandState.otherScene = { sceneId: otherId, scene: { ...other, revision: state.revision } };
  }
  if (core.content.behaviorCompiler !== undefined) commandState.behaviorPreparerRegistered = true;
  // A voxel material sent without its id takes one no world cell holds either: the cells are read only then.
  if (op === 'setMaterial' && voxelIdLeftOut(args['material'])) commandState.heldVoxelIds = heldMaterialIds(s.dir);
  // A dressing's species naming a piece: the pieces of those models' current files, which the command checks it against.
  if (op === 'setDressing') {
    const pieces = dressingModelPieces(args['dressing'], state.content, (assetId, version) => {
      const r = readBlob(core, contentCtx(s), { assetId, version });
      return r.ok ? r.bytes : null;
    });
    if (pieces.size > 0) commandState.modelPieces = pieces;
  }
  if (s.preparedSources.size > 0) commandState.preparedBehaviorSources = preparedFactsOf(s.preparedSources);
  // The look of a scene a scene-index op names besides the edited one: the scene a new one copies, a deleted scene.
  const named = op === 'createScene' ? args['environmentFrom'] : op === 'deleteScene' ? args['sceneId'] : undefined;
  const namedLook = typeof named === 'string' ? state.scenes.get(named)?.environment : undefined;
  if (namedLook !== undefined) commandState.sceneEnvironments = new Map([[named as string, namedLook]]);
  // The staged library edit sets (a commit reads only these).
  const stages = libraryStageFacts(s);
  if (stages !== undefined) commandState.scriptLibraryStages = stages;
  // Bytes uploaded to the backend name no file yet: the workspace chooses
  // where in the game folder they go (`folder`: where the user dropped them),
  // and the command records that path.
  let folder: string | undefined;
  if (op === 'publishAsset' && 'folder' in args) {
    const { folder: f, ...rest } = args;
    if (typeof f !== 'string') return failRequest(request, pathRejected(String(f), 'folder names a folder of the game folder, e.g. assets/props'));
    const vetted = checkAssetFolder(contentCtx(s), f);
    if (!vetted.ok) return failRequest(request, vetted.error);
    folder = f;
    pureRequest = { ...(pureRequest as object), args: rest };
  }
  const placement = op === 'publishAsset' ? planPlacement(core, contentCtx(s), (pureRequest as { args: Record<string, unknown> }).args, state.content, readSource, folder) : null;
  if (folder !== undefined && placement === null) return failRequest(request, pathRejected(folder, 'folder places uploaded bytes; this asset names its file already'));
  if (placement !== null) pureRequest = { ...(pureRequest as object), args: placement.args };
  // A create names the folder of the game folder its resource or scene goes into (the pure layer never sees it).
  let place: Placement = {};
  if (RESOURCE_CREATING_OPS.includes(op) && 'folder' in args) {
    const { folder: f, ...rest } = args;
    if (typeof f !== 'string') return failRequest(request, pathRejected(String(f), 'folder names a folder of the game folder, e.g. assets/levels'));
    const vetted = checkAssetFolder(contentCtx(s), f);
    if (!vetted.ok) return failRequest(request, vetted.error);
    place = { folder: f };
    pureRequest = { ...(pureRequest as object), args: rest };
  }
  // Resource and scene files the file check read (once): adopted where they are.
  if (op === 'importResources') {
    const prepared = s.preparedResources;
    s.preparedResources = undefined;
    if (prepared !== undefined) {
      commandState.preparedResourceImport = prepared.prepared;
      place = { at: prepared.at, disk: prepared.disk };
    }
  }
  // A folder import reads the files the backend inspected for it (once), each given its id now.
  if (op === 'importAssets' && typeof args['folder'] === 'string') {
    const files = s.preparedImports?.get(args['folder']);
    s.preparedImports?.delete(args['folder']);
    if (files !== undefined) commandState.preparedAssetImport = { folder: args['folder'], items: mintImportItems(state.content, files) };
  }
  // An update reads the changed and moved files the backend prepared for it (once).
  if (op === 'updateAssets') {
    const files = s.preparedUpdate;
    s.preparedUpdate = undefined;
    if (files !== undefined) commandState.preparedAssetUpdate = mintUpdateItems(state.content, files);
    commandState.projectErrors = (content) => {
      const errors: ModelErrorV3[] = [];
      composeV4([...state.scenes.values()], catalogV4Of(content), errors, state.revision + 1);
      return errors;
    };
  }
  // A move names items and folders; the files they are and where they go are found here.
  if (FILE_MOVE_OPS.includes(op)) {
    const prepared = prepareFileMoves(contentCtx(s), state, s.index, op, args);
    if (prepared !== null && !prepared.ok) return failRequest(request, prepared.error);
    if (prepared !== null) commandState.preparedMoves = prepared.prepared;
  }
  // A batch delete names items and folders; what the project holds in them and what is still used is found here.
  if (op === 'deleteResources') {
    const prepared = prepareFileDeletes(contentCtx(s), state, s.index, args, readSource);
    if (prepared !== null && !prepared.ok) return failRequest(request, prepared.error);
    if (prepared !== null) commandState.preparedDelete = prepared.prepared;
  }
  // A model whose import made materials and pictures for it goes with them: the batch delete that is, in its answer, its record and its undo.
  if (op === 'deleteAsset') {
    const along = prepareModelDelete(contentCtx(s), state, s.index, args, readSource);
    if (along !== null) {
      commandState.preparedDelete = along.prepared;
      pureRequest = { ...(pureRequest as object), op: 'deleteResources', args: along.args };
    }
  }
  // Instance sets' bounds are the backend's: a client's own never count (instance-bounds-follows.ts).
  {
    const replaced = replaceSentBounds(op, (pureRequest as { args: Record<string, unknown> }).args, (id) => carrier.entities.find((e) => e.id === id)?.components.instances);
    if (replaced !== null) pureRequest = { ...(pureRequest as object), args: replaced };
  }
  // A brush stroke: its copies planned here from the set's buffer and the scene; the new buffer is published once the command passed.
  let strokeBuffer: StrokeBuffer | null = null;
  // Vertex paint blobs a passed command names (a stroke's paint, a painted set's table carried along).
  const paintBlobs: VertexPaintBlob[] = [];
  if (op === 'paintInstances') {
    const prepared = prepareInstanceStroke(core, s, carrier, commandState.content, args);
    if (!prepared.ok) return failRequest(request, prepared.error);
    commandState.preparedInstanceStroke = prepared.prepared;
    strokeBuffer = prepared.buffer;
    const set = carrier.entities.find((e) => e.id === prepared.prepared.entityId)?.components.instances;
    if (set !== undefined) {
      const followed = followCopyPaint(core, s, set.paint, set, { buffer: prepared.prepared.buffer, count: prepared.prepared.count, bytes: prepared.buffer.bytes });
      if (!followed.ok) return failRequest(request, followed.error);
      if (followed.paint !== undefined) commandState.preparedInstanceStroke = { ...prepared.prepared, paint: followed.paint as unknown as Record<string, unknown> | null };
      paintBlobs.push(...followed.blobs);
    }
  }
  // An edit of painted sets' buffers from elsewhere (copies deleted or moved): each set's paint table follows its copies.
  if (op === 'setComponent' && args['component'] === 'instances') {
    const followed = followSetPaints(core, s, carrier, (pureRequest as { args: Record<string, unknown> }).args);
    if (!followed.ok) return failRequest(request, followed.error);
    if (followed.args !== undefined) pureRequest = { ...(pureRequest as object), args: followed.args };
    paintBlobs.push(...followed.blobs);
  }
  // A vertex paint stroke: planned here from the model's file and the stored paint; its blobs are published once the command passed.
  if (op === 'paintVertices') {
    const prepared = prepareVertexPaint(core, s, carrier, commandState.content, args);
    if (!prepared.ok) return failRequest(request, prepared.error);
    commandState.preparedVertexPaint = prepared.prepared;
    paintBlobs.push(...prepared.blobs);
  }
  // The blobs a command made (a spline's made data), published once the command passed.
  let madeBlobs: HeldBlob[] = [];
  // A collider from the object's model: the host reads the model file and makes the shape.
  if (op === 'colliderFromModel') {
    const prepared = prepareModelCollider(core, s, carrier, commandState.content, args);
    if (!prepared.ok) return failRequest(request, prepared.error);
    commandState.preparedModelCollider = prepared.prepared;
  }
  let outcome = applyMutation(commandState, pureRequest);
  if (!outcome.ok) return outcome.result;
  // What splines made (their meshes' and pieces' data), in the same transaction; undo and redo replay what was written.
  if (op !== 'undo' && op !== 'redo') {
    const followed = withSplineFollows(core, s, carrier, outcome.state, outcome.result);
    if (!followed.ok) return failRequest(request, followed.error);
    outcome = { ...outcome, state: followed.state, result: followed.result };
    madeBlobs = [...madeBlobs, ...followed.blobs];
    // Every instance set the command wrote: its buffer's bounds, in the same transaction.
    const bounded = applyFollows(outcome.state, outcome.result, planInstanceBounds(core, s, carrier, outcome.state.scene, strokeBuffer));
    if (!bounded.ok) return failRequest(request, bounded.error);
    outcome = { ...outcome, state: bounded.state, result: bounded.result };
    // The props standing in structures' openings: moved with their openings, named by them, in the same transaction.
    const props = planStructurePropFollows(carrier, outcome.state.scene, typeof rid === 'string' ? rid : '');
    if (props.follows.length > 0) {
      const applied = applyFollows(outcome.state, outcome.result, props.follows);
      if (!applied.ok) return failRequest(request, applied.error);
      outcome = { ...outcome, state: applied.state, result: applied.result };
    }
    // A prop the command wrote that the follow-up cleared: the answer says so (the command itself stands).
    if (props.dropped.length > 0) outcome = { ...outcome, result: { ...outcome.result, warnings: [...(outcome.result.warnings ?? []), ...props.dropped] } };
  }
  // A move (or its undo or redo) puts resource and scene files elsewhere; an undo or redo first checks its targets are free.
  const moveChange = outcome.result.change.type === 'moveResources' ? (outcome.result.change as MoveResourcesChange) : null;
  if (moveChange !== null) {
    if (op === 'undo' || op === 'redo') {
      const taken = checkReplayedMoves(contentCtx(s), moveChange);
      if (taken !== null) return failRequest(request, taken);
    }
    place = { ...place, moved: movedFileKeys(moveChange) };
  }
  // Remember which scene the new history entry edited (undo/redo route by it).
  const entries = outcome.state.history.entries;
  if (op !== 'undo' && op !== 'redo' && entries.length > 0) {
    const last = entries[entries.length - 1] as HistoryEntry;
    if (target.sceneId !== null) (last as { sceneId?: string }).sceneId = target.sceneId;
    if (otherId !== undefined) (last as { otherSceneId?: string }).otherSceneId = otherId;
  }

  // Commit-time blob checks: a published asset version; an instance buffer.
  // Uploaded bytes are filed into the game folder now that the command's own checks passed.
  const refuse = (error: CommandError): MutationResult => {
    placement?.rollback();
    return failRequest(request, error);
  };
  if (placement !== null) {
    const placed = placement.write();
    if (placed !== null) return refuse(placed);
  }
  for (const ref of publishedBlobRefs(outcome.result)) {
    // A converted version: its file first (the original), then what the importer made from it.
    if (ref.convertedFrom !== undefined) {
      const o = verifyConvertedOriginal(contentCtx(s), ref.convertedFrom);
      if (!o.ok) return refuse(o.error);
    }
    const v = ref.convertedFrom !== undefined ? verifyImported(contentCtx(s), ref.convertedFrom, ref.digest) : verifyReferencedBlob(contentCtx(s), ref.digest, ref.byteLength, ref.sourcePath);
    if (!v.ok) return refuse(v.error);
  }
  const resultScene = sceneV4Of(outcome.state.scene);
  for (const e of resultScene.entities) {
    const inst = e.components.instances;
    if (inst === undefined) continue;
    const before = carrier.entities.find((x) => x.id === e.id)?.components.instances;
    if (before !== undefined && before.buffer === inst.buffer && before.count === inst.count) continue;
    // The stroke's own buffer is in hand (published below), its size the planner's.
    if (strokeBuffer !== null && inst.buffer === strokeBuffer.digest && strokeBuffer.bytes.byteLength === inst.count * INSTANCE_FLOATS * 4) continue;
    const v = verifyReferencedBlob(contentCtx(s), inst.buffer, inst.count * INSTANCE_FLOATS * 4);
    if (!v.ok) return refuse(v.error);
  }
  // Vertex paint a change names (a setComponent, an undo, a stroke's own): stored blobs of the size the paint says.
  const paintError = verifyPaintBlobs(s, carrier.entities as never, resultScene.entities as never, new Set(paintBlobs.map((b) => b.digest)));
  if (paintError !== null) return refuse(paintError);
  // A spline's made data a change names (a setComponent, an undo, a follow-up's own): stored blobs.
  const madeError = verifySplineData(core, s, carrier.entities as never, resultScene.entities as never, madeBlobs);
  if (madeError !== null) return refuse(madeError);

  // The whole resulting project: scenes (the index may have changed) and content.
  const newRevision = outcome.result.revision;
  const nextContent = outcome.state.content !== undefined ? catalogV4Of(outcome.state.content) : state.content;
  const nextScenes = new Map<string, SceneV4>();
  // Scene files the command adopts (and their redo) bring their documents.
  const adopted = new Map<string, SceneV4>();
  const change = outcome.result.change as { type: string; scenesAdded?: AdoptedScene[]; environments?: Record<string, SceneEnvironment> };
  if (change.type === 'importResources') for (const a of change.scenesAdded ?? []) adopted.set(a.sceneId, a.scene as SceneV4);
  const otherResult = otherId !== undefined && outcome.state.otherScene !== undefined ? sceneV4Of(outcome.state.otherScene.scene) : null;
  for (const entry of nextContent.scenes) {
    if (entry.sceneId === carrierId) nextScenes.set(entry.sceneId, { ...resultScene, sceneId: carrierId });
    else if (otherResult !== null && entry.sceneId === otherId) nextScenes.set(entry.sceneId, { ...otherResult, sceneId: otherId });
    else {
      // A scene the index gains gets a new file, with the look the change carries (a copied look, an undone delete's).
      const look = change.type === 'setSceneIndex' ? change.environments?.[entry.sceneId] : undefined;
      nextScenes.set(entry.sceneId, state.scenes.get(entry.sceneId) ?? adopted.get(entry.sceneId) ?? { schemaVersion: 4, sceneId: entry.sceneId, revision: newRevision, ...(look !== undefined ? { environment: look } : {}), entities: [] });
    }
  }
  const errors: ModelErrorV3[] = [];
  composeV4([...nextScenes.values()], nextContent, errors, newRevision);
  const objects = OBJECT_DELETES[op];
  if (errors.length === 0 && objects !== undefined) errors.push(...usesUnchecked(objects.kind, String(args[objects.key]), [...nextScenes.values()], nextContent, state.content.prefabs));
  if (errors.length > 0 && deleted !== undefined) {
    // What no longer resolves in the other scenes names it.
    return refuse(contentInUse(deleted.kind, String(args[deleted.key]), errors));
  }
  if (errors.length > 0) return refuse(projectRuleError(errors));
  if (strokeBuffer !== null) {
    const unpublished = publishStrokeBuffer(core, s, strokeBuffer);
    if (unpublished !== null) return refuse(unpublished);
  }
  const unpublishedPaint = publishPaintBlobs(core, s, paintBlobs);
  if (unpublishedPaint !== null) return refuse(unpublishedPaint);
  const unpublished = publishHeldBlobs(core, s, madeBlobs);
  if (unpublished !== null) return refuse(unpublished);
  // The acknowledgement names the edited scene (the editor
  // files new entities under it); a scene-index change names none.
  // The record stores that acknowledgement, so a replay carries it.
  let ack: MutationSuccess = outcome.result.change.type !== 'setSceneIndex' ? { ...outcome.result, sceneId: carrierId } : outcome.result;
  // Adopted scenes are in their own files: the acknowledgement (and so every retry record) names them without their documents.
  if (change.type === 'importResources') ack = { ...ack, change: { ...ack.change, scenesAdded: (change.scenesAdded ?? []).map((a) => ({ sceneId: a.sceneId, name: a.name })) } as MutationSuccess['change'] };
  const record: RetryRecord = { requestId: envelopeRequestId(request)!, digest: D, appliedRevision: newRevision, result: ack };
  const plan = changedFiles(s.projectId, state, { content: nextContent, scenes: nextScenes, revision: newRevision }, record, place);
  // A project's first trim material is made in the current trim-data meaning: the edit records that upgrade as done,
  // so no later open takes paint made from now on for the old meaning (`trim-data-upgrade.ts`).
  const manifest = hasTrimMaterials(nextContent) ? withTrimDataRecorded(state.manifest) : null;
  const manifestBytes = manifest === null ? null : manifestV2Bytes(manifest);
  const writes = manifestBytes === null ? plan.writes : [...plan.writes, { rel: MANIFEST_REL_V4, bytes: manifestBytes }];
  // Files adopted where they are: what the file check read is the baseline their write is checked against.
  const base = withUntrackedSidecars(core.ops, s.dir, gameRootOf(s), state.files, writes);
  const disk = place.disk;
  const known = disk === undefined ? base : { get: (rel: string): KnownFile | undefined => (disk.has(rel) ? (disk.get(rel) ?? undefined) : base.get(rel)) };
  const res = writeTransaction(core.ops, s.dir, s.thirdlightDir, s.projectId, known, writes, gameRootOf(s));
  // The state after the write (its known files are brought up to date only once the write is done).
  const nextState = (): V4State => {
    const files = plan.commitFiles();
    if (manifestBytes !== null) files.set(MANIFEST_REL_V4, { bytes: manifestBytes, hash: sha256HexNative(manifestBytes) });
    return { manifest: manifest ?? state.manifest, content: nextContent, scenes: nextScenes, revision: newRevision, files, fileRecords: plan.fileRecords, resourcePaths: plan.resourcePaths, scenePaths: plan.scenePaths, formerPaths: plan.formerPaths };
  };
  if (!res.ok) {
    if ('unreadable' in res) {
      setPendingUnreadableV4(s, res.unreadable.rel);
      placement?.rollback();
      return failRequest(request, externalChangeUnreadable(s.projectId));
    }
    if ('external' in res) {
      const pc = detectExternalChangeV4(core, s, res.external);
      placement?.rollback();
      return failRequest(request, externalChangeUnresolved(pendingInfo(pc)));
    }
    if (res.failed.onDiskState === 'previous') return refuse(writeFailed('previous', res.failed.errno));
    publishV4(s, nextState());
    s.history = outcome.state.history;
    return failRequest(request, writeFailed('new-undurable', res.failed.errno));
  }
  const viewBefore = prefabViewOf(s);
  publishV4(s, nextState());
  s.history = outcome.state.history;
  // The objects linked prefab copies make, as they changed (a copy edited, a prefab edited, a copy deleted): the editor's
  // projection applies them with the change. Never recorded: they follow from the stored state.
  const viewAfter = prefabViewOf(s);
  const assembled = viewBefore !== null && viewAfter !== null ? assembledChange(viewBefore, viewAfter) : undefined;
  if (assembled !== undefined) ack = { ...ack, change: { ...ack.change, assembled } as unknown as MutationSuccess['change'] };
  // A committed stage is done (committing it again is refused).
  if (op === 'commitScriptLibraryStage' && typeof args['stageId'] === 'string') s.libraryStages?.delete(args['stageId']);
  // The game folder follows what the command did to an asset: its sidecar, a delete, a move, an undone replace.
  const fileProblems = moveChange !== null ? applyFileMoves(contentCtx(s), moveChange) : syncAssetFiles(core, contentCtx(s), outcome.result.change, state.content, nextContent);
  if (outcome.result.change.type === 'deleteResources') fileProblems.push(...applyFolderDeletes(contentCtx(s), (outcome.result.change as DeleteResourcesChange).folders));
  if (fileProblems.length > 0) s.fileProblems = [...(s.fileProblems ?? []), ...fileProblems].slice(-32);
  return ack;
}

/** The id of a v4 project's first start scene. */
/**
 * The paint tables of the instance sets a `setComponent` gives new buffers
 * (the one in `entityId` and each in `entityIds`): a table follows its set's
 * copies, else a copy moved or deleted elsewhere keeps the paint of the copy
 * that was there. A value that names its own `paint` is left as sent.
 * `args`: the arguments with the followed tables (absent: none changed).
 */
function followSetPaints(core: Core, s: ProjectSession, carrier: SceneV4, a: Record<string, unknown>): { ok: true; args?: Record<string, unknown>; blobs: VertexPaintBlob[] } | { ok: false; error: CommandError } {
  const blobs: VertexPaintBlob[] = [];
  let changed = false;
  const follow = (entityId: unknown, v: unknown): { ok: true; value: unknown } | { ok: false; error: CommandError } => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ok: true, value: v };
    const value = v as Record<string, unknown>;
    if (typeof value['buffer'] !== 'string' || 'paint' in value) return { ok: true, value };
    const set = carrier.entities.find((e) => e.id === entityId)?.components.instances;
    if (set === undefined) return { ok: true, value };
    const count = typeof value['count'] === 'number' ? value['count'] : set.count;
    const followed = followCopyPaint(core, s, set.paint, set, { buffer: value['buffer'], count });
    if (!followed.ok) return followed;
    blobs.push(...followed.blobs);
    if (followed.paint === undefined) return { ok: true, value };
    changed = true;
    return { ok: true, value: { ...value, paint: followed.paint as InstancePaint | null } };
  };
  const first = follow(a['entityId'], a['value']);
  if (!first.ok) return first;
  const ids: unknown[] = Array.isArray(a['entityIds']) ? a['entityIds'] : [];
  const given: unknown[] | null = Array.isArray(a['values']) ? a['values'] : null;
  const values: unknown[] = [];
  for (let i = 0; i < ids.length; i++) {
    const r = follow(ids[i], given !== null ? given[i] : a['value']);
    if (!r.ok) return r;
    values.push(r.value);
  }
  if (!changed) return { ok: true, blobs };
  // A value shared by all becomes one per set: each set's table is its own.
  return { ok: true, args: { ...a, value: first.value, ...(ids.length > 0 ? { values } : {}) }, blobs };
}

function primarySceneIdV4(state: V4State): string {
  return state.content.startScenes[0] ?? state.content.scenes[0]?.sceneId ?? '';
}

/**
 * The scene of an object no scene stores: a linked copy's part is in the one
 * the assembled view says; a prefab stage's object is in none, and an edit
 * of it changes the prefab, carried by the primary scene as any catalog edit.
 */
const partSceneOf = (s: ProjectSession, state: V4State) => (id: string): string | null => prefabViewOf(s)?.derived.get(id)?.sceneId ?? (prefabStageRootOf(id) !== null ? primarySceneIdV4(state) : null);

/**
 * A `pasteEntities` naming objects as the paste of their values, `sceneId`
 * named: for a host that changes what is pasted before the command runs
 * (structure-commands.ts). Any other arguments are given back as they are.
 */
export function pasteByValues(s: ProjectSession, args: Record<string, unknown>): { ok: true; args: Record<string, unknown> } | { ok: false; error: CommandError } {
  const state = s.v4 as V4State;
  const target = targetSceneV4(state, s.history, 'pasteEntities', args, partSceneOf(s, state));
  if (!target.ok) return target;
  if (target.sceneId === null) return { ok: true, args };
  const read = pastedValues(state, prefabViewOf(s), args, target.sceneId, true);
  if (read === null) return { ok: true, args };
  return read.ok ? { ok: true, args: { ...read.args, sceneId: target.sceneId } } : read;
}

/**
 * The scene a v4 command edits — from the entity ids it names
 * (ids are unique across scenes), `args.sceneId` or the parent for a create,
 * the history entry for undo/redo; null for a content-only command. A command
 * spanning two scenes is refused (one transaction touches one scene).
 */
function targetSceneV4(
  state: V4State,
  history: HistoryState,
  op: string,
  args: Record<string, unknown>,
  partScene: (id: string) => string | null = () => null,
): { ok: true; sceneId: string | null; otherSceneId?: string } | { ok: false; error: CommandError } {
  const sceneOf = (id: unknown): string | null => {
    if (typeof id !== 'string') return null;
    for (const [sid, sc] of state.scenes) if (sc.entities.some((e) => e.id === id)) return sid;
    return partScene(id);
  };
  /** The scenes several named objects sit in, each scene walked once (an id no scene holds adds none). */
  const scenesOf = (ids: unknown): Set<string> => {
    const left = new Set((Array.isArray(ids) ? (ids as unknown[]) : []).filter((x): x is string => typeof x === 'string'));
    const out = new Set<string>();
    if (left.size === 0) return out;
    for (const [sid, sc] of state.scenes) for (const e of sc.entities) if (left.delete(e.id)) out.add(sid);
    for (const id of left) {
      const at = partScene(id);
      if (at !== null) out.add(at);
    }
    return out;
  };
  const cross = (path: string): { ok: false; error: CommandError } => ({ ok: false, error: crossSceneEntities(path) });
  if (op === 'undo' || op === 'redo') {
    const entry = op === 'undo' ? history.entries[history.cursor - 1] : history.entries[history.cursor];
    const other = (entry as { otherSceneId?: string } | undefined)?.otherSceneId;
    return { ok: true, sceneId: (entry as { sceneId?: string } | undefined)?.sceneId ?? null, ...(other !== undefined ? { otherSceneId: other } : {}) };
  }
  if (op === 'createEntity' || op === 'instantiatePrefab' || op === 'pasteEntities') {
    const explicit = args['sceneId'];
    if (explicit !== undefined) {
      if (typeof explicit !== 'string' || !state.scenes.has(explicit)) {
        return { ok: false, error: sceneMissing(explicit) };
      }
      const parentScene = sceneOf(args['parentId']);
      if (typeof args['parentId'] === 'string' && parentScene !== null && parentScene !== explicit) return cross('/args/parentId');
      return { ok: true, sceneId: explicit };
    }
    // No default scene: a new object goes into the scene named, or its parent's.
    const parentScene = sceneOf(args['parentId']);
    if (parentScene === null) {
      if (op !== 'pasteEntities' || args['entityIds'] === undefined) return { ok: false, error: sceneRequired() };
      // Copies of objects named by id stand beside them.
      const from = scenesOf(args['entityIds']);
      if (from.size > 1) return cross('/args/entityIds');
      return { ok: true, sceneId: [...from][0] ?? primarySceneIdV4(state) };
    }
    return { ok: true, sceneId: parentScene };
  }
  if (op === 'createEntities') {
    // Every item lands in one scene: `sceneId`, else the scene of the items' existing parents, else the primary one.
    const items = Array.isArray(args['entities']) ? (args['entities'] as unknown[]) : [];
    const parents = new Set(items.map((it) => sceneOf((it as { parentId?: unknown } | null)?.parentId)).filter((x): x is string => x !== null));
    const explicit = args['sceneId'];
    if (explicit !== undefined) {
      if (typeof explicit !== 'string' || !state.scenes.has(explicit)) {
        return { ok: false, error: sceneMissing(explicit) };
      }
      if ([...parents].some((p) => p !== explicit)) return cross('/args/entities');
      return { ok: true, sceneId: explicit };
    }
    if (parents.size > 1) return cross('/args/entities');
    const parentScene = [...parents][0];
    if (parentScene === undefined) return { ok: false, error: sceneRequired() };
    return { ok: true, sceneId: parentScene };
  }
  if (op === 'moveEntities') {
    const scenes = scenesOf(args['entityIds']);
    // Into another scene: the objects' scene is the carrier, the named one the other scene the move edits.
    const into = args['sceneId'];
    if (into !== undefined) {
      if (typeof into !== 'string' || !state.scenes.has(into)) return { ok: false, error: sceneMissing(into) };
      if (scenes.size > 1) return cross('/args/entityIds');
      for (const key of ['parentId', 'beforeId']) {
        const at = sceneOf(args[key]);
        if (at !== null && at !== into) return cross(`/args/${key}`);
      }
      const from = [...scenes][0] ?? into;
      return from === into ? { ok: true, sceneId: into } : { ok: true, sceneId: from, otherSceneId: into };
    }
    const parent = sceneOf(args['parentId']);
    if (parent !== null) scenes.add(parent);
    const before = sceneOf(args['beforeId']);
    if (before !== null) scenes.add(before);
    if (scenes.size > 1) return cross('/args/entityIds');
    return { ok: true, sceneId: [...scenes][0] ?? primarySceneIdV4(state) };
  }
  if (op === 'updateEntity') {
    const own = sceneOf(args['entityId']);
    const parent = sceneOf(args['parentId']);
    if (own !== null && parent !== null && own !== parent) return cross('/args/parentId');
  }
  if (op === 'createPrefab') return { ok: true, sceneId: sceneOf(args['sourceEntityId']) ?? primarySceneIdV4(state) };
  if (op === 'updatePrefab') return { ok: true, sceneId: sceneOf(args['fromEntity']) ?? primarySceneIdV4(state) };
  // A scene's look and its default plane are that scene's edit.
  if ((op === 'setEnvironment' && args['sceneId'] !== undefined) || op === 'setScenePlane') {
    const explicit = args['sceneId'];
    if (typeof explicit !== 'string' || !state.scenes.has(explicit)) return { ok: false, error: sceneMissing(explicit) };
    return { ok: true, sceneId: explicit };
  }
  if (op === 'publishAsset') {
    // An animated reimport and a decal bake also edit an object: its scene carries the publish.
    const on = (args['animation'] ?? args['bakeDecal']) as { entityId?: unknown } | undefined;
    return { ok: true, sceneId: on !== undefined ? sceneOf(on.entityId) : null };
  }
  if ('entityId' in args) {
    const own = sceneOf(args['entityId']);
    // An edit of several objects is one scene's edit.
    if (own !== null && [...scenesOf(args['entityIds'])].some((s) => s !== own)) return cross('/args/entityIds');
    return { ok: true, sceneId: own ?? primarySceneIdV4(state) };
  }
  return { ok: true, sceneId: null };
}

/** Whether a sent material has a voxel part without its `id`. */
function voxelIdLeftOut(material: unknown): boolean {
  const voxel = material !== null && typeof material === 'object' ? (material as { voxel?: unknown }).voxel : undefined;
  return voxel !== null && typeof voxel === 'object' && !Array.isArray(voxel) && (voxel as { id?: unknown }).id === undefined;
}
