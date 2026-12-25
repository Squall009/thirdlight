/**
 * The editor's keyboard shortcuts (tools, going to what is chosen or to the
 * whole level, the world map, delete, undo/redo, duplicate/copy/paste, the
 * instance brush's keys) and Shift held to turn snapping off for one gesture.
 * Never while typing into a field; with the editor window or an edit mode
 * showing only undo/redo stay on (an edit mode has its own key map,
 * `edit-keys.ts`). Play's keys are `usePlayHere`'s.
 */
import { useEffect, type MutableRefObject } from 'react';
import { copyAction } from '../../session/clipboard';
import { Gesture } from '../../session/gesture';
import { activeDoc, type WorkspaceState } from '../../session/editor-window';
import type { GizmoMode } from '../../viewport/viewport';
import type { ViewportRef } from './commands';
import type { SceneEditing } from './useSceneEditing';
import { toggleWorldMap } from '../map/useWorldMap';
import { togglePreviewPin } from './useVoxelViews';

export interface EditorShortcutsDeps {
  viewportRef: ViewportRef;
  gestureRef: MutableRefObject<Gesture | null>;
  shiftRef: MutableRefObject<boolean>;
  workspaceRef: MutableRefObject<WorkspaceState>;
  /** An edit mode shows over the default view. */
  editModeShownRef: MutableRefObject<boolean>;
  /** The chosen objects' ids. */
  selectionRef: MutableRefObject<readonly string[]>;
  setSelectedId: (id: string | null) => void;
  setGizmoMode: (mode: GizmoMode) => void;
  scene: Pick<SceneEditing, 'undo' | 'redo' | 'del' | 'editRef'>;
  /** Says something where the editor says things (the preview pin's refusal). */
  notice: (text: string | null) => void;
}

export function useEditorShortcuts(deps: EditorShortcutsDeps): void {
  const { viewportRef, gestureRef, shiftRef, workspaceRef, editModeShownRef, selectionRef, setSelectedId, setGizmoMode } = deps;
  const { undo, redo, del, editRef } = deps.scene;
  // Local snapping is a gesture option: default on, Shift disables it for the
  // gesture in flight (never persisted). Esc cancels the
  // gesture and sends nothing.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Shift') shiftRef.current = true;
      if (e.key === 'Escape' && viewportRef.current?.cancelGesture()) {
        gestureRef.current = null;
        // Taken: the Esc that cancels a stroke or drag does not also close a window or leave an edit mode.
        e.preventDefault();
        return;
      }
      // Editor shortcuts — never while typing into a field.
      const t = e.target as HTMLElement | null;
      const typing = t !== null && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      // With the editor window or an edit mode showing, the scene's shortcuts
      // (delete, tools, frame, copy/paste) stay off; undo/redo remain global.
      const sceneHidden = activeDoc(workspaceRef.current) !== null || editModeShownRef.current;
      if (!typing && sceneHidden && (e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        void (e.key.toLowerCase() === 'z' && !e.shiftKey ? undo() : redo());
        return;
      }
      // The instance brush, armed, takes the shared brush keys ([ ] size, F resize in the view, X paint/erase) before the scene's.
      if (!typing && !sceneHidden && viewportRef.current?.toolKey(e, ['brush']) === true) {
        e.preventDefault();
        return;
      }
      if (!typing && !sceneHidden) {
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        if (mod && key === 'z') {
          e.preventDefault();
          void (e.shiftKey ? redo() : undo());
          return;
        }
        if (mod && key === 'y') {
          e.preventDefault();
          void redo();
          return;
        }
        const copying = copyAction(e);
        if (copying !== null) {
          // Text marked in the page (a message of the Console) is copied by the browser as well.
          if (copying !== 'copy') e.preventDefault();
          void editRef.current[copying]();
          return;
        }
        if (!mod && !e.altKey) {
          if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            void del();
            return;
          }
          const mode = key === 'w' ? 'translate' : key === 'e' ? 'rotate' : key === 'r' ? 'scale' : null;
          if (mode !== null) {
            setGizmoMode(mode);
            return;
          }
          // The world map (the View menu's Map): the view's camera over the whole world, or back.
          if (key === 'm') {
            e.preventDefault();
            toggleWorldMap(viewportRef.current);
            return;
          }
          // The previews' pin (the View menu's): their subject at the voxel point under the cursor, or following the selection again.
          if (key === 'p') {
            e.preventDefault();
            void togglePreviewPin(viewportRef.current, deps.notice);
            return;
          }
          // To the chosen objects, or to the whole level (the world map closes for it).
          const chosen = selectionRef.current;
          if ((key === 'home' && !e.defaultPrevented) || (key === 'f' && chosen.length > 0)) {
            e.preventDefault();
            const view = viewportRef.current;
            view?.views.map.set(false);
            if (key === 'home') view?.framing.goToLevel();
            else view?.framing.goTo(chosen);
            return;
          }
          if (e.key === 'Escape' && !e.defaultPrevented && chosen.length > 0) {
            setSelectedId(null);
            return;
          }
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key === 'Shift') shiftRef.current = false;
    };
    const onBlur = (): void => {
      shiftRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the key listeners are installed once; undo, redo, del and setSelectedId are stable callbacks declared further down

}

/** Shift+F11 toggles full screen, wherever the focus is (plain F11 belongs to the browser). */
export function useFullScreenKey(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'F11' || !e.shiftKey) return;
      e.preventDefault();
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      else void document.documentElement.requestFullscreen().catch(() => undefined);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
