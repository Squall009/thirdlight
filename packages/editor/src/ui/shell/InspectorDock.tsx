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
import { useCallback, useMemo, type JSX } from 'react';
import type { ProjectedEntity } from '../../session/projection';
import { effectiveFlagsOf } from '../../session/hierarchy';
import { addEntries } from '../../session/descriptor-fields';
import type { FieldContext } from '../DescriptorFields';
import { Inspector } from '../Inspector';
import { indexKindsOfAssetField } from '../catalog/RefPicker';
import { MaterialMappingEditor } from '../material/MaterialInspector';
import { AnimatorInspector } from '../animator/AnimatorInspector';
import { PlayDebugView } from '../PlayDebugView';
import { GraphInspector } from '../../graph/GraphInspector';
import { presetChoices } from '../architecture/preset-choices';
import { PresetSliders, presetSlidersHost } from '../architecture/PresetSliders';
import { RoomsObjectSection } from '../architecture/RoomsObjectSection';
import { derivePreset } from '../architecture/useRoomsBinding';
import type { ArchitectureComponent } from '@thirdlight/project-model';
import type { ScatterRule } from '@thirdlight/runtime';
import { ScatterRulesEditor } from '../rules/ScatterRuleCards';
import { ARCHITECTURE_MATERIAL_SLOT, ARCHITECTURE_PRESET_KIND, type ArchitecturePreview } from '@thirdlight/runtime';
import { effectPortContext, shownSystem } from '../effect/EffectDocument';
import { functionName as scriptFunctionName } from '../../session/visual-debug';
import { behaviorPortContext } from '../../session/behavior-graph';
import { materialPortContext } from '../../session/material-graph';
import { SURFACE_PRESET_NAMES } from '@thirdlight/project-model/limits';
import type { SurfacePresetName } from '@thirdlight/project-model';
import type { GizmoMode } from '../../viewport/viewport';
import type { TileThumbnails } from '../../viewport/thumbnails';
import { InstanceBrushPanel, type useInstanceBrush } from '../instances/InstanceBrush';
import { ItemInspector } from '../project/ItemInspector';
import { DressingHostContext, type DressingHost } from '../material/DressingCard';
import { freeItemId } from '../../session/project-items';
import { VoxelBakeStatus, type FineBakeState } from '../VoxelBakeStatus';
import { NewVoxelWorld } from '../NewVoxelWorld';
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
import type { BlockLayers } from './useBlockLayers';
import type { PlaySession } from './usePlaySession';
import type { SceneEditing } from './useSceneEditing';
import type { EntityEditing } from './useEntityEditing';
import { KitInspectorLink } from '../kit/KitPanels';
import { StructureFields } from '../structure/StructureFields';
import { WaterBodyFields } from '../water/WaterBodyFields';
import { FogBodyFields } from '../fog/FogBodyFields';
import { SplineVoxelFields } from '../spline/SplineVoxelFields';
import type { WaterBodyValue } from './useWaterTools';
import type { FogBodyValue } from './useFogBodyTools';
import type { StructureTools } from './useStructureTools';
import type { StructureValue } from '../../session/structure-shape';
import type { KitEditor } from '../kit/useKitEditor';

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
  blocks: BlockLayers;
  play: PlaySession;
  entities: ProjectedEntity[];
  selected: ProjectedEntity | null;
  selection: { ids: string[]; primary: string | null };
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
  /** The kit editor: while a kit's tab is in front, the Inspector shows what is picked in it. */
  kit: KitEditor;
  /** Select one object (a block layer chosen in its tools). */
  select: (id: string) => void;
  /** The Scene view is in front (a block layer's tools are armed only then). */
  sceneInFront: boolean;
  /** The selection's edit mode: its button's label and what opens it (null: none). */
  editMode: { label: string; enter: () => void; skips?: Readonly<Record<string, readonly string[]>>; also?: { label: string; enter: () => void } } | null;
  /** The structure editor's commands and reports (a structure's section is drawn from them). */
  structure: StructureTools;
}

const NO_KIT_NAMES = { materials: new Map<string, string>(), graphs: new Map<string, string>(), blockTypes: new Map<string, string>() };

