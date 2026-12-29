/**
 * The one Inspector — on the default view's right dock, or on the right of
 * the editor window while that shows, or in the prefab editor's column while
 * that shows (moved there, never a second copy). With a graph-like document in front
 * (an Animator controller, a visual script, a graph, a conversation, an
 * effect, a graph material) it shows that document's selection; with an
 * item chosen in the project window since the last selection, that item
 * (ui/project/ItemInspector.tsx); otherwise the selected object
 * (EntityInspector, with the button of the editor that edits it), and the running Play's
 * script values for it.
 */
import { useCallback, useMemo, type JSX, type RefObject } from 'react';
import type { ModelFiles } from '../../viewport/model-files';
import type { ProjectedEntity } from '../../session/projection';
import { effectiveFlagsOf } from '../../session/hierarchy';
import { deepEqual } from '../../session/descriptor-fields';
import { withEntry } from '../../session/edit-selection';
import { carriers, drawnShape, selectionAddEntries, slotHolders } from '../../session/selection-fields';
import type { FieldContext } from '../DescriptorFields';
import { Inspector } from '../Inspector';
import { indexKindsOfAssetField } from '../catalog/RefPicker';
import { MaterialMappingEditor } from '../material/MaterialInspector';
import { AnimatorInspector } from '../animator/AnimatorInspector';
import { PlayDebugView } from '../PlayDebugView';
import { GraphInspector } from '../../graph/GraphInspector';
import type { ScatterRule } from '@thirdlight/runtime';
import { ScatterRulesEditor } from '../rules/ScatterRuleCards';
import { effectPortContext, shownSystem } from '../effect/EffectDocument';
import { functionName as scriptFunctionName } from '../../session/visual-debug';
import { behaviorPortContext } from '../../session/behavior-graph';
import { materialPortContext } from '../../session/material-graph';
import { SURFACE_PRESET_NAMES } from '@thirdlight/project-model/limits';
import type { SurfacePresetName } from '@thirdlight/project-model';
import { modelLevelSwitchDistances } from '@thirdlight/project-model/model-levels';
import type { GizmoMode } from '../../viewport/viewport';
import type { TileThumbnails } from '../../viewport/thumbnails';
import { InstanceBrushPanel, type useInstanceBrush } from '../instances/InstanceBrush';
import { ItemInspector } from '../project/ItemInspector';
import { DressingHostContext, type DressingHost } from '../material/DressingCard';
import { HeldVoxelIdsContext } from '../material/MaterialVoxelSection';
import { freeItemId } from '../../session/project-items';
import { VoxelBakeStatus, type FineBakeState } from '../VoxelBakeStatus';
import { NewVoxelWorld } from '../NewVoxelWorld';
import { CityImport } from '../CityImport';
import { HeightmapImport } from '../HeightmapImport';
import type { HeightmapHost } from '../../session/heightmap-import';
import type { CityHost } from '../../session/city-import';
import { VoxelWorldNames } from '../VoxelWorldNames';
import type { WorldNamesHost } from '../../session/voxel-world-names';
import type { NewWorldHost } from '../../session/voxel-world-create';
import type { ItemActions } from '../project/useItemActions';
import type { ProjectItem } from '../../session/project-items';
import { assetPlacementAvailable } from '../../session/placement';
import { ModelAssetOptions } from '../ModelAssetOptions';
import type { CuePreview } from './useCuePreview';
import type { AssetsWindow } from './useAssetsWindow';
import type { AssetActions } from './useAssetActions';
import type { PrefabAuthoring } from './usePrefabAuthoring';
import { usePrefabCopy } from './usePrefabCopy';
import type { ClientRef, ReportFailure, SetNotice, ViewportRef } from './commands';
import type { ProjectContent } from './useProjectContent';
import type { ProjectSettings } from './useProjectSettings';
import type { DocumentState } from '../workspace/useDocumentState';
import type { DocumentCommands } from '../workspace/useDocumentCommands';
import type { AnimatorTools } from './useAnimatorTools';
import type { PlaySession } from './usePlaySession';
import type { SceneEditing } from './useSceneEditing';
import type { EntityEditing } from './useEntityEditing';
import { StructureFields } from '../structure/StructureFields';
import { WaterBodyFields } from '../water/WaterBodyFields';
import { WorldWaterFields } from '../water/WorldWaterFields';
import { FogBodyFields } from '../fog/FogBodyFields';
import { fogBodyBoxes, fogBodyLatticeText } from '../../session/fog-body-box';
import { SplineVoxelFields } from '../spline/SplineVoxelFields';
import { StudioSection } from '../studio/StudioSection';
import type { WaterBodyValue } from './useWaterTools';
import type { FogBodyValue } from './useFogBodyTools';
import type { StructureTools } from './useStructureTools';
import type { StructureValue } from '../../session/structure-shape';

