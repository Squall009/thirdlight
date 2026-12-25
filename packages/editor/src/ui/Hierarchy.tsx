/**
 * Hierarchy panel (React) — the entity tree.
 *
 * - Rows collapse and expand (the arrow); the object chosen last is shown,
 *   whatever it is closed under and wherever it was chosen (useHierarchyList).
 * - Click selects, Ctrl/Cmd+click toggles, Shift+click selects a range.
 * - Dragging a row (or the selection it belongs to) drops it before a row
 *   (top edge), after it (bottom edge) or into it (middle): into a folder
 *   files it, into an object makes it a child. The empty list area files it
 *   at the root (of its own scene), at the end. World positions are kept by
 *   the command.
 * - Double-click renames.
 * - Right-click shows the context menu for the selection (the row is
 *   selected first when it is not part of it): the prefab, duplicate, copy
 *   and delete entries of the menu bar.
 *
 * - Several scenes: each open scene is a header with its own
 *   tree. Clicking a header makes it the active scene (new objects go
 *   there); the header renames (double-click), toggles "start scene",
 *   deletes an empty scene and closes it. "New scene" and "open scene…"
 *   sit above the list. Dragging between scenes is refused (one command
 *   edits one scene).
 *
 * Every edit is a command issued by the app (`moveEntities`, `updateEntity`,
 * the scene-index ops).
 *
 * Rows are memoised, rebuilt only when the tree's shape changes,
 * and a long list is windowed (useHierarchyList).
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type JSX, type MouseEvent } from 'react';

import {
  draggedRoots,
  dropTarget,
  dropZoneAt,
  nextSelection,
  sceneDrop,
  sceneKey,
  visibleRows,
  type DropTarget,
  type TreeRow,
  type EffectiveEntityFlags,
} from '../session/hierarchy';
import type { ProjectedEntity } from '../session/projection';
import { ContextMenu } from './ContextMenu';
import type { MenuEntry } from './MenuBar';
import { iconSrc, iconTitle, objectIconFor, type IconTable } from '../viewport/icons';
import { ASSET_DRAG_TYPE, parseAssetDrag, type AssetDragPayload } from '../session/placement';
import { useClosedRows, useHierarchyList, type HierarchyAsk, type HierarchyItem } from './useHierarchyList';

interface Props {
  entities: ProjectedEntity[];
  /**
   * Changes whenever the tree's shape or labels change (entities
   * added or removed, parents, order, names, flags, kinds). Absent: the rows
   * are rebuilt whenever `entities` changes.
   */
  structureKey?: string | number;
  /** Effective (inherited) flags per entity id. */
  flags: ReadonlyMap<string, EffectiveEntityFlags>;
  /** The collapse state is remembered per project in this browser. */
  projectId: string;
  selectedIds: readonly string[];
  primaryId: string | null;
  /** What the find box asks for: to show an object's row, or to filter. */
  ask?: HierarchyAsk | null;
  onSelect: (ids: string[], primary: string | null) => void;
  /** A double-click on a row opens the object's edit mode (true: it has one); else the row is renamed. */
  onActivate?: (id: string) => boolean;
  onRename: (id: string, name: string) => void;
  onMove: (ids: string[], parentId: string | null, beforeId: string | null, sceneId?: string) => void;
  /** The open scenes (absent: a single-scene project, one plain tree). */
  scenes?: readonly SceneHeaderView[];
  /** The scenes that are not open in this browser. */
  closedScenes?: readonly { sceneId: string; name: string }[];
  onSceneAction?: (action: SceneAction) => void;
  /**
   * A model asset (or one piece) dropped from the asset tiles: onto a folder
   * files it inside, onto a scene header at that scene's root, elsewhere at
   * the root (of the row's scene).
   */
  onAssetDrop?: (asset: AssetDragPayload, parentId: string | null, sceneId: string | null) => void;
  /** Which component shows which row icon (from the descriptors; absent: none yet). */
  icons?: IconTable;
  /** A row's context menu (right-click): the entries for the selection as it is when the menu shows. */
  contextMenu?: () => MenuEntry[];
  /** The prefab a row starts a copy of (a placed copy's root, or a copy nested in a prefab), by display name; null: none. */
  copyOf?: (e: ProjectedEntity) => { prefabId: string; name: string } | null;
}

const NO_ICONS: IconTable = [];

/** One open scene's header. */
export interface SceneHeaderView {
  sceneId: string;
  name: string;
  start: boolean;
  active: boolean;
  entityCount: number;
}

