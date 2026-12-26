/**
 * The editor's menu bar: File, Edit, GameObject (the descriptors' create
 * entries included), Component (the same list as the Inspector's "+ Add
 * component"), Gizmos, Window and Help. Each item says why it is disabled.
 */
import { resetLayout } from '../layout';
import type { Menu, MenuEntry, MenuItem } from '../MenuBar';
import type { ClientUiState } from '../../session/client';
import type { ProjectedEntity } from '../../session/projection';
import { createEntries, withOtherScene } from '../../session/descriptor-fields';
import { carriers, selectionAddEntries, type SelectionAddEntry } from '../../session/selection-fields';
import type { DescriptorRegistry } from '@thirdlight/project-model';
import type { SceneHeaderView } from '../Hierarchy';
import { resetWorkspaces } from '../workspace/EditorWindow';
import type { SnapSettings } from '../../session/snapping';
import type { Dispatch, SetStateAction } from 'react';
import type { WorkspaceAction, WorkspaceState } from '../../session/editor-window';
import type { SceneEditing } from './useSceneEditing';
import type { EntityEditing } from './useEntityEditing';
import type { EditorDialogsState } from './useEditorDialogs';
import type { OcclusionViewState } from '../../viewport/occlusion-view';
import type { SceneLightingState } from '../../viewport/lighting-view';
import type { WorldMapModel } from '../map/useWorldMap';
import type { VoxelViewsModel } from './useVoxelViews';
import { bottomTabs, type BottomTab } from './dock-tabs';
import { resetToolWindows, TOOL_WINDOWS, type ToolWindowId } from '../tools/tool-windows';

export interface EditorMenuInput {
  registry: DescriptorRegistry | null;
  settings: Record<string, unknown> | null;
  sceneHeaders: SceneHeaderView[] | null;
  closedScenes: { sceneId: string; name: string }[];
  entities: ProjectedEntity[];
  selected: ProjectedEntity | null;
  selectedId: string | null;
  /** Every chosen object, the selected one first (the Component menu adds to and removes from all of them). */
  chosen: readonly ProjectedEntity[];
  ui: ClientUiState;
  snapping: boolean;
  setSnapping: Dispatch<SetStateAction<boolean>>;
  snapSettings: SnapSettings;
  gizmos: { icons: boolean; lights: boolean; colliders: boolean; gameplay: boolean; grid: boolean };
  setGizmos: Dispatch<SetStateAction<{ icons: boolean; lights: boolean; colliders: boolean; gameplay: boolean; grid: boolean }>>;
  effectPreview: boolean;
  setEffectPreview: Dispatch<SetStateAction<boolean>>;
  /** The Scene view plays its sprites. */
  spritesPlay: boolean;
  setSpritesPlay: Dispatch<SetStateAction<boolean>>;
  /** The Scene view's occlusion culling switches (the View menu). */
  occlusionView: OcclusionViewState;
  setOcclusionView: Dispatch<SetStateAction<OcclusionViewState>>;
  /** The Scene view's lighting debug views and pass times (the View menu; the Lighting window's preview shares it). */
  sceneLighting: SceneLightingState;
  /** The world map (the View menu's Map, M). */
  worldMap: Pick<WorldMapModel, 'state' | 'toggle'>;
  /** The Cut-away preview, the previews' pin and the voxel debug views (the View menu's). */
  voxelViews: VoxelViewsModel;
  setSceneLighting: Dispatch<SetStateAction<SceneLightingState>>;
  workspace: WorkspaceState;
  workspaceDispatch: Dispatch<WorkspaceAction>;
  setCenterTab: (key: 'scene' | 'game') => void;
  setBottomTab: (tab: BottomTab) => void;
  /** Show the project window searching for something (`t:prefab`: every prefab). */
  showProject: (search: string) => void;
  /** Open the find box. */
  openFind: () => void;
  /** Open the Project Settings window (at the sub-tab last shown). */
  openProjectSettings: () => void;
  /** Whether a Thirdlight Studio is set up, and the dialog that says where it is. */
  studio: { readonly on: boolean; readonly openSetting: () => void };
  /** Open a floating tool window over the Scene view (or bring it to the front). */
  showToolWindow: (id: ToolWindowId) => void;
  /** Window → Decals: the decal editor (a scene's edit mode). */
  openDecals: () => void;
  /** GameObject → Create prefab from selection. */
  createPrefabFromSelection: () => void;
  /** GameObject → Structure: the pointer draws the building's rectangle on the voxel world's ground. */
  createStructure: () => void;
  resync: () => void;
  /** Open the Clean up dialog (what the project keeps that nothing uses any more). */
  openCleanUp: () => void;
  scene: SceneEditing;
  entity: EntityEditing;
  dialogs: EditorDialogsState;
}

