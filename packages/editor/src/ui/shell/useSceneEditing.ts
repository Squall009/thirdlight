/**
 * The Scene view's and the hierarchy's edits: create objects (GameObject
 * menu), delete, rename, move, duplicate, copy and paste, an instance set's
 * copies, the scenes' controls, flags and tags, transforms, undo and redo.
 * Each is an ordinary command through the one client path.
 */
import { useCallback, useRef } from 'react';
import { deleteEntitiesArgs } from '../../session/delete-entities';
import { presetValue } from '../../session/descriptor-fields';
import { byScene, componentEdits, editArgs, editScenes, rootsOf, sameArgs, takenTransform, type ComponentChange } from '../../session/edit-selection';
import type { SessionClient } from '../../session/client';
import type { ProjectedEntity } from '../../session/projection';
import { withCopy, withoutCopy, type CopyTransform } from '../../session/instance-copies';
import type { DescriptorRegistry, InstanceStroke, LightComponent } from '@thirdlight/project-model';
import { NAME_MAX } from '@thirdlight/project-model/limits';
import { restingAnimation } from '../../session/sprite-sheet-edit';
import type { SceneAction } from '../Hierarchy';
import type { EntityFlag } from '../Inspector';
import { waitFor } from '../wait-for';
import type { ModelsRef } from './commands';
import { useCopyPaste, type CopyPasteDeps } from './useCopyPaste';

export interface SceneEditingDeps extends CopyPasteDeps {
  modelFilesRef: ModelsRef;
  setSelectedId: (id: string | null) => void;
  setSelectedCopy: (index: number | null) => void;
  registry: DescriptorRegistry | null;
  refreshEntities: () => void;
  /** The object new objects are made under (null: a scene's root): an open prefab's, which they join. */
  createParent: () => string | null;
}

