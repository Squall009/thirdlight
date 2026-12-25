/**
 * The editor window and the default view's centre tabs.
 *
 * An item opened from the project window (or an Inspector reference's
 * "Open") shows in one full window over the editor: the item's editor on the
 * left, the editor's one Inspector on the right (the same component the
 * default view docks, moved here while the window shows, never a second
 * copy), one splitter between them whose width the layout storage remembers.
 * Editors that preview share one preview pane above that Inspector; an
 * editor with panels of its own may hold the pane in one (`PreviewPlace`).
 * Several open items are tabs of the window: closable, reorderable by drag,
 * middle-click closes, Ctrl+Tab / Ctrl+Shift+Tab cycle them. Esc or the
 * window's × return to the default view with the selection it had; the tabs
 * stay for the next item opened. The default view's centre has the Scene and
 * Game views, and the item in front of the window as the way back to it.
 *
 * Browser-only (React).
 */
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type Dispatch, type JSX, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import {
  INITIAL_WORKSPACE,
  WORKSPACE_STORAGE_PREFIX,
  activeDoc,
  docKey,
  parseWorkspace,
  reduceWorkspace,
  serializeWorkspace,
  workspaceStorageKey,
  type WorkspaceAction,
  type WorkspaceState,
} from '../../session/editor-window';
import { KNOWN_DOCUMENT_KINDS, documentIcon, documentKind, documentTitle, type WorkspaceHost } from './kinds';
import { EditorHeader } from './EditorHeader';
import { PreviewPane } from '../preview/PreviewPane';
import { PreviewPlaceContext, PreviewRequestContext, type PreviewRequest } from '../preview/preview-request';

const TAB_DRAG_TYPE = 'application/x-thirdlight-workspace-tab';

function load(projectId: string | null): WorkspaceState {
  if (projectId === null) return INITIAL_WORKSPACE;
  try {
    return parseWorkspace(window.localStorage.getItem(workspaceStorageKey(projectId)), KNOWN_DOCUMENT_KINDS);
  } catch {
    return INITIAL_WORKSPACE;
  }
}

/** Inputs nothing is typed into: a switch or a colour clicked last keeps the window's keys working (Esc, a tool's letter). */
const UNTYPED_INPUTS: ReadonlySet<string> = new Set(['checkbox', 'radio', 'color', 'button', 'submit', 'reset', 'file', 'range']);

/** Whether a key goes to a field being typed in (window keys leave it alone). */
export const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  if (el === null) return false;
  if (el.tagName === 'INPUT') return !UNTYPED_INPUTS.has((el as HTMLInputElement).type);
  return el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true;
};

/**
 * The window's state for a project, loaded from and saved to the layout
 * storage, with its keys: Ctrl+Tab / Ctrl+Shift+Tab (also while typing in a
 * field) and Esc (not while typing, and not while a modal dialog or an
 * editor's own Esc — a wire being drawn, a search open — takes it).
 */
export function useWorkspace(projectId: string | null): [WorkspaceState, Dispatch<WorkspaceAction>] {
  const [state, dispatch] = useReducer(reduceWorkspace, projectId, load);
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    if (projectId === null) return;
    try {
      window.localStorage.setItem(workspaceStorageKey(projectId), serializeWorkspace(state));
    } catch {
      // no storage: the window's tabs live for this page only
    }
  }, [projectId, state]);
  useEffect(() => {
    const onCycle = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab' || !e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      dispatch({ type: 'cycle', dir: e.shiftKey ? -1 : 1 });
    };
    const onEscape = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || !stateRef.current.open || isTyping(e.target)) return;
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      // Taken: the default view's own Esc (clear the selection) must not also act on it.
      e.preventDefault();
      dispatch({ type: 'show', on: false });
    };
    window.addEventListener('keydown', onCycle, true);
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('keydown', onCycle, true);
      window.removeEventListener('keydown', onEscape);
    };
  }, []);
  return [state, dispatch];
}

/** Wraps a selection made when a command answers so it applies only if the window neither opened nor closed meanwhile. */
export type SameWindowTurn = <T>(apply: (value: T) => void) => (value: T) => void;

/** The default view's selection while the window is open. */
export interface SelectionAcrossWindow {
  readonly sameWindowTurn: SameWindowTurn;
  /** What was selected before the window opened is not put back when it closes (something else is chosen as it does). */
  readonly forget: () => void;
}

