/**
 * The editor's mount: the session client (backend transport) and the
 * imperative Scene view (its canvas, its assets, the gesture and handle
 * callbacks, the block and terrain tools), the asset tiles' pictures and the
 * catalog's subscription, made once and connected; all of it released on
 * unmount.
 */
import type * as THREE from 'three';
import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { pageSearch, resolveRendererPreference, type MaterialLibrary, type RendererInfo } from '@thirdlight/three-adapter';
import type { readEditorConfig } from '../../config';
import { browserStorage } from '../../session/browser-storage';
import { SessionClient, type ClientUiState, type PlayStartResult } from '../../session/client';
import { storeDrag } from '../../session/drag-store';
import { Gesture } from '../../session/gesture';
import { startsCopy } from '../../session/prefab-copy';
import { boxedObjects, boxedSelection, pickedSelection, type Selection } from '../../session/scene-pick';
import { loadSnapSettings, type SnapSettings } from '../../session/snapping';
import { ViewMemory } from '../../session/view-memory';
import { FLY_SPEED } from '../../viewport/fly-camera';
import { Viewport } from '../../viewport/viewport';
import type { ModelFiles } from '../../viewport/model-files';
import { createSceneViewAssets } from '../../viewport/scene-assets';
import { extractedImagePictures, TileThumbnails } from '../../viewport/thumbnails';
import { editorRendererChoice, setEditorRendererChoice } from '../../viewport/renderer-choice';
import type { WorkspaceAction, WorkspaceState } from '../../session/editor-window';
import type { ClientRef, ReportFailure, SetNotice, ViewportRef } from './commands';
import type { usePlaySession } from './usePlaySession';
import type { useProjectContent } from './useProjectContent';
import type { useSceneEditing } from './useSceneEditing';
import { sceneViewEntities } from './useSceneViewSync';

type PlaySession = ReturnType<typeof usePlaySession>;

export interface EditorMountDeps {
  cfg: MutableRefObject<ReturnType<typeof readEditorConfig>>;
  clientRef: ClientRef;
  viewportRef: ViewportRef;
  /** The Scene view's canvas is put in this host. */
  viewportHostRef: MutableRefObject<HTMLDivElement | null>;
  gestureRef: MutableRefObject<Gesture | null>;
  modelFilesRef: MutableRefObject<ModelFiles | null>;
  materialLibraryRef: MutableRefObject<MaterialLibrary | null>;
  loadTextureRef: MutableRefObject<((assetId: string) => Promise<THREE.Texture | null>) | null>;
  previewTextureRef: MutableRefObject<((key: string, show: (t: THREE.Texture) => void) => THREE.Texture | null) | null>;
  workspaceRef: MutableRefObject<WorkspaceState>;
  snappingRef: MutableRefObject<boolean>;
  shiftRef: MutableRefObject<boolean>;
  enterEditModeRef: MutableRefObject<(entityId: string, kind?: string, activated?: boolean) => boolean>;
  play: Pick<PlaySession, 'setPlaying' | 'setPlayInfo' | 'bridgeRef' | 'forwardRelayRef'>;
  /** Answers the backend's "Bake lighting" requests (the Lighting window's run, made after the mount). */
  lightingBakeRef: MutableRefObject<(relayId: string, sceneId: string, far: boolean, near: boolean) => void>;
  content: ReturnType<typeof useProjectContent>;
  /** The copies' edits (the scene editing hook is made after the mount). */
  editCopies: () => ReturnType<typeof useSceneEditing>['editCopiesRef']['current'];
  /** Forget the asset preview (the assets window is made after the mount). */
  forgetAssetPreview: () => void;
  refreshEntities: () => void;
  setLiveTransform: Dispatch<SetStateAction<{ id: string; position: number[]; rotation: number[]; scale: number[] } | null>>;
  setUi: Dispatch<SetStateAction<ClientUiState>>;
  closeSettings: () => void;
  workspaceDispatch: Dispatch<WorkspaceAction>;
  setSessionClient: Dispatch<SetStateAction<SessionClient | null>>;
  setSceneRenderer: Dispatch<SetStateAction<RendererInfo | null>>;
  setViewFailures: Dispatch<SetStateAction<{ id: string; name: string; code: string; message: string }[]>>;
  setInstanceChunks: Dispatch<SetStateAction<Record<string, number>>>;
  setSelection: Dispatch<SetStateAction<Selection>>;
  setSelectedCopy: Dispatch<SetStateAction<number | null>>;
  /** Where on the page the Scene view's right-click menu is open. */
  setSceneMenuAt: Dispatch<SetStateAction<{ x: number; y: number } | null>>;
  setSnapSettingsState: Dispatch<SetStateAction<SnapSettings>>;
  setTileThumbnails: Dispatch<SetStateAction<TileThumbnails | null>>;
  setCatalogTick: Dispatch<SetStateAction<number>>;
  reportFailure: ReportFailure;
  setNotice: SetNotice;
}

