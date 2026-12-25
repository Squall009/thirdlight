/**
 * The find box as the editor has it: the key that opens it from anywhere
 * (Ctrl/Cmd+K), where what is chosen in it is shown, and what the Hierarchy
 * and the project window are asked to show.
 *
 * Browser-only (React).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject } from 'react';

import type { IndexEntryView } from '../../session/catalog';
import { activeDoc, type WorkspaceAction, type WorkspaceState } from '../../session/editor-window';
import { documentOfItem, folderOfPath, type ProjectItem } from '../../session/project-items';
import { parseSearch } from '../../session/project-search';
import type { ProjectAsk } from '../project/useProjectAsk';
import type { CodeMemory } from '../script/CodeEditor';
import type { ClientRef, ViewportRef } from '../shell/commands';
import type { HierarchyAsk } from '../useHierarchyList';
import { waitFor } from '../wait-for';

export interface FindBoxDeps {
  clientRef: ClientRef;
  viewportRef: ViewportRef;
  workspaceRef: MutableRefObject<WorkspaceState>;
  workspaceDispatch: Dispatch<WorkspaceAction>;
  closeSettings: () => void;
  setSelection: (s: { ids: string[]; primary: string | null }) => void;
  /** The selection from before the editor window is not put back when it closes: what is chosen now is what counts. */
  forgetSelection: () => void;
  /** Closes the edit mode that is open. */
  leaveEditMode: () => void;
  /** Brings the project window to the front of the bottom dock. */
  showProjectTab: () => void;
  /** What a double-click on an item does (false: it has no editor, the Inspector shows it). */
  open: (item: ProjectItem) => boolean;
  inspect: (item: ProjectItem) => void;
  /** What a script's or library's tab keeps of its code view. */
  memoryOf: (tab: string) => CodeMemory;
}

/** What the box does with what is chosen (`inList`: shown in its list instead of gone to). */
export interface FindBoxActions {
  readonly object: (id: string, inList: boolean) => void;
  readonly item: (item: IndexEntryView, inList: boolean) => void;
  /** All that was found on one side, in the Hierarchy or the project window. */
  readonly all: (of: 'objects' | 'items', typed: string) => void;
  readonly close: () => void;
  /** The box is gone; `before` had the keyboard when it opened (null: it is not on the page any more). */
  readonly closed: (before: HTMLElement | null) => void;
}

export function useFindBox(deps: FindBoxDeps) {
  const latest = useRef(deps);
  latest.current = deps;
  const [shown, setShown] = useState(false);
  const [hierarchyAsk, setHierarchyAsk] = useState<HierarchyAsk | null>(null);
  const [projectAsk, setProjectAsk] = useState<ProjectAsk | null>(null);
  /** The box closes because something was chosen in it. */
  const chosen = useRef(false);

  const show = useCallback(() => setShown(true), []);
  useEffect(() => {
    // Before the focused field's own keys (code has a Ctrl+K of its own on some systems).
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      // Another dialog keeps the keyboard; the box itself closes again.
      if (document.querySelector('[aria-modal="true"]:not(.tl-find)') === null) setShown((s) => !s);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);

  /** The default view in front, with the selection made next (not one from before the window or the edit mode). */
  const toDefaultView = useCallback(() => {
    const d = latest.current;
    d.closeSettings();
    d.leaveEditMode();
    d.forgetSelection();
    d.workspaceDispatch({ type: 'show', on: false });
  }, []);
  const askProject = useCallback((ask: ProjectAsk) => {
    latest.current.showProjectTab();
    setProjectAsk(ask);
  }, []);
  /** Search the project window (the GameObject menu's "Prefab copy…" too). */
  const searchProject = useCallback(
    (search: string) => {
      latest.current.closeSettings();
      latest.current.workspaceDispatch({ type: 'show', on: false });
      askProject({ search });
    },
    [askProject],
  );
  const projectAsked = useCallback(() => setProjectAsk(null), []);

  const actions = useMemo<FindBoxActions>(() => {
    const close = (): void => setShown(false);
    return {
      close,
      closed: (before) => {
        // Not to a field when something was chosen: the next key is for that. Code that is still in front is typed in again.
        if (!chosen.current || before?.isContentEditable === true) before?.focus();
        chosen.current = false;
      },
      object: (id, inList) => {
        chosen.current = true;
        close();
        const { clientRef, viewportRef, workspaceDispatch, setSelection } = latest.current;
        const c = clientRef.current;
        const e = c?.projection.getEntity(id);
        if (c === null || e === undefined) return;
        toDefaultView();
        workspaceDispatch({ type: 'view', view: 'scene' });
        if (e.sceneId !== undefined && !c.getSceneView().open.includes(e.sceneId)) c.setSceneOpen(e.sceneId, true);
        setSelection({ ids: [id], primary: id });
        setHierarchyAsk({ show: id });
        if (inList) return;
        // Once the page has drawn it: the view comes back from an edit mode, or its scene has just been opened.
        requestAnimationFrame(() => {
          viewportRef.current?.views.map.set(false);
          void waitFor(() => (viewportRef.current?.framing.goTo([id]) === true ? true : null));
        });
      },
      item: (entry, inList) => {
        chosen.current = true;
        close();
        const { closeSettings, leaveEditMode, workspaceRef, memoryOf, open, inspect } = latest.current;
        const item = { kind: entry.kind, id: entry.id };
        const doc = documentOfItem(item);
        if (!inList) {
          closeSettings();
          // A scene is shown in the default view (an item's window goes over an edit mode, which is there again after it).
          if (doc === null) leaveEditMode();
          const front = activeDoc(workspaceRef.current);
          const inFront = doc !== null && front !== null && front.kind === doc.kind && front.id === doc.id;
          if (doc !== null && !inFront && (doc.kind === 'script' || doc.kind === 'script-library')) memoryOf(`${doc.kind === 'script' ? 'script' : 'library'}:${doc.id}`).focus = true;
          if (open(item)) return;
        }
        toDefaultView();
        askProject({ item, folder: entry.path === null ? '' : folderOfPath(entry.path) });
        // After the selection that leaving an edit mode puts back: the Inspector shows what was chosen last.
        requestAnimationFrame(() => inspect(item));
      },
      all: (of, typed) => {
        chosen.current = true;
        close();
        if (of === 'items') return searchProject(typed);
        toDefaultView();
        setHierarchyAsk({ filter: parseSearch(typed).text });
      },
    };
  }, [askProject, searchProject, toDefaultView]);

  return { shown, show, actions, hierarchyAsk, projectAsk, projectAsked, searchProject };
}

export type FindBoxModel = ReturnType<typeof useFindBox>;