/** Why there is nothing to paste. */
const NOTHING_COPIED = 'copy something first';

export function editorMenus(input: EditorMenuInput): Menu[] {
  const { registry, sceneHeaders, closedScenes, entities, selected, selectedId, chosen, ui, snapping, setSnapping, snapSettings } = input;
  const { gizmos, setGizmos, effectPreview, setEffectPreview, spritesPlay, setSpritesPlay, occlusionView, setOcclusionView, sceneLighting, setSceneLighting, workspace, workspaceDispatch, setCenterTab, setBottomTab, showProject, openProjectSettings, showToolWindow, openDecals, createPrefabFromSelection, createStructure, resync } = input;
  const { clipboardRef, copy, createEmpty, createEntityAt, createFolder, createLight, del, duplicate, newBox, paste, redo, undo } = input.scene;
  const { addComponentTo, colliderFromModel3D, editComponent } = input.entity;
  const { setDialog, openExport, setSnapDraft } = input.dialogs;
  const noSelection = selectedId === null;
  const v4Reason = 'gameplay components need a v4 project (scenes)';
  // The scene allows one directional and one ambient light.
  const hasDirectional = entities.some((e) => e.light?.type === 'directional');
  const hasAmbient = entities.some((e) => e.light?.type === 'ambient');
  const lightReason = (type: string) => `the scene already has its ${type} light (one per scene)`;
  const need = 'select an entity in the hierarchy first';
  // A folder carries no components.
  const noComponentTarget = noSelection || selected?.kind === 'folder';
  const needObject = noSelection ? need : 'a folder has no components';
  /**
   * The GameObject menu's create entries come from the component
   * descriptors (`create`): top-level items, and one submenu per `menu` name
   * (an existing submenu of that name, such as Light, takes its entries).
   */
  const createMenu = ((): { top: MenuEntry[]; into: Map<string, MenuEntry[]> } => {
    const into = new Map<string, MenuEntry[]>();
    const top: MenuEntry[] = [];
    if (registry === null) return { top, into };
    const scenesAll = [...(sceneHeaders ?? []), ...closedScenes];
    const other = scenesAll.find((sc) => sc.sceneId !== (sceneHeaders?.find((h) => h.active)?.sceneId ?? null))?.sceneId ?? null;
    const own = new Set(['Light']);
    const order: string[] = [];
    for (const entry of createEntries(registry)) {
      const needsScene = entry.otherScene.length > 0;
      const reason = sceneHeaders === null ? v4Reason : needsScene && (scenesAll.length < 2 || other === null) ? 'it moves the character to another scene: the project needs a second scene' : null;
      const item: MenuItem = {
        label: entry.label,
        disabled: reason !== null,
        reason: reason ?? '',
        onSelect: () => void createEntityAt(`Create ${entry.label.toLowerCase()}`, needsScene && other !== null ? withOtherScene(entry, other) : entry.args),
      };
      if (entry.menu === null) {
        top.push(item);
        continue;
      }
      if (!into.has(entry.menu)) {
        into.set(entry.menu, []);
        if (!own.has(entry.menu)) order.push(entry.menu);
      }
      into.get(entry.menu)!.push(item);
    }
    for (const m of order) top.push({ label: m, items: into.get(m)! });
    return { top: top.length > 0 ? ['separator', ...top] : top, into };
  })();
  const menus: Menu[] = [
    {
      label: 'File',
      items: [
        { label: 'New project…', onSelect: () => { window.location.search = ''; } },
        { label: 'Open project…', onSelect: () => { window.location.search = ''; } },
        'separator',
        { label: 'Export game…', onSelect: openExport },
        'separator',
        { label: 'Project Settings…', onSelect: () => openProjectSettings() },
        { label: 'Thirdlight Studio…', onSelect: input.studio.openSetting },
        { label: 'Clean up project…', onSelect: input.openCleanUp },
        { label: 'Reload from disk', onSelect: () => resync() },
      ],
    },
    {
      label: 'Edit',
      items: [
        { label: 'Undo', shortcut: 'Ctrl+Z', disabled: ui.undoDepth === 0, reason: 'nothing to undo', onSelect: () => void undo() },
        { label: 'Redo', shortcut: 'Ctrl+Y', disabled: ui.redoDepth === 0, reason: 'nothing to redo', onSelect: () => void redo() },
        'separator',
        { label: 'Duplicate', shortcut: 'Ctrl+D', disabled: noSelection, reason: need, onSelect: () => void duplicate() },
        { label: 'Copy', shortcut: 'Ctrl+C', disabled: noSelection, reason: need, onSelect: () => void copy() },
        { label: 'Paste', shortcut: 'Ctrl+V', disabled: clipboardRef.current === null, reason: NOTHING_COPIED, onSelect: () => void paste() },
        { label: 'Delete', shortcut: 'Del', disabled: noSelection, reason: need, onSelect: () => void del() },
        'separator',
        { label: 'Find…', shortcut: 'Ctrl+K', onSelect: input.openFind },
        'separator',
        { label: `Snapping: ${snapping ? 'on' : 'off'}`, onSelect: () => setSnapping((v) => !v) },
        { label: 'Snapping settings…', onSelect: () => { setSnapDraft({ translateM: String(snapSettings.translateM), rotateDeg: String(snapSettings.rotateDeg), scale: String(snapSettings.scale) }); setDialog('snapping'); } },
      ],
    },
    {
      label: 'GameObject',
      items: [
        { label: 'Folder', onSelect: () => void createFolder() },
        { label: 'Create empty', onSelect: () => void createEmpty() },
        { label: 'Box', onSelect: () => void newBox() },
        { label: 'Light', items: [
          { label: 'Directional light', disabled: hasDirectional, reason: lightReason('directional'), onSelect: () => void createLight('directional') },
          { label: 'Ambient light', disabled: hasAmbient, reason: lightReason('ambient'), onSelect: () => void createLight('ambient') },
          { label: 'Point light', onSelect: () => void createLight('point') },
          { label: 'Spot light', onSelect: () => void createLight('spot') },
          { label: 'Area light', onSelect: () => void createLight('area') },
          { label: 'Hemisphere light', disabled: entities.some((e) => e.light?.type === 'hemisphere'), reason: 'the scene already has a hemisphere light', onSelect: () => void createLight('hemisphere') },
          ...(createMenu.into.get('Light') ?? []),
        ] },
        // The create entries of the component descriptors (a submenu of the same name gains its entries).
        ...createMenu.top,
        'separator',
        // The project window lists them: a model is dragged in or placed from its Inspector, a prefab copy placed from its.
        { label: 'Model from asset…', onSelect: () => showProject('t:model') },
        { label: 'Instance set…', onSelect: () => setDialog('instances') },
        { label: 'Structure', onSelect: () => createStructure() },
        { label: 'Sprite from sheet…', onSelect: () => showProject('t:spritesheet') },
        { label: 'Prefab copy…', onSelect: () => showProject('t:prefab') },
        'separator',
        { label: 'Create prefab from selection', disabled: noSelection, reason: need, onSelect: () => createPrefabFromSelection() },
      ],
    },
    {
      label: 'Component',
      // The same list as the Inspector's "+ Add component" (the descriptors):
      // one item per component, presets as a submenu, and why an item cannot be added.
      items: (() => {
        if (registry === null) return [{ label: 'Loading components…', disabled: true, reason: 'the component descriptions are not loaded yet', onSelect: () => undefined }];
        const entries = selectionAddEntries(registry, chosen);
        const out: MenuEntry[] = [];
        let category: string | null = null;
        for (const c of registry.components) {
          const mine = entries.filter((e) => e.component === c.name);
          if (mine.length === 0) continue;
          if (category !== null && category !== c.category) out.push('separator');
          category = c.category;
          const first = mine[0]!;
          const blocked = noComponentTarget ? needObject : first.reason;
          const pickReason = first.pick.length > 0 ? `choose its ${first.pick.map((p) => p.split('/').pop()).join(', ')} in the Inspector (+ Add component)` : null;
          const add = (e: SelectionAddEntry): void => {
            if (e.takers.length > 0) void addComponentTo(e.takers, c.name, e.value as Record<string, unknown>);
          };
          if (mine.length > 1) {
            const items: MenuEntry[] = mine.map((e) => ({ label: e.label.slice(c.label.length + 2), onSelect: () => add(e) }));
            // A collider from the model's outline.
            if (c.name === 'collider' && first.takers.length > 0) {
              const ids = first.takers;
              items.push({ label: 'Box from model', onSelect: () => void colliderFromModel3D(ids, 'box') }, { label: 'Convex hull from model', onSelect: () => void colliderFromModel3D(ids, 'convex') }, { label: 'Mesh from model', onSelect: () => void colliderFromModel3D(ids, 'mesh') });
            }
            out.push({ label: c.label, disabled: blocked !== null, reason: blocked ?? '', items });
          } else {
            out.push({ label: c.label, disabled: blocked !== null || pickReason !== null, reason: blocked ?? pickReason ?? '', onSelect: () => add(first) });
          }
        }
        const removable = registry.components.filter((c) => selected?.components[c.name] !== undefined && c.name !== 'transform' && c.name !== 'prefab' && c.name !== 'folder');
        out.push('separator');
        out.push({ label: 'Remove', disabled: noSelection || removable.length === 0, reason: noSelection ? need : 'no removable components', items: removable.map((c) => ({ label: c.label, onSelect: () => void editComponent(carriers(chosen, c.name).map((e) => e.id), c.name, null) })) });
        return out;
      })(),
    },
    {
      label: 'Gizmos',
      items: [
        { label: `Icons: ${gizmos.icons ? 'on' : 'off'}`, onSelect: () => setGizmos((g) => ({ ...g, icons: !g.icons })) },
        { label: `Light ranges: ${gizmos.lights ? 'on' : 'off'}`, onSelect: () => setGizmos((g) => ({ ...g, lights: !g.lights })) },
        { label: `Collider outlines: ${gizmos.colliders ? 'on' : 'off'}`, onSelect: () => setGizmos((g) => ({ ...g, colliders: !g.colliders })) },
        { label: `Gameplay paths and areas: ${gizmos.gameplay ? 'on' : 'off'}`, onSelect: () => setGizmos((g) => ({ ...g, gameplay: !g.gameplay })) },
        { label: `Grid: ${gizmos.grid ? 'on' : 'off'}`, onSelect: () => setGizmos((g) => ({ ...g, grid: !g.grid })) },
        { label: `Play selected effects: ${effectPreview ? 'on' : 'off'}`, onSelect: () => setEffectPreview((v) => !v) },
        { label: `Play sprites: ${spritesPlay ? 'on' : 'off'}`, onSelect: () => setSpritesPlay((v) => !v) },
      ],
    },
    {
      label: 'View',
      items: [
        // The Scene view's camera over the whole world, its far field and markers (nothing saved).
        { label: `Map: ${input.worldMap.state.open ? 'on' : 'off'} (M)`, onSelect: () => input.worldMap.toggle() },
        'separator',
        // Play's cut-away round the previews' subject (the selection, or the pinned point) in its voxel room; rooms stay dark.
        { label: `Cut-away preview: ${input.voxelViews.cutAway ? 'on' : 'off'}`, onSelect: () => input.voxelViews.toggleCutAway() },
        { label: `Pin preview at the cursor: ${input.voxelViews.pinned !== null ? 'on' : 'off'} (P)`, onSelect: () => input.voxelViews.togglePin() },
        // The voxel worlds' debug views: unlit tints over the near surfaces, never in Play or an export.
        {
          label: 'Voxels',
          items: (
            [
              ['regions', 'Regions'],
              ['walk', 'Walk graph'],
              ['roles', 'Roles'],
              ['barriers', 'Barriers'],
            ] as const
          ).map<MenuEntry>(([key, label]) => ({ label: `${label}: ${input.voxelViews.views[key] ? 'on' : key === 'barriers' && input.voxelViews.barriersByEditor ? 'on in the editor' : 'off'}`, onSelect: () => input.voxelViews.toggleView(key) })),
        },
        'separator',
        // As Play culls (the project's setting, the renderer's path); off draws everything in view.
        { label: `Occlusion culling: ${occlusionView.culling ? 'on' : 'off'}`, onSelect: () => setOcclusionView((v) => ({ ...v, culling: !v.culling })) },
        { label: `Show culled draws: ${occlusionView.culled ? 'on' : 'off'}`, disabled: !occlusionView.culling, reason: 'occlusion culling is off', onSelect: () => setOcclusionView((v) => ({ ...v, culled: !v.culled })) },
        { label: `Depth pyramid: ${occlusionView.pyramid ? 'on' : 'off'}`, disabled: !occlusionView.culling, reason: 'occlusion culling is off', onSelect: () => setOcclusionView((v) => ({ ...v, pyramid: !v.pyramid })) },
        'separator',
        // The lighting's debug views (the page's own: `?surfaceCacheView=1`, `?probesView=1`) and what each pass costs.
        ...(
          [
            ['cache', 'Cache texels'],
            ['probes', 'Light probes'],
            ['stale', 'Stale pages'],
            ['clusters', 'Light clusters'],
            ['passes', 'Lighting pass times'],
          ] as const
        ).map<MenuEntry>(([key, label]) => ({ label: `${label}: ${sceneLighting[key] === true ? 'on' : 'off'}`, onSelect: () => setSceneLighting((v) => ({ ...v, [key]: !v[key] })) })),
      ],
    },
    {
      label: 'Window',
      items: [
        { label: 'Scene', onSelect: () => setCenterTab('scene') },
        { label: 'Game', onSelect: () => setCenterTab('game') },
        {
          label: 'Editor window',
          disabled: workspace.docs.length === 0,
          reason: 'no item is open (double-click one in the project window)',
          onSelect: () => workspaceDispatch({ type: 'show', on: true }),
        },
        { label: 'Next tab', shortcut: 'Ctrl+Tab', onSelect: () => workspaceDispatch({ type: 'cycle', dir: 1 }) },
        { label: 'Previous tab', shortcut: 'Ctrl+Shift+Tab', onSelect: () => workspaceDispatch({ type: 'cycle', dir: -1 }) },
        { label: workspace.maximized ? 'Restore docks' : 'Maximize centre area', onSelect: () => workspaceDispatch({ type: 'maximize' }) },
        'separator',
        // Scene settings float over the Scene view (it previews them): the editor window steps aside.
        ...TOOL_WINDOWS.map<MenuEntry>((t) => ({ label: t.label, onSelect: () => showToolWindow(t.id) })),
        // The decal editor takes the work area over (a scene's edit mode on the Scene view).
        { label: 'Decals', onSelect: openDecals },
        'separator',
        // A tool window shows in the default view: the editor window steps aside.
        ...bottomTabs(input.studio.on).map<MenuEntry>((t) => ({ label: t.label, onSelect: () => { workspaceDispatch({ type: 'show', on: false }); setBottomTab(t.id); } })),
        'separator',
        { label: 'Full screen', shortcut: 'Shift+F11', onSelect: () => { if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined); else void document.documentElement.requestFullscreen().catch(() => undefined); } },
        { label: 'Reset layout', onSelect: () => { resetLayout(); resetWorkspaces(); resetToolWindows(); window.location.reload(); } },
      ],
    },
    {
      label: 'Help',
      items: [
        { label: 'Keyboard shortcuts', onSelect: () => setDialog('shortcuts') },
        { label: 'About Thirdlight', onSelect: () => setDialog('about') },
      ],
    },
  ];
  return menus;
}

