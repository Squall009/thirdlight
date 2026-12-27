/**
 * What the project window does to its items besides moving them: make a new
 * one of a kind in the folder shown (Unity's Create menu, Godot's "New
 * Resource"), rename one, delete one or many (with folders), make a prefab's
 * variant. Each is one command through the session client (the one mutation
 * path) and one undo; each resolves to the refusal's message, or null.
 *
 * A new item gets an id no item of its kind has (looked up in the project
 * index, which holds every item; the editor holds only what it has read), is
 * shown in the Inspector, and opens in its editor where it has one.
 *
 * Browser-only (React).
 */
import { useCallback, useMemo, useState, type Dispatch } from 'react';
import type { DeleteResourcesChange } from '@thirdlight/commands';
import type { MaterialDef } from '@thirdlight/project-model';
import { DIALOGUE_LIMITS, NAME_MAX, RESOURCE_KIND_TABLE, SCRIPT_LIBRARY_LIMITS, TIMELINE_LIMITS, UI_LIMITS } from '@thirdlight/project-model/limits';
import { defaultTrimSheet } from '@thirdlight/project-model/trim-sheet';
import { materialBadges } from '@thirdlight/project-model/voxel-materials';
import { resolveMaterialInstancesLike, type MaterialDefLike } from '@thirdlight/three-adapter';

import { reimportArgs, type AssetUpdateView, type ReimportSettings } from '../../session/asset-reimport';
import type { WorkspaceAction } from '../../session/editor-window';
import { biomeGroundOptions, newBiome } from '../../session/biome-edits';
import { newEffect } from '../../session/effect-edit';
import { materialDefault } from '../../session/material-defaults';
import { newMaterialGraph, templateMaterial } from '../../session/material-graph';
import { docKeysOfItem, documentOfItem, freeItemId, goneIn, isAssetKind, itemKey, takenOut, type ProjectItem, type ProjectSelection } from '../../session/project-items';
import { newLibraryFiles } from '../../session/script-sources';
import { newSpriteSheet } from '../../session/sprite-sheet-edit';
import { newUiDocument, newUiTheme } from '../../session/ui-edit';
import { modelMotions, newAnimatorController, spriteMotions, type ClipInfo } from '../animator/parts';
import { newTimeline } from '../timeline/TimelineDocument';
import { MODEL_KINDS, SPRITE_SHEET_KINDS } from '../catalog/RefPicker';
import { refusal, type ClientRef } from '../shell/commands';
import type { ProjectContent } from '../shell/useProjectContent';

/** One entry of the Create menu: what it makes, the name it suggests, the submenu it sits in. */
export interface CreateKind {
  readonly key: string;
  readonly label: string;
  readonly defaultName: string;
  /** The submenu (Graph material, Graph), or none. */
  readonly group?: string;
  /** Made at once, with no name to give (engine content added as it ships). */
  readonly immediate?: boolean;
}

/** What a new graph material starts from: an empty PBR output or a shader type's built-in template (the same look). */
export const GRAPH_MATERIAL_TEMPLATES: readonly { value: string; label: string }[] = [
  { value: '', label: 'Empty (PBR output)' },
  { value: 'standard', label: 'Standard' },
  { value: 'foliage', label: 'Foliage wind' },
  { value: 'kit', label: 'Atlas surface' },
  { value: 'unlit', label: 'Unlit' },
  { value: 'water', label: 'Water' },
  // For a spline's water mesh: two-phase flow along it, foam at its banks and in the shallows, soft shores.
  { value: 'river', label: 'River (spline water)' },
  // Four PBR layers from texture arrays, mixed by vertex colours / painted terrain through a Height blend.
  { value: 'layers', label: 'Height-blended layers (painted terrain)' },
];

