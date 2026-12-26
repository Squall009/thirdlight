/**
 * The editor's model: the session client and the Scene view (made once per
 * mount), the state the shell draws and every area's hook (`shell/*`,
 * `workspace/*`): Play and its preview bridge, the project's content and
 * settings, scene and Inspector edits, prefabs, bakes, scripts, the
 * documents' commands and selections, the dialogs and the menus. The Scene
 * view follows it (`useSceneViewSync`, `useSceneViewFollow`); the shell
 * (`EditorShell.tsx`) draws it.
 *
 * Browser-only.
 */
import { LIGHTING_BAKE_MESSAGE_MAX } from '@thirdlight/protocol';
import { pageVoxelWorkers } from '@thirdlight/voxel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { forgetToken, readEditorConfig } from '../../config';
import { useDockSizes } from '../layout';
import { SessionClient, type ClientUiState } from '../../session/client';
import type { ObjectOf } from '../../session/edit-selection';
import type { ProjectedEntity } from '../../session/projection';
import { NOTHING_SELECTED, withoutGone, type Selection } from '../../session/scene-pick';
import { Gesture } from '../../session/gesture';
import { Viewport, type GizmoMode } from '../../viewport/viewport';
import { voxelWorkersYielded } from '../../viewport/scene-visibility';
import { OCCLUSION_VIEW_DEFAULT, type OcclusionViewState } from '../../viewport/occlusion-view';
import { ModelFiles } from '../../viewport/model-files';
import { TileThumbnails } from '../../viewport/thumbnails';
import { type RendererInfo } from '@thirdlight/three-adapter';
import { decalPageTextureKey } from '../../session/decal-atlas';
import { type SceneHeaderView } from '../Hierarchy';
import { useUiPreviewAssets } from '../uidoc/useUiPreviewAssets';
import { useSelectionAcrossWindow, useWorkspace } from '../workspace/EditorWindow';
import { useProjectSettingsWindow } from '../settings/ProjectSettingsWindow';
import { activeDoc } from '../../session/editor-window';
import { DEFAULT_SNAP_SETTINGS, type SnapSettings } from '../../session/snapping';
import { useAssetFileCheck } from '../useAssetFileCheck';
import { useProjectContent } from './useProjectContent';
import { useProjectSettings } from './useProjectSettings';
import { usePlaySession } from './usePlaySession';
import { useDocumentState } from '../workspace/useDocumentState';
import { useDocumentCommands } from '../workspace/useDocumentCommands';
import { useEditorProblems } from './useEditorProblems';
import { useSceneEditing } from './useSceneEditing';
import { useEditorShortcuts, useFullScreenKey } from './useEditorShortcuts';
import { useEditorDialogs } from './useEditorDialogs';
import { useCuePreview } from './useCuePreview';
import { useSceneViewLending } from './useSceneViewLending';
import { useEditMode } from '../editmode/useEditMode';
import { useEntityEditing } from './useEntityEditing';
import { usePrefabAuthoring } from './usePrefabAuthoring';
import { onPrefabStage, usePrefabStage } from './usePrefabStage';
import { useAssetsWindow } from './useAssetsWindow';
import { useItemActions } from '../project/useItemActions';
import { freeItemId, type ProjectItem } from '../../session/project-items';
import { useAssetActions } from './useAssetActions';
import { useLightingBake } from './useLightingBake';
import { useScripting } from './useScripting';
import { useAnimatorTools } from './useAnimatorTools';
import { useInstanceBrush } from '../instances/InstanceBrush';
import type { BottomTab } from './dock-tabs';
import { TOOL_WINDOWS, useToolWindows, type ToolWindowId } from '../tools/tool-windows';
import { defaultToolPlace } from '../tools/SceneToolWindows';
import { useDecalAtlas } from './useDecalAtlas';
import { useDecalTools } from './useDecalTools';
import { useCleanUp } from './useCleanUp';
import { useVertexPaintTools } from './useVertexPaintTools';
import { useStructureTools } from './useStructureTools';
import { useVoxelBrush } from './useVoxelBrush';
import type { NoticeTone, ReportFailure, SetNotice } from './commands';
import { useSceneViewSync } from './useSceneViewSync';
import { useEditorMount } from './useEditorMount';
import { useSceneViewFollow } from './useSceneViewFollow';
import { usePlayHere } from './usePlayHere';
import { useEntityIndexes } from './useEntityIndexes';
import { useWorldMap } from '../map/useWorldMap';
import { useVoxelViews } from './useVoxelViews';
import { useFindBox } from '../find/useFindBox';
import { useStudio } from '../studio/useStudio';
import { waitFor } from '../wait-for';

