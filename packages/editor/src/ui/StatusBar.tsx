/**
 * Status bar (React) — connection status, save status,
 * revision, the scripts and libraries with edits Play does not run yet, and
 * the structured error / revision_conflict explanation
 * (conflict/reconnect handling must EXPLAIN failed edits, never silently
 * lose them).
 */
import type { JSX } from 'react';
import type { RendererInfo } from '@thirdlight/three-adapter';
import type { ClientUiState } from '../session/client';
import type { UnpublishedItem } from './shell/useUnpublished';

/** How many edited items are named; the rest are counted. */
const UNPUBLISHED_NAMED = 3;

interface Props {
  state: ClientUiState;
  onResync: () => void;
  /** The Scene view's renderer (backend, state, why). */
  renderer?: RendererInfo | null;
  /** The scripts and libraries with edits not published yet, and opening one. */
  unpublished: readonly UnpublishedItem[];
  onOpen: (item: UnpublishedItem) => void;
}

function Badge({ label, tone }: { label: string; tone: 'ok' | 'warn' | 'err' | 'idle' }): JSX.Element {
  return <span className={`tl-badge tl-badge--${tone}`}>{label}</span>;
}

export function StatusBar({ state, onResync, renderer, unpublished, onOpen }: Props): JSX.Element {
  const connTone = state.connection === 'connected' ? 'ok' : state.connection === 'disconnected' ? 'err' : 'warn';
  const saveTone = state.save === 'saved' || state.save === 'idle' ? 'ok' : state.save === 'pending' ? 'warn' : 'err';
  return (
    <div className="tl-statusbar">
      <Badge label={`conn: ${state.connection}`} tone={connTone} />
      <Badge label={`save: ${state.save}`} tone={saveTone} />
      <span className="tl-statusbar__rev">revision {state.revision}</span>
      {renderer !== undefined && renderer !== null && (
        <span className="tl-statusbar__renderer" title={renderer.reason} data-render-backend={renderer.backend ?? 'pending'} data-render-state={renderer.state}>
          scene view: {renderer.backend ?? 'choosing'}{renderer.state !== 'ready' ? ` (${renderer.state})` : ''}
        </span>
      )}
      {unpublished.length > 0 && (
        <span className="tl-statusbar__unpublished" aria-label="edits not in Play yet" title={`Edits kept in this browser until they are published or saved: ${unpublished.map((u) => u.name).join(', ')}`}>
          edits not in Play yet:
          {unpublished.slice(0, UNPUBLISHED_NAMED).map((u) => (
            <button key={`${u.kind}:${u.id}`} type="button" className="tl-btn--link" onClick={() => onOpen(u)}>
              {u.name}
            </button>
          ))}
          {unpublished.length > UNPUBLISHED_NAMED && `and ${unpublished.length - UNPUBLISHED_NAMED} more`}
        </span>
      )}
      {state.filesProgress !== null && (
        <span className="tl-statusbar__files" role="status" data-testid="files-progress" title="Files the backend is reading, converting and encoding; you can keep working meanwhile">
          importing files: {state.filesProgress.done.toLocaleString('en')} of {state.filesProgress.total.toLocaleString('en')}
        </span>
      )}
      {state.error && (
        <span className="tl-statusbar__error" title={state.error.message}>
          error {state.error.code}
        </span>
      )}
      {state.conflict && state.conflict.refused !== undefined && (
        <span className="tl-statusbar__conflict" role="status" title={state.conflict.message}>
          {state.conflict.refused} refused — another tool changed the project first; press {state.conflict.refused === 'undo' ? 'Ctrl+Z' : 'Ctrl+Shift+Z'} again
        </span>
      )}
      {state.conflict && state.conflict.refused === undefined && (
        <span className="tl-statusbar__conflict" title={state.conflict.message}>
          conflict — the scene moved to revision {state.conflict.currentRevision}
        </span>
      )}
      <span className="tl-statusbar__spacer" />
      {state.conflict && state.conflict.refused === undefined && (
        <button className="tl-btn tl-btn--small" onClick={onResync} title="Re-read the current scene from the backend">
          re-sync scene
        </button>
      )}
    </div>
  );
}