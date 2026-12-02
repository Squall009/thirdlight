/**
 * The Fluid card of a liquid material: the preset it starts from (ocean,
 * lake, river, swamp, lava, acid: applying one replaces the whole block and
 * the material's colours), every field of its fluid block grouped as the
 * format groups them (an empty field draws as the placeholder shows: the
 * material's params read as water's, then the engine's default), and its
 * look: the built-in fluid look or a graph that draws in its place and
 * reads the fluid inputs (picked from the project's graph materials, copied
 * in so the material owns it).
 *
 * It holds no copy and draws no preview of its own: every change is one
 * `setMaterial` (the command MCP sends, one undo each) built by
 * `session/fluid-edits.ts`, and the Scene view draws the fluid again when
 * the record arrives.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';
import type { MaterialDef } from '@thirdlight/project-model';
import { FLUID_PRESETS, fluidPreset } from '@thirdlight/project-model/fluid-presets';
import { FLUID_GROUPS, type FluidGroup } from '@thirdlight/project-model/voxel-fluid';

import { effectiveFluid, fieldShown, FLUID_GROUP_WORDS, fluidFieldRows, fluidGraphChoices, materialWithFluidField, materialWithGraph, materialWithPreset, ownFluid, type FluidFieldRow, type FluidFieldValue } from '../../session/fluid-edits';
import { AUDIO_KINDS, RefPicker, TEXTURE_KINDS } from '../catalog/RefPicker';
import { NumberField } from './NumberField';

const ROWS = fluidFieldRows();

/** One field's control: what the block holds (empty: the shown fallback as a placeholder) and its clear. */
function FieldRow(p: { row: FluidFieldRow; own: FluidFieldValue | undefined; shown: FluidFieldValue | undefined; onSet: (v: FluidFieldValue | undefined) => void }): JSX.Element {
  const { row, own, shown } = p;
  const aria = `fluid ${row.group} ${row.key}`;
  const num = (v: FluidFieldValue | undefined): number | undefined => (typeof v === 'number' ? v : undefined);
  let control: JSX.Element;
  switch (row.kind) {
    case 'color':
      control = <input type="color" aria-label={aria} value={typeof own === 'string' ? own : typeof shown === 'string' ? shown : '#000000'} onChange={(e) => p.onSet(e.target.value.toLowerCase())} />;
      break;
    case 'bool': {
      const on = typeof own === 'boolean' ? own : shown === true;
      control = <input type="checkbox" aria-label={aria} checked={on} onChange={(e) => p.onSet(e.target.checked)} />;
      break;
    }
    case 'vec2': {
      const v = Array.isArray(own) ? own : undefined;
      const s = Array.isArray(shown) ? shown : [0, 0];
      const at = (i: 0 | 1, x: number | undefined): void => {
        const next: [number, number] = [v?.[0] ?? s[0]!, v?.[1] ?? s[1]!];
        next[i] = x ?? 0;
        p.onSet(next[0] === 0 && next[1] === 0 && v === undefined ? undefined : next);
      };
      control = (
        <span className="tl-fluid__pair">
          <NumberField aria={`${aria} x`} value={v?.[0]} placeholder={String(s[0])} min={row.min ?? -Infinity} max={row.max ?? Infinity} step={row.step ?? 0.05} onCommit={(x) => at(0, x)} />
          <NumberField aria={`${aria} z`} value={v?.[1]} placeholder={String(s[1])} min={row.min ?? -Infinity} max={row.max ?? Infinity} step={row.step ?? 0.05} onCommit={(z) => at(1, z)} />
        </span>
      );
      break;
    }
    case 'texture':
    case 'audio':
      control = <RefPicker aria={aria} kinds={row.kind === 'texture' ? TEXTURE_KINDS : AUDIO_KINDS} value={typeof own === 'string' ? own : ''} none={row.kind === 'texture' ? '— the engine’s own —' : '— none (silent) —'} onPick={(id) => p.onSet(id === '' ? undefined : id)} />;
      break;
    case 'number':
      control = <NumberField aria={aria} value={num(own)} placeholder={shown === undefined ? '' : String(shown)} min={row.min ?? -Infinity} max={row.max ?? Infinity} step={row.step ?? (row.int === true ? 1 : 0.05)} onCommit={(v) => p.onSet(v === undefined ? undefined : row.int === true ? Math.round(v) : v)} />;
      break;
  }
  const set = own !== undefined;
  return (
    <div className="tl-field" title={row.hint} data-fluid-field={`${row.group}.${row.key}`} data-set={set ? '1' : '0'}>
      <span className="tl-field__label">
        {row.label}
        {set && row.kind !== 'texture' && row.kind !== 'audio' && row.kind !== 'number' && row.kind !== 'vec2' && (
          <button type="button" className="tl-fluid__clear" aria-label={`${aria} clear`} title="Back to the fallback (the params', the engine's)" onClick={() => p.onSet(undefined)}>
            ×
          </button>
        )}
      </span>
      {control}
    </div>
  );
}