/** A name longer than its kind's model accepts is cut here (each bound is the model's own). */
function nameMaxOf(kind: string): number {
  switch (kind) {
    case 'dialogue':
      return DIALOGUE_LIMITS.nameChars;
    case 'ui':
    case 'uitheme':
      return UI_LIMITS.nameChars;
    case 'library':
      return SCRIPT_LIBRARY_LIMITS.nameChars;
    case 'timeline':
      return TIMELINE_LIMITS.nameChars;
    default:
      return NAME_MAX;
  }
}

/** Each resource kind's delete command (its id goes under the kind's id key). */
const DELETE_OP: Readonly<Record<string, string>> = {
  material: 'deleteMaterial',
  prefab: 'deletePrefab',
  behavior: 'deleteBehavior',
  animator: 'deleteAnimator',
  graph: 'deleteGraph',
  effect: 'deleteEffect',
  library: 'deleteScriptLibrary',
  ui: 'deleteUiDocument',
  uitheme: 'deleteUiTheme',
  dialogue: 'deleteDialogue',
  timeline: 'deleteTimeline',
  dressing: 'deleteDressing',
  biome: 'deleteBiome',
  spritesheet: 'deleteSpriteSheet',
};

export interface ItemActionsDeps {
  clientRef: ClientRef;
  content: Pick<ProjectContent, 'materials' | 'graphs' | 'graphKinds' | 'animators' | 'timelines' | 'uiDocuments' | 'uiThemes' | 'biomes'>;
  workspaceDispatch: Dispatch<WorkspaceAction>;
  /** Show an item in the Inspector. */
  inspect: (item: ProjectItem) => void;
  /** Open a document in the editor window. */
  openDocument: (kind: string, id: string) => void;
  /** Items are gone (deleted): whatever showed one of them lets go. */
  onDeleted: (isGone: (item: ProjectItem) => boolean) => void;
  /** What is chosen in the project window: an asset, and the item the Inspector shows (a new animator controller plays the clips or animations of the model or sheet among them). */
  chosen: { readonly asset: { readonly current: string | null }; readonly item: ProjectItem | null };
  clipsOf: (assetId: string) => Promise<ClipInfo[]>;
}

/** What a delete took out, or why it was refused. */
export type DeleteAnswer = { ok: true; change: DeleteResourcesChange } | { ok: false; message: string };

export interface ItemActions {
  /** The Create menu's entries, in menu order. */
  readonly createKinds: readonly CreateKind[];
  create(key: string, name: string): Promise<string | null>;
  canRename(kind: string): boolean;
  rename(item: ProjectItem, name: string): Promise<string | null>;
  canDelete(kind: string): boolean;
  /** Delete one item (a model with what its import made for it). */
  remove(item: ProjectItem): Promise<DeleteAnswer>;
  /** Delete many items, and folders with everything in them: one command and one undo. What something else still uses stays, named in the change. */
  removeAll(sel: ProjectSelection): Promise<DeleteAnswer>;
  /** Import many assets' files again, folders with everything in them, with these settings from now on: one command and one undo. What could not be done is named in the report. */
  importAgain(sel: ProjectSelection, settings: ReimportSettings): Promise<{ ok: true; report: AssetUpdateView } | { ok: false; message: string }>;
  /** The last refused delete (the Inspector shows it under the item). */
  readonly deleteError: { item: ProjectItem; message: string } | null;
  /** A prefab's variant: a new prefab made of one copy of it, shown in the Inspector after. */
  createVariant(basePrefabId: string): Promise<string | null>;
  /** An item's badges (a material's: what it can be used for, `materialBadges`; none for other kinds). */
  badges(kind: string, id: string): readonly string[];
}

