/**
 * A fog body's settings as a designer reads them: the box's width, height
 * and depth in metres (it stands on the object's position, its bottom
 * centre), the fog (a picker of the project's gas voxel materials), its
 * density, the fade toward the box's sides and top, and its patches (how
 * far the fog thins in them, and their size).
 *
 * The Inspector shows it for a `fogBody` in place of the record's raw
 * fields, headed by the lattice it writes (the world's cells, or a
 * structure's by name) and whether it moves with that structure. Each change is one `setComponent`; the backend writes the fog
 * with it.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';
import { FOG_BODY_PATCH_METRES_DEFAULT, FOG_BODY_PATCH_METRES_MAX, FOG_BODY_PATCH_METRES_MIN } from '@thirdlight/project-model/limits';
import { GAS_DENSITY_FULL } from '@thirdlight/voxel';

import { CommitField } from '../CommitField';
import type { FogBodyTools, FogBodyValue } from '../shell/useFogBodyTools';

export interface FogBodyFieldsProps {
  readonly entityId: string;
  readonly value: FogBodyValue;
  readonly tools: FogBodyTools;
  /** The lattice it writes and whether it moves with its structure (`fogBodyLatticeText`; null: it has no place). */
  readonly lattice: { readonly writes: string; readonly moves: string } | null;
}

const AXES = [
  { i: 0, label: 'Width (m)', hint: 'Across x, centred on the object.' },
  { i: 1, label: 'Height (m)', hint: 'Up from the object: the box stands on its position.' },
  { i: 2, label: 'Depth (m)', hint: 'Across z, centred on the object.' },
] as const;

export function FogBodyFields({ entityId, value, tools, lattice }: FogBodyFieldsProps): JSX.Element {
  const [problem, setProblem] = useState<string | null>(null);
  const send = (next: FogBodyValue): void => {
    setProblem(null);
    void tools.set(entityId, next);
  };
  const field = (label: string, aria: string, hint: string, raw: number, step: number, commit: (m: number) => string | null): JSX.Element => (
    <label className="tl-field" title={hint} key={aria}>
      <span className="tl-field__label">{label}</span>
      <CommitField className="tl-input" label={aria} type="number" step={step} value={String(raw)} onCommit={(t) => setProblem(commit(Number(t)))} />
    </label>
  );
  const known = tools.gases.some((m) => m.id === value.material);
  return (
    <div className="tl-water" aria-label="fog body settings">
      {lattice !== null && (
        <div className="tl-field" title="Which cells the fog is written into: a body whose box's middle lies in a structure's box fills that structure's own cells (as a prop placed there joins it), else the world's.">
          <span className="tl-field__label">Writes</span>
          <span className="tl-input" aria-label="fog body lattice">{lattice.writes}</span>
          <p className="tl-hint" aria-label="fog body follows">{lattice.moves}</p>
        </div>
      )}
      {AXES.map((a) =>
        field(a.label, `fog size ${'xyz'[a.i]}`, a.hint, value.size[a.i], 0.5, (m) => {
          if (!Number.isFinite(m) || m <= 0) return `${a.label.replace(' (m)', '')} is a number of metres above 0`;
          const size = [...value.size] as [number, number, number];
          size[a.i] = m;
          send({ ...value, size });
          return null;
        }),
      )}
      <label className="tl-field" title="The fog's voxel material (the project's materials whose voxel use is gas).">
        <span className="tl-field__label">Fog</span>
        <select className="tl-input" aria-label="fog body gas material" value={value.material} onChange={(e) => send({ ...value, material: Number(e.target.value) })}>
          {!known && <option value={value.material}>voxel id {value.material} (no gas material names it)</option>}
          {tools.gases.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · {m.id}
            </option>
          ))}
        </select>
      </label>
      {field('Density', 'fog density', `How thick the fog is inside the box: 1 the thinnest … ${GAS_DENSITY_FULL} the material's full density.`, value.density, 1, (m) => {
        if (!Number.isInteger(m) || m < 1 || m > GAS_DENSITY_FULL) return `Density is a whole number 1-${GAS_DENSITY_FULL}`;
        send({ ...value, density: m });
        return null;
      })}
      {field('Fade (m)', 'fog fade', 'The metres over which the fog thins to none toward the box’s sides and top (0: a hard box); the bottom is not faded.', value.fade, 0.5, (m) => {
        if (!Number.isFinite(m) || m < 0) return 'Fade is a number of metres, 0 or more';
        send({ ...value, fade: m });
        return null;
      })}
      {field('Patchiness', 'fog patchiness', 'The share of the ground left clear of fog: 0 an even fill, 0.3 a bank with gaps, 0.6 separate banks, 0.9 scattered low tufts. A body shows patches only when it is several patches wide; patches under 2 m blur at low quality (1 m fog texels).', value.patchiness ?? 0, 0.05, (m) => {
        if (!Number.isFinite(m) || m < 0 || m > 1) return 'Patchiness is a number 0-1';
        send({ ...value, patchiness: m });
        return null;
      })}
      {field('Patch size (m)', 'fog patch size', 'The size of a patch in metres (read while patchiness is above 0).', value.patchMetres ?? FOG_BODY_PATCH_METRES_DEFAULT, 1, (m) => {
        if (!Number.isFinite(m) || m < FOG_BODY_PATCH_METRES_MIN || m > FOG_BODY_PATCH_METRES_MAX) return `Patch size is ${FOG_BODY_PATCH_METRES_MIN}-${FOG_BODY_PATCH_METRES_MAX} metres`;
        send({ ...value, patchMetres: m });
        return null;
      })}
      {(problem ?? tools.refusal) !== null && (
        <p className="tl-prop__error" role="alert" aria-label="fog refused">
          {problem ?? tools.refusal}
        </p>
      )}
      <p className="tl-hint">The fog fills the open cells in the box (never ground, walls, water or another fog) and follows the ground when it is dug or raised inside the box. Move the object to move the box.</p>
    </div>
  );
}
