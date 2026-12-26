/**
 * The Inspector's edits of the chosen objects: declared script properties,
 * components (edit, add, remove), colliders and capsules fitted to the model,
 * surface presets, material mappings and their parameter overrides. An edit
 * of several objects is one undo step, one command for each scene they are in
 * (or for each object, where a command takes one). A typed command that hits
 * a revision conflict is re-read and sent once more.
 */
import { useCallback, useEffect, useState } from 'react';
import type { SessionClient } from '../../session/client';
import { componentEdits, editArgs, editScenes, mapEdits, sameArgs, type ComponentChange, type ObjectOf } from '../../session/edit-selection';
import type { ProjectedEntity } from '../../session/projection';
import { recoverPrefabCommandFailure } from '../../session/prefab-authoring';
import { derivePropertyControls, parseControlInput, planPropertyEdit } from '../../session/property-controls';
import { fitToModel, type CapsuleHolder } from '../../session/size-handles';
import type { ClientRef, ModelsRef, SetNotice, UiError, ViewportRef } from './commands';

export interface EntityEditingDeps {
  clientRef: ClientRef;
  objectOf: ObjectOf;
  viewportRef: ViewportRef;
  modelFilesRef: ModelsRef;
  refreshEntities: () => void;
  setNotice: SetNotice;
  entities: ProjectedEntity[];
  selectedId: string | null;
}