export function useItemActions(deps: ItemActionsDeps): ItemActions {
  const { clientRef, content, workspaceDispatch, inspect, openDocument, onDeleted, clipsOf } = deps;
  const chosenAsset = deps.chosen.asset;
  const chosenSheet = deps.chosen.item?.kind === 'spritesheet' ? deps.chosen.item.id : null;
  const { materials, graphs, graphKinds, animators, timelines, uiDocuments, uiThemes, biomes } = content;
  const [deleteError, setDeleteError] = useState<ItemActions['deleteError']>(null);

  // Standalone graph kinds (a kind owned by another document, the animator's, is made there).
  const createKinds = useMemo<CreateKind[]>(() => {
    const graphKindIds = Object.keys(graphKinds).filter((k) => graphKinds[k]!.owner === undefined);
    return [
      { key: 'material', label: 'Material', defaultName: 'New material' },
      { key: 'trim-material', label: 'Trim sheet material', defaultName: 'New trim sheet' },
      ...GRAPH_MATERIAL_TEMPLATES.map((t) => ({ key: `graph-material:${t.value}`, label: t.label, defaultName: t.value === '' ? 'New graph material' : `New ${t.label.toLowerCase()} material`, group: 'Graph material' })),
      { key: 'animator', label: 'Animator controller', defaultName: 'New animator' },
      { key: 'animator-locomotion', label: 'Animator controller: character locomotion', defaultName: 'Character locomotion' },
      { key: 'animator-sprite', label: 'Animator controller of a sprite', defaultName: 'New sprite animator' },
      { key: 'animator-sprite-locomotion', label: 'Animator controller of a sprite: character locomotion', defaultName: 'Sprite locomotion' },
      ...graphKindIds.map((k) => ({ key: `graph:${k}`, label: graphKinds[k]!.label, defaultName: `New ${graphKinds[k]!.label.toLowerCase()}`, group: 'Graph' })),
      { key: 'spritesheet', label: 'Sprite sheet', defaultName: 'New sprite sheet' },
      { key: 'effect', label: 'Effect', defaultName: 'New effect' },
      { key: 'dialogue', label: 'Dialogue', defaultName: 'New conversation' },
      { key: 'timeline', label: 'Timeline', defaultName: 'New timeline' },
      { key: 'library', label: 'Script library', defaultName: 'New library' },
      { key: 'ui', label: 'UI document', defaultName: 'New UI document' },
      { key: 'uitheme', label: 'UI theme', defaultName: 'New UI theme' },
      { key: 'biome', label: 'Biome', defaultName: 'New biome' },
      // The engine's ready-made packs: their materials, models, dressings, effects, scripts and prefabs become the project's own items.
      { key: 'pack:basic-kit', label: 'Basic Kit (ready-made)', defaultName: 'Basic Kit', immediate: true },
      { key: 'pack:breakable-concrete', label: 'Breakable Concrete: a voxel wall that breaks in layers (ready-made)', defaultName: 'Breakable Concrete', immediate: true },
      { key: 'pack:flocks', label: 'Flocks: birds and fish (ready-made)', defaultName: 'Flocks', immediate: true },
      { key: 'pack:guards', label: 'Guards: opponents and allies who fight from cover (ready-made)', defaultName: 'Guards', immediate: true },
      { key: 'pack:townspeople', label: 'Townspeople: people with a day of their own (ready-made)', defaultName: 'Townspeople', immediate: true },
    ];
  }, [graphKinds]);

  const create = useCallback(
    async (key: string, rawName: string): Promise<string | null> => {
      const c = clientRef.current;
      if (c === null) return 'not connected';
      const [head, arg = ''] = key.includes(':') ? [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)] : [key, ''];
      if (head === 'pack') {
        const added = await c.addPack(arg);
        if (!added.ok) return added.error.message;
        return null;
      }
      const kind = head === 'graph-material' || head === 'trim-material' ? 'material' : head.startsWith('animator-') ? 'animator' : head;
      const name = rawName.trim().slice(0, nameMaxOf(kind));
      if (name === '') return 'give it a name';
      const id = await freeItemId(name, kind, (ids) => c.catalog.taken(ids, [kind]));
      const run = async (op: string, args: Record<string, unknown>): Promise<string | null> => refusal(await c.command(op, args, c.projection.revision));
      let err: string | null;
      let made: MaterialDef | null = null;
      switch (head) {
        case 'material':
          // From a default of the New material dialog (`material:<key>`; none: the standard one).
          made = materialDefault(arg).make(id, name);
          err = await run('setMaterial', { material: made });
          break;
        case 'trim-material':
          // One sheet in the engine's starter layout (equal rows); its textures and rows are set in the Inspector. Its
          // colour is stored: white, the sheet as it is.
          err = await run('setMaterial', { material: { materialId: id, name, shader: 'trim', params: { color: '#ffffff' }, textures: {}, trim: defaultTrimSheet() } satisfies MaterialDef });
          break;
        case 'graph-material':
          err = await run('setMaterial', { material: arg === '' ? ({ materialId: id, name, shader: 'standard', params: {}, textures: {}, graph: newMaterialGraph() } satisfies MaterialDef) : templateMaterial(arg, id, name) });
          break;
        case 'animator':
        case 'animator-locomotion': {
          // The model chosen in the project window, else the project's first.
          const asset = chosenAsset.current;
          const model = (asset !== null && c.content.getAsset(asset)?.kind === 'model' ? asset : null) ?? (await c.catalog.page({ kinds: MODEL_KINDS }, 0, 1)).entries[0]?.id ?? null;
          if (model === null) return 'import a model with animation clips first';
          const made = newAnimatorController(head === 'animator-locomotion', id, name, modelMotions(model, await clipsOf(model)));
          if (typeof made === 'string') return made;
          err = await run('setAnimator', { controller: made });
          break;
        }
        case 'animator-sprite':
        case 'animator-sprite-locomotion': {
          // The sheet chosen in the project window, else the project's first.
          const sheetId = chosenSheet ?? (await c.catalog.page({ kinds: SPRITE_SHEET_KINDS }, 0, 1)).entries[0]?.id ?? null;
          if (sheetId !== null) await c.catalog.ensureResources('spritesheet', [sheetId]);
          const sheet = sheetId === null ? undefined : c.catalog.spriteSheet(sheetId);
          if (sheet === undefined) return 'make a sprite sheet with animations first';
          const made = newAnimatorController(head === 'animator-sprite-locomotion', id, name, spriteMotions(sheet));
          if (typeof made === 'string') return made;
          err = await run('setAnimator', { controller: made });
          break;
        }
        case 'graph':
          if (graphKinds[arg] === undefined) return `no graph kind ${arg}`;
          err = await run('setGraph', { graph: { graphId: id, kind: arg, name, graph: { nodes: [], edges: [] } } });
          break;
        case 'spritesheet': {
          // The image chosen in the project window is its first page; without one its tab asks for it.
          const asset = chosenAsset.current;
          err = await run('setSpriteSheet', { sheet: newSpriteSheet(id, name, asset !== null && c.content.getAsset(asset)?.kind === 'texture' ? asset : null) });
          break;
        }
        case 'effect':
          err = await run('setEffect', { effect: newEffect(id, name) });
          break;
        case 'dialogue':
          err = await run('setDialogue', { dialogue: { dialogueId: id, name } });
          break;
        case 'timeline':
          err = await run('setTimeline', { timeline: newTimeline(id, name) });
          break;
        case 'library':
          err = await run('setScriptLibrary', { libraryId: id, name, files: newLibraryFiles(id) });
          break;
        case 'ui':
          err = await run('setUiDocument', { document: newUiDocument(id, name) });
          break;
        case 'uitheme':
          err = await run('setUiTheme', { theme: newUiTheme(id, name) });
          break;
        case 'biome': {
          // Its fallback: the project's first ground material (a biome gives one everywhere until it has rules).
          const ground = biomeGroundOptions(materials)[0];
          if (ground === undefined) return 'make a terrain material first: a biome gives the ground one';
          err = await run('setBiome', { biome: newBiome(id, name, ground.id) });
          break;
        }
        default:
          return `nothing to create for ${key}`;
      }
      if (err !== null) return err;
      const item = { kind, id };
      inspect(item);
      // A shader material is edited in the Inspector; everything else (a graph material too) opens in its editor.
      const doc = documentOfItem(item);
      if (doc !== null && (head !== 'material' || made?.graph !== undefined)) openDocument(doc.kind, doc.id);
      return null;
    },
    [clientRef, graphKinds, materials, chosenAsset, chosenSheet, clipsOf, inspect, openDocument],
  );

  const renameArgs = useCallback(
    (item: ProjectItem, name: string): [string, Record<string, unknown>] | null => {
      const { kind, id } = item;
      const one = <T>(list: readonly T[], key: keyof T): T | undefined => list.find((x) => x[key] === id);
      switch (kind) {
        case 'material': {
          const m = one(materials, 'materialId');
          return m === undefined ? null : ['setMaterial', { material: { ...m, name } }];
        }
        case 'graph': {
          const g = one(graphs, 'graphId');
          return g === undefined ? null : ['setGraph', { graph: { ...g, name } }];
        }
        case 'animator': {
          const a = one(animators, 'controllerId');
          return a === undefined ? null : ['setAnimator', { controller: { ...a, name } }];
        }
        case 'timeline': {
          const t = one(timelines, 'timelineId');
          return t === undefined ? null : ['setTimeline', { timeline: { ...t, name } }];
        }
        case 'ui': {
          const d = one(uiDocuments, 'uiDocumentId');
          return d === undefined ? null : ['setUiDocument', { document: { ...d, name } }];
        }
        case 'uitheme': {
          const t = one(uiThemes, 'uiThemeId');
          return t === undefined ? null : ['setUiTheme', { theme: { ...t, name } }];
        }
        case 'effect':
          return ['renameEffect', { effectId: id, name }];
        case 'dialogue':
          return ['setDialogue', { dialogue: { dialogueId: id, name } }];
        case 'library':
          return ['setScriptLibrary', { libraryId: id, name }];
        case 'prefab':
          return ['updatePrefab', { prefabId: id, displayName: name }];
        case 'spritesheet':
          return ['editSpriteSheet', { sheetId: id, name }];
        case 'biome': {
          const b = one(biomes, 'biomeId');
          return b === undefined ? null : ['setBiome', { biome: { ...b, name } }];
        }
        default:
          return null;
      }
    },
    [materials, graphs, animators, timelines, uiDocuments, uiThemes, biomes],
  );
  const canRename = useCallback((kind: string) => ['material', 'graph', 'animator', 'timeline', 'ui', 'uitheme', 'effect', 'dialogue', 'library', 'prefab', 'biome', 'spritesheet'].includes(kind), []);
  const rename = useCallback(
    async (item: ProjectItem, rawName: string): Promise<string | null> => {
      const c = clientRef.current;
      if (c === null) return 'not connected';
      const name = rawName.trim().slice(0, nameMaxOf(item.kind));
      if (name === '') return 'give it a name';
      const sent = renameArgs(item, name);
      if (sent === null) return `${item.kind} ${item.id} cannot be renamed here`;
      return refusal(await c.command(sent[0], sent[1], c.projection.revision));
    },
    [clientRef, renameArgs],
  );

    // `asset`: an asset whose kind is not known yet (the Inspector shows one an import just brought).
  const assetItem = (kind: string): boolean => kind === 'asset' || isAssetKind(kind);
  const canDelete = useCallback((kind: string) => assetItem(kind) || DELETE_OP[kind] !== undefined, []);
  /** The tabs of what a delete took out close, and whatever shows one of those items lets go. */
  const letGo = useCallback(
    (change: DeleteResourcesChange): DeleteAnswer => {
      workspaceDispatch({ type: 'closeAll', keys: change.removed.flatMap((r) => r.ids.flatMap((id) => docKeysOfItem({ kind: r.kind, id }))) });
      onDeleted(goneIn(change).item);
      return { ok: true, change };
    },
    [workspaceDispatch, onDeleted],
  );
  const remove = useCallback(
    async (item: ProjectItem): Promise<DeleteAnswer> => {
      const c = clientRef.current;
      if (c === null) return { ok: false, message: 'not connected' };
      const op = assetItem(item.kind) ? 'deleteAsset' : DELETE_OP[item.kind];
      const idKey = assetItem(item.kind) ? 'assetId' : RESOURCE_KIND_TABLE.find((k) => k.kind === item.kind)?.idKey;
      if (op === undefined || idKey === undefined) return { ok: false, message: `${item.kind} items are not deleted here` };
      // The backend refuses while anything still uses it, naming the uses; one undo brings it back.
      const res = await c.command(op, { [idKey]: item.id }, c.projection.revision);
      const err = refusal(res);
      setDeleteError(err === null ? null : { item, message: err });
      return res.ok ? letGo(takenOut(item, res.change as { type: string })) : { ok: false, message: err ?? 'the delete was refused' };
    },
    [clientRef, letGo],
  );
  const removeAll = useCallback(
    async ({ items, folders }: ProjectSelection): Promise<DeleteAnswer> => {
      const c = clientRef.current;
      if (c === null) return { ok: false, message: 'not connected' };
      const args = { ...(items.length > 0 ? { items: items.map((i) => ({ kind: i.kind, id: i.id })) } : {}), ...(folders.length > 0 ? { folders: [...folders] } : {}) };
      const res = await c.command('deleteResources', args, c.projection.revision);
      return res.ok ? letGo(res.change as DeleteResourcesChange) : { ok: false, message: refusal(res) ?? 'the delete was refused' };
    },
    [clientRef, letGo],
  );

  const importAgain = useCallback(
    async (sel: ProjectSelection, settings: ReimportSettings): Promise<{ ok: true; report: AssetUpdateView } | { ok: false; message: string }> => {
      const c = clientRef.current;
      if (c === null) return { ok: false, message: 'not connected' };
      const res = await c.command('updateAssets', reimportArgs(sel, settings), c.projection.revision);
      // With nothing to do, or nothing that could be done, the command is refused and the report says which.
      const report = res.ok ? res.assetUpdate : res.response.assetUpdate;
      return report !== undefined ? { ok: true, report } : { ok: false, message: refusal(res) ?? 'the files were not imported again' };
    },
    [clientRef],
  );

  const createVariant = useCallback(
    async (basePrefabId: string): Promise<string | null> => {
      const c = clientRef.current;
      if (c === null) return 'not connected';
      await c.catalog.ensurePrefabs([basePrefabId]);
      const baseName = c.prefabs.getDefinition(basePrefabId)?.displayName ?? basePrefabId;
      const displayName = `${baseName} Variant`.slice(0, NAME_MAX);
      const prefabId = await freeItemId(displayName, 'prefab', (ids) => c.catalog.taken(ids, ['prefab']));
      const err = refusal(await c.command('createPrefabVariant', { basePrefabId, prefabId, displayName }, c.projection.revision));
      if (err === null) inspect({ kind: 'prefab', id: prefabId });
      return err;
    },
    [clientRef, inspect],
  );

  // A material's badges from its record as it draws (an instance has its chain's graph and voxel use).
  const badgeMap = useMemo(() => new Map(resolveMaterialInstancesLike(materials as unknown as MaterialDefLike[]).map((m) => [m.materialId, materialBadges(m as unknown as MaterialDef)] as const)), [materials]);
  const badges = useCallback((kind: string, id: string): readonly string[] => (kind === 'material' ? (badgeMap.get(id) ?? []) : []), [badgeMap]);

  return useMemo(() => ({ createKinds, create, canRename, rename, canDelete, remove, removeAll, importAgain, deleteError, createVariant, badges }), [createKinds, create, canRename, rename, canDelete, remove, removeAll, importAgain, deleteError, createVariant, badges]);
}
