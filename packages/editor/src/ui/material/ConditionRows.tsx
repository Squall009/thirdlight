/**
 * The editors of the scatter's conditions (the one rule language a scatter
 * species and a biome rule share): material and role ticks, sky, the range
 * rows (noise with its scale and seed) and the area boxes. A caller leaves
 * out the conditions its rules cannot read (a biome's: the ones not answered
 * below the media tail).
 *
 * Display and intent only: each change hands the condition's new value up.
 *
 * Browser-only (React).
 */
import type { JSX } from 'react';
import type { FadeRange } from '@thirdlight/shared';
import type { DressingAreaBox, DressingConditions } from '@thirdlight/project-model';
import { DRESSING_LIMITS } from '@thirdlight/project-model/dressing';
import { DRESSING_ROLE_NAMES, type DressingConditionName } from '@thirdlight/voxel';

import { areaWith, CONDITION_RANGE_ROWS, newAreaBox, noiseWith, NOISE_SCALE_START, rangeWith, setWith, type ConditionRangeRow } from '../../session/dressing-edits';
import { NumberField } from './NumberField';

const L = DRESSING_LIMITS;

/** One range condition: least, most and the fade past an end; empty fields are open ends. */
function RangeRow(p: { row: ConditionRangeRow; value: FadeRange | undefined; aria: string; onChange: (r: FadeRange | undefined) => void; children?: JSX.Element }): JSX.Element {
  const { row, value } = p;
  const span = row.max - row.min;
  return (
    <div className="tl-field" title={row.hint}>
      <span className="tl-field__label">
        {row.label}
        {row.unit !== '' ? ` ${row.unit}` : ''}
      </span>
      <span className="tl-dressing__range">
        <NumberField aria={`${p.aria} min`} value={value?.min} placeholder="min" min={row.min} max={row.max} step={row.step} onCommit={(min) => p.onChange(rangeWith(value, { min }))} />
        <NumberField aria={`${p.aria} max`} value={value?.max} placeholder="max" min={row.min} max={row.max} step={row.step} onCommit={(max) => p.onChange(rangeWith(value, { max }))} />
        <NumberField aria={`${p.aria} fade`} value={value?.fade} placeholder="fade" min={0} max={span} step={row.step} onCommit={(fade) => p.onChange(rangeWith(value, { fade }))} />
        {p.children}
      </span>
    </div>
  );
}

/** A set condition as ticks (none ticked: any). */
function TickSet<T extends string | number>(p: { label: string; aria: string; options: readonly { id: T; label: string }[]; value: readonly T[] | undefined; hint: string; onChange: (v: T[] | undefined) => void }): JSX.Element {
  return (
    <div className="tl-field" title={p.hint}>
      <span className="tl-field__label">{p.label}</span>
      <span className="tl-dressing__ticks" role="group" aria-label={p.aria}>
        {p.options.map((o) => (
          <label key={String(o.id)} className="tl-dressing__tick">
            <input type="checkbox" aria-label={`${p.aria} ${o.label}`} checked={p.value?.includes(o.id) === true} onChange={(e) => p.onChange(setWith(p.value, o.id, e.target.checked))} />
            {o.label}
          </label>
        ))}
        {p.value === undefined && <span className="tl-hint">any</span>}
      </span>
    </div>
  );
}

/** The area condition: boxes in world metres, each kept out of or held only in. */
function AreaRows(p: { aria: string; area: readonly DressingAreaBox[] | undefined; onChange: (area: DressingAreaBox[] | undefined) => void }): JSX.Element {
  const boxes = p.area ?? [];
  const corner = (b: DressingAreaBox, i: number, end: 'min' | 'max'): JSX.Element => (
    <span className="tl-dressing__range">
      {[0, 1, 2].map((a) => (
        <NumberField key={a} aria={`${p.aria} area ${i + 1} ${end} ${'xyz'[a]}`} value={b[end][a]} placeholder={`${end} ${'xyz'[a]}`} min={-1e6} max={1e6} step={1} onCommit={(v) => v !== undefined && p.onChange(areaWith(boxes, i, { ...b, [end]: b[end].map((x, k) => (k === a ? v : x)) as [number, number, number] }))} />
      ))}
    </span>
  );
  return (
    <div className="tl-field" title="Boxes in world metres: it holds only in its inside boxes (when it lists any) and never in an outside box.">
      <span className="tl-field__label">Area</span>
      <span>
        {boxes.map((b, i) => (
          <span key={i} className="tl-dressing__area" aria-label={`${p.aria} area ${i + 1}`}>
            <select className="tl-input" aria-label={`${p.aria} area ${i + 1} grow`} value={b.grow} onChange={(e) => p.onChange(areaWith(boxes, i, { ...b, grow: e.target.value as DressingAreaBox['grow'] }))}>
              <option value="outside">kept out of</option>
              <option value="inside">only in</option>
            </select>
            {corner(b, i, 'min')}
            {corner(b, i, 'max')}
            <button type="button" className="tl-btn tl-btn--small" aria-label={`${p.aria} area ${i + 1} remove`} onClick={() => p.onChange(areaWith(boxes, i, null))}>
              remove
            </button>
          </span>
        ))}
        <button type="button" className="tl-btn tl-btn--small" aria-label={`${p.aria} area add`} title="Add a box (16 m square round the world's origin: type its corners)" onClick={() => p.onChange(areaWith(boxes, boxes.length, newAreaBox(0, 0, 0)))}>
          add box
        </button>
        {boxes.length === 0 && <span className="tl-hint">anywhere</span>}
      </span>
    </div>
  );
}

