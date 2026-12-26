/**
 * A project's backups, below its row in the project picker: one now, and the
 * project as it was then, from any of them: a copy beside it, or, when it is
 * not in the data folder any more, the project itself. Nothing is written over.
 */
import { useEffect, useState, type JSX } from 'react';

import { when } from '../session/format-when';
import { api } from './picker-api';
import { copyName } from './project-backups';

interface Backups {
  readonly folder: string;
  readonly everyMinutes: number;
  readonly backups: ReadonlyArray<{ readonly id: string; readonly at: string; readonly automatic: boolean }>;
  /** Why the last try made none. */
  readonly problem?: string;
}

type Answer = ({ readonly ok: true } & Backups) | { readonly ok: false; readonly error?: { readonly message?: string } };

export function ProjectBackups(props: {
  readonly token: string;
  readonly projectId: string;
  readonly name: string;
  /** Whether it is in its backups only. */
  readonly gone: boolean;
  /** After a backup or a copy was made: the list changed. */
  readonly onChanged: () => void;
  readonly onOpen: (projectId: string) => void;
}): JSX.Element {
  const { token, projectId, name, gone, onChanged, onOpen } = props;
  const path = `/admin/projects/${encodeURIComponent(projectId)}/backups`;
  const [held, setHeld] = useState<Backups | null>(null);
  /** What is being made: a backup ('new'), or a copy from the backup of this id. */
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<{ readonly projectId: string; readonly name: string } | null>(null);

  /** Runs one call and says what went wrong with it. */
  const call = async <T extends { ok: boolean; error?: { message?: string } }>(what: string, run: () => Promise<{ status: number; body: T }>): Promise<T | null> => {
    try {
      const { status, body } = await run();
      if (body.ok) return body;
      setError(body.error?.message ?? `${what} failed (${status})`);
    } catch (e) {
      setError(`${what} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return null;
  };

  useEffect(() => {
    let current = true;
    void call<Answer>('listing the backups', () => api(path, token)).then((a) => {
      if (current && a?.ok === true) setHeld(a);
    });
    return () => {
      current = false;
    };
  }, [path, token]);

  const make = async (): Promise<void> => {
    setBusy('new');
    setError(null);
    const a = await call<Answer>('the backup', () => api(path, token, { method: 'POST' }));
    if (a?.ok === true) setHeld(a);
    setBusy(null);
    onChanged();
  };

  const restore = async (backup: Backups['backups'][number]): Promise<void> => {
    setBusy(backup.id);
    setError(null);
    setCopied(null);
    const called = gone ? name : copyName(name, backup.at);
    const a = await call<{ ok: boolean; projectId?: string; error?: { message?: string } }>('the copy', () => api(`${path}/restore`, token, { method: 'POST', body: { backup: backup.id, name: called } }));
    if (a?.projectId !== undefined) setCopied({ projectId: a.projectId, name: called });
    setBusy(null);
    onChanged();
  };

  const now = Date.now();
  return (
    <div className="tl-backups">
      <div className="tl-backups__head">
        <p className="tl-projects__muted">
          {gone
            ? 'The project comes back as it was at that time. '
            : `The server makes one every ${held === null || held.everyMinutes === 60 ? 'hour' : `${held.everyMinutes} minutes`} while the project changes, and keeps all of the last day, one a day for two weeks and one a week for eight. One you make here stays until you delete it. `}
          {held !== null ? <>They are in <code>{held.folder}</code>.</> : null}
        </p>
        {!gone ? (
          <button className="tl-btn tl-btn--small" type="button" disabled={busy !== null} onClick={() => void make()}>
            {busy === 'new' ? 'Backing up…' : 'Back up now'}
          </button>
        ) : null}
      </div>
      {(error ?? held?.problem) !== undefined ? <p className="tl-projects__why">{error ?? `The last backup failed: ${held?.problem}`}</p> : null}
      {copied !== null ? (
        <p className="tl-backups__done">
          {copied.projectId === projectId ? `“${copied.name}” is back.` : `“${copied.name}” is in the list.`}{' '}
          <button className="tl-btn tl-btn--small" type="button" onClick={() => onOpen(copied.projectId)}>
            Open it
          </button>
        </p>
      ) : null}
      {held === null ? null : held.backups.length === 0 ? (
        <p className="tl-projects__muted">None yet: the server makes the first one within the hour.</p>
      ) : (
        <ul className="tl-backups__list">
          {held.backups.map((b) => (
            <li key={b.id}>
              <span title={b.id}>{when(b.at, now)}</span>
              <span className="tl-projects__muted">{b.automatic ? '' : 'made by hand'}</span>
              <button className="tl-btn tl-btn--small" type="button" disabled={busy !== null} onClick={() => void restore(b)}>
                {busy === b.id ? 'Copying…' : gone ? 'Bring back' : 'Make a copy'}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