export function useEditorMount(deps: EditorMountDeps): void {
  // The viewport and session client are made once per mount: the effect reads the first render's deps.
  useEffect(() => {
    const { cfg, clientRef, viewportRef, viewportHostRef, gestureRef, modelFilesRef, materialLibraryRef, loadTextureRef, previewTextureRef, workspaceRef, snappingRef, shiftRef, enterEditModeRef, play, content, editCopies, forgetAssetPreview, refreshEntities, setLiveTransform, setUi, closeSettings, workspaceDispatch, setSessionClient, setSceneRenderer, setViewFailures, setInstanceChunks, setSelection, setSelectedCopy, setSceneMenuAt, setSnapSettingsState, setTileThumbnails, setCatalogTick, reportFailure, setNotice } = deps;
    const { setPlaying, setPlayInfo, bridgeRef, forwardRelayRef } = play;
    if (!cfg.current.ok) return;
    const config = cfg.current.config;
    const client = new SessionClient(config, {
      onState: (s) => setUi(s),
      onSceneChanged: () => refreshEntities(),
      onPlayStarted: (r: PlayStartResult & { snapshot: unknown }) => {
        setPlaying(true);
        workspaceDispatch({ type: 'play' });
        closeSettings();
        setPlayInfo((p) => ({
          playSessionId: r.playSessionId,
          playBase: r.playBase,
          snapshot: r.snapshot,
          snapshotId: r.snapshotId,
          revision: r.revision,
          contentId: r.playContent?.contentId ?? p?.contentId ?? null,
          buildId: r.playContent?.buildId ?? p?.buildId ?? null,
          contentPath: r.playContent?.path ?? p?.contentPath ?? null,
        }));
      },
      onPlayStopRequested: (playSessionId) => bridgeRef.current?.stop(playSessionId),
      onPlayStopped: () => {
        setPlaying(false);
        workspaceDispatch({ type: 'played' });
        setPlayInfo(null);
        bridgeRef.current = null;
      },
      onPlayLost: (_id, why) => setNotice(`The backend no longer has this Play (${why}). It runs on here, but what the game has not loaded yet will be missing: stop it and press Play again.`),
      onRelayRequest: (req) => forwardRelayRef.current(req),
      onLightingBakeRequest: (relayId, sceneId, far, near) => deps.lightingBakeRef.current(relayId, sceneId, far, near),
      onVoxelsChanged: (change) => {
        viewportRef.current?.voxelWorlds.changed(change);
        // A running play streaming that world hears it too (the bridge sends only the worlds it streams).
        bridgeRef.current?.sendVoxelsChanged(change);
      },
      onVoxelKitsChanged: () => viewportRef.current?.voxelWorlds.changed('kits'),
    });
    clientRef.current = client;
    setSessionClient(client);

    // The Viewport owns its canvas (a renderer backend change swaps it for a fresh one).
    const canvas = document.createElement('canvas');
    canvas.className = 'tl-viewport';
    viewportHostRef.current!.replaceChildren(canvas);
    const initialRenderer = resolveRendererPreference({ url: pageSearch() });
    setEditorRendererChoice(initialRenderer);
    // What the Scene view loads from assets (models, textures, project materials), in one resource manager:
    // its adapter draws the placements from it, the editor's panels read the same files through it.
    // The resolver is the editor's authenticated byte read; the renderer never receives the token.
    // A placement's file that failed and the editor's own reads that failed, together in Problems.
    let viewFailed: ReadonlyMap<string, { code: string; message: string }> = new Map();
    let filesFailed: ReadonlyMap<string, { code: string; message: string }> = new Map();
    const showFailures = (): void => setViewFailures([...new Map([...filesFailed, ...viewFailed])].map(([id, f]) => ({ id, name: client.content.getAsset(id)?.displayName ?? id, code: f.code, message: f.message })));
    const sceneAssets = createSceneViewAssets({
      client,
      changed: () => viewportRef.current?.materialsChanged(),
      // What the Scene view holds from assets now (tests read it).
      onResources: (r) => viewportHostRef.current?.setAttribute('data-resources', JSON.stringify(r.resident)),
      onSetBuilt: (entityId, chunks) => setInstanceChunks((prev) => (prev[entityId] === chunks ? prev : { ...prev, [entityId]: chunks })),
      onFailuresChanged: (failures) => {
        filesFailed = new Map(failures);
        showFailures();
      },
    });
    const viewMemory = new ViewMemory(browserStorage(), config.projectId, FLY_SPEED);
    const viewport = new Viewport(canvas, {
      onPick: (id, how) => setSelection((now) => pickedSelection(now, id, how)),
      onBox: (objects, box, add) => {
        const ids = boxedObjects(objects, box, (e) => startsCopy(e.prefab, (id) => client.prefabs.getDefinition(id)));
        setSelection((now) => boxedSelection(now, ids, add));
      },
      onGestureBegin: (id) => {
        const base = client.entityTransform(id);
        gestureRef.current = base ? new Gesture(id, client.projection.revision, base) : null;
      },
      onGestureFrame: (id, t) => {
        // The viewport already moved the Object3D (local preview, no traffic);
        // mirror the live transform into the inspector readout.
        // Only the readout changes (the entity list keeps its identity, so nothing else redraws).
        setLiveTransform({ id, position: t.position, rotation: t.rotation, scale: t.scale });
      },
      onGestureEnd: async (_id, transform, others) => {
        const g = gestureRef.current;
        gestureRef.current = null;
        const outcome = g === null ? null : await storeDrag(client, g, transform, others);
        if (outcome?.stored === true) return;
        if (outcome !== null && outcome.refused !== null) reportFailure('Move', outcome.refused);
        // Any outcome other than an accepted commit restores the projection
        // (an accepted commit arrives as mutation.applied and refreshes it).
        refreshEntities();
        viewport.syncEntities(sceneViewEntities(client));
      },
      // A dragged handle (any descriptor handle: sizes, radii, capsules, ranges, cones,
      // directions, paths, polygon corners) — one setComponent on release, one undo step.
      onHandleEdit: (entityId, component, value) => {
        const c = clientRef.current;
        if (!c) return;
        void c.setComponent(entityId, component, value, c.projection.revision).then((r) => {
          // Nothing stored: drawn as it is stored again.
          if (!r.ok) viewport.syncEntities(sceneViewEntities(c));
          // A drag that ends where it began changes nothing: not an error.
          if (!r.ok && (r.response as { code?: string }).code === 'no_change') return;
          reportFailure(component === 'controller' ? 'Collision capsule' : 'Handle edit', r);
        });
      },
      onHandleRefused: (message) => setNotice(`Not stored: ${message}`),
      // One copy of an instance set.
      onCopyPick: (_entityId, index) => {
        viewportRef.current?.setSelectedCopy(index);
        setSelectedCopy(index);
      },
      onCopyTransform: (entityId, index, t) => void editCopies().transform(entityId, index, t),
      onBrushStroke: (entityId, stroke) => editCopies().paint(entityId, stroke),
      onRendererChange: (info) => setSceneRenderer(info),
      onModelFailures: (failures) => {
        viewFailed = failures;
        showFailures();
      },
      onDoublePick: (entityId) => void enterEditModeRef.current(entityId, undefined, true),
      // As in the Hierarchy, the menu is about what was clicked: chosen now, unless it is among the chosen.
      onMenu: (x, y, id) => {
        setSelection((now) => (id === null || now.ids.includes(id) ? now : pickedSelection(now, id, 'replace')));
        setSceneMenuAt({ x, y });
      },
    }, {
      assets: sceneAssets,
      memory: viewMemory,
      snapping: () => snappingRef.current && !shiftRef.current,
      renderer: initialRenderer,
      // The project's voxel worlds, read by range from the backend with the editor's token (in the view's worker).
      voxels: { url: (world) => `${config.authoringOrigin}/api/v1/projects/${encodeURIComponent(config.projectId)}/voxels/${encodeURIComponent(world)}`, headers: { authorization: `Bearer ${config.authoringToken}` }, kits: { api: `${config.authoringOrigin}/api/v1/projects/${encodeURIComponent(config.projectId)}`, projectId: config.projectId, headers: { authorization: `Bearer ${config.authoringToken}` } } },
    });
    setSceneRenderer(viewport.rendererInfo());
    viewportRef.current = viewport;
    viewport.setHidden(workspaceRef.current.view === 'game');
    setSnapSettingsState(loadSnapSettings(browserStorage(), config.projectId));
    const { loadTexture: loadTextureAsset, materialLibrary, files } = sceneAssets;
    loadTextureRef.current = loadTextureAsset;
    previewTextureRef.current = sceneAssets.previewTexture;
    materialLibraryRef.current = materialLibrary;
    modelFilesRef.current = files;
    const thumbnails = new TileThumbnails({
      read: (digest, piece, make) => client.thumbnail(digest, piece, make),
      store: (digest, piece, png) => client.storeThumbnail(digest, piece, png),
      modelBytes: (assetId, version) => client.assetBytes(assetId, version),
      vertexColorsFor: (assetId) => client.content.getAsset(assetId)?.vertexColors ?? 'data',
      renderer: () => editorRendererChoice(),
      extractedImages: (assetId) => extractedImagePictures(client, assetId),
    });
    setTileThumbnails(thumbnails);
    // Records read by id arrived (a model the Scene view waited for) or the catalog changed: draw again.
    let loadedSeen = client.catalog.loaded;
    const unsubscribe = client.catalog.subscribe(() => {
      setCatalogTick((t) => t + 1);
      if (client.catalog.loaded !== loadedSeen) {
        loadedSeen = client.catalog.loaded;
        viewport.syncEntities(sceneViewEntities(client));
        // Conversations read by id (a tab opened, a preview's jumps).
        content.setDialogues(client.getDialogues());
      }
      // An asset's facts changed (a reimport, its vertex colours or default materials): its placements are drawn again.
      viewport.assetsChanged();
    });
    viewport.resize();
    void client.connect();
    refreshEntities();

    const onResize = (): void => viewport.resize();
    const onPageHide = (): void => viewMemory.keepNow();
    window.addEventListener('resize', onResize);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pagehide', onPageHide);
      viewMemory.keepNow();
      unsubscribe();
      setSessionClient(null);
      client.dispose();
      thumbnails.dispose();
      setTileThumbnails(null);
      // The view first: its adapter lets go of what it holds in the assets' manager.
      viewport.dispose();
      sceneAssets.dispose();
      materialLibraryRef.current = null;
      modelFilesRef.current = null;
      forgetAssetPreview();
      clientRef.current = null;
      viewportRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the viewport and session client are made once per mount
  }, []);
}