export interface InspectorDockProps {
  width: number;
  /** Where the one Inspector stands: the default view's right dock, the editor window's right side, or the prefab editor's column. */
  placement: 'dock' | 'window' | 'edit';
  clientRef: ClientRef;
  viewportRef: ViewportRef;
  content: ProjectContent;
  settings: ProjectSettings;
  docState: DocumentState;
  docCmds: DocumentCommands;
  animator: AnimatorTools;
  entity: EntityEditing;
  scene: SceneEditing;
  play: PlaySession;
  entities: ProjectedEntity[];
  selected: ProjectedEntity | null;
  /** Every chosen object, the selected one first (an edit goes to all of them). */
  chosen: readonly ProjectedEntity[];
  hierarchyFlags: ReturnType<typeof effectiveFlagsOf>;
  fieldContext: FieldContext;
  gizmoMode: GizmoMode;
  setGizmoMode: (mode: GizmoMode) => void;
  instanceChunks: Record<string, number>;
  selectedCopy: number | null;
  setSelectedCopy: (index: number | null) => void;
  instanceBrush: ReturnType<typeof useInstanceBrush>;
  reportFailure: ReportFailure;
  setNotice: SetNotice;
  /** An item chosen in the project window after the last selection (shown instead of the selection). */
  inspectedItem: ProjectItem | null;
  /** Show an item in the Inspector (a new material instance). */
  inspect: (item: ProjectItem) => void;
  /** Open a document in the editor window. */
  openDocument: (kind: string, id: string) => void;
  items: ItemActions;
  cue: CuePreview;
  assets: AssetsWindow;
  assetActions: AssetActions;
  prefab: PrefabAuthoring;
  /** Open a prefab in the prefab editor. */
  openPrefab: (prefabId: string) => void;
  tileThumbnails: TileThumbnails | null;
  /** Select one object (a block layer chosen in its tools). */
  select: (id: string) => void;
  /** The Scene view is in front (a block layer's tools are armed only then). */
  sceneInFront: boolean;
  /** The selection's edit mode: its button's label and what opens it (null: none). */
  editMode: { label: string; enter: () => void; skips?: Readonly<Record<string, readonly string[]>>; also?: { label: string; enter: () => void } } | null;
  /** The structure editor's commands and reports (a structure's section is drawn from them). */
  structure: StructureTools;
  /** The editor's model files: the Dressing card lists a model file's pieces from them. */
  modelFilesRef: RefObject<ModelFiles | null>;
}

/** What the fog body section says of where a body writes (null: it has no place). */
function fogBodyLatticeOf(entities: readonly ProjectedEntity[], id: string): { writes: string; moves: string } | null {
  const box = fogBodyBoxes(entities, id)[0];
  return box === undefined ? null : fogBodyLatticeText(box, (e) => entities.find((x) => x.id === e)?.name ?? e);
}