export interface ConditionRowsProps {
  /** The aria prefix of every field (`species 2`, `rule 1`). */
  aria: string;
  conditions: DressingConditions | undefined;
  /** The project's voxel materials the material condition offers. */
  voxelMaterials: readonly { id: number; label: string }[];
  /** What the material ticks mean when none is ticked. */
  materialHint: string;
  /** The conditions not offered (their rules cannot read them). */
  leaveOut?: readonly DressingConditionName[];
  onChange<K extends DressingConditionName>(name: K, value: DressingConditions[K] | undefined): void;
}

export function ConditionRows(p: ConditionRowsProps): JSX.Element {
  const { aria } = p;
  const c = p.conditions ?? {};
  const shown = (n: DressingConditionName): boolean => p.leaveOut?.includes(n) !== true;
  return (
    <>
      {shown('material') && <TickSet label="Material" aria={`${aria} material`} options={p.voxelMaterials} value={c.material} hint={p.materialHint} onChange={(v) => p.onChange('material', v)} />}
      {shown('role') && <TickSet label="Role" aria={`${aria} role`} options={DRESSING_ROLE_NAMES.map((r) => ({ id: r, label: r }))} value={c.role} hint="Only on surfaces of these kinds (none ticked: any): terrain is ground, the rest are built." onChange={(v) => p.onChange('role', v)} />}
      {shown('sky') && (
        <label className="tl-field" title="Open sky: nothing closed over the surface. Under cover: a cave's floor, a room, under a roof.">
          <span className="tl-field__label">Sky</span>
          <select className="tl-input" aria-label={`${aria} sky`} value={c.sky === undefined ? '' : c.sky ? 'open' : 'cover'} onChange={(e) => p.onChange('sky', e.target.value === '' ? undefined : e.target.value === 'open')}>
            <option value="">any</option>
            <option value="open">under open sky only</option>
            <option value="cover">under cover only</option>
          </select>
        </label>
      )}
      {CONDITION_RANGE_ROWS.filter((row) => shown(row.name)).map((row) =>
        row.name === 'noise' ? (
          <RangeRow key={row.name} row={row} aria={`${aria} noise`} value={c.noise} onChange={(r) => p.onChange('noise', r === undefined ? undefined : noiseWith(c.noise, { min: r.min, max: r.max, fade: r.fade }))}>
            <>
              <NumberField aria={`${aria} noise scale`} value={c.noise?.scale} placeholder={`scale ${NOISE_SCALE_START} m`} min={L.noiseScaleMin} max={L.noiseScaleMax} step={1} onCommit={(scale) => c.noise !== undefined && scale !== undefined && p.onChange('noise', noiseWith(c.noise, { scale }))} />
              <NumberField aria={`${aria} noise seed`} value={c.noise?.seed} placeholder="seed" min={0} max={2 ** 31 - 1} step={1} onCommit={(seed) => c.noise !== undefined && p.onChange('noise', noiseWith(c.noise, { seed: seed === undefined ? undefined : Math.round(seed) }))} />
            </>
          </RangeRow>
        ) : (
          <RangeRow key={row.name} row={row} aria={`${aria} ${row.name}`} value={c[row.name]} onChange={(r) => p.onChange(row.name, r)} />
        ),
      )}
      {shown('area') && <AreaRows aria={aria} area={c.area} onChange={(area) => p.onChange('area', area)} />}
    </>
  );
}