/**
 * The default view's selection survives the window: what was selected when
 * the window opened is selected again when it closes (the objects that still
 * exist), whatever the window's editors selected meanwhile.
 *
 * A selection a command makes when it answers (a new object selects itself)
 * belongs to the view it was asked from: one asked while the window showed
 * and answered after it closed would replace the selection just restored, so
 * it is dropped (the returned wrapper).
 */
export function useSelectionAcrossWindow<S extends { ids: string[]; primary: string | null }>(open: boolean, selection: S, restore: (s: { ids: string[]; primary: string | null }) => void, exists: (id: string) => boolean): SelectionAcrossWindow {
  const saved = useRef<{ ids: string[]; primary: string | null } | null>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const turn = useRef(0);
  useEffect(() => {
    turn.current += 1;
    if (open) {
      if (saved.current === null) saved.current = { ids: selectionRef.current.ids, primary: selectionRef.current.primary };
      return;
    }
    const s = saved.current;
    saved.current = null;
    if (s === null) return;
    const ids = s.ids.filter(exists);
    const primary = s.primary !== null && exists(s.primary) ? s.primary : (ids.at(-1) ?? null);
    const now = selectionRef.current;
    if (now.primary === primary && now.ids.length === ids.length && now.ids.every((id, i) => id === ids[i])) return;
    restore({ ids, primary });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- runs on the window opening or closing only; the selection and the existence check are read when it does
  const sameWindowTurn = useCallback(<T,>(apply: (value: T) => void) => {
    const at = turn.current;
    return (value: T) => {
      if (turn.current === at) apply(value);
    };
  }, []);
  const forget = useCallback(() => {
    saved.current = null;
  }, []);
  return { sameWindowTurn, forget };
}

/** Forget every project's remembered editor window tabs (Window → Reset layout). */
export function resetWorkspaces(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k !== null && k.startsWith(WORKSPACE_STORAGE_PREFIX)) keys.push(k);
    }
    for (const k of keys) window.localStorage.removeItem(k);
  } catch {
    // nothing stored
  }
}

/** The default view's centre tabs: the Scene and Game views, the way back to the window's open items, and the maximize toggle. */
export function CentreTabs({ state, dispatch, host }: Pick<EditorWindowProps, 'state' | 'dispatch' | 'host'>): JSX.Element {
  const front = state.docs.find((d) => docKey(d) === state.active);
  const view = (key: 'scene' | 'game', label: string): JSX.Element => (
    <button role="tab" aria-selected={state.view === key} className={`tl-tab${state.view === key ? ' is-active' : ''}`} onClick={() => dispatch({ type: 'view', view: key })}>
      {label}
    </button>
  );
  return (
    <div className="tl-tabs tl-tabs--center" role="tablist" aria-label="centre workspace">
      {view('scene', 'Scene')}
      {view('game', 'Game')}
      {front !== undefined && (
        <button type="button" className="tl-tab tl-tab--back" title="Back to the open items" onClick={() => dispatch({ type: 'show', on: true })}>
          <img className="tl-tab__icon" src={documentIcon(front.kind)} alt="" aria-hidden="true" />
          {documentTitle(front, host)}
          {state.docs.length > 1 && ` +${state.docs.length - 1}`}
        </button>
      )}
      <button
        type="button"
        className={`tl-tabs__maximize${state.maximized ? ' is-active' : ''}`}
        aria-pressed={state.maximized}
        aria-label="Maximize the centre area"
        title={state.maximized ? 'Restore the docks' : 'Maximize the centre area (hide the docks)'}
        onClick={() => dispatch({ type: 'maximize' })}
      >
        {state.maximized ? '⤡' : '⤢'}
      </button>
    </div>
  );
}

export interface EditorWindowProps {
  state: WorkspaceState;
  dispatch: Dispatch<WorkspaceAction>;
  host: WorkspaceHost;
  /** The editor's one Inspector, placed on the window's right. */
  inspector: ReactNode;
  /** The splitter's pointer-down handler (the Inspector's remembered width). */
  onSplitter: (e: ReactPointerEvent<HTMLDivElement>) => void;
}

/** The full window over the editor (rendered only while it shows). */
export function EditorWindow(props: EditorWindowProps): JSX.Element | null {
  return activeDoc(props.state) === null ? null : <OpenEditorWindow {...props} />;
}