export function useSceneEditing(deps: SceneEditingDeps) {
  const { clientRef, objectOf, viewportRef, modelFilesRef, selectedIdRef, selectionRef, setSelectedId, selectLater, setSelectedCopy, setNotice, reportFailure, registry, refreshEntities, createParent } = deps;
  // ---- toolbar actions (all delegated to the backend) ---------------------
  const newBox = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return;
    // Spawn where the camera is looking (on the 0.25 m grid) so new boxes don't stack at the origin; in a prefab, at its parent.
    const parentId = createParent();
    const focus = viewportRef.current?.focusPoint() ?? [0, 0.5, 0];
    const position = parentId !== null ? [0, 0, 0] : focus.map((v) => Math.round(v * 4) / 4);
    const select = selectLater();
    const res = await c.command(
      'createEntity',
      { kind: 'box', parentId, name: `box-${Date.now() % 10000}`, transform: { position } },
      c.projection.revision,
    );
    if (res.ok && res.createdId !== undefined) void select([res.createdId]);
  }, [clientRef, createParent, selectLater, viewportRef]);
  const del = useCallback(async () => {
    const c = clientRef.current;
    if (!c || !selectedIdRef.current) return;
    // A selected copy of an instance set is deleted from its set (the object stays).
    const copy = viewportRef.current?.getSelectedCopy() ?? null;
    if (copy !== null) {
      await editCopiesRef.current.remove(copy.entityId, copy.index);
      return;
    }
    // Every selected subtree in one deleteEntity for each scene (one undo step; a
    // child of a selected entity goes with it).
    const scenes = byScene(rootsOf(selectionRef.current.length > 0 ? selectionRef.current : [selectedIdRef.current], objectOf));
    const removed = await c.grouped(async (scope) => {
      // A refused command keeps the selection: what was deleted leaves it as the objects go, what was not stays selected.
      for (const args of scenes.flatMap((objects) => deleteEntitiesArgs(objects.map((e) => e.id)))) {
        const res = await scope.command('deleteEntity', args, scope.projection.revision);
        if (!res.ok) {
          reportFailure('Delete', res);
          return false;
        }
      }
      return true;
    });
    if (removed) setSelectedId(null);
  }, [clientRef, objectOf, reportFailure, selectedIdRef, selectionRef, setSelectedId, viewportRef]);
  const rename = useCallback(async (entityId: string, name: string) => {
    const c = clientRef.current;
    if (!c) return;
    reportFailure('Rename', await c.command('updateEntity', { entityId, name }, c.projection.revision));
  }, [clientRef, reportFailure]);

  // ---- GameObject menu: create at the point the camera looks at -----------
  // (Before the Scene view reports a focus point: [0, 0.5, 0], where a new 1 m
  // box rests on the ground plane — a unit, not a character size.)
  const createEntityAt = useCallback(
    async (what: string, args: Record<string, unknown>, position?: number[]) => {
      const c = clientRef.current;
      if (!c) return;
      const parentId = createParent();
      const focus = viewportRef.current?.focusPoint() ?? [0, 0.5, 0];
      const at = position ?? (parentId !== null ? [0, 0, 0] : focus.map((v) => Math.round(v * 4) / 4));
      const select = selectLater();
      const res = await c.command('createEntity', { parentId, transform: { position: at }, ...args }, c.projection.revision);
      if (res.ok && res.createdId !== undefined) void select([res.createdId]);
      else reportFailure(what, res);
    },
    [clientRef, createParent, reportFailure, selectLater, viewportRef],
  );
  /** An object that shows a sprite sheet: on the point it was dropped at, else where the camera looks. */
  const createSprite = useCallback(
    async (sheetId: string, at?: number[]) => {
      await clientRef.current?.catalog.ensureResources('spritesheet', [sheetId]);
      const sheet = clientRef.current?.catalog.spriteSheet(sheetId);
      const animation = sheet === undefined ? null : restingAnimation(sheet);
      const components = { sprite: { sheet: sheetId, ...(animation !== null ? { animation } : {}) } };
      return createEntityAt('Place sprite', { ...(at !== undefined ? { parentId: null } : {}), kind: 'group', name: (sheet?.name ?? sheetId).slice(0, NAME_MAX), components }, at);
    },
    [clientRef, createEntityAt],
  );
  const createEmpty = useCallback(() => createEntityAt('Create empty', { kind: 'group', name: `entity-${Date.now() % 10000}` }), [createEntityAt]);
  // The lights are the descriptor's add value and presets (one table for this menu and "+ Add component").
  const createLight = useCallback(
    (type: LightComponent['type']) => {
      const name = `${type.charAt(0).toUpperCase()}${type.slice(1)} light`;
      const light = presetValue(registry, 'light', name);
      if (light === null) return setNotice(`Create ${type} light failed: the component defaults have not arrived yet`);
      return createEntityAt(`Create ${type} light`, { kind: 'group', name, components: { light } }, type === 'directional' ? [0, 10, 0] : type === 'ambient' || type === 'hemisphere' ? [0, 0, 0] : undefined);
    },
    [createEntityAt, registry, setNotice],
  );

  const { duplicate, copy, paste, clipboardRef } = useCopyPaste(deps);
  const editRef = useRef({ duplicate, copy, paste });
  editRef.current = { duplicate, copy, paste };

  /**
   * Edit an instance set's copies — the new copy list is
   * published through the buffer route (the one `tl_instance_buffer` uses)
   * and stored with one `setComponent instances` (one undo step).
   * `inPlace`: every copy stays at its address (one moved): the set's vertex
   * paint is carried as it is, since the backend, seeing only the buffers,
   * would take the moved copy for another and drop its paint.
   */
  const editCopies = async (entityId: string, what: string, make: (floats: Float32Array) => Float32Array | string, inPlace = false): Promise<boolean> => {
    const c = clientRef.current;
    const inst = c?.projection.getEntity(entityId)?.instances;
    if (!c || inst === undefined) return false;
    const floats = viewportRef.current?.instanceBuffer(inst.buffer) ?? (await c.instanceBufferBytes(inst.buffer).catch(() => null));
    if (floats === null) {
      setNotice(`${what} failed: the copies are not loaded yet`);
      return false;
    }
    const next = make(floats);
    if (typeof next === 'string') {
      setNotice(`${what}: ${next}`);
      return false;
    }
    const published = await c.publishInstanceBuffer(next);
    if (!published.ok) {
      setNotice(`${what} failed: ${published.error.message}`);
      return false;
    }
    const paint = inPlace ? (c.projection.getEntity(entityId)?.components['instances'] as { paint?: unknown } | undefined)?.paint : undefined;
    const r = await c.setComponent(entityId, 'instances', { buffer: published.digest, count: published.count, ...(paint !== undefined ? { paint } : {}) }, c.projection.revision);
    if (!r.ok && (r.response as { code?: string }).code === 'no_change') return true;
    reportFailure(what, r);
    return r.ok;
  };
  const editCopiesRef = useRef({
    transform: async (_e: string, _i: number, _t: CopyTransform): Promise<void> => undefined,
    paint: async (_e: string, _s: InstanceStroke): Promise<boolean> => false,
    remove: async (_e: string, _i: number): Promise<void> => undefined,
  });
  editCopiesRef.current = {
    transform: async (entityId, index, t) => {
      await editCopies(entityId, 'Move copy', (f) => withCopy(f, index, t), true);
    },
    // One instance-brush stroke: one paintInstances (the backend makes the copies; one undo step).
    paint: async (entityId, stroke) => {
      const c = clientRef.current;
      if (!c) return false;
      const r = await c.command('paintInstances', { entityId, ...stroke }, c.projection.revision);
      if (!r.ok && (r.response as { code?: string }).code === 'no_change') {
        setNotice(stroke.mode === 'erase' ? 'Erase: no copies under the stroke' : 'Paint: no place under the stroke takes a copy (nothing that collides there, or copies already within the spacing)');
        return true;
      }
      reportFailure(stroke.mode === 'erase' ? 'Erase' : 'Paint', r);
      return r.ok;
    },
    remove: async (entityId, index) => {
      const ok = await editCopies(entityId, 'Delete copy', (f) => withoutCopy(f, index) ?? 'an instance set keeps at least one copy (delete the object instead)');
      if (ok) {
        viewportRef.current?.setSelectedCopy(null);
        setSelectedCopy(null);
      }
    },
  };

  /** File entities (with their subtrees) under a parent, before a sibling or at the end — in another scene when one is named. */
  const move = useCallback(async (entityIds: string[], parentId: string | null, beforeId: string | null, sceneId?: string) => {
    const c = clientRef.current;
    if (!c || entityIds.length === 0) return;
    const res = await c.command('moveEntities', { entityIds, parentId, ...(beforeId !== null ? { beforeId } : {}), ...(sceneId !== undefined ? { sceneId } : {}) }, c.projection.revision);
    // Dropping something where it already is changes nothing; not an error.
    if (!res.ok && (res.response as { code?: string }).code === 'no_change') return;
    reportFailure('Move', res);
  }, [clientRef, reportFailure]);
  /** The scene controls (headers, new/open) — index ops are commands, open/active are local. */
  const sceneAction = useCallback(async (action: SceneAction) => {
    const c = clientRef.current;
    if (!c) return;
    switch (action.kind) {
      case 'activate':
        c.setActiveScene(action.sceneId);
        return;
      case 'open':
        c.setSceneOpen(action.sceneId, true);
        return;
      case 'close':
        c.setSceneOpen(action.sceneId, false);
        return;
      case 'create': {
        const taken = new Set(c.projection.scenes.map((r) => r.name));
        let n = c.projection.scenes.length + 1;
        while (taken.has(`Scene ${n}`)) n += 1;
        const before = new Set(c.projection.scenes.map((r) => r.sceneId));
        // A new scene starts from the engine defaults, or copies the look of the scene chosen beside "+ Scene".
        const res = await c.command('createScene', { name: `Scene ${n}`, ...(action.environmentFrom !== undefined ? { environmentFrom: action.environmentFrom } : {}) }, c.projection.revision);
        reportFailure('New scene', res);
        if (res.ok) {
          // The index arrives with mutation.applied; activate the new scene once it is there.
          const created = await waitFor(() => c.projection.scenes.find((r) => !before.has(r.sceneId))?.sceneId ?? null);
          if (created !== null) c.setActiveScene(created);
        }
        return;
      }
      case 'rename':
        reportFailure('Rename scene', await c.command('renameScene', { sceneId: action.sceneId, name: action.name }, c.projection.revision));
        return;
      case 'delete':
        reportFailure('Delete scene', await c.command('deleteScene', { sceneId: action.sceneId }, c.projection.revision));
        return;
      case 'toggleStart': {
        const start = c.projection.startScenes;
        const next = start.includes(action.sceneId) ? start.filter((id) => id !== action.sceneId) : [...start, action.sceneId];
        if (next.length === 0) {
          setNotice('The game needs at least one start scene.');
          return;
        }
        reportFailure('Start scenes', await c.command('setStartScenes', { sceneIds: next }, c.projection.revision));
        return;
      }
    }
  }, [clientRef, reportFailure, setNotice]);
  /** One edit of these objects as one undo step, a command for each scene they are in (`argsFor`: null for nothing to change). */
  const editObjects = useCallback(async (what: string, op: string, entityIds: readonly string[], argsFor: (objects: ProjectedEntity[]) => Record<string, unknown> | null): Promise<boolean> => {
    const c = clientRef.current;
    if (!c) return false;
    return editScenes<SessionClient>(c, objectOf, entityIds, argsFor, async (scope, args) => {
      const res = await scope.command(op, args, scope.projection.revision);
      reportFailure(what, res);
      return res.ok;
    });
  }, [clientRef, objectOf, reportFailure]);
  /** Put a tag on these objects, or take it off; their other tags stay. */
  const setTag = useCallback(
    (entityIds: readonly string[], name: string, on: boolean) => editObjects('Set tags', 'updateEntity', entityIds, (objects) => sameArgs(objects, { [on ? 'addTags' : 'removeTags']: [name] })),
    [editObjects],
  );
  /** Set one hierarchy flag (active / locked / static) on these objects. */
  const setFlag = useCallback((entityIds: readonly string[], flag: EntityFlag, value: boolean) => editObjects(`Set ${flag}`, 'updateEntity', entityIds, (objects) => sameArgs(objects, { [flag]: value })), [editObjects]);
  /** GameObject → Folder: inside the selected folder, else at the root. */
  const createFolder = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return;
    const sel = selectedIdRef.current !== null ? c.projection.getEntity(selectedIdRef.current) : undefined;
    const parentId = sel?.kind === 'folder' ? sel.id : null;
    const select = selectLater();
    const res = await c.command('createEntity', { kind: 'folder', name: 'Folder', parentId }, c.projection.revision);
    if (res.ok && res.createdId !== undefined) void select([res.createdId]);
    else reportFailure('Create folder', res);
  }, [clientRef, reportFailure, selectedIdRef, selectLater]);
  /**
   * A typed transform value of these objects; each patch is made when the command is sent, from the transform the
   * editor's earlier edits left. Of several, the ones that may not turn or scale so are left out (one alone is told why).
   */
  const editTransform = useCallback(async (entityIds: readonly string[], change: ComponentChange) => {
    const taken: ComponentChange = (current, object) => {
      const patch = change(current, object);
      return patch === null || entityIds.length < 2 ? patch : takenTransform(patch, object);
    };
    if (!(await editObjects('Transform edit', 'setTransform', entityIds, (objects) => editArgs(componentEdits(objects, 'transform', taken), 'transform', 'transforms')))) refreshEntities();
  }, [editObjects, refreshEntities]);
  const undo = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return;
    await c.command('undo', {}, c.projection.revision);
  }, [clientRef]);
  const redo = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return;
    await c.command('redo', {}, c.projection.revision);
  }, [clientRef]);

  return {
    newBox, del, rename, createEntityAt, createSprite, createEmpty, createLight, duplicate, clipboardRef, copy, paste, editRef, editCopiesRef,
    move, sceneAction, setTag, setFlag, createFolder, editTransform, undo, redo,
  };
}

export type SceneEditing = ReturnType<typeof useSceneEditing>;
