/**
 * Which edit mode is open, on which object, and what it does to the rest of
 * the editor.
 *
 * Entering (a double-click on the object in the Hierarchy or the Scene view,
 * the Inspector's Edit button, or right after the object is made) brings the
 * Scene view to the front, closes the editor window and Project Settings, and
 * clears the selection; Done (or Esc) selects again what was selected before
 * (what still exists). The mode stays open while it is set aside — the Game
 * view in front (Play), the editor window or Project Settings over it — and
 * shows again when the Scene view is back. It closes by itself when its
 * object is gone or no longer has what it edits (deleted, undone).
 *
 * Every editor opens in Navigate (no tool armed: a drag orbits, a click
 * selects); picking a tool arms it, Esc or a click on its tile drops it, and
 * Space arms the last one again. Whether a tool is armed is the shell's, the
 * same in every editor; which tool is the column's own remembered state.
 *
 * A scene's mode (decals) opens on no object: from its menu entry or button,
 * or from a double-click on one of the objects it edits, which it then has
 * selected (`focus`). It closes only with Done.
 *
 * Browser-only (React).
 */
import { useCallback, useEffect, useRef, useState, type Dispatch } from 'react';

import type { WorkspaceAction } from '../../session/editor-window';
import type { ProjectedEntity } from '../../session/projection';
import { editModeFor, editModeKind, editModeVia, isSceneMode, type EditModeKind } from './modes';

export interface EditModeState {
  readonly kind: string;
  /** The edited object ('' for a scene's mode). */
  readonly entityId: string;
  /** A scene's mode: the object it was opened on (selected on entering); null: none. */
  readonly focus: string | null;
  /** The rail's mode shown. */
  readonly mode: string;
  /** The rest of the scene shown around the object (not pickable). */
  readonly context: boolean;
  /** A tool is armed (false: Navigate). Kept across the rail's modes; a mode without a tool grid is in Navigate anyway. */
  readonly armed: boolean;
}

export interface EditModeDeps {
  entities: readonly ProjectedEntity[];
  selection: { ids: string[]; primary: string | null };
  setSelection: (s: { ids: string[]; primary: string | null }) => void;
  workspaceDispatch: Dispatch<WorkspaceAction>;
  closeSettings: () => void;
  /** The Scene view is in front with nothing over it (else the mode is set aside). */
  sceneInFront: boolean;
}