export function InspectorDock(props: InspectorDockProps): JSX.Element {
  const { width, selected, placement } = props;
  const { animators, behaviorViews, dialogues, effects, graphKinds, graphs, materials } = props.content;
  const { activeAnimatorId, activeDialogueId, activeEffectId, activeMaterialId, activeVisualId, activeVisualTarget, animatorSelection, animatorTargets, dialogueSelection, effectSelection, effectSystems } = props.docState;
  const { graphSelection, graphsContext, materialSelection, openGraph, setAnimatorFocus, setAnimatorSelection, setAnimatorTargets, visualSelection } = props.docState;
  const { animatorGraphEdit, animatorSheet, clipsOf, saveAnimator, skeletonOf } = props.animator;
  const { sendGraphEdit } = props.docCmds;
  const { observeEntity, playInfo, playing } = props.play;
  const activeVisual = activeVisualId !== null ? (behaviorViews.find((b) => b.behaviorId === activeVisualId) ?? null) : null;
  const cueOwner = props.cue.previewOwnerRef.current;
  const item = props.inspectedItem;
  // What a material's Dressing card reads and sends.
  const { dressings } = props.content;
  const { dressingCommand } = props.docCmds;
  const { clientRef, modelFilesRef } = props;
  const dressingHost = useMemo<DressingHost>(
    () => ({ dressings, command: dressingCommand, newId: (name) => freeItemId(name, 'dressing', (ids) => clientRef.current?.catalog.taken(ids, ['dressing']) ?? Promise.resolve(new Set<string>())), pieces: async (assetId) => (await modelFilesRef.current?.prepared(assetId))?.pieces().map((pc) => pc.name) ?? null,
      levels: async (assetId, piece) => {
        const facts = await modelFilesRef.current?.levels(assetId, piece);
        // Switch points from the model's own import settings, as the renderer reads them.
        return facts === undefined || facts === null ? null : { triangles: facts.triangles, distances: modelLevelSwitchDistances(facts, clientRef.current?.content.getAsset(assetId)?.lod) };
      },
    }),
    [dressings, dressingCommand, clientRef, modelFilesRef],
  );
  const heldVoxelIds = useCallback(() => clientRef.current?.heldVoxelIds() ?? Promise.resolve(new Set<number>()), [clientRef]);
  return (
    <div className={placement === 'dock' ? 'tl-dock tl-dock--right' : placement === 'edit' ? 'tl-editmode__inspector' : 'tl-dock tl-editor-window__inspector'} data-tl-inspector={placement} style={placement === 'edit' ? undefined : { width: width }}>
    {activeAnimatorId !== null && animators.some((a) => a.controllerId === activeAnimatorId) ? (
      <div className="tl-inspector" aria-label="animator inspector">
        <div className="tl-panel__title">Inspector</div>
        <AnimatorInspector
          controller={animators.find((a) => a.controllerId === activeAnimatorId)!}
          ownerId={animatorSelection.ownerId !== '' ? animatorSelection.ownerId : (animatorTargets[activeAnimatorId] ?? activeAnimatorId)}
          ids={animatorSelection.ids}
          kinds={graphKinds}
          clipsOf={clipsOf}
          skeletonOf={skeletonOf}
          onGraphEdit={animatorGraphEdit}
          onSave={(controller) => void saveAnimator(controller)}
          onTarget={(ownerId) => {
            setAnimatorTargets((t) => ({ ...t, [activeAnimatorId]: ownerId }));
            setAnimatorSelection({ ownerId, ids: [] });
            setAnimatorFocus(null);
          }}
          onFocus={(id) => setAnimatorFocus({ id, nonce: Date.now() })}
          sheet={animatorSheet(activeAnimatorId)}
        />
      </div>
    ) : activeVisual?.graph !== undefined && graphKinds['behavior'] !== undefined ? (
      <div className="tl-inspector" aria-label="visual script inspector">
        <div className="tl-panel__title">Inspector</div>
        {(() => {
          // The graph in front — the event graph or one of the script's functions.
          const fn = activeVisualTarget !== '' ? activeVisual.functions?.find((f) => f.functionId === activeVisualTarget) : undefined;
          const kindDef = fn !== undefined ? graphKinds['behavior-function'] : graphKinds['behavior'];
          const g = fn !== undefined ? fn.graph : activeVisual.graph!;
          if (kindDef === undefined || (activeVisualTarget !== '' && fn === undefined)) return null;
          const owner = fn !== undefined ? `${activeVisual.behaviorId}#${fn.functionId}` : activeVisual.behaviorId;
          return (
            <GraphInspector
              key={owner}
              kind={kindDef}
              graph={g}
              ids={visualSelection}
              onEdit={(ops) => sendGraphEdit({ kind: 'behavior', id: owner }, ops)}
              portContext={behaviorPortContext(g, { functions: activeVisual.functions, graphs, kinds: graphKinds, ...(fn !== undefined ? { script: activeVisual.graph! } : {}) })}
              assetKinds={indexKindsOfAssetField}
              // Calls pick their function by name: the script's functions, or the project's shared functions.
              fieldOptions={(f, n) =>
                f.key !== 'function' ? undefined : n.type === 'fn.call' ? (activeVisual.functions ?? []).map((x) => ({ id: x.functionId, label: scriptFunctionName(x) })) : n.type === 'fn.library' ? graphs.filter((x) => x.kind === 'behavior-library').map((x) => ({ id: x.graphId, label: x.name })) : undefined
              }
            />
          );
        })()}
      </div>
    ) : openGraph !== null && graphKinds[openGraph.kind] !== undefined ? (
      <div className="tl-inspector">
        <div className="tl-panel__title">Inspector</div>
        <GraphInspector
          kind={graphKinds[openGraph.kind]!}
          graph={openGraph.graph}
          ids={graphSelection}
          onEdit={(ops) => sendGraphEdit({ kind: 'graph', id: openGraph.graphId }, ops)}
          portContext={graphsContext}
          assetKinds={indexKindsOfAssetField}
        />
      </div>
    ) : activeDialogueId !== null && graphKinds['dialogue'] !== undefined && dialogues.some((d) => d.dialogueId === activeDialogueId) ? (
      <div className="tl-inspector" aria-label="dialogue graph inspector">
        <div className="tl-panel__title">Inspector</div>
        {(() => {
          const d = dialogues.find((x) => x.dialogueId === activeDialogueId)!;
          return (
            <GraphInspector
              kind={graphKinds['dialogue']!}
              graph={d.graph}
              ids={dialogueSelection}
              onEdit={(ops) => sendGraphEdit({ kind: 'dialogue', id: d.dialogueId }, ops)}
              // A voice clip is an audio asset of any length.
              assetKinds={indexKindsOfAssetField}
              empty={<div className="tl-inspector__empty">Select a node of “{d.name}”: a line (speaker, expression, text, voice), an option (text, condition, effects), a branch, a set, a signal…</div>}
            />
          );
        })()}
      </div>
    ) : activeEffectId !== null && graphKinds['effect'] !== undefined && effects.some((e) => e.effectId === activeEffectId && e.systems.length > 0) ? (
      <div className="tl-inspector" aria-label="effect graph inspector">
        <div className="tl-panel__title">Inspector</div>
        {(() => {
          const fx = effects.find((e) => e.effectId === activeEffectId)!;
          const sys = shownSystem(fx, effectSystems[fx.effectId] ?? null)!;
          return (
            <GraphInspector
              kind={graphKinds['effect']!}
              graph={sys.graph}
              ids={effectSelection}
              onEdit={(ops) => sendGraphEdit({ kind: 'effect', id: `${fx.effectId}/${sys.systemId}` }, ops)}
              portContext={effectPortContext(fx.parameters)}
              assetKinds={indexKindsOfAssetField}
              empty={<div className="tl-inspector__empty">Select a node, wire, group or comment of “{sys.name}”.</div>}
            />
          );
        })()}
      </div>
    ) : activeMaterialId !== null && graphKinds['material'] !== undefined && materials.find((m) => m.materialId === activeMaterialId)?.graph !== undefined ? (
      <div className="tl-inspector" aria-label="material graph inspector">
        <div className="tl-panel__title">Inspector</div>
        {(() => {
          const m = materials.find((x) => x.materialId === activeMaterialId)!;
          return (
            <GraphInspector
              kind={graphKinds['material']!}
              graph={m.graph!}
              ids={materialSelection}
              onEdit={(ops) => sendGraphEdit({ kind: 'material', id: m.materialId }, ops)}
              portContext={materialPortContext(m.parameters, graphs, graphKinds)}
              assetKinds={indexKindsOfAssetField}
              empty={<div className="tl-inspector__empty">Select a node, wire, group or comment of “{m.name}”.</div>}
            />
          );
        })()}
      </div>
    ) : item !== null ? (
      <DressingHostContext.Provider value={dressingHost}>
      <HeldVoxelIdsContext.Provider value={heldVoxelIds}>
      <ItemInspector
        item={item}
        actions={props.items}
        open={props.assets.projectWindow.open}
        inspect={props.inspect}
        openDocument={props.openDocument}
        loading={props.assets.loadingNames}
        asset={{
          assetOptions: props.assets.assetOptions,
          preview: props.assets.assetPreview,
          thumbnails: props.tileThumbnails,
          place: { available: props.assetActions.placement !== null && props.assets.selectedAssetId === item.id && assetPlacementAvailable(), message: props.assetActions.placementError?.message ?? null, onPlace: () => void props.assetActions.placeAsset() },
          modelExtra:
            props.assets.selectedAssetId === item.id && props.assets.selectedAsset.summary?.kind === 'model' ? (
              <ModelAssetOptions
                asset={props.assets.selectedAsset.summary}
                materials={materials}
                sourceMaterials={props.assets.assetSourceMaterials}
                missingBones={props.animator.missingBones}
                onClipsFor={(rig) => void props.animator.setAssetClipsFor(item.id, rig)}
                onPartFor={(rig) => props.assets.assetOptions.setAssetPartFor(item.id, rig)}
                onMaterials={(mapping) => void props.assets.assetOptions.setAssetMaterials(item.id, mapping)}
                onReimportExtract={(path, extract) => void props.assets.reimportWithExtract(item.id, path, extract)}
                onStamp={(args) => void props.assets.assetOptions.setModelStamp(args)}
              />
            ) : undefined,
          listen: { status: cueOwner?.status() ?? { state: 'unsupported' }, diagnostics: cueOwner?.diagnostics() ?? [], onUnlock: props.cue.unlockPreview, onListen: (id) => void props.cue.previewCue(id) },
        }}
        materials={{
          list: materials,
          save: (m, base) => void props.docCmds.saveMaterial(m, base),
          error: props.docCmds.materialError,
          checkTrim: async (texture, trim) => props.clientRef.current?.checkTrimSheet(texture, trim) ?? { ok: false, error: { code: 'network', message: 'not connected' } },
        }}
        biomes={{ list: props.content.biomes, command: dressingCommand }}
        onPlaceSprite={(id) => void props.scene.createSprite(id)}
        prefab={{
          definitions: props.content.prefabSummaries,
          targets: props.prefab.overrideTargets,
          copyError: props.prefab.copyError,
          overrideCount: Object.keys(props.prefab.overrideDrafts).length,
          onPlaceCopy: (id) => void props.prefab.placeCopy(id),
          onOverrideCommit: props.prefab.commitOverride,
        }}
      />
      </HeldVoxelIdsContext.Provider>
      </DressingHostContext.Provider>
    ) : (
    <EntityInspector {...props} />
    )}
    {playing && playInfo !== null && selected !== null && selected.behaviorId !== undefined && (
      <PlayDebugView entityId={selected.id} observe={observeEntity} />
    )}
    </div>
  );
}