/** What the scene controls ask the app to do. */
export type SceneAction =
  | { kind: 'activate'; sceneId: string }
  | { kind: 'open'; sceneId: string }
  | { kind: 'close'; sceneId: string }
  /** `environmentFrom`: the scene whose look the new one copies (absent: the engine defaults). */
  | { kind: 'create'; environmentFrom?: string }
  | { kind: 'rename'; sceneId: string; name: string }
  | { kind: 'delete'; sceneId: string }
  | { kind: 'toggleStart'; sceneId: string };

const DRAG_TYPE = 'application/x-thirdlight-entity';

type ListItem = HierarchyItem<SceneHeaderView>;

/** What a row needs from the panel at event time (a stable ref, so rows can be memoised). */
interface RowHandlers {
  click: (ev: MouseEvent<HTMLLIElement>, id: string) => void;
  contextMenu: (ev: MouseEvent<HTMLLIElement>, id: string) => void;
  /** A double-click: the object's edit mode, else a rename. */
  activate: (id: string, name: string) => void;
  dragStart: (ev: DragEvent<HTMLLIElement>, id: string) => void;
  dragEnd: () => void;
  dragOver: (ev: DragEvent<HTMLLIElement>, id: string) => void;
  drop: (ev: DragEvent) => void;
  toggle: (id: string) => void;
  renameDraft: (id: string, draft: string) => void;
  renameCommit: () => void;
  renameCancel: () => void;
}

interface RowProps {
  entity: ProjectedEntity;
  row: TreeRow;
  flags: EffectiveEntityFlags | undefined;
  selected: boolean;
  primary: boolean;
  collapsed: boolean;
  /** The rename draft while this row is being renamed. */
  draft: string | null;
  dropClass: string;
  icons: IconTable;
  /** The prefab this row starts a copy of (null: none). */
  copy: { prefabId: string; name: string } | null;
  handlers: { current: RowHandlers };
}

/** One entity row; memoised on its data (the handlers are a stable ref). */
const HierarchyRow = memo(function HierarchyRow({ entity: e, row: r, flags: f, selected, primary, collapsed: isCollapsed, draft, dropClass, icons, copy, handlers }: RowProps): JSX.Element {
  const inactive = f !== undefined && !f.active;
  const locked = f?.locked === true;
  return (
    <li
      data-entity-id={r.id}
      aria-selected={selected}
      style={{ paddingLeft: `${4 + r.depth * 14}px` }}
      data-prefab-part={e.prefab !== undefined ? e.prefab.prefabId : undefined}
      className={['tl-row', e.prefab !== undefined ? 'is-prefab-part' : '', selected ? 'is-selected' : '', primary ? 'is-primary' : '', inactive ? 'is-inactive' : '', dropClass].join(' ').replace(/\s+/g, ' ').trim()}
      onClick={(ev) => handlers.current.click(ev, r.id)}
      onContextMenu={(ev) => handlers.current.contextMenu(ev, r.id)}
      onDoubleClick={() => handlers.current.activate(r.id, e.name)}
      draggable={draft === null}
      onDragStart={(ev) => handlers.current.dragStart(ev, r.id)}
      onDragEnd={() => handlers.current.dragEnd()}
      onDragOver={(ev) => handlers.current.dragOver(ev, r.id)}
      onDrop={(ev) => handlers.current.drop(ev)}
    >
      {r.hasChildren ? (
        <button
          className="tl-row__twisty"
          aria-label={isCollapsed ? `expand ${e.name}` : `collapse ${e.name}`}
          aria-expanded={!isCollapsed}
          onClick={(ev) => {
            ev.stopPropagation();
            handlers.current.toggle(r.id);
          }}
          onDoubleClick={(ev) => ev.stopPropagation()}
        >
          {isCollapsed ? '▸' : '▾'}
        </button>
      ) : (
        <span className="tl-row__twisty tl-row__twisty--leaf" aria-hidden="true" />
      )}
      {e.kind === 'folder' ? (
        <span className="tl-row__folder" aria-hidden="true" />
      ) : (
        <RowIcon e={e} icons={icons} />
      )}
      <span className={`tl-row__kind tl-row__kind--${e.kind}`}>{e.kind}</span>
      {draft !== null ? (
        <input
          className="tl-row__rename"
          aria-label="rename"
          autoFocus
          value={draft}
          onClick={(ev) => ev.stopPropagation()}
          onChange={(ev) => handlers.current.renameDraft(r.id, ev.target.value)}
          onBlur={() => handlers.current.renameCommit()}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter') handlers.current.renameCommit();
            if (ev.key === 'Escape') handlers.current.renameCancel();
          }}
        />
      ) : (
        <span className="tl-row__name" title={e.prefab !== undefined ? `${e.id} — part of a prefab copy` : e.id}>{e.name}</span>
      )}
      {copy !== null && (
        <span className="tl-row__prefab" data-prefab={copy.prefabId} title={`a copy of the prefab ${copy.name} (double-click to open it)`}>
          {copy.name}
        </span>
      )}
      {locked && (
        <span className="tl-row__flag" role="img" aria-label="locked" title={f?.inheritedFrom.locked ? 'locked by a folder above' : 'locked'}>
          <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
            <rect x="2" y="5.5" width="8" height="5.5" rx="1" fill="currentColor" />
            <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </span>
      )}
      {f?.static === true && <span className="tl-row__flag tl-row__flag--static" title="static">S</span>}
      {f?.keepLoaded === true && (
        <span className="tl-row__flag tl-row__flag--kept" data-flag="kept" title={f.inheritedFrom.keepLoaded !== undefined ? 'kept loaded with the object above' : 'kept loaded: survives scene changes'}>
          K
        </span>
      )}
      {!e.visible && <span className="tl-row__flag tl-row__flag--hidden" data-flag="hidden" title="starts hidden in the game">H</span>}
    </li>
  );
});