/** The Fluid card: `material` is the record edited (its own block), `resolved` it with its chain folded in (what it draws as). */
export function FluidCard(p: { material: MaterialDef; resolved: MaterialDef; materials: readonly MaterialDef[]; onSave: (m: MaterialDef) => void }): JSX.Element {
  const m = p.material;
  const own = ownFluid(m);
  const shown = effectiveFluid(p.resolved);
  const [open, setOpen] = useState<ReadonlySet<FluidGroup>>(new Set(['look']));
  const presetName = own?.preset ?? p.resolved.voxel?.fluid?.preset;
  const [pick, setPick] = useState<string>(presetName ?? FLUID_PRESETS[0]!.name);
  const graphs = fluidGraphChoices(p.materials, m.materialId);
  const instance = m.instanceOf !== undefined;
  return (
    <div className="tl-fluid" aria-label="fluid card" data-preset={presetName ?? ''} data-graph={m.graph === undefined ? '' : '1'}>
      <div className="tl-subhead">Fluid</div>
      <div className="tl-field" title="A preset fills every field of the block (and the material's colours); each field can then be changed.">
        <span className="tl-field__label">preset</span>
        <select className="tl-input" aria-label="fluid preset" value={pick} onChange={(e) => setPick(e.target.value)}>
          {FLUID_PRESETS.map((x) => (
            <option key={x.name} value={x.name} title={x.what}>
              {x.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="tl-btn tl-btn--small"
          aria-label="apply the fluid preset"
          title="Replace the whole fluid block and the colours with the preset's (one undo)"
          onClick={() => {
            const preset = fluidPreset(pick);
            if (preset !== null) p.onSave(materialWithPreset(m, preset));
          }}
        >
          Apply
        </button>
      </div>
      <p className="tl-hint">{presetName === undefined ? 'Started from no preset: the empty fields draw the engine’s defaults.' : `Started from ${fluidPreset(presetName)?.label ?? presetName}; the fields set below are this material’s own.`}</p>
      {!instance && (
        <label className="tl-field" title="The built-in fluid look, or a graph that draws in its place and reads the fluid inputs (flow, depth, shore, foam, ripples, waves). A picked graph is copied into this material.">
          <span className="tl-field__label">look</span>
          <select
            className="tl-input"
            aria-label="fluid look graph"
            value={m.graph === undefined ? '' : 'own'}
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'own') return;
              p.onSave(materialWithGraph(m, v === '' ? null : (graphs.find((g) => g.materialId === v) ?? null)));
            }}
          >
            <option value="">the built-in fluid look</option>
            {m.graph !== undefined && <option value="own">its own graph ({m.graph.nodes.length} nodes)</option>}
            {graphs.map((g) => (
              <option key={g.materialId} value={g.materialId}>
                a copy of {g.name}'s graph
              </option>
            ))}
          </select>
        </label>
      )}
      {FLUID_GROUPS.map((group) => {
        const rows = ROWS.filter((r) => r.group === group);
        const isOpen = open.has(group);
        const setCount = rows.filter((r) => (own?.[group] as Record<string, unknown> | undefined)?.[r.key] !== undefined).length;
        return (
          <div key={group} className="tl-fluid__group" data-fluid-group={group}>
            <button
              type="button"
              className="tl-btn tl-btn--small tl-fluid__head"
              aria-expanded={isOpen}
              aria-label={`fluid ${group}`}
              title={FLUID_GROUP_WORDS[group].hint}
              onClick={() => setOpen((s) => {
                const next = new Set(s);
                if (isOpen) next.delete(group);
                else next.add(group);
                return next;
              })}
            >
              {isOpen ? '▾' : '▸'} {FLUID_GROUP_WORDS[group].title}
              {setCount > 0 ? ` · ${setCount} set` : ''}
            </button>
            {isOpen && rows.map((row) => (
              <FieldRow key={row.key} row={row} own={(own?.[group] as Record<string, FluidFieldValue> | undefined)?.[row.key]} shown={fieldShown(shown, group, row.key)} onSet={(v) => p.onSave(materialWithFluidField(m, group, row.key, v))} />
            ))}
          </div>
        );
      })}
    </div>
  );
}
