/**
 * File → Clean up project…'s body: what the project keeps on disk that nothing
 * uses any more, how much each kind takes, what deleting it means, and what a
 * clean-up freed.
 */
import type { JSX } from 'react';

import { formatBytes } from '../../session/format-bytes';
import { freedBy, leftoverRows, leftoversNote } from '../../session/leftovers';
import type { CleanUp } from './useCleanUp';

export function CleanUpDialogBody(p: { cleanUp: CleanUp; close: () => void }): JSX.Element {
  const { found, busy, error, done, pictures, setPictures, run } = p.cleanUp;
  const failed = error !== null ? <p className="tl-dialog__error" role="alert">{error}</p> : null;
  if (found === null) return failed ?? <p>Counting…</p>;
  const rows = leftoverRows(found);
  const note = leftoversNote(found);
  const bytes = freedBy(found, pictures);
  return (
    <>
      {done !== null ? <p role="status">{done}</p> : null}
      {rows.length > 0 ? <p>Nothing in the project uses these files any more, and undo does not need them.</p> : done === null ? <p>There is nothing to clean up.</p> : null}
      {rows.length > 0 ? (
        <table className="tl-cleanup" aria-label="files nothing uses">
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td>
                  {r.key !== 'pictures' ? (
                    r.label
                  ) : (
                    <>
                      <label>
                        <input type="checkbox" checked={pictures} disabled={busy} onChange={(e) => setPictures(e.target.checked)} /> {r.label}
                      </label>
                      <details>
                        <summary>Which ones</summary>
                        <ul>
                          {found.pictures.items.map((x) => (
                            <li key={x.assetId} title={x.assetId}>
                              {x.path} ({formatBytes(x.bytes)})
                            </li>
                          ))}
                        </ul>
                      </details>
                    </>
                  )}
                </td>
                <td>{r.files}</td>
                <td>{r.size}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {note !== null ? <p>{note}</p> : null}
      {failed}
      <div className="tl-dialog__actions">
        <button className="tl-btn" onClick={p.close}>
          Close
        </button>
        {rows.length > 0 ? (
          <button className="tl-btn tl-btn--primary" disabled={busy || bytes === 0} onClick={() => void run()}>
            {busy ? 'Cleaning up…' : `Free ${formatBytes(bytes)}`}
          </button>
        ) : null}
      </div>
    </>
  );
}