function OpenEditorWindow({ state, dispatch, host, inspector, onSplitter }: EditorWindowProps): JSX.Element {
  const doc = activeDoc(state)!;
  // What the front editor asks the preview pane to show (it asks again when it comes to the front).
  const [preview, setPreview] = useState<PreviewRequest | null>(null);
  // The pane is drawn into one element, put above the Inspector or into the place the front editor gives it (its
  // Preview panel): moving the element keeps the pane's renderer and canvas.
  const [paneHost] = useState(() => {
    const el = document.createElement('div');
    el.className = 'tl-preview-host';
    return el;
  });
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const side = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const to = place ?? side.current;
    if (to !== null && paneHost.parentElement !== to) to.insertBefore(paneHost, to.firstChild);
  }, [place, paneHost]);
  return (
    <section className="tl-editor-window" aria-label="editor window" data-doc-kind={doc.kind}>
      <div className="tl-editor-window__head">
        <WindowTabs state={state} dispatch={dispatch} host={host} />
        <button type="button" className="tl-editor-window__close" aria-label="Close the editor window" title="Back to the Scene (Esc)" onClick={() => dispatch({ type: 'show', on: false })}>
          ×
        </button>
      </div>
      <div className="tl-editor-window__body">
        <div className="tl-editor-window__editor">
          <div className="tl-workspace__doc" role="tabpanel" aria-label={documentTitle(doc, host)}>
            <EditorHeader key={`header:${docKey(doc)}`} doc={doc} host={host} />
            {/* Keyed by the document: every tab gets its own view state. */}
            <div className="tl-workspace__view" key={docKey(doc)}>
              <PreviewRequestContext.Provider value={setPreview}>
                <PreviewPlaceContext.Provider value={setPlace}>{documentKind(doc.kind)?.render(doc.id, host) ?? <p className="tl-hint">Unknown document kind "{doc.kind}".</p>}</PreviewPlaceContext.Provider>
              </PreviewRequestContext.Provider>
            </div>
          </div>
        </div>
        <div className="tl-splitter tl-splitter--v" onPointerDown={onSplitter} role="separator" aria-orientation="vertical" aria-label="Resize the editor window's inspector" />
        {/* The one preview pane above the one Inspector (unless the front editor holds it); it keeps its renderer while the window shows. */}
        <div className="tl-editor-window__side" ref={side}>
          {createPortal(<PreviewPane request={preview} deps={host.preview} />, paneHost)}
          {inspector}
        </div>
      </div>
    </section>
  );
}

function WindowTabs({ state, dispatch, host }: { state: WorkspaceState; dispatch: Dispatch<WorkspaceAction>; host: WorkspaceHost }): JSX.Element {
  const [dropKey, setDropKey] = useState<string | null>(null);
  return (
    <div className="tl-tabs tl-tabs--window" role="tablist" aria-label="open items">
      {state.docs.map((d) => {
        const key = docKey(d);
        const title = documentTitle(d, host);
        const active = state.active === key;
        const edited = host.unpublished.some((u) => docKey(u) === key);
        return (
          <div
            key={key}
            className={`tl-wtab${active ? ' is-active' : ''}${dropKey === key ? ' is-drop-target' : ''}`}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(TAB_DRAG_TYPE)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dropKey !== key) setDropKey(key);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropKey(null);
            }}
            onDrop={(e) => {
              setDropKey(null);
              const from = e.dataTransfer.getData(TAB_DRAG_TYPE);
              if (from === '') return;
              e.preventDefault();
              dispatch({ type: 'move', from, to: key });
            }}
          >
            <button
              role="tab"
              aria-selected={active}
              className={`tl-tab tl-tab--doc${active ? ' is-active' : ''}`}
              title={`${title}${edited ? ' (edits not in Play yet)' : ''} — drag to reorder, middle-click to close`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(TAB_DRAG_TYPE, key);
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => setDropKey(null)}
              onClick={() => dispatch({ type: 'activate', key })}
              onAuxClick={(e) => {
                if (e.button !== 1) return;
                e.preventDefault();
                dispatch({ type: 'close', key });
              }}
            >
              <img className="tl-tab__icon" src={documentIcon(d.kind)} alt="" aria-hidden="true" />
              {edited && <span className="tl-tab__edited" role="img" aria-label="edits not in Play yet" />}
              {title}
            </button>
            <button type="button" className="tl-wtab__close" aria-label={`Close ${title}`} title="Close" onClick={() => dispatch({ type: 'close', key })}>
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