/** The Scene view's right-click menu: playing from that place, pasting on it (null: nothing is copied), going to things, and what the chosen objects' rows offer (null: none is chosen). */
export function sceneContextMenu(p: { playHere: () => void; pasteHere: (() => void) | null; goToChosen: () => void; goToLevel: () => void; chosen: MenuEntry[] | null }): MenuEntry[] {
  return [
    { label: 'Play from here', shortcut: 'Ctrl+Shift+Enter', onSelect: p.playHere },
    { label: 'Paste here', disabled: p.pasteHere === null, reason: NOTHING_COPIED, onSelect: () => p.pasteHere?.() },
    'separator',
    { label: 'Go to the selection', shortcut: 'F', disabled: p.chosen === null, reason: 'nothing is chosen', onSelect: p.goToChosen },
    { label: 'Go to the whole level', shortcut: 'Home', onSelect: p.goToLevel },
    ...(p.chosen === null ? [] : (['separator', ...p.chosen] as MenuEntry[])),
  ];
}

/** The Hierarchy's context menu (right-click a row): what the menu bar does to the selection. */
export function hierarchyContextMenu(scene: Pick<SceneEditing, 'duplicate' | 'copy' | 'paste' | 'clipboardRef' | 'del'>, createPrefabFromSelection: () => void): MenuEntry[] {
  return [
    { label: 'Create prefab from selection', onSelect: createPrefabFromSelection },
    'separator',
    { label: 'Duplicate', shortcut: 'Ctrl+D', onSelect: () => void scene.duplicate() },
    { label: 'Copy', shortcut: 'Ctrl+C', onSelect: () => void scene.copy() },
    { label: 'Paste', shortcut: 'Ctrl+V', disabled: scene.clipboardRef.current === null, reason: NOTHING_COPIED, onSelect: () => void scene.paste() },
    { label: 'Delete', shortcut: 'Del', onSelect: () => void scene.del() },
  ];
}
