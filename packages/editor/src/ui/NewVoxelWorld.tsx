/**
 * **New world…** in a voxel world object's Inspector section: a name, an
 * empty or flat start, and for flat ground its height, terrain material and
 * size; Create sends `createVoxelWorld` and points the object's `voxelWorld`
 * at the new world (session/voxel-world-create.ts). The world's storage is
 * the engine's, not a choice here.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';

import { makeNewWorld, newWorldArgs, newWorldForm, type NewWorldForm, type NewWorldHost } from '../session/voxel-world-create';

export interface NewVoxelWorldProps {
  readonly entityId: string;
  /** The object's `voxelWorld` value (its settings are kept; only `world` changes). */
  readonly component: Readonly<Record<string, unknown>>;
  /** The project's voxel materials whose use is terrain. */
  readonly terrain: readonly { readonly id: number; readonly name: string }[];
  readonly host: NewWorldHost;
}

export function NewVoxelWorld({ entityId, component, terrain, host }: NewVoxelWorldProps): JSX.Element {
  const [form, setForm] = useState<NewWorldForm | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (form === null) {
    return (
      <div className="tl-inspector__modes">
        <button className="tl-btn tl-btn--small" title="Make a new voxel world (empty, or flat ground) and point this object at it" onClick={() => setForm(newWorldForm(terrain, typeof component['world'] === 'string' ? [component['world']] : []))}>
          New world…
        </button>
      </div>
    );
  }
  const edit = (patch: Partial<NewWorldForm>): void => {
    setProblem(null);
    setForm({ ...form, ...patch });
  };
  const ready = newWorldArgs(form);
  const create = (): void => {
    setBusy(true);
    void makeNewWorld(host, entityId, component, form).then((why) => {
      setBusy(false);
      setProblem(why);
      if (why === null) setForm(null);
    });
  };
  return (
    <div className="tl-water" aria-label="new voxel world">
      <label className="tl-field" title="The world's folder name under voxels/ (lower case, digits, - and _).">
        <span className="tl-field__label">Name</span>
        <input className="tl-input" aria-label="new world name" value={form.name} onChange={(e) => edit({ name: e.target.value })} />
      </label>
      <label className="tl-field" title="Empty: no voxels yet. Flat: ground of one terrain material over a square, up to a height.">
        <span className="tl-field__label">Start</span>
        <select className="tl-input" aria-label="new world start" value={form.start} onChange={(e) => edit({ start: e.target.value === 'flat' ? 'flat' : 'empty' })}>
          <option value="empty">Empty</option>
          <option value="flat">Flat ground</option>
        </select>
      </label>
      {form.start === 'flat' && (
        <>
          <label className="tl-field" title="The ground's surface, metres (steps of 0.5 m).">
            <span className="tl-field__label">Height (m)</span>
            <input className="tl-input" aria-label="new world height" type="number" step={0.5} value={form.height} onChange={(e) => edit({ height: Number(e.target.value) })} />
          </label>
          <label className="tl-field" title="The ground's voxel material (the project's materials whose voxel use is terrain).">
            <span className="tl-field__label">Material</span>
            <select className="tl-input" aria-label="new world material" value={form.material ?? ''} onChange={(e) => edit({ material: e.target.value === '' ? null : Number(e.target.value) })}>
              {form.material === null && <option value="">(no terrain material)</option>}
              {terrain.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · {m.id}
                </option>
              ))}
            </select>
          </label>
          <label className="tl-field" title="The side of the ground's square in metres, centred on the world's origin.">
            <span className="tl-field__label">Size (m)</span>
            <input className="tl-input" aria-label="new world size" type="number" step={16} min={1} value={form.size} onChange={(e) => edit({ size: Number(e.target.value) })} />
          </label>
        </>
      )}
      <div className="tl-inspector__modes">
        <button className="tl-btn tl-btn--small" disabled={busy || !ready.ok} title={ready.ok ? 'Make the world (one undo step) and point this object at it' : ready.why} onClick={create}>
          Create
        </button>
        <button className="tl-btn tl-btn--small" disabled={busy} onClick={() => setForm(null)}>
          Cancel
        </button>
      </div>
      {(problem ?? (ready.ok ? null : ready.why)) !== null && (
        <p className="tl-prop__error" role="alert" aria-label="new world refused">
          {problem ?? (ready.ok ? null : ready.why)}
        </p>
      )}
    </div>
  );
}