export function useEditMode(deps: EditModeDeps) {
  const { entities, setSelection, workspaceDispatch, closeSettings, sceneInFront } = deps;
  const [state, setState] = useState<EditModeState | null>(null);
  /** The selection before the mode opened (restored on Done). */
  const saved = useRef<{ ids: string[]; primary: string | null } | null>(null);
  /** The edited object was in the projection since the mode opened (a new one arrives after it is entered). */
  const seen = useRef(false);
  /**
   * The working view the view still owes the mode (entered, not framed yet; not again on coming back from Play):
   * 'always' for an object just made, 'away' — only if the view is not already working on it — for one entered.
   */
  const owesFrame = useRef<'always' | 'away' | null>(null);
  /** The rail's mode last shown, per editor (for this page). */
  const lastMode = useRef(new Map<string, string>());
  const selectionRef = useRef(deps.selection);
  selectionRef.current = deps.selection;
  const entitiesRef = useRef(entities);
  entitiesRef.current = entities;

  /**
   * Open the edit mode of an object (`kind`: an object just made, maybe not in the projection yet); false when it has
   * none. `activated`: a double-click asks, which opens only the editors that open that way. `railMode`: the rail's
   * mode it opens in (absent: the one last shown).
   */
  const enter = useCallback(
    (entityId: string, kind?: string, activated = false, railMode?: string): boolean => {
      let e = entitiesRef.current.find((x) => x.id === entityId);
      let k: EditModeKind | undefined = e !== undefined ? editModeFor(e, activated) : kind !== undefined ? editModeKind(kind) : undefined;
      // An object that belongs to another (rooms drawn on a block layer) opens that one's editor in its mode.
      let viaMode: string | undefined = railMode;
      const via = k === undefined && e !== undefined ? editModeVia(e, entitiesRef.current) : undefined;
      if (via !== undefined) {
        e = entitiesRef.current.find((x) => x.id === via.entityId);
        k = e !== undefined ? editModeKind(via.kind) : undefined;
        entityId = via.entityId;
        viaMode = via.mode;
      }
      if (k === undefined) return false;
      if (saved.current === null) saved.current = { ids: selectionRef.current.ids, primary: selectionRef.current.primary };
      seen.current = e !== undefined;
      const scene = isSceneMode(k);
      // A scene's mode keeps the view where it is (it shows the whole scene).
      owesFrame.current = scene ? null : kind !== undefined ? 'always' : 'away';
      setSelection({ ids: [], primary: null });
      const focus = scene && entityId !== '' ? entityId : null;
      const mode = viaMode ?? (focus !== null && isSceneMode(k) ? k.focusMode : undefined) ?? lastMode.current.get(k.kind) ?? k.rail[0]?.id ?? '';
      if (viaMode !== undefined) lastMode.current.set(k.kind, viaMode);
      setState({ kind: k.kind, entityId: scene ? '' : entityId, focus, mode, context: false, armed: false });
      workspaceDispatch({ type: 'view', view: 'scene' });
      workspaceDispatch({ type: 'show', on: false });
      closeSettings();
      return true;
    },
    [setSelection, workspaceDispatch, closeSettings],
  );

  /** Open a scene's mode by its kind (a menu entry, a toolbar button): no object is focused. */
  const open = useCallback((kind: string): boolean => enter('', kind), [enter]);

  /** Close the mode (Done): the selection from before it opened comes back. */
  const leave = useCallback(() => {
    setState(null);
    const s = saved.current;
    saved.current = null;
    if (s === null) return;
    const exists = new Set(entitiesRef.current.map((e) => e.id));
    const ids = s.ids.filter((id) => exists.has(id));
    setSelection({ ids, primary: s.primary !== null && exists.has(s.primary) ? s.primary : (ids.at(-1) ?? null) });
  }, [setSelection]);

  const setMode = useCallback((mode: string) => {
    setState((s) => {
      if (s === null || s.mode === mode) return s;
      lastMode.current.set(s.kind, mode);
      return { ...s, mode };
    });
  }, []);

  /** The working view the shell still owes (null: none), and that it is settled. */
  const frameOwed = useCallback((): 'always' | 'away' | null => owesFrame.current, []);
  const frameDone = useCallback((): void => {
    owesFrame.current = null;
  }, []);

  const toggleContext = useCallback(() => setState((s) => (s === null ? s : { ...s, context: !s.context })), []);

  /** Arm the mode's tool (its remembered tile), or drop it (Navigate). */
  const setArmed = useCallback((armed: boolean) => setState((s) => (s === null || s.armed === armed ? s : { ...s, armed })), []);

  const kind = state === null ? undefined : editModeKind(state.kind);
  const scene = kind !== undefined && isSceneMode(kind);
  const entity = state === null || scene ? undefined : entities.find((e) => e.id === state.entityId);
  // Gone, or no longer what the mode edits (deleted, its component removed, undone): an object's mode closes.
  useEffect(() => {
    if (state === null || scene) return;
    if (entity !== undefined) seen.current = true;
    if ((entity === undefined && seen.current) || (entity !== undefined && kind?.applies(entity) !== true)) leave();
  }, [state, entity, kind, scene, leave]);

  const shown = state !== null && kind !== undefined && (scene || entity !== undefined) && sceneInFront;
  /** The voxel world the open mode edits, while it is set aside too (null: none). */
  const voxelWorld = state === null ? null : (kind?.voxelWorld?.({ entity, focus: state.focus, entities }) ?? null);
  return { state, entity, kind, shown, voxelWorld, enter, open, leave, setMode, toggleContext, setArmed, frameOwed, frameDone };
}

export type EditMode = ReturnType<typeof useEditMode>;