export function useEditorModel() {
  const cfg = useRef(readEditorConfig());
  /** The Scene view's canvas is in this host (the Viewport replaces it on a renderer backend change). */
  const viewportHostRef = useRef<HTMLDivElement | null>(null);
  /** The Scene view's renderer (backend, state, reason) and the play's, from its observation. */
  const [sceneRenderer, setSceneRenderer] = useState<RendererInfo | null>(null);
  const clientRef = useRef<SessionClient | null>(null);
  const viewportRef = useRef<Viewport | null>(null);
  const gestureRef = useRef<Gesture | null>(null);

  /** Which screen stands in front of the editor (token form / picker), and why. */
  const [gate, setGate] = useState<{ kind: 'token' | 'projects'; message?: string } | null>(
    cfg.current.ok || cfg.current.needs === 'page' ? null : { kind: cfg.current.needs === 'token' ? 'token' : 'projects' },
  );
  /** The open scenes' objects (the Hierarchy's). */
  const [sceneEntities, setEntities] = useState<ProjectedEntity[]>([]);
  /** The transform a Scene-view gesture shows while it runs (the Inspector readout), until the change lands. */
  const [liveTransform, setLiveTransform] = useState<{ id: string; position: number[]; rotation: number[]; scale: number[] } | null>(null);
  /** The hierarchy selection (several ids) and its primary entity (inspector, gizmo). */
  const [selection, setSelection] = useState<Selection>(NOTHING_SELECTED);
  const selectedId = selection.primary;
  const setSelectedId = useCallback((id: string | null) => setSelection({ ids: id === null ? [] : [id], primary: id }), []);
  const [ui, setUi] = useState<ClientUiState>({ connection: 'idle', save: 'idle', error: null, conflict: null, revision: 0, undoDepth: 0, redoDepth: 0, external: null, problems: [], filesProgress: null });
  /** A prefab opened on its own: its objects are drawn, picked and inspected beside the scenes' while its editor is open. */
  const prefabStage = usePrefabStage(clientRef, ui.revision);
  const { stageRef: openPrefabRef, refresh: refreshStage } = prefabStage;
  /** An object as the editor holds it now: a scene's, or a part of the open prefab. */
  const objectOf = useCallback<ObjectOf>((id) => clientRef.current?.projection.getEntity(id) ?? openPrefabRef.current?.entities.find((e) => e.id === id), [openPrefabRef]);
  const stageEntities = prefabStage.stage?.entities;
  const entities = useMemo(() => (stageEntities === undefined ? sceneEntities : [...sceneEntities, ...stageEntities]), [sceneEntities, stageEntities]);
  const [gizmoMode, setGizmoMode] = useState<GizmoMode>('translate');
  /** The bottom dock's active panel. */
  const [bottomTab, setBottomTab] = useState<BottomTab>('assets');
  /**
   * The centre's Scene/Game view and the editor window with its open items
   * (remembered per project in the layout storage).
   */
  const [workspace, workspaceDispatch] = useWorkspace(cfg.current.ok ? cfg.current.config.projectId : null);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  /** The centre view: the editor scene or the running game. */
  const centerTab = workspace.view;
  /** Show the Scene or Game view, in front (the editor window steps aside). */
  /** The Project Settings window (over the editor and the editor window). */
  const settingsWindow = useProjectSettingsWindow(workspace);
  const closeSettings = settingsWindow.close;
  const setCenterTab = useCallback(
    (key: 'scene' | 'game') => {
      workspaceDispatch({ type: 'view', view: key });
      workspaceDispatch({ type: 'show', on: false });
      closeSettings();
    },
    [workspaceDispatch, closeSettings],
  );
  const windowOpen = activeDoc(workspace) !== null;
  // The Animator and Behaviors panels: the bottom dock and the editor window's tabs share these.
  const openDocument = (kind: string, id: string): void => workspaceDispatch({ type: 'open', doc: { kind, id } });
  const content = useProjectContent();
  const { materials, animators, effects, registry, prefabSummaries, behaviorViews, uiDocuments, uiThemes, receive: receiveContent } = content;
  const { sizes, splitter } = useDockSizes();
  const stageRef = useRef<HTMLDivElement | null>(null);
  /** A dismissible message over the viewport (e.g. why Play failed). */
  const [notice, setNoticeText] = useState<string | null>(null);
  /** Whether the notice reports a failure or something done (shown in the error or the info style). */
  const [noticeTone, setNoticeTone] = useState<NoticeTone>('error');
  const setNotice: SetNotice = useCallback((message, tone = 'error') => {
    setNoticeText(message);
    setNoticeTone(tone);
  }, []);
  /** Report a failed edit where the user is looking. */
  const reportFailure: ReportFailure = useCallback((what, res) => {
    if (res.ok) return;
    // With the rule that refused it (the first detail), where the answer names one.
    const r = res.response as { code?: string; message?: string; details?: { message?: string }[] };
    const rule = r.details?.[0]?.message;
    setNotice(`${what} failed: ${r.message ?? r.code ?? 'unknown error'}${rule !== undefined ? ` — ${rule}` : ''}`);
  }, [setNotice]);
  /** The editor's refresh, for the hooks made before it (a saved setting shows at once). */
  const refreshRef = useRef<() => void>(() => undefined);
  const projectSettings = useProjectSettings(clientRef, refreshRef);
  const { settings, modes, behaviorGroups, lightLayers, saveSchema, setGameplayError, receive: receiveSettings } = projectSettings;
  // The chunks each drawn instance set was split into (by entity id).
  const [instanceChunks, setInstanceChunks] = useState<Record<string, number>>({});
  /** The open scenes' headers and the closed scenes (a v4 project with scenes). */
  const [sceneHeaders, setSceneHeaders] = useState<SceneHeaderView[] | null>(null);
  const [closedScenes, setClosedScenes] = useState<{ sceneId: string; name: string }[]>([]);
  const playSession = usePlaySession(cfg, clientRef, modes.length, setGameplayError, setNotice);
  const { playing, setPlaying, playStarting, playInfo, setPlayInfo, bridgeRef, playIframeRef, forwardRelayRef, playRenderer, playMode, play, stop, previewSrc } = playSession;

  // ---- Content browser + local snapping -------------------------
  /** Goes up when the catalog changed or records read by id arrived (views that read them draw again). */
  const [catalogTick, setCatalogTick] = useState(0);
  /** The asset tiles' pictures (from the import cache). */
  const [tileThumbnails, setTileThumbnails] = useState<TileThumbnails | null>(null);
  const docState = useDocumentState(clientRef, workspace, workspaceDispatch, content, catalogTick);
  const problems = useEditorProblems(clientRef, content, docState.visualProblems, catalogTick);
  /** The session client, for the panels below (the catalog and the summaries it read). */
  const [sessionClient, setSessionClient] = useState<SessionClient | null>(null);
  const assetSummary = useCallback((assetId: string) => clientRef.current?.content.getAsset(assetId), []);
  /** The selected copy of the selected instance set, and the instance brush. */
  const [selectedCopy, setSelectedCopy] = useState<number | null>(null);
  const instanceBrush = useInstanceBrush(selectedId);
  // The Scene view's helpers (Gizmos menu).
  // Collider outlines are off until asked for; the selection's are always drawn.
  const [gizmos, setGizmos] = useState({ icons: true, lights: true, colliders: false, gameplay: true, grid: true });
  useEffect(() => viewportRef.current?.setGizmos(gizmos), [gizmos]);
  // The Scene view plays the selected object's effect (edit mode; the Gizmos menu toggles it).
  const [effectPreview, setEffectPreview] = useState(false);
  // Its sprites show what the project's animators have them play, and go on while the same menu says so.
  const [spritesPlay, setSpritesPlay] = useState(false);
  useEffect(() => viewportRef.current?.views.setSprites(spritesPlay, animators), [spritesPlay, animators]);
  // Occlusion culling in the Scene view (the View menu): on as Play culls, the culled draws' boxes, the depth pyramid.
  const [occlusionView, setOcclusionView] = useState<OcclusionViewState>(OCCLUSION_VIEW_DEFAULT);
  useEffect(() => viewportRef.current?.views.setOcclusion(occlusionView), [occlusionView]);
  const [assetDropActive, setAssetDropActive] = useState(false);
  /** Where on the page the Scene view's right-click menu is open (null: closed). */
  const [sceneMenuAt, setSceneMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [lightingMode, setLightingMode] = useState<'editor' | 'game'>('editor');
  const [seeThroughPreview, setSeeThroughPreview] = useState(false);
  // The world map: the Scene view's camera over the whole world (the View menu's Map, M).
  const worldMap = useWorldMap(viewportRef, setNotice);
  // The Scene view's wind preview (view only): off, foliage holds still there.
  const [windPreview, setWindPreview] = useState(false);
  const [snapping, setSnapping] = useState(true);
  // The snapping steps and cell-top snapping (editor settings per project, in this browser).
  const [snapSettings, setSnapSettingsState] = useState<SnapSettings>({ ...DEFAULT_SNAP_SETTINGS });
  /** Opens an object's edit mode (set once the edit mode's hook below is made; false: the object has none). */
  const enterEditModeRef = useRef<(entityId: string, kind?: string, activated?: boolean) => boolean>(() => false);
  /** An edit mode shows (the default view's shortcuts stand aside). */
  const editModeShownRef = useRef(false);
  /** A command of the material palette (true: stored; "nothing changed" is a notice). */
  const paletteRun = useCallback(async (what: string, op: string, args: Record<string, unknown>): Promise<boolean> => {
    const c = clientRef.current;
    if (!c) return false;
    const r = await c.command(op, args, c.projection.revision);
    if (!r.ok && (r.response as { code?: string }).code === 'no_change') {
      setNotice(`${what}: nothing changed`);
      return false;
    }
    reportFailure(what, r);
    return r.ok;
  }, [clientRef, reportFailure, setNotice]);
  const modelFilesRef = useRef<ModelFiles | null>(null);
  const shiftRef = useRef(false);
  const snappingRef = useRef(true);
  useEffect(() => {
    snappingRef.current = snapping;
  }, [snapping]);

  /** Models the scene view could not show (never silent). */
  const [viewFailures, setViewFailures] = useState<{ id: string; name: string; code: string; message: string }[]>([]);
  const sceneSync = useSceneViewSync({ clientRef, viewportRef, setEntities, setLiveTransform, setSceneHeaders, setClosedScenes, setUi, receiveContent, receiveSettings });
  const { refreshEntities, sendMaterials, materialLibraryRef, decalPagesRef, loadTextureRef, previewTextureRef } = sceneSync;
  refreshRef.current = refreshEntities;
  useEffect(() => materialLibraryRef.current?.setWindHeld(!windPreview), [materialLibraryRef, windPreview, sessionClient]);

  // ---- mount: create the client + viewport, connect -----------------------
  const lightingBakeRef = useRef<(relayId: string, sceneId: string) => void>(() => undefined);
  useEditorMount({
    cfg, clientRef, viewportRef, viewportHostRef, gestureRef, modelFilesRef, materialLibraryRef, loadTextureRef, previewTextureRef, workspaceRef, snappingRef, shiftRef, enterEditModeRef,
    play: playSession, content, lightingBakeRef,
    editCopies: () => editCopiesRef.current,
    forgetAssetPreview: () => assets.assetPreview.forget(),
    refreshEntities, setLiveTransform, setUi, closeSettings, workspaceDispatch, setSessionClient, setSceneRenderer, setViewFailures, setInstanceChunks, setSelection, setSelectedCopy, setSceneMenuAt, setSnapSettingsState, setTileThumbnails, setCatalogTick, reportFailure, setNotice,
  });

  const { selectedIdRef, selectionRef, iconTable } = useSceneViewFollow({ clientRef, viewportRef, settings, seeThroughPreview, entities, selection, gizmoMode, instanceBrush, registry, setLightingMode, setSelectedCopy });
  const { sameWindowTurn, forget: forgetSelection } = useSelectionAcrossWindow(windowOpen, selection, setSelection, (id) => clientRef.current?.projection.getEntity(id) !== undefined);
  const selectLater = useCallback(() => {
    const pick = sameWindowTurn(setSelection);
    return async (ids: readonly string[], primary = ids[0]): Promise<void> => {
      // An object made in an open prefab is drawn (and selectable) once the stage is read again; what an answer is too
      // long to hold arrives with the change feed.
      await refreshStage();
      await waitFor(() => (ids.every((id) => objectOf(id) !== undefined) ? true : null));
      pick({ ids: [...ids], primary: primary ?? null });
    };
  }, [objectOf, refreshStage, sameWindowTurn]);
  // Drop selected ids whose entity is gone (deleted, undone).
  useEffect(() => {
    const present = new Set(entities.map((e) => e.id));
    setSelection((now) => withoutGone(now, (id) => !present.has(id)));
  }, [entities, selection]);

  // The viewport canvas follows the stage element (dock splitters, tabs).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => viewportRef.current?.resize());
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  const [sceneLent, setSceneLent] = useState(false);
  const sceneView = useSceneViewLending(viewportHostRef, viewportRef, setSceneLent);
  // Behind the Game view the Scene view draws nothing (Play is not paid for twice), and while Play is what is seen the
  // editor's voxel workers yield to Play's own (its frame is another realm with its own count).
  useEffect(() => viewportRef.current?.setHidden(centerTab === 'game'), [centerTab]);
  useEffect(() => pageVoxelWorkers.setYielded(voxelWorkersYielded(playing, centerTab === 'game', sceneLent)), [playing, centerTab, sceneLent]);
  // While a prefab is open on its own, what the GameObject menu makes goes into the prefab: under its chosen object, else its root.
  const createParent = useCallback((): string | null => {
    const s = openPrefabRef.current;
    if (s === null) return null;
    const chosen = selectedIdRef.current;
    return chosen !== null && s.entities.some((e) => e.id === chosen) ? chosen : s.rootId;
  }, [openPrefabRef, selectedIdRef]);
  const sceneEditing = useSceneEditing({ clientRef, objectOf, viewportRef, modelFilesRef, selectedIdRef, selectionRef, openPrefabRef, refreshStage, setSelectedId, selectLater, setSelectedCopy, setNotice, reportFailure, registry, refreshEntities, createParent });
  const { editCopiesRef, rename, move, sceneAction } = sceneEditing;
  useFullScreenKey();
  useEditorShortcuts({ viewportRef, gestureRef, shiftRef, workspaceRef, editModeShownRef, selectionRef, setSelectedId, setGizmoMode, scene: sceneEditing, notice: setNotice });
  // An object's full-screen editor on the Scene view (terrain): set aside while the Scene view is not in front.
  const editMode = useEditMode({ entities, selection, setSelection, workspaceDispatch, closeSettings, sceneInFront: centerTab === 'scene' && !windowOpen && !settingsWindow.open });
  /** Open a prefab in the prefab editor (from the project window, a copy, the Inspector). */
  const { open: openStage, close: closeStage } = prefabStage;
  const enterMode = editMode.enter;
  const openPrefab = useCallback(
    async (prefabId: string): Promise<void> => {
      const rootId = await openStage(prefabId);
      if (rootId !== null) enterMode(rootId, 'prefab');
    },
    [openStage, enterMode],
  );
  const entitiesRef = useRef(entities);
  entitiesRef.current = entities;
  /**
   * A double-click (Hierarchy, Scene view) opens the object's editor; a prefab's copy with none opens its prefab
   * (a nested copy's, from inside a prefab).
   */
  const activate = useCallback(
    (entityId: string, kind?: string, activated = false, railMode?: string): boolean => {
      const e = entitiesRef.current.find((x) => x.id === entityId);
      const stagePrefab = prefabStage.stage?.prefabId;
      const onStage = onPrefabStage(e);
      if (!onStage && enterMode(entityId, kind, activated, railMode)) return true;
      const prefabId = activated ? e?.prefab?.prefabId : undefined;
      if (prefabId === undefined) return onStage;
      if (!onStage || prefabId !== stagePrefab) void openPrefab(prefabId);
      return true;
    },
    [enterMode, openPrefab, prefabStage.stage?.prefabId],
  );
  enterEditModeRef.current = activate;
  editModeShownRef.current = editMode.shown;
  // The stage is kept only while the prefab editor is open (leaving it, or opening another editor, closes it).
  const modeKind = editMode.state?.kind;
  // The View menu's voxel views (P pins the previews). The distant view of the world being edited waits for Done, but where it is what is seen (Play's, the map's).
  const voxelViews = useVoxelViews({ clientRef, viewportRef, setNotice, voxelEditing: editMode.shown && (modeKind === 'world' || modeKind === 'structure'), holdFar: centerTab === 'game' || worldMap.state.open ? null : editMode.voxelWorld });
  useEffect(() => {
    if (modeKind !== 'prefab' && prefabStage.stage !== null) closeStage();
  }, [modeKind, prefabStage.stage, closeStage]);

  const dialogs = useEditorDialogs({ clientRef, play, createEntityAt: sceneEditing.createEntityAt });
  const resync = useCallback(() => {
    const c = clientRef.current;
    if (!c) return;
    void c.fullResync().then(() => refreshEntities());
  }, [refreshEntities]);

  const cue = useCuePreview(clientRef);
  const entityEditing = useEntityEditing({ clientRef, objectOf, viewportRef, modelFilesRef, refreshEntities, setNotice, entities, selectedId });
  const prefab = usePrefabAuthoring({ clientRef, selectedIdRef, declarations: content.declarations, runTypedCommand: entityEditing.runTypedCommand, setNotice });
  /** An item chosen in the project window since the last selection: the Inspector shows it. */
  const [inspectedItem, setInspectedItem] = useState<ProjectItem | null>(null);
  useEffect(() => setInspectedItem(null), [selection]);
  const { choosePrefab } = prefab;
  const inspect = useCallback(
    (item: ProjectItem) => {
      setInspectedItem(item);
      if (item.kind === 'prefab') choosePrefab(item.id);
    },
    [choosePrefab],
  );
  /** The Window menu's floating tool windows over the Scene view. */
  const toolWindows = useToolWindows();
  const workareaRef = useRef<HTMLDivElement | null>(null);
  const showToolWindow = useCallback(
    (id: ToolWindowId) => {
      setCenterTab('scene');
      toolWindows.show(id, defaultToolPlace(workareaRef.current, stageRef.current, TOOL_WINDOWS.findIndex((t) => t.id === id)));
    },
    [setCenterTab, toolWindows],
  );
  // ---- Asset files in the game folder -------------
  // The file check (useAssetFileCheck.ts): moved and changed files, Problems rows.
  const fileCheck = useAssetFileCheck(clientRef, ui.connection);
  /** Models the scene view could not show (never silent). */

  // What came from Thirdlight Studio (nothing without one).
  const studio = useStudio({ client: sessionClient, scenes: (sceneHeaders ?? []).map((h) => h.sceneId), viewportRef, modelFilesRef, notice, setNotice });

  const assets = useAssetsWindow({
    clientRef,
    modelFilesRef,
    refreshEntities,
    reportFailure,
    checkFiles: fileCheck.checkFiles,
    catalogTick,
    showAssets: () => setBottomTab('assets'),
    // What a double-click in the project window opens.
    openers: {
      openDocument: (kind, id) => workspaceDispatch({ type: 'open', doc: { kind, id } }),
      isVisualScript: (id) => behaviorViews.find((b) => b.behaviorId === id)?.graph !== undefined,
      openScene: (sceneId) => {
        void sceneAction({ kind: 'open', sceneId }).then(() => sceneAction({ kind: 'activate', sceneId }));
        setCenterTab('scene');
      },
      opensMaterialTab: (id) => {
        const m = materials.find((x) => x.materialId === id);
        return m !== undefined && (m.graph !== undefined || m.shader === 'trim');
      },
      openPrefab: (prefabId) => void openPrefab(prefabId),
      inspect,
      showEnvironment: () => showToolWindow('environment'),
    },
  });
  const assetActions = useAssetActions({
    clientRef,
    viewportRef,
    modelFilesRef,
    selectedAssetId: assets.selectedAssetId,
    selectedAssetIdRef: assets.selectedAssetIdRef,
    setSelectedAssetId: assets.setSelectedAssetId,
    setSelectedId,
    runTypedCommand: entityEditing.runTypedCommand,
    reportFailure,
  });
  const { dropAsset } = assetActions;
  const { filePicker, setFilePicker } = assets;
  const docCmds = useDocumentCommands({ clientRef, viewportRef, workspaceDispatch, setGraphFocus: docState.setGraphFocus });
  const activeScene = sceneHeaders?.find((h) => h.active) ?? null;
  const playControls = usePlayHere({ clientRef, viewportRef, session: playSession, activeSceneId: activeScene?.sceneId, scenePlanes: content.scenePlanes, covered: settingsWindow.open, setNotice });
  const bake = useLightingBake(clientRef, viewportRef, activeScene, sceneRenderer?.api ?? null);
  lightingBakeRef.current = (relayId, sceneId) => {
    const ack = (r: { ok: true; message: string } | { ok: false; code: string; message: string }): void =>
      clientRef.current?.sendRelayAck(r.ok ? { type: 'lighting.bake.ack', relayId, ok: true, message: r.message.slice(0, LIGHTING_BAKE_MESSAGE_MAX) } : { type: 'lighting.bake.ack', relayId, ok: false, error: { code: r.code, message: r.message.slice(0, LIGHTING_BAKE_MESSAGE_MAX) } });
    // The bake runs on the scene the Scene view has open (its surfaces are what is lit).
    if (activeScene === null || activeScene.sceneId !== sceneId) return ack({ ok: false, code: 'scene_not_open', message: activeScene === null ? 'the editor has no scene open' : `the editor has scene "${activeScene.sceneId}" open, not "${sceneId}": open it in the editor first` });
    if (bake.bakeBusy !== null) return ack({ ok: false, code: 'bake_busy', message: 'a bake is running in the editor' });
    void bake.bakeLighting().then((r) => ack(r.ok ? r : { ok: false, code: 'bake_failed', message: r.message }));
  };
  const newMaterialId = useCallback((name: string) => freeItemId(name, 'material', (ids) => clientRef.current?.catalog.taken(ids, ['material']) ?? Promise.resolve(new Set<string>())), []);
  // The decal editor's selection, settings and commands (its tool is armed while the mode shows).
  const decalTools = useDecalTools({ clientRef, viewportRef, materials, sceneId: activeScene?.sceneId ?? null, newMaterialId, setNotice, reportFailure });
  // The decal atlas: the pages the build will make (the decal editor's drawer) and the composed ones the Scene view draws from.
  const decalWatch = useMemo(() => JSON.stringify([materials, entities.flatMap((e) => ((e.components['decal'] as { material?: string } | undefined)?.material ?? [])).sort(), catalogTick]), [materials, entities, catalogTick]);
  const preloadDecalPages = useCallback((ids: readonly string[]) => viewportRef.current?.preloadTextures(ids.map(decalPageTextureKey)) ?? null, []);
  const decalAtlas = useDecalAtlas({ clientRef, watch: decalWatch, preload: preloadDecalPages });
  useEffect(() => {
    decalPagesRef.current = decalAtlas.drawn;
    sendMaterials();
  }, [decalPagesRef, decalAtlas.drawn, sendMaterials]);
  // The vertex paint editor's brush wiring.
  const vertexPaint = useVertexPaintTools({ clientRef, viewportRef, setNotice });
  // The structure editor's tool and commands; a new building opens in it.
  const structureTools = useStructureTools({ clientRef, viewportRef, materials, entities, sceneId: activeScene?.sceneId ?? null, setNotice, created: (id) => void (enterEditModeRef.current(id, 'structure') || setSelectedId(id)) });

  // The voxel brush (the world edit mode, a structure's hand edits) and its palette.
  const voxelBrush = useVoxelBrush({ clientRef, viewportRef, materials, dressings: content.dressings, biomes: content.biomes });

  const scripting = useScripting({ clientRef, projectId: cfg.current.ok ? cfg.current.config.projectId : null, behaviorViews, scriptLibraries: content.scriptLibraries, refreshEntities, workspace, workspaceDispatch, openDocument, playInfo });
  const find = useFindBox({ clientRef, viewportRef, workspaceRef, workspaceDispatch, closeSettings, setSelection, forgetSelection, leaveEditMode: editMode.leave, showProjectTab: () => setBottomTab('assets'), open: assets.projectWindow.open, inspect, memoryOf: scripting.memoryOf });

  // A rejected token is forgotten and asked for again; an unknown project
  // goes back to the picker.
  useEffect(() => {
    if (ui.connection !== 'disconnected' || !cfg.current.ok) return;
    const projectId = cfg.current.config.projectId;
    if (ui.error?.code === 'unauthorized') {
      forgetToken();
      setGate({ kind: 'token', message: 'The backend rejected the access token.' });
    } else if (ui.error?.code === 'project_not_found') {
      setGate({ kind: 'projects', message: `Project "${projectId}" does not exist on this backend.` });
    }
  }, [ui.connection, ui.error]);

  const animatorTools = useAnimatorTools({ clientRef, modelFilesRef, reportFailure, animators, openDocument, sendGraphEdit: docCmds.sendGraphEdit });
  const { modelNodesOf, modelSkinnedOf } = animatorTools;
  // New items, renames and deletes in the project window and the Inspector.
  const items = useItemActions({
    clientRef,
    content,
    workspaceDispatch,
    inspect,
    openDocument,
    onDeleted: (isGone) => setInspectedItem((cur) => (cur !== null && isGone(cur) ? null : cur)),
    chosen: { asset: assets.selectedAssetIdRef, item: inspectedItem },
    clipsOf: animatorTools.clipsOf,
  });
  const cleanUp = useCleanUp({ clientRef, checked: fileCheck.sourceIssues !== null, deleteItems: items.removeAll, setDialog: dialogs.setDialog });

  const { selectedEntity, chosen, structureKey, hierarchyFlags, tagUsage, layerUsage, groupUsage, fieldContext } = useEntityIndexes({ clientRef, viewportRef, loadTextureRef, modelFilesRef, entities, selectedId, selectedIds: selection.ids, liveTransform, content, registry, settings: projectSettings, animator: animatorTools, effectPreview });

  // A hook, so before the early returns below: the UI preview reads the textures and fonts the UI names through the editor's authenticated asset path.
  const uiPreviewAssets = useUiPreviewAssets(clientRef, uiDocuments, uiThemes, catalogTick);

  return {
    activate, openPrefab, prefabStage, sceneEntities, worldMap, voxelViews, spritesPlay, setSpritesPlay, playControls, sceneMenuAt, setSceneMenuAt,
    activeScene, animatorTools, paletteRun, assetActions, assetDropActive, assetSummary, assets, bake, bottomTab, centerTab, cfg, chosen, cleanUp, clientRef, closeSettings, closedScenes, content, cue, decalAtlas, decalTools, dialogs, docCmds, docState, dropAsset, editMode, effectPreview, entities, entityEditing, fieldContext, fileCheck, filePicker, find, gizmoMode, gizmos, groupUsage, hierarchyFlags, iconTable, inspect, inspectedItem, instanceBrush, instanceChunks, items, layerUsage, lightingMode, loadTextureRef, materials, modelFilesRef, modes, move, newMaterialId, notice, noticeTone, occlusionView, openDocument, play, playIframeRef, playInfo, playMode, playStarting, playRenderer, playSession, playing, prefab, prefabSummaries, previewSrc, previewTextureRef, problems, projectSettings, registry, rename, reportFailure, resync, saveSchema, sceneAction, sceneEditing, sceneHeaders, sceneRenderer, sceneView, scripting, seeThroughPreview, selectedCopy, selectedEntity, selectedId, selection, sessionClient, setAssetDropActive, setBottomTab, setCenterTab, setEffectPreview, setFilePicker, setGizmoMode, setGizmos, setLightingMode, setNotice, setOcclusionView, setSeeThroughPreview, setSelectedCopy, setSelectedId, setSelection, setSnapSettingsState, setSnapping, setWindPreview, settings, settingsWindow, showToolWindow, sizes, snapSettings, snapping, splitter, stageRef, stop, structureKey, studio, tagUsage, tileThumbnails, toolWindows, ui, uiPreviewAssets, vertexPaint, structureTools, voxelBrush, viewFailures, viewportHostRef, viewportRef, windPreview, windowOpen, workareaRef, workspace, workspaceDispatch, gate,
  };
}

export type EditorModel = ReturnType<typeof useEditorModel>;