export function Hierarchy({ entities, structureKey, flags, projectId, selectedIds, primaryId, ask = null, onSelect, onActivate, onRename, onMove, scenes, closedScenes, onSceneAction, onAssetDrop, icons = NO_ICONS, contextMenu, copyOf }: Props): JSX.Element {
  const [filter, setFilter] = useState('');
  /** Where the context menu shows (null: closed). */
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenuAt(null), []);
  const [renaming, setRenaming] = useState<{ id: string; draft: string } | null>(null);
  const [renamingScene, setRenamingScene] = useState<{ sceneId: string; draft: string } | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  /** The scene whose look "+ Scene" copies ('' : the engine defaults). */
  const [newLook, setNewLook] = useState('');
  const [drop, setDrop] = useState<{ targetId: string | null; target: DropTarget } | null>(null);
  const dragging = useRef<string[] | null>(null);
  const anchor = useRef<string | null>(null);
  const closedRows = useClosedRows(projectId);
  const { closed: collapsed, toggle: toggleCollapsed } = closedRows;
  useEffect(() => {
    if (ask !== null) setFilter('filter' in ask ? ask.filter : '');
  }, [ask]);

  // One tree per open scene (a collapsed scene hides its tree).
  // Rebuilt only when the tree's shape changes (`structureKey`),
  // not when an object moves or a component value changes.
  const shapeKey = structureKey ?? entities;
  const sceneTrees = useMemo(
    () =>
      scenes === undefined
        ? null
        : scenes.map((sc) => ({
            scene: sc,
            rows: collapsed.has(sceneKey(sc.sceneId)) ? [] : visibleRows(entities.filter((e) => e.sceneId === sc.sceneId), collapsed, filter),
          })),
    // `entities` is read through `shapeKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- entities are read through shapeKey so transform-only edits don't rebuild the tree
    [scenes, shapeKey, collapsed, filter],
  );
  const rows: TreeRow[] = useMemo(
    () => (sceneTrees !== null ? sceneTrees.flatMap((t) => t.rows) : visibleRows(entities, collapsed, filter)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- entities are read through shapeKey so transform-only edits don't rebuild the rows
    [sceneTrees, shapeKey, collapsed, filter],
  );
  const byId = useMemo(() => new Map(entities.map((e) => [e.id, e])), [entities]);
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);

  // The flat item list (scene headers and rows) and, when windowed, each item's top.
  const items: ListItem[] = useMemo(
    () => (sceneTrees === null ? rows.map((row) => ({ type: 'row' as const, row })) : sceneTrees.flatMap((t) => [{ type: 'scene' as const, scene: t.scene }, ...t.rows.map((row) => ({ type: 'row' as const, row }))])),
    [sceneTrees, rows],
  );
  const get = useCallback((id: string) => byId.get(id), [byId]);
  const list = useHierarchyList({ items, rows: closedRows, primaryId, ask, get, filtered: filter.trim() !== '', keep: renaming?.id ?? null });

  const commitRename = (): void => {
    if (renaming !== null) {
      const name = renaming.draft.trim();
      const current = byId.get(renaming.id);
      if (name !== '' && current !== undefined && name !== current.name) onRename(renaming.id, name);
    }
    setRenaming(null);
  };

  const endDrag = (): void => {
    dragging.current = null;
    setDrop(null);
    setHint(null);
  };
  /** A drop on a scene header files the dragged objects at that scene's root. */
  const isAssetDrag = (ev: DragEvent): boolean => onAssetDrop !== undefined && ev.dataTransfer.types.includes(ASSET_DRAG_TYPE);
  const overScene = (ev: DragEvent<HTMLLIElement>, sceneId: string): void => {
    if (isAssetDrag(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      ev.dataTransfer.dropEffect = 'copy';
      setDrop({ targetId: sceneKey(sceneId), target: { parentId: null, beforeId: null, zone: 'into' } });
      return;
    }
    if (!ev.dataTransfer.types.includes(DRAG_TYPE) || dragging.current === null) return;
    ev.stopPropagation();
    const target = sceneDrop(entities, dragging.current, sceneId);
    if (target === null) {
      ev.dataTransfer.dropEffect = 'none';
      setDrop(null);
      setHint('The dragged objects are in several scenes: move them one scene at a time.');
      return;
    }
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'move';
    setHint(null);
    setDrop({ targetId: sceneKey(sceneId), target: { ...target, zone: 'after' } });
  };
  const overRow = (ev: DragEvent<HTMLLIElement>, id: string): void => {
    if (isAssetDrag(ev)) {
      // A model lands in the folder under the pointer, or next to the row it is over.
      const row = byId.get(id);
      const folder = row?.kind === 'folder' ? id : row?.parentId !== null && row?.parentId !== undefined && byId.get(row.parentId)?.kind === 'folder' ? row.parentId : null;
      ev.preventDefault();
      ev.stopPropagation();
      ev.dataTransfer.dropEffect = 'copy';
      setDrop({ targetId: folder ?? id, target: { parentId: folder, beforeId: null, zone: folder === null ? 'after' : 'into' } });
      return;
    }
    if (!ev.dataTransfer.types.includes(DRAG_TYPE) || dragging.current === null) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    const target = dropTarget(entities, dragging.current, id, dropZoneAt(ev.clientY - rect.top, rect.height));
    ev.stopPropagation();
    if (target === null) {
      ev.dataTransfer.dropEffect = 'none';
      setDrop(null);
      const dragged = dragging.current;
      if (scenes !== undefined && new Set(dragged.map((d) => byId.get(d)?.sceneId)).size > 1) setHint('The dragged objects are in several scenes: move them one scene at a time.');
      return;
    }
    setHint(null);
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'move';
    setDrop({ targetId: id, target });
  };
  const dropOn = (ev: DragEvent): void => {
    ev.preventDefault();
    ev.stopPropagation();
    if (isAssetDrag(ev)) {
      const asset = parseAssetDrag(ev.dataTransfer.getData(ASSET_DRAG_TYPE));
      const targetId = drop?.targetId ?? null;
      const parentId = drop?.target.parentId ?? null;
      endDrag();
      if (asset === null) return;
      const sceneId =
        targetId !== null && targetId.startsWith(sceneKey(''))
          ? targetId.slice(sceneKey('').length)
          : targetId !== null
            ? (byId.get(targetId)?.sceneId ?? null)
            : null;
      onAssetDrop?.(asset, parentId, sceneId);
      return;
    }
    const ids = dragging.current;
    const target = drop?.target ?? null;
    endDrag();
    if (ids !== null && target !== null) onMove(ids, target.parentId, target.beforeId, target.sceneId);
  };

  const dropClass = (id: string): string => {
    if (drop === null || drop.targetId !== id) return '';
    return drop.target.zone === 'into' ? 'is-drop' : drop.target.zone === 'before' ? 'is-drop-before' : 'is-drop-after';
  };

  // The rows' event handlers read the panel's latest state through this ref.
  const handlers = useRef<RowHandlers>(null as unknown as RowHandlers);
  handlers.current = {
    click: (ev, id) => {
      const next = nextSelection(selectedIds, anchor.current, id, { toggle: ev.ctrlKey || ev.metaKey, range: ev.shiftKey }, rows);
      anchor.current = next.anchor;
      onSelect(next.ids, next.primary);
    },
    contextMenu: (ev, id) => {
      if (contextMenu === undefined) return;
      ev.preventDefault();
      // Right-click on a row outside the selection selects it first (the menu acts on the selection).
      if (!selected.has(id)) {
        anchor.current = id;
        onSelect([id], id);
      }
      setMenuAt({ x: ev.clientX, y: ev.clientY });
    },
    activate: (id, name) => {
      if (onActivate?.(id) !== true) setRenaming({ id, draft: name });
    },
    dragStart: (ev, id) => {
      // Dragging a selected row drags the whole selection.
      const ids = selected.has(id) ? draggedRoots(entities, selectedIds) : [id];
      if (!selected.has(id)) {
        anchor.current = id;
        onSelect([id], id);
      }
      dragging.current = ids;
      ev.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
      ev.dataTransfer.effectAllowed = 'move';
    },
    dragEnd: endDrag,
    dragOver: overRow,
    drop: dropOn,
    toggle: toggleCollapsed,
    renameDraft: (id, draft) => setRenaming({ id, draft }),
    renameCommit: commitRename,
    renameCancel: () => setRenaming(null),
  };

  const renderRow = (r: TreeRow): JSX.Element | null => {
    const e = byId.get(r.id);
    if (!e) return null;
    return (
      <HierarchyRow
        key={r.id}
        entity={e}
        row={r}
        flags={flags.get(r.id)}
        selected={selected.has(r.id)}
        primary={r.id === primaryId}
        collapsed={collapsed.has(r.id)}
        draft={renaming?.id === r.id ? renaming.draft : null}
        dropClass={dropClass(r.id)}
        icons={icons}
        copy={copyOf?.(e) ?? null} handlers={handlers}
      />
    );
  };

  const renderSceneHeader = (sc: SceneHeaderView): JSX.Element => {
    const sceneCollapsed = collapsed.has(sceneKey(sc.sceneId));
    return (
      <li
        key={sceneKey(sc.sceneId)}
        data-scene-id={sc.sceneId}
        aria-label={`scene ${sc.name}`}
        aria-current={sc.active ? 'true' : undefined}
        className={['tl-scene-header', sc.active ? 'is-active' : '', dropClass(sceneKey(sc.sceneId))].join(' ').trim()}
        onClick={() => onSceneAction?.({ kind: 'activate', sceneId: sc.sceneId })}
        onDragOver={(ev) => overScene(ev, sc.sceneId)}
        onDrop={dropOn}
      >
        <button
          className="tl-row__twisty"
          aria-label={sceneCollapsed ? `expand scene ${sc.name}` : `collapse scene ${sc.name}`}
          aria-expanded={!sceneCollapsed}
          onClick={(ev) => {
            ev.stopPropagation();
            toggleCollapsed(sceneKey(sc.sceneId));
          }}
        >
          {sceneCollapsed ? '▸' : '▾'}
        </button>
        {renamingScene?.sceneId === sc.sceneId ? (
          <input
            className="tl-row__rename"
            aria-label="rename scene"
            autoFocus
            value={renamingScene.draft}
            onClick={(ev) => ev.stopPropagation()}
            onChange={(ev) => setRenamingScene({ sceneId: sc.sceneId, draft: ev.target.value })}
            onBlur={() => {
              const name = renamingScene.draft.trim();
              if (name !== '' && name !== sc.name) onSceneAction?.({ kind: 'rename', sceneId: sc.sceneId, name });
              setRenamingScene(null);
            }}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur();
              if (ev.key === 'Escape') setRenamingScene(null);
            }}
          />
        ) : (
          <span
            className="tl-scene-header__name"
            title={sc.sceneId}
            onDoubleClick={(ev) => {
              ev.stopPropagation();
              setRenamingScene({ sceneId: sc.sceneId, draft: sc.name });
            }}
          >
            {sc.name}
          </span>
        )}
        {sc.active && <span className="tl-scene-header__badge tl-scene-header__badge--active">active</span>}
        {sc.start && <span className="tl-scene-header__badge">start</span>}
        <span className="tl-scene-header__tools">
          <button
            aria-label={`start scene ${sc.name}`}
            aria-pressed={sc.start}
            title={sc.start ? 'The game starts with this scene (click to remove it from the start set)' : 'Add to the scenes the game starts with'}
            onClick={(ev) => {
              ev.stopPropagation();
              onSceneAction?.({ kind: 'toggleStart', sceneId: sc.sceneId });
            }}
          >
            ★
          </button>
          {sc.entityCount === 0 && (
            <button
              aria-label={`delete scene ${sc.name}`}
              title="Delete this empty scene"
              onClick={(ev) => {
                ev.stopPropagation();
                onSceneAction?.({ kind: 'delete', sceneId: sc.sceneId });
              }}
            >
              🗑
            </button>
          )}
          {scenes !== undefined && scenes.length > 1 && (
            <button
              aria-label={`close scene ${sc.name}`}
              title="Close (hide) this scene in this browser"
              onClick={(ev) => {
                ev.stopPropagation();
                onSceneAction?.({ kind: 'close', sceneId: sc.sceneId });
              }}
            >
              ×
            </button>
          )}
        </span>
      </li>
    );
  };

  const renderItem = (it: ListItem): JSX.Element | null => (it.type === 'scene' ? renderSceneHeader(it.scene) : renderRow(it.row));

  /** What the rows that are not drawn take above and below the drawn ones (a windowed list). */
  const spacer = (px: number): JSX.Element | false => list.windowed && <li className="tl-hierarchy__spacer" role="presentation" aria-hidden="true" style={{ height: `${px}px` }} />;

  return (
    <div className="tl-panel tl-hierarchy">
      <div className="tl-panel__title">Hierarchy</div>
      <input
        className="tl-hierarchy__filter"
        placeholder="filter…"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      {scenes !== undefined && (
        <div className="tl-hierarchy__scenes">
          <button className="tl-btn" onClick={() => onSceneAction?.({ kind: 'create', ...(newLook !== '' ? { environmentFrom: newLook } : {}) })}>
            + Scene
          </button>
          <select aria-label="new scene look" title="The new scene's sky, fog, post-processing and wind" value={scenes.some((sc) => sc.sceneId === newLook) ? newLook : ''} onChange={(ev) => setNewLook(ev.target.value)}>
            <option value="">engine default look</option>
            {scenes.map((sc) => (
              <option key={sc.sceneId} value={sc.sceneId}>
                look of {sc.name}
              </option>
            ))}
          </select>
          {closedScenes !== undefined && closedScenes.length > 0 && (
            <select
              aria-label="open scene"
              value=""
              onChange={(ev) => {
                if (ev.target.value !== '') onSceneAction?.({ kind: 'open', sceneId: ev.target.value });
              }}
            >
              <option value="">open scene…</option>
              {closedScenes.map((c) => (
                <option key={c.sceneId} value={c.sceneId}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {hint !== null && <div className="tl-hierarchy__hint" role="status">{hint}</div>}
      <ul
        ref={list.listRef}
        className={['tl-hierarchy__list', drop !== null && drop.targetId === null ? 'is-drop-root' : '', list.windowed ? 'is-windowed' : ''].join(' ').replace(/\s+/g, ' ').trim()}
        aria-label="Hierarchy"
        data-rows={rows.length}
        onScroll={list.onScroll}
        onDragOver={(ev) => {
          if (isAssetDrag(ev)) {
            ev.preventDefault();
            ev.dataTransfer.dropEffect = 'copy';
            setDrop({ targetId: null, target: { parentId: null, beforeId: null, zone: 'after' } });
            return;
          }
          if (!ev.dataTransfer.types.includes(DRAG_TYPE) || dragging.current === null) return;
          // With several scenes the empty area files at the root of the scene
          // the dragged objects live in (they must share one).
          if (scenes !== undefined) {
            const first = byId.get(dragging.current[0] ?? '')?.sceneId;
            if (first === undefined || sceneDrop(entities, dragging.current, first) === null) return;
          }
          ev.preventDefault();
          setDrop({ targetId: null, target: { parentId: null, beforeId: null, zone: 'after' } });
        }}
        onDragLeave={(ev) => {
          if (ev.currentTarget === ev.target) setDrop(null);
        }}
        onDrop={dropOn}
      >
        {spacer(list.above)}
        {list.drawn.map((i) => renderItem(items[i]!))}
        {spacer(list.below)}
        {rows.length === 0 && <li className="tl-row tl-row--empty">no entities</li>}
      </ul>
      {menuAt !== null && contextMenu !== undefined && <ContextMenu at={menuAt} items={contextMenu()} label="Hierarchy context menu" onClose={closeMenu} />}
    </div>
  );
}

/** What a row's object is: the icon the Scene view's billboard shows too, with a tooltip naming the type. */
function RowIcon({ e, icons }: { e: ProjectedEntity; icons: IconTable }): JSX.Element {
  const icon = objectIconFor(e, icons);
  const title = iconTitle(icon);
  return <img className="tl-row__icon" src={iconSrc(icon.kind)} alt="" aria-hidden="true" title={title} data-icon={icon.kind} />;
}
