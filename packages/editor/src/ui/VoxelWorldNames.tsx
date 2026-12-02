/**
 * **Rename world…** and **Delete a world…** in a voxel world object's
 * Inspector section, beside New world… (session/voxel-world-names.ts): a
 * rename of the world this object names (every object naming it follows),
 * and a delete of another of the project's worlds, chosen from the list and
 * confirmed before it is sent. Each is one undo step.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';

import { deletableWorlds, deleteQuestion, deleteWorld, renameProblem, renameWorld, type WorldNamesHost } from '../session/voxel-world-names';

export interface VoxelWorldNamesProps {
  /** The world the object names. */
  readonly world: string;
  readonly host: WorldNamesHost;
}

type Open = { readonly kind: 'rename'; readonly name: string } | { readonly kind: 'delete'; readonly worlds: readonly string[]; readonly pick: string; readonly confirm: boolean } | null;

export function VoxelWorldNames({ world, host }: VoxelWorldNamesProps): JSX.Element {
  const [open, setOpen] = useState<Open>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = (send: () => Promise<string | null>): void => {
    setBusy(true);
    void send().then((why) => {
      setBusy(false);
      setProblem(why);
      if (why === null) setOpen(null);
    });
  };
  const startDelete = (): void => {
    setProblem(null);
    setBusy(true);
    void host.worlds().then(
      (all) => {
        setBusy(false);
        const worlds = deletableWorlds(all, world);
        setOpen({ kind: 'delete', worlds, pick: worlds[0] ?? '', confirm: false });
      },
      () => {
        setBusy(false);
        setProblem("The project's worlds could not be read.");
      },
    );
  };
  const close = (): void => {
    setProblem(null);
    setOpen(null);
  };
  const shown = problem ?? (open?.kind === 'rename' ? renameProblem(world, open.name) : null);
  return (
    <div aria-label="voxel world names">
      {open === null && (
        <div className="tl-inspector__modes">
          <button className="tl-btn tl-btn--small" disabled={busy} title="Give this world another name: every object naming it follows (one undo step)" onClick={() => setOpen({ kind: 'rename', name: world })}>
            Rename world…
          </button>
          <button className="tl-btn tl-btn--small" disabled={busy} title="Delete another of the project's worlds that no object names (one undo step)" onClick={startDelete}>
            Delete a world…
          </button>
        </div>
      )}
      {open?.kind === 'rename' && (
        <div className="tl-water" aria-label="rename voxel world">
          <label className="tl-field" title="The world's new folder name under voxels/ (lower case, digits, - and _).">
            <span className="tl-field__label">New name</span>
            <input className="tl-input" aria-label="new world name" value={open.name} onChange={(e) => (setProblem(null), setOpen({ kind: 'rename', name: e.target.value }))} />
          </label>
          <div className="tl-inspector__modes">
            <button className="tl-btn tl-btn--small" disabled={busy || renameProblem(world, open.name) !== null} onClick={() => run(() => renameWorld(host, world, open.name))}>
              Rename
            </button>
            <button className="tl-btn tl-btn--small" disabled={busy} onClick={close}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {open?.kind === 'delete' && (
        <div className="tl-water" aria-label="delete voxel world">
          {open.worlds.length === 0 ? (
            <p className="tl-inspector__hint">The project has no other world to delete.</p>
          ) : (
            <label className="tl-field" title="A world no object of any scene names (a named one is refused, with the objects naming it).">
              <span className="tl-field__label">World</span>
              <select className="tl-input" aria-label="world to delete" value={open.pick} disabled={open.confirm} onChange={(e) => setOpen({ ...open, pick: e.target.value })}>
                {open.worlds.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            </label>
          )}
          {open.confirm && <p className="tl-inspector__hint" role="alert">{deleteQuestion(open.pick)}</p>}
          <div className="tl-inspector__modes">
            {open.worlds.length > 0 && !open.confirm && (
              <button className="tl-btn tl-btn--small" disabled={busy} onClick={() => setOpen({ ...open, confirm: true })}>
                Delete…
              </button>
            )}
            {open.confirm && (
              <button className="tl-btn tl-btn--small" aria-label="confirm delete world" disabled={busy} onClick={() => run(() => deleteWorld(host, open.pick))}>
                Delete {open.pick}
              </button>
            )}
            <button className="tl-btn tl-btn--small" disabled={busy} onClick={close}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {shown !== null && (
        <p className="tl-prop__error" role="alert" aria-label="world names refused">
          {shown}
        </p>
      )}
    </div>
  );
}
