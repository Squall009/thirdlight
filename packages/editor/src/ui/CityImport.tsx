/**
 * **Import city…** in a voxel world object's Inspector section: a city's
 * folder of the game folder (four maps and their table), made into a new world
 * the object is pointed at, or into the object's world as its city layer.
 * Importing again after the maps changed makes the same layer again. What the
 * import made, or why the maps were refused, is shown after it
 * (session/city-import.ts).
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';

import { cityForm, cityFormProblem, cityLines, folderOf, sendCity, type CityForm, type CityHost } from '../session/city-import';
import type { ProjectFileListing } from '../session/client';
import { ProjectFilePicker } from './ProjectFilePicker';

export interface CityImportProps {
  readonly entityId: string;
  /** The object's `voxelWorld` value (its settings are kept; only `world` changes for a new world). */
  readonly component: Readonly<Record<string, unknown>>;
  readonly world: string;
  readonly host: CityHost;
  /** The game folder's listing (the picker). */
  readonly files: (dir: string) => Promise<{ ok: true; listing: ProjectFileListing } | { ok: false; error: { code: string; message: string } }>;
}

export function CityImport({ entityId, component, world, host, files }: CityImportProps): JSX.Element {
  const [form, setForm] = useState<CityForm | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [report, setReport] = useState<string[] | null>(null);
  if (form === null) {
    return (
      <>
        <div className="tl-inspector__modes">
          <button
            className="tl-btn tl-btn--small"
            title="Make a world from a city's maps, or put the city into this world (again, after its maps changed)"
            onClick={() => {
              setReport(null);
              setForm(cityForm());
            }}
          >
            Import city…
          </button>
        </div>
        {report !== null && (
          <div className="tl-inspector__hint" aria-label="city report">
            {report.map((l) => (
              <p key={l}>{l}</p>
            ))}
          </div>
        )}
      </>
    );
  }
  const edit = (patch: Partial<CityForm>): void => {
    setProblem(null);
    setForm({ ...form, ...patch });
  };
  const wrong = cityFormProblem(form);
  const send = (): void => {
    setBusy(true);
    void sendCity(host, entityId, component, world, form, (c) => setReport(cityLines(c))).then((why) => {
      setBusy(false);
      setProblem(why);
      if (why === null) setForm(null);
    });
  };
  return (
    <div className="tl-water" aria-label="import city">
      <label className="tl-field" title="A new world made from the maps, or the city put into this world over its ground.">
        <span className="tl-field__label">Into</span>
        <select className="tl-input" aria-label="city target" value={form.target} onChange={(e) => edit({ target: e.target.value === 'this' ? 'this' : 'new' })}>
          <option value="new">A new world</option>
          <option value="this">This world ({world})</option>
        </select>
      </label>
      {form.target === 'new' && (
        <label className="tl-field" title="The new world's folder name under voxels/ (lower case, digits, - and _).">
          <span className="tl-field__label">Name</span>
          <input className="tl-input" aria-label="city world name" value={form.name} onChange={(e) => edit({ name: e.target.value })} />
        </label>
      )}
      <label className="tl-field" title="The city's folder in the game folder: ground.png, buildings.png, roofs.png, surface.png and city.json. The materials its table names are the project's.">
        <span className="tl-field__label">Folder</span>
        <input className="tl-input" aria-label="city folder" placeholder="maps/city" value={form.folder} onChange={(e) => edit({ folder: e.target.value })} />
      </label>
      <div className="tl-inspector__modes">
        <button className="tl-btn tl-btn--small" onClick={() => setPicking(true)} title="Pick any of the city's maps in the game folder: its folder is taken">
          Pick…
        </button>
      </div>
      <div className="tl-inspector__modes">
        <button className="tl-btn tl-btn--small" disabled={busy || wrong !== null} title={wrong ?? 'Read the maps and build the city'} onClick={send}>
          {form.target === 'new' ? 'Create' : 'Import'}
        </button>
        <button className="tl-btn tl-btn--small" disabled={busy} onClick={() => setForm(null)}>
          Cancel
        </button>
      </div>
      {(problem ?? wrong) !== null && (
        <p className="tl-prop__error" role="alert" aria-label="city refused">
          {problem ?? wrong}
        </p>
      )}
      {picking && (
        <ProjectFilePicker
          title="One of the city's maps"
          startDir=""
          load={files}
          onPick={(e) => {
            setPicking(false);
            edit({ folder: folderOf(e.path) });
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}
