/**
 * **Import city…** in a voxel world object's Inspector section: the folder of
 * a city's maps (typed, or found by picking one of its pictures), a new world
 * or the object's own, and a material for each name of the city's table, the
 * project's material of that name already chosen (session/city-import.ts).
 * What was built, and what in the maps looked unintended, is shown after.
 *
 * Browser-only (React).
 */
import { useEffect, useState, type JSX } from 'react';

import { cityFields, cityForm, cityReadLines, cityReportLines, folderOf, sendCity, type CityForm, type CityHost, type CityRead } from '../session/city-import';
import type { ProjectFileListing } from '../session/client';
import { ProjectFilePicker } from './ProjectFilePicker';

export interface CityImportProps {
  readonly entityId: string;
  /** The object's `voxelWorld` value (its settings are kept). */
  readonly component: Readonly<Record<string, unknown>>;
  readonly world: string;
  /** The project's voxel materials. */
  readonly materials: ReadonlyArray<{ readonly id: number; readonly name: string; readonly use?: string | null }>;
  readonly host: CityHost;
  /** The game folder's listing (the picker). */
  readonly files: (dir: string) => Promise<{ ok: true; listing: ProjectFileListing } | { ok: false; error: { code: string; message: string } }>;
}

/** How long after the last key the folder is read. */
const READ_DELAY_MS = 300;

export function CityImport({ entityId, component, world, materials, host, files }: CityImportProps): JSX.Element {
  const [form, setForm] = useState<CityForm | null>(null);
  const [read, setRead] = useState<CityRead | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [report, setReport] = useState<string[] | null>(null);
  const folder = form?.folder.trim() ?? '';
  useEffect(() => {
    setRead(null);
    if (folder === '') return;
    let live = true;
    const t = setTimeout(() => {
      void host.readCity(folder).then((r) => {
        if (!live) return;
        if (r.ok) setRead(r.read);
        else setProblem(r.message);
      });
    }, READ_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [folder, host]);
  if (form === null) {
    return (
      <>
        <div className="tl-inspector__modes">
          <button
            className="tl-btn tl-btn--small"
            title="Build a city's streets and buildings from its maps, into a new world or this one"
            onClick={() => {
              setReport(null);
              setProblem(null);
              setForm(cityForm([world]));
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
  const ready = cityFields(form, read);
  const send = (): void => {
    setBusy(true);
    void sendCity(host, entityId, component, world, form, read, (r) => setReport(cityReportLines(r))).then(({ why, into }) => {
      setBusy(false);
      setProblem(why);
      // A world was made and holds nothing yet: the next try goes into it.
      if (why === null) setForm(null);
      else if (into !== world) setForm({ ...form, target: 'this' });
    });
  };
  const solid = materials.filter((m) => m.use === 'terrain' || m.use === 'construction');
  const terrain = solid.filter((m) => m.use === 'terrain');
  const why = problem ?? (ready.ok || folder === '' ? null : ready.why);
  return (
    <div className="tl-water" aria-label="import city">
      <label className="tl-field" title="A new world made for the city, or the city built into this world (its ground replaced where the maps reach). Importing the same folder again builds it anew and keeps what you changed by hand.">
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
      <label className="tl-field" title="The folder in the game folder that holds the city's four pictures (ground, buildings, roofs, surface) and its table, city.json.">
        <span className="tl-field__label">Maps</span>
        <input className="tl-input" aria-label="city folder" placeholder="maps/town" value={form.folder} onChange={(e) => edit({ folder: e.target.value })} />
      </label>
      <div className="tl-inspector__modes">
        <button className="tl-btn tl-btn--small" onClick={() => setPicking(true)} title="Pick any of the city's pictures: its folder is taken">
          Pick…
        </button>
      </div>
      {read !== null && (
        <>
          <div className="tl-inspector__hint" aria-label="city table">
            {cityReadLines(read).map((l) => (
              <p key={l}>{l}</p>
            ))}
          </div>
          {read.materials.map((m) => (
            <label className="tl-field" key={m.name} title={m.use === 'surface' ? 'The ground material this surface of the city takes.' : 'The material this part of the city\'s buildings takes.'}>
              <span className="tl-field__label">{m.name}</span>
              <select
                className="tl-input"
                aria-label={`city material ${m.name}`}
                value={form.materials[m.name] ?? ''}
                onChange={(e) => {
                  const { [m.name]: _was, ...rest } = form.materials;
                  edit({ materials: e.target.value === '' ? rest : { ...rest, [m.name]: Number(e.target.value) } });
                }}
              >
                <option value="">{m.material === null ? (form.target === 'this' ? '(as imported before)' : '(pick a material)') : `${solid.find((s) => s.id === m.material)?.name ?? m.material} (same name)`}</option>
                {(m.use === 'surface' ? terrain : solid).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · {s.id}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className="tl-field" title="The ground's material a metre down, under the streets.">
            <span className="tl-field__label">Under the ground</span>
            <select className="tl-input" aria-label="city under material" value={form.under ?? ''} onChange={(e) => edit({ under: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">(the same as on top)</option>
              {terrain.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {s.id}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <label className="tl-field" title="Keeps the windows of distant buildings: the world's distance is stored at half a metre (more disk, and a few minutes of baking for a large city).">
        <span className="tl-field__label">Windows from far</span>
        <input type="checkbox" aria-label="city fine distance" checked={form.fine} onChange={(e) => edit({ fine: e.target.checked })} />
      </label>
      <div className="tl-inspector__modes">
        <button className="tl-btn tl-btn--small" disabled={busy || !ready.ok} title={ready.ok ? "Build the city (the import is one undo step)" : ready.why} onClick={send}>
          {busy ? 'Building…' : 'Import'}
        </button>
        <button className="tl-btn tl-btn--small" disabled={busy} onClick={() => setForm(null)}>
          Cancel
        </button>
      </div>
      {why !== null && (
        <p className="tl-prop__error" role="alert" aria-label="city refused">
          {why}
        </p>
      )}
      {picking && (
        <ProjectFilePicker
          title="One of the city's pictures"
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