export function useEntityEditing(deps: EntityEditingDeps) {
  const { clientRef, objectOf, viewportRef, modelFilesRef, refreshEntities, setNotice, entities, selectedId } = deps;
  /** The material names of the selected object's model file (for the mapping editor). */
  const [selectedSourceMaterials, setSelectedSourceMaterials] = useState<string[]>([]);
  const [propertyError, setPropertyError] = useState<UiError | null>(null);
  const [componentError, setComponentError] = useState<UiError | null>(null);
  /**
   * Issue one typed prefab/property command with the contract's client
   * recovery: a `revision_conflict` re-reads the state
   * and re-issues ONCE with a fresh requestId; a backend-rejected instance
   * limit or any other failure is surfaced with its exact bound (never
   * swallowed).
   */
  const sendTyped = useCallback(
    async (c: SessionClient, op: string, args: unknown, onError: (e: UiError) => void, withDetail = false): Promise<boolean> => {
      let reissues = 0;
      for (;;) {
        const res = await c.command(op, args, c.projection.revision);
        if (res.ok) return true;
        if (res.response.ok) {
          onError({ code: 'internal', message: 'unexpected success response for a failed command' });
          return false;
        }
        const r = res.response;
        const recovery = recoverPrefabCommandFailure(
          { code: r.code, message: r.message, currentRevision: r.currentRevision, limit: r.limit, current: r.current, max: r.max },
          { reissues },
        );
        if (recovery.kind === 'reissue') {
          reissues += 1;
          await c.fullResync();
          refreshEntities();
          continue;
        }
        // The Inspector says which rule refused the edit (the first detail).
        const detail = withDetail ? (r as { details?: { message?: string }[] }).details?.[0]?.message : undefined;
        onError({ code: r.code, message: detail !== undefined ? `${recovery.message} — ${detail}` : recovery.message });
        return false;
      }
    },
    [refreshEntities],
  );
  const runTypedCommand = useCallback(
    async (op: string, args: unknown, onError: (e: UiError) => void, withDetail = false): Promise<boolean> => {
      const c = clientRef.current;
      return c !== null && sendTyped(c, op, args, onError, withDetail);
    },
    [clientRef, sendTyped],
  );
  /** One edit of these objects as one command for each scene they are in (`editScenes`; `argsFor`: null for nothing to change). */
  const editObjects = useCallback(
    async (op: string, entityIds: readonly string[], argsFor: (objects: ProjectedEntity[]) => Record<string, unknown> | null, onError: (e: UiError) => void): Promise<boolean> => {
      const c = clientRef.current;
      return c !== null && editScenes<SessionClient>(c, objectOf, entityIds, argsFor, (scope, args) => sendTyped(scope, op, args, onError, true));
    },
    [clientRef, objectOf, sendTyped],
  );
  /** A command that takes one object, sent for each of these (one undo step); stops at the first refusal. */
  const forEachObject = useCallback(
    async (op: string, entityIds: readonly string[], args: Record<string, unknown>): Promise<boolean> => {
      const c = clientRef.current;
      if (c === null) return false;
      setComponentError(null);
      return c.grouped(async (scope) => {
        for (const entityId of entityIds) if (!(await sendTyped(scope, op, { entityId, ...args }, setComponentError, true))) return false;
        return true;
      });
    },
    [clientRef, sendTyped],
  );
  /** A surface preset (the Inspector's surface section) — one `applySurfacePreset` for each object. */
  const applyPreset = useCallback((entityIds: readonly string[], preset: string) => forEachObject('applySurfacePreset', entityIds, { preset }), [forEachObject]);
  /** An object's material mapping, or its overrides of its graph materials' public parameters: each object's own map with the change made to it. */
  const editMaterials = useCallback(
    async (component: 'materials' | 'materialParams', entityIds: readonly string[], change: (own: unknown) => Record<string, unknown> | null) => {
      setComponentError(null);
      await editObjects('setComponent', entityIds, (objects) => editArgs(mapEdits(objects, component, change), 'value', 'values', { component }), setComponentError);
    },
    [editObjects],
  );
  /**
   * One declared-property edit = one ordinary typed `setBehaviorProperties`
   * command with the edited key alone (each object keeps its other values).
   * The objects carry the same script; the first is the one shown.
   */
  const editProperty = useCallback(
    async (entityIds: readonly string[], key: string, raw: string) => {
      const c = clientRef.current;
      const shown = entityIds[0];
      if (!c || shown === undefined) return;
      const entity = objectOf(shown);
      const behaviorId = entity?.behaviorId;
      if (entity === undefined || behaviorId === undefined) {
        setPropertyError({ code: 'behavior_reference_missing', message: `${shown} carries no behavior component` });
        return;
      }
      const declaration = c.prefabs.getDeclaration(behaviorId);
      if (!declaration) {
        setPropertyError({ code: 'behavior_not_found', message: `${behaviorId} is not published in content.behaviors` });
        return;
      }
      const control = derivePropertyControls(declaration, entity.behaviorValues ?? {}).find((x) => x.key === key);
      if (!control) {
        setPropertyError({ code: 'property_unknown', message: `"${key}" is not declared by ${behaviorId}` });
        return;
      }
      // Asset references are checked by the backend (the editor holds no whole catalog).
      const parsed = parseControlInput(control, raw, { entityIds: c.projection.listEntities().map((e) => e.id) });
      if (!parsed.ok) {
        setPropertyError({ code: parsed.error.code, message: parsed.error.message });
        return;
      }
      const plan = planPropertyEdit(behaviorId, declaration, key, parsed.value);
      if (!plan.ok) {
        setPropertyError({ code: plan.error.code, message: plan.error.message });
        return;
      }
      setPropertyError(null);
      await editObjects('setBehaviorProperties', entityIds, (objects) => sameArgs(objects, { behaviorId, values: plan.values }), setPropertyError);
    },
    [clientRef, editObjects, objectOf],
  );

  /**
   * One Inspector component edit — a change of its stored value, or null to
   * remove the component — of the objects that carry it (one undo step): the
   * script through `setBehaviorProperties`, everything else `setComponent`.
   * The patches are made when the command is sent, from the components as the
   * editor's earlier edits left them: two fields of one value edited in quick
   * succession both land.
   */
  const editComponent = useCallback(
    async (entityIds: readonly string[], component: string, change: ComponentChange | null) => {
      setComponentError(null);
      if (component === 'behavior') {
        if (change !== null) return; // the script's values are edited property by property (editProperty)
        await editObjects('setBehaviorProperties', entityIds, (objects) => sameArgs(objects, { behaviorId: null }), setComponentError);
        return;
      }
      await editObjects('setComponent', entityIds, (objects) => editArgs(componentEdits(objects, component, change), 'value', 'values', { component }), setComponentError);
    },
    [editObjects],
  );
  /** "+ Add component" (the descriptor's value, a preset, or the picked value) on these objects — one undo step. */
  const addComponentTo = useCallback(
    async (entityIds: readonly string[], component: string, value: Record<string, unknown>) => {
      setComponentError(null);
      if (component === 'behavior') {
        await editObjects('setBehaviorProperties', entityIds, (objects) => sameArgs(objects, { behaviorId: value['behaviorId'], values: value['values'] ?? {} }), setComponentError);
        return;
      }
      await editObjects('setComponent', entityIds, (objects) => sameArgs(objects, { component, value }), setComponentError);
    },
    [editObjects],
  );

  // "Fit to model" sizes each player's capsule, or each body that can be bumped into, to its models (one setComponent).
  const fitCapsuleToModel = useCallback(
    async (entityIds: readonly string[], component: CapsuleHolder) => {
      const fits = new Map<string, Record<string, unknown>>();
      for (const id of entityIds) {
        // A player stands upright, not turned; the others stand as they were put.
        const bounds = viewportRef.current?.modelBounds(id, component === 'characterBody') ?? null;
        const fit = bounds === null ? null : fitToModel(component, bounds);
        if (fit !== null) fits.set(id, fit);
      }
      if (fits.size === 0) {
        setComponentError({ code: 'no_model', message: 'Fit to model needs a loaded model on this object or on its children.' });
        return;
      }
      await editComponent([...fits.keys()], component, (_current, object) => fits.get(object.id) ?? null);
    },
    [editComponent, viewportRef],
  );

  /**
   * A 3D project: a collider from each object's own model, made by the
   * backend from the model file (`colliderFromModel`, the same command MCP
   * sends) — a box around it (centred where it is), a convex hull or a
   * triangle mesh from its `_COL` node(s), else its LOD0 geometry, or a
   * compound of the `_COL` node's convex parts — in the object's frame (its
   * scale applies in physics). Of several objects, those that show a model.
   */
  const colliderFromModel3D = useCallback(
    async (chosen: readonly string[], kind: 'box' | 'convex' | 'mesh' | 'compound') => {
      const entityIds = chosen.length > 1 ? chosen.filter((id) => objectOf(id)?.components['model'] !== undefined) : chosen;
      if (entityIds.length === 0) {
        setComponentError({ code: 'no_model', message: 'None of the chosen objects shows a model to make a collider from.' });
        return;
      }
      const ok = await forEachObject('colliderFromModel', entityIds, { kind });
      if (!ok) return;
      const made = kind === 'box' ? 'box around the model' : kind === 'compound' ? "one hull per part of the model's _COL node" : `${kind === 'mesh' ? 'mesh' : 'convex hull'} from the model's _COL node (else its geometry)`;
      setNotice(`Collider: ${made}${entityIds.length > 1 ? ` on ${entityIds.length} objects` : ''}`, 'info');
    },
    [forEachObject, objectOf, setNotice],
  );

  // The material names of the selected object's model file / the selected asset.
  const selectedForMaterials = entities.find((e) => e.id === selectedId) ?? null;
  const selectedModelKey = selectedForMaterials !== null ? `${selectedForMaterials.assetId ?? selectedForMaterials.instances?.assetId ?? ''}|${selectedForMaterials.piece ?? selectedForMaterials.instances?.piece ?? ''}` : '';
  useEffect(() => {
    const [assetId, piece] = selectedModelKey.split('|') as [string, string];
    const models = modelFilesRef.current;
    if (assetId === '' || models === null) {
      setSelectedSourceMaterials([]);
      return;
    }
    let live = true;
    void models.prepared(assetId).then((r) => {
      if (live) setSelectedSourceMaterials(r === null ? [] : r.materialNames(piece === '' ? null : piece));
    });
    return () => {
      live = false;
    };
  }, [modelFilesRef, selectedModelKey]);

  return {
    selectedSourceMaterials, propertyError, componentError, applyPreset, runTypedCommand, editMaterials,
    editProperty, editComponent, addComponentTo, fitCapsuleToModel, colliderFromModel3D,
  };
}

export type EntityEditing = ReturnType<typeof useEntityEditing>;