export function InspectorDock(props: InspectorDockProps): JSX.Element {
  const { width, selected, placement } = props;
  const { animators, behaviorViews, dialogues, effects, graphKinds, graphs, materials } = props.content;
  const { activeAnimatorId, activeDialogueId, activeEffectId, activeMaterialId, activeVisualId, activeVisualTarget, animatorSelection, animatorTargets, dialogueSelection, effectSelection, effectSystems } = props.docState;
  const { graphSelection, graphsContext, materialSelection, openGraph, setAnimatorFocus, setAnimatorSelection, setAnimatorTargets, visualSelection } = props.docState;
  const { animatorGraphEdit, clipsOf, saveAnimator } = props.animator;
  const { sendGraphEdit } = props.docCmds;
  const { observeEntity, playInfo, playing } = props.play;
  const activeVisual = activeVisualId !== null ? (behaviorViews.find((b) => b.behaviorId === activeVisualId) ?? null) : null;
  const cueOwner = props.cue.previewOwnerRef.current;
  // A preset open in the editor window shows its sliders (dragging previews in the Scene view).
  const archProps = presetSlidersHost(graphs, materials, (graphId, ops) => sendGraphEdit({ kind: 'graph', id: graphId }, ops), (p: ArchitecturePreview | null) => void props.viewportRef.current?.previewArchitecture(p));
  const item = props.inspectedItem;
  // What a material's Dressing card reads and sends.
  const { dressings } = props.content;
  const { dressingCommand } = props.docCmds;
  const { clientRef } = props;
  const dressingHost = useMemo<DressingHost>(
    () => ({ dressings, command: dressingCommand, newId: (name) => freeItemId(name, 'dressing', (ids) => clientRef.current?.catalog.taken(ids, ['dressing']) ?? Promise.resolve(new Set<string>())) }),
    [dressings, dressingCommand, clientRef],
  );
  // A kit's Inspector names its parts (built only while a kit is shown).
  const kitNames =
    item?.kind === 'kit'
      ? { materials: new Map(materials.map((m) => [m.materialId, m.name])), graphs: new Map(graphs.map((g) => [g.graphId, g.name])), blockTypes: new Map(props.blocks.blockTypes.map((t) => [t.blockId, t.name])) }
      : NO_KIT_NAMES;
  return (
    <div className={placement === 'dock' ? 'tl-dock tl-dock--right' : placement === 'edit' ? 'tl-editmode__inspector' : 'tl-dock tl-editor-window__inspector'} data-tl-inspector={placement} style={placement === 'edit' ? undefined : { width: width }}>
    {placement === 'window' && props.kit.kit !== null ? (
      <KitInspectorLink editor={props.kit} kit={props.kit.kit} />
    ) : activeAnimatorId !== null && animators.some((a) => a.controllerId === activeAnimatorId) ? (
      <div className="tl-inspector" aria-label="animator inspector">
        <div className="tl-panel__title">Inspector</div>
        <AnimatorInspector
          controller={animators.find((a) => a.controllerId === activeAnimatorId)!}
          ownerId={animatorSelection.ownerId !== '' ? animatorSelection.ownerId : (animatorTargets[activeAnimatorId] ?? activeAnimatorId)}
          ids={animatorSelection.ids}
          kinds={graphKinds}
          clipsOf={clipsOf}
          onGraphEdit={animatorGraphEdit}
          onSave={(controller) => void saveAnimator(controller)}
          onTarget={(ownerId) => {
            setAnimatorTargets((t) => ({ ...t, [activeAnimatorId]: ownerId }));
            setAnimatorSelection({ ownerId, ids: [] });
            setAnimatorFocus(null);
          }}
          onFocus={(id) => setAnimatorFocus({ id, nonce: Date.now() })}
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
        {openGraph.kind === ARCHITECTURE_PRESET_KIND && <PresetSliders presetId={openGraph.graphId} {...archProps} />}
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
      <ItemInspector
        item={item}
        actions={props.items}
        open={props.assets.projectWindow.open}
        inspect={props.inspect}
        openDocument={props.openDocument}
        kits={{ list: props.content.kits, names: kitNames }}
        loading={props.assets.loadingNames}
        asset={{
          assetOptions: props.assets.assetOptions,
          preview: props.assets.assetPreview,
          place: { available: props.assetActions.placement !== null && props.assets.selectedAssetId === item.id && assetPlacementAvailable(), message: props.assetActions.placementError?.message ?? null, onPlace: () => void props.assetActions.placeAsset() },
          modelExtra:
            props.assets.selectedAssetId === item.id && props.assets.selectedAsset.summary?.kind === 'model' ? (
              <ModelAssetOptions
                asset={props.assets.selectedAsset.summary}
                materials={materials}
                sourceMaterials={props.assets.assetSourceMaterials}
                missingBones={props.animator.missingBones}
                onClipsFor={(rig) => void props.animator.setAssetClipsFor(item.id, rig)}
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
        prefab={{
          definitions: props.content.prefabSummaries,
          targets: props.prefab.overrideTargets,
          copyError: props.prefab.copyError,
          overrideCount: Object.keys(props.prefab.overrideDrafts).length,
          onPlaceCopy: (id) => void props.prefab.placeCopy(id),
          onOverrideCommit: props.prefab.commitOverride,
        }}
      />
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

/** The height sliders' track (m) of a model's or architecture's cover rules. */
const COVER_HEIGHT_TRACK: readonly [number, number] = [-20, 100];

/** The Inspector of the selected object (several selected: the primary one). */
function EntityInspector(props: InspectorDockProps): JSX.Element {
  const { clientRef, viewportRef, entities, selected, selection, hierarchyFlags, fieldContext, gizmoMode, setGizmoMode, instanceChunks, selectedCopy, setSelectedCopy, instanceBrush, reportFailure, setNotice } = props;
  const readFineBake = useCallback((world: string, run?: boolean): Promise<FineBakeState> => clientRef.current?.voxelFineBake(world, run) ?? Promise.resolve(null), [clientRef]);
  // New world…: its two commands through the editor's client, and the terrain materials flat ground may take.
  const newWorldHost = useMemo((): NewWorldHost => ({
    command: async (op, args) => {
      const c = clientRef.current;
      if (c === null) return { ok: false, message: 'not connected' };
      const r = await c.command(op, args, c.projection.revision);
      if (r.ok) return { ok: true };
      const res = r.response as { code?: string; message?: string };
      return { ok: false, ...(res.code !== undefined ? { code: res.code } : {}), ...(res.message !== undefined ? { message: res.message } : {}) };
    },
  }), [clientRef]);
  const terrainMaterials = useMemo(() => props.structure.materials.filter((m) => m.use === 'terrain'), [props.structure.materials]);
  const { declarations, materials, registry } = props.content;
  const { settings, tags } = props.settings;
  const copy = usePrefabCopy({ clientRef, selected, entities, runTypedCommand: props.entity.runTypedCommand, setNotice, openPrefab: props.openPrefab });
  const { addComponentTo, applyPreset, colliderFromModel3D, componentError, editComponent, editProperty, fitCapsuleToModel, propertyError, selectedSourceMaterials, setEntityMaterialParams, setEntityMaterials } = props.entity;
  const { editCopiesRef, editTransform, rename, setEntityTags, setFlag } = props.scene;
  const { writeFootprint, snapLocal } = props.blocks;
  // A rooms object drawn on no block layer edits its rooms' presets here (one on a layer: in its block editor).
  const arch = selected?.components['architecture'] as ArchitectureComponent | undefined;
  const layerless = arch !== undefined && (arch.layer === undefined || !entities.some((e) => e.id === arch.layer && e.components['blockLayer'] !== undefined));
  const roomsSection = (() => {
    if (selected === null || arch === undefined || !layerless) return null;
    const graphs = props.content.graphs;
    const host = presetSlidersHost(graphs, materials, (graphId, ops) => props.docCmds.sendGraphEdit({ kind: 'graph', id: graphId }, ops), (p: ArchitecturePreview | null) => void viewportRef.current?.previewArchitecture(p));
    const mats = selected.components['materials'] as Readonly<Record<string, string>> | undefined;
    const derive = (base: string): void => {
      const c = clientRef.current;
      if (c !== null) void c.grouped((g) => derivePreset({ current: g }, graphs, presetChoices(graphs), base, selected.id, reportFailure));
    };
    return <RoomsObjectSection component={arch} host={host} objectSheet={mats?.[ARCHITECTURE_MATERIAL_SLOT] ?? mats?.['*'] ?? null} onChange={(next) => void editComponent(selected.id, 'architecture', Object.fromEntries((['outlines', 'buildings'] as const).filter((k) => arch[k] !== undefined || next[k] !== undefined).map((k) => [k, next[k] ?? null])))} onDerive={derive} />;
  })();
  // Ground cover on a model's upward faces or architecture's floors: their cover rules, one setComponent.
  const coverSection = (component: 'model' | 'architecture'): JSX.Element | null => {
    const c = selected?.components[component] as { scatter?: ScatterRule[] } | undefined;
    if (selected === null || c === undefined) return null;
    return (
      <ScatterRulesEditor
        key={`${selected.id}:${component}`}
        rules={c.scatter ?? []}
        blocks={false}
        coverOnly
        height={COVER_HEIGHT_TRACK}
        layerField={() => null}
        onApply={async (rules) => {
          await editComponent(selected.id, component, { scatter: rules.length > 0 ? rules : null });
          return true;
        }}
      />
    );
  };
  const modelCover = coverSection('model');
  const archCover = coverSection('architecture');
  return (
    <>
    {copy.menu}
    <Inspector
      entity={selected}
      editAction={props.editMode}
      gizmoMode={gizmoMode}
      onGizmoMode={setGizmoMode}
      declarations={declarations}
      copyHeader={copy.header}
      fieldMarks={copy.marks}
      propertyError={propertyError}
      componentError={componentError}
      onEditProperty={(entityId, key, raw) => void editProperty(entityId, key, raw)}
      registry={registry}
      fieldContext={fieldContext}
      onComponentEdit={(entityId, component, patch, rebase) => void editComponent(entityId, component, patch, rebase)}
      onAddComponent={(entityId, component, value) => void addComponentTo(entityId, component, value)}
      onFitCapsule={(entityId) => void fitCapsuleToModel(entityId)}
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
      onEditTransform={(entityId, patch, rebase) => void editTransform(entityId, patch, rebase)}
      flags={selected !== null ? (hierarchyFlags.get(selected.id) ?? null) : null}
      entityName={(id) => entities.find((e) => e.id === id)?.name ?? id}
      selectionCount={selection.ids.length}
      onSetFlag={(entityId, flag, value) => void setFlag(entityId, flag, value)}
      tags={tags}
      onSetTags={(entityId, names) => void setEntityTags(entityId, names)}
      // Descriptor-keyed custom widgets — the material mapping knows the
      // model's own material names; a surface offers the built-in presets.
      alwaysShow={selected !== null && (selected.kind === 'model' || selected.kind === 'box' || selected.instances !== undefined) ? ['materials'] : []}
      addExtras={(() => {
        if (selected === null || registry === null) return [];
        // "Add component → Water body": filled from where the object stands (its world, its height, the first liquid).
        const water = selected.components['waterBody'] !== undefined ? [] : [{ id: 'water-body', label: 'Water body', category: 'Rendering' as const, enabled: true, reason: null, run: () => void props.structure.water.add(selected).then((why) => why !== null && setNotice(why)) }];
        // "Add collider → box / polygon from model outline" (where a collider may be added).
        if (selected.components['collider'] !== undefined) return water;
        const entry = addEntries(registry, new Set(Object.keys(selected.components))).find((x) => x.component === 'collider');
        const enabled = entry?.enabled === true;
        const reason = entry?.reason ?? null;
        // Colliders from the model (its _COL node, else its geometry).
        return [
          { id: 'collider-box-model', label: 'Collider: Box from model', category: 'Physics' as const, enabled, reason, run: () => void colliderFromModel3D(selected.id, 'box') },
          { id: 'collider-convex-model', label: 'Collider: Convex hull from model', category: 'Physics' as const, enabled, reason, run: () => void colliderFromModel3D(selected.id, 'convex') },
          { id: 'collider-mesh-model', label: 'Collider: Mesh from model', category: 'Physics' as const, enabled, reason, run: () => void colliderFromModel3D(selected.id, 'mesh') },
          { id: 'collider-compound-model', label: 'Collider: Compound of the _COL parts', category: 'Physics' as const, enabled, reason, run: () => void colliderFromModel3D(selected.id, 'compound') },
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
                  onChange={(mapping) => void setEntityMaterials(selected.id, mapping)}
                  overrides={{
                    value: (selected.components['materialParams'] as Record<string, Record<string, number | number[] | string>> | undefined) ?? null,
                    inherited: selected.assetId !== undefined ? (clientRef.current?.content.getAsset(selected.assetId)?.materials ?? null) : null,
                    onChange: (next) => void setEntityMaterialParams(selected.id, next),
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
              ...(selected.components['fogBody'] !== undefined ? { fogBody: <FogBodyFields entityId={selected.id} value={selected.components['fogBody'] as FogBodyValue} tools={props.structure.fog} /> } : {}),
            }
      }
      extensions={
        selected === null
          ? {}
          : {
              ...(roomsSection !== null || archCover !== null ? { architecture: <>{roomsSection}{archCover}</> } : {}),
              ...(modelCover !== null ? { model: modelCover } : {}),
              // What the spline writes into its scene's voxel world: named materials, and the backend's report of its last write.
              ...(selected.components['spline'] !== undefined ? { spline: <SplineVoxelFields entity={selected} tools={props.structure.splines} /> } : {}),
              ...(typeof (selected.components['voxelWorld'] as { world?: unknown } | undefined)?.world === 'string'
                ? {
                    voxelWorld: (
                      <>
                        <NewVoxelWorld entityId={selected.id} component={selected.components['voxelWorld'] as Record<string, unknown>} terrain={terrainMaterials} host={newWorldHost} />
                        <VoxelBakeStatus
                          world={(selected.components['voxelWorld'] as { world: string }).world}
                          bakeLevelM={Number((selected.components['voxelWorld'] as { bakeLevel?: number }).bakeLevel ?? 2)}
                          read={readFineBake}
                        />
                      </>
                    ),
                  }
                : {}),
              // Write the footprint's metadata into the cells beneath, or land the object on the cell tops.
              blockFootprint: (
                <div className="tl-inspector__modes">
                  <button className="tl-btn tl-btn--small" title="Write the footprint's metadata into the block cells beneath the object" onClick={() => void writeFootprint(selected.id)}>
                    Write to cells
                  </button>
                  <button
                    className="tl-btn tl-btn--small"
                    title="Move the object onto the top of the block cells under it"
                    onClick={() => {
                      const c = clientRef.current;
                      if (!c) return;
                      // Under its parent: the cells beneath its world place, as a local position.
                      const at = snapLocal(selected.id, selected.position, selected.rotation);
                      if (at === null) return setNotice('Not over a block layer.');
                      // The footprint moves with the object in the same command.
                      void c.command('setTransform', { entityId: selected.id, transform: { position: at } }, c.projection.revision).then((r) => {
                        if (!r.ok && (r.response as { code?: string }).code !== 'no_change') reportFailure('Snap to cell top', r);
                      });
                    }}
                  >
                    Snap to cell top
                  </button>
                </div>
              ),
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
                      <button className="tl-btn" onClick={() => void colliderFromModel3D(selected.id, 'box')}>
                        Box from model
                      </button>
                      <button className="tl-btn" onClick={() => void colliderFromModel3D(selected.id, 'convex')}>
                        Convex hull from model
                      </button>
                      <button className="tl-btn" onClick={() => void colliderFromModel3D(selected.id, 'mesh')}>
                        Mesh from model
                      </button>
                      <button className="tl-btn" onClick={() => void colliderFromModel3D(selected.id, 'compound')}>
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
                  <select className="tl-input" aria-label="surface preset" value="" onChange={(e) => e.target.value !== '' && void applyPreset(selected.id, e.target.value as SurfacePresetName)}>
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