/** The height sliders' track (m) of a model's cover rules. */
const COVER_HEIGHT_TRACK: readonly [number, number] = [-20, 100];

type MaterialParams = Record<string, Record<string, number | number[] | string>>;

/** An object's own values of its graph materials' parameters, by material. */
const paramsOf = (e: ProjectedEntity): MaterialParams | null => (e.components['materialParams'] as MaterialParams | undefined) ?? null;

/** The Inspector of the chosen objects: the selected one is shown, an edit goes to all of them. */
function EntityInspector(props: InspectorDockProps): JSX.Element {
  const { clientRef, viewportRef, entities, selected, chosen, hierarchyFlags, fieldContext, gizmoMode, setGizmoMode, instanceChunks, selectedCopy, setSelectedCopy, instanceBrush, reportFailure, setNotice } = props;
  const readFineBake = useCallback((world: string, run?: boolean): Promise<FineBakeState> => clientRef.current?.voxelFineBake(world, run) ?? Promise.resolve(null), [clientRef]);
  // New world…: its two commands through the editor's client, and the terrain materials flat ground may take.
  const newWorldHost = useMemo((): NewWorldHost => ({
    command: async (op, args) => {
      const c = clientRef.current;
      if (c === null) return { ok: false, message: 'not connected' };
      const r = await c.command(op, args, c.projection.revision);
      if (r.ok) return { ok: true, ...(r.biomeMap !== undefined ? { biomeMap: r.biomeMap } : {}), ...(r.city !== undefined ? { city: r.city } : {}) };
      const res = r.response as { code?: string; message?: string };
      return { ok: false, ...(res.code !== undefined ? { code: res.code } : {}), ...(res.message !== undefined ? { message: res.message } : {}) };
    },
  }), [clientRef]);
  // Rename world… and Delete a world…: the same commands, and the project's worlds by name.
  const worldNamesHost = useMemo((): WorldNamesHost => ({ ...newWorldHost, worlds: () => clientRef.current?.voxelWorldNames() ?? Promise.resolve([]) }), [newWorldHost, clientRef]);
  const terrainMaterials = useMemo(() => props.structure.materials.filter((m) => m.use === 'terrain'), [props.structure.materials]);
  // Import heightmap…: the same commands, the backend's read of the image, and the game folder's listing for the picker.
  const heightmapHost = useMemo((): HeightmapHost => ({ ...newWorldHost, read: (args) => clientRef.current?.heightmapRead(args) ?? Promise.resolve({ ok: false, message: 'not connected' }) }), [newWorldHost, clientRef]);
  // Import city…: the same commands and the backend's read of the city's table.
  const cityHost = useMemo((): CityHost => ({ ...newWorldHost, readCity: (folder) => clientRef.current?.cityRead(folder) ?? Promise.resolve({ ok: false, message: 'not connected' }) }), [newWorldHost, clientRef]);
  const listProjectFiles = useCallback((dir: string) => clientRef.current?.listProjectFiles(dir) ?? Promise.resolve({ ok: false as const, error: { code: 'offline', message: 'not connected' } }), [clientRef]);
  const { declarations, materials, registry } = props.content;
  const { settings, tags } = props.settings;
  const copy = usePrefabCopy({ clientRef, selected, entities, runTypedCommand: props.entity.runTypedCommand, setNotice, openPrefab: props.openPrefab });
  const { addComponentTo, applyPreset, colliderFromModel3D, componentError, editComponent, editProperty, fitCapsuleToModel, propertyError, selectedSourceMaterials, editMaterials } = props.entity;
  const { editCopiesRef, editTransform, rename, setTag, setFlag } = props.scene;
  /** The chosen objects a section of this component edits, by id. */
  const holders = (component: string): string[] => carriers(chosen, component).map((e) => e.id);
  // The sections with tools of their own edit the object shown, whatever else is chosen.
  const shownOnly = selected !== null && chosen.length > 1 ? `only ${selected.name}` : undefined;
  /** The materials an object's model file maps to by itself (its own mapping goes over them). */
  const inheritedMaterials = (e: ProjectedEntity): Readonly<Record<string, string>> | null => (e.assetId !== undefined ? (clientRef.current?.content.getAsset(e.assetId)?.materials ?? null) : null);
  /** The chosen objects that use a material: an override of its parameters goes to each. */
  const materialUsers = (materialId: string): ProjectedEntity[] => chosen.filter((e) => [...Object.values(inheritedMaterials(e) ?? {}), ...Object.values(e.materials ?? {})].includes(materialId));
  // Ground cover on a model's upward faces: its cover rules, one setComponent.
  const coverSection = (component: 'model'): JSX.Element | null => {
    const c = selected?.components[component] as { scatter?: ScatterRule[] } | undefined;
    if (selected === null || c === undefined) return null;
    return (
      <>
        {shownOnly !== undefined && <p className="tl-inspector__hint">Its ground cover rules: {shownOnly}.</p>}
        <ScatterRulesEditor
          key={`${selected.id}:${component}`}
          rules={c.scatter ?? []}
          blocks={false}
          coverOnly
          height={COVER_HEIGHT_TRACK}
          layerField={() => null}
          onApply={async (rules) => {
            await editComponent([selected.id], component, () => ({ scatter: rules.length > 0 ? rules : null }));
            return true;
          }}
        />
      </>
    );
  };
  const modelCover = coverSection('model');
  return (
    <>
    {copy.menu}
    <Inspector
      chosen={chosen}
      editAction={props.editMode}
      gizmoMode={gizmoMode}
      onGizmoMode={setGizmoMode}
      declarations={declarations}
      copyHeader={copy.header}
      fieldMarks={copy.marks}
      propertyError={propertyError}
      componentError={componentError}
      onEditProperty={(ids, key, raw) => void editProperty(ids, key, raw)}
      registry={registry}
      fieldContext={fieldContext}
      onComponentEdit={(ids, component, change) => void editComponent(ids, component, change)}
      onAddComponent={(ids, component, value) => void addComponentTo(ids, component, value)}
      onFitCapsule={(ids, component) => void fitCapsuleToModel(ids, component)}
      capsuleOwner={(() => {
        // A child of the player collides with the player's capsule.
        let parent = selected?.parentId ?? null;
        for (let depth = 0; parent !== null && depth < 64; depth++) {
          const p = entities.find((e) => e.id === parent);
          if (p === undefined) break;
          if (p.controller === true) return p.name;
          parent = p.parentId;
        }
        return null;
      })()}
      onRename={(entityId, name) => void rename(entityId, name)}
      onEditTransform={(ids, change) => void editTransform(ids, change)}
      flags={selected !== null ? (hierarchyFlags.get(selected.id) ?? null) : null}
      entityName={(id) => entities.find((e) => e.id === id)?.name ?? id}
      onSetFlag={(ids, flag, value) => void setFlag(ids, flag, value)}
      tags={tags}
      onSetTag={(ids, name, on) => void setTag(ids, name, on)}
      // Descriptor-keyed custom widgets — the material mapping knows the
      // model's own material names; a surface offers the built-in presets.
      alwaysShow={selected !== null && drawnShape(selected) !== null ? ['materials'] : []}
      scopes={{
        ...(shownOnly !== undefined ? { voxelStructure: shownOnly, waterBody: shownOnly, fogBody: shownOnly, voxelWorld: shownOnly } : {}),
        ...(chosen.length > 1 && slotHolders(chosen, '*').length < chosen.length ? { materials: `on ${slotHolders(chosen, '*').length} of ${chosen.length}` } : {}),
      }}
      addExtras={(() => {
        if (selected === null || registry === null) return [];
        // "Add component → Water body": filled from where the object stands (its world, its height, the first liquid).
        const water = selected.components['waterBody'] !== undefined ? [] : [{ id: 'water-body', label: 'Water body', category: 'Rendering' as const, enabled: true, reason: null, run: () => void props.structure.water.add(selected).then((why) => why !== null && setNotice(why)) }];
        // "Add collider → box / polygon from model outline" (where a collider may be added).
        if (selected.components['collider'] !== undefined) return water;
        const entry = selectionAddEntries(registry, chosen).find((x) => x.component === 'collider');
        const enabled = entry?.enabled === true;
        const reason = entry?.reason ?? null;
        // Colliders from the model (its _COL node, else its geometry), on every chosen object that can take one.
        const takers = entry?.takers ?? [];
        return [
          { id: 'collider-box-model', label: 'Collider: Box from model', category: 'Physics' as const, enabled, reason, run: () => void colliderFromModel3D(takers, 'box') },
          { id: 'collider-convex-model', label: 'Collider: Convex hull from model', category: 'Physics' as const, enabled, reason, run: () => void colliderFromModel3D(takers, 'convex') },
          { id: 'collider-mesh-model', label: 'Collider: Mesh from model', category: 'Physics' as const, enabled, reason, run: () => void colliderFromModel3D(takers, 'mesh') },
          { id: 'collider-compound-model', label: 'Collider: Compound of the _COL parts', category: 'Physics' as const, enabled, reason, run: () => void colliderFromModel3D(takers, 'compound') },
          ...water,
        ];
      })()}
      bodies={
        selected === null
          ? {}
          : {
              materials: (
                <MaterialMappingEditor
                  label="Materials"
                  sourceNames={selected.kind === 'box' ? [] : selectedSourceMaterials}
                  mapping={selected.materials ?? null}
                  materials={materials}
                  onChange={(slot, id) => void editMaterials('materials', slotHolders(chosen, slot).map((e) => e.id), (own) => withEntry(own, [slot], id))}
                  differs={(slot) => slotHolders(chosen, slot).some((e) => (e.materials?.[slot] ?? '') !== (selected.materials?.[slot] ?? ''))}
                  overrides={{
                    value: paramsOf(selected),
                    inherited: inheritedMaterials(selected),
                    onChange: (materialId, key, value) => void editMaterials('materialParams', materialUsers(materialId).map((e) => e.id), (own) => withEntry(own, [materialId, key], value)),
                    differs: (materialId, key) => materialUsers(materialId).some((e) => !deepEqual(paramsOf(e)?.[materialId]?.[key], paramsOf(selected)?.[materialId]?.[key])),
                  }}
                />
              ),
              // The overrides are edited in the Materials section above.
              materialParams: <p className="tl-inspector__hint">Edited in the Materials section (per graph material, public parameters only).</p>,
              // A building's settings in metres and named materials; its footprint is the structure editor's handles.
              ...(selected.components['voxelStructure'] !== undefined ? { voxelStructure: <StructureFields entityId={selected.id} value={selected.components['voxelStructure'] as StructureValue} tools={props.structure} /> } : {}),
              // A lake's level, liquid and reach, and what the backend says of its water (a leak's warning).
              ...(selected.components['waterBody'] !== undefined ? { waterBody: <WaterBodyFields entityId={selected.id} value={selected.components['waterBody'] as WaterBodyValue} tools={props.structure.water} /> } : {}),
              // A fog bank's box, gas, density and fade; the box stands on the object.
              ...(selected.components['fogBody'] !== undefined ? { fogBody: <FogBodyFields entityId={selected.id} value={selected.components['fogBody'] as FogBodyValue} tools={props.structure.fog} lattice={fogBodyLatticeOf(entities, selected.id)} /> } : {}),
            }
      }
      extensions={
        selected === null
          ? {}
          : {
              // Its model's own: where it came from, when that is a Thirdlight Studio, and its ground cover rules.
              ...(modelCover !== null ? { model: <>{selected.assetId !== undefined && <StudioSection assetId={selected.assetId} thumbnails={props.tileThumbnails} ofObject />}{modelCover}</> } : {}),
              // What the spline writes into its scene's voxel world: named materials, and the backend's report of its last write.
              ...(selected.components['spline'] !== undefined ? { spline: <SplineVoxelFields entity={selected} tools={props.structure.splines} /> } : {}),
              ...(typeof (selected.components['voxelWorld'] as { world?: unknown } | undefined)?.world === 'string'
                ? {
                    voxelWorld: (
                      <>
                        <NewVoxelWorld entityId={selected.id} component={selected.components['voxelWorld'] as Record<string, unknown>} terrain={terrainMaterials} host={newWorldHost} />
                        <HeightmapImport entityId={selected.id} component={selected.components['voxelWorld'] as Record<string, unknown>} world={(selected.components['voxelWorld'] as { world: string }).world} terrain={terrainMaterials} biomes={props.content.biomes} host={heightmapHost} files={listProjectFiles} />
                        <CityImport entityId={selected.id} component={selected.components['voxelWorld'] as Record<string, unknown>} world={(selected.components['voxelWorld'] as { world: string }).world} materials={props.structure.materials} host={cityHost} files={listProjectFiles} />
                        <VoxelWorldNames world={(selected.components['voxelWorld'] as { world: string }).world} host={worldNamesHost} />
                        <WorldWaterFields entityId={selected.id} component={selected.components['voxelWorld'] as Record<string, unknown>} heightM={Number((selected.components['transform'] as { position?: number[] } | undefined)?.position?.[1] ?? 0)} liquids={props.structure.water.liquids} host={newWorldHost} />
                        <VoxelBakeStatus
                          world={(selected.components['voxelWorld'] as { world: string }).world}
                          bakeLevelM={Number((selected.components['voxelWorld'] as { bakeLevel?: number }).bakeLevel ?? 2)}
                          read={readFineBake}
                        />
                      </>
                    ),
                  }
                : {}),
              // One copy of an instance set, and the copy brush.
              instances: (
                <div className="tl-inspector__copies" data-copy={selectedCopy ?? ''}>
                  {instanceChunks[selected.id] !== undefined && (
                    <p className="tl-inspector__hint" data-chunks={instanceChunks[selected.id]}>
                      Culled in {instanceChunks[selected.id]} chunk{instanceChunks[selected.id] === 1 ? '' : 's'} of at most {String((selected.components['instances'] as { chunkSize?: number } | undefined)?.chunkSize ?? settings?.['instance_chunk_m'] ?? 32)} m, each hidden out of view; every copy takes its own level of detail.
                    </p>
                  )}
                  {selectedCopy !== null && (
                    <>
                      <p className="tl-inspector__hint">Copy {selectedCopy + 1} selected: move, turn or scale it with the gizmo (W/E/R); Del deletes it.</p>
                      <div className="tl-inspector__modes">
                        <button className="tl-btn" onClick={() => void editCopiesRef.current.remove(selected.id, selectedCopy)}>
                          Delete copy
                        </button>
                        <button
                          className="tl-btn"
                          onClick={() => {
                            viewportRef.current?.setSelectedCopy(null);
                            setSelectedCopy(null);
                          }}
                        >
                          Whole set
                        </button>
                      </div>
                    </>
                  )}
                  <InstanceBrushPanel {...instanceBrush} />
                </div>
              ),
              // A collider from the model's outline; how to edit a polygon in the Scene view.
              collider: (
                <>
                    {/* Colliders from the model (its _COL node, else its geometry). */}
                    <div className="tl-inspector__modes">
                      <button className="tl-btn" onClick={() => void colliderFromModel3D(holders('collider'), 'box')}>
                        Box from model
                      </button>
                      <button className="tl-btn" onClick={() => void colliderFromModel3D(holders('collider'), 'convex')}>
                        Convex hull from model
                      </button>
                      <button className="tl-btn" onClick={() => void colliderFromModel3D(holders('collider'), 'mesh')}>
                        Mesh from model
                      </button>
                      <button className="tl-btn" onClick={() => void colliderFromModel3D(holders('collider'), 'compound')}>
                        Compound of _COL parts
                      </button>
                    </div>
                  {(selected.components['collider'] as { shape?: { type?: string } } | undefined)?.shape?.type === 'polygon' && (
                    <p className="tl-inspector__hint">Scene view: drag a corner; drag a small grey point to add a corner there; Alt+click a corner to delete it.</p>
                  )}
                </>
              ),
              mover: <p className="tl-inspector__hint">Scene view: drag a point; drag a small grey point to add one there; Alt+click a point to delete it.</p>,
              surface: (
                <label className="tl-field">
                  <span className="tl-field__label">Preset</span>
                  <select className="tl-input" aria-label="surface preset" value="" onChange={(e) => e.target.value !== '' && void applyPreset(holders('surface'), e.target.value as SurfacePresetName)}>
                    <option value="">apply a preset…</option>
                    {SURFACE_PRESET_NAMES.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
              ),
            }
      }
    />
    </>
  );
}
