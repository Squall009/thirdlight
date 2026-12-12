/**
 * The Biome card: a biome's key colour, paint depth, ordered rules (each a
 * ground material and the scatter's conditions where it holds, the ones a
 * biome cannot read left out) and fallback material.
 *
 * It holds no copy and draws no preview: every change is one `setBiome`
 * (the command MCP sends, one undo), and the worlds whose biome layers name
 * the biome compile again when it arrives.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';
import type { BiomeDef, MaterialDef } from '@thirdlight/project-model';
import { BIOME_LIMITS } from '@thirdlight/project-model/biome';

import { BIOME_LEFT_OUT, biomeGroundOptions, biomeWith, withRuleAdded, withRuleCondition, withRuleMaterial, withRuleMoved, withRuleRemoved } from '../../session/biome-edits';
import { conditionCount } from '../../session/dressing-edits';
import { ConditionRows } from './ConditionRows';
import { NumberField } from './NumberField';

export interface BiomeCardProps {
  biome: BiomeDef;
  materials: readonly MaterialDef[];
  /** Sends `setBiome`; resolves with the refusal's words, or null. */
  command(op: 'setBiome', args: Record<string, unknown>): Promise<string | null>;
}

/** A ground material picker; an id no material holds is shown as missing (Problems lists it). */
function GroundPicker(p: { aria: string; value: number; options: readonly { id: number; label: string }[]; onPick: (id: number) => void }): JSX.Element {
  const known = p.options.some((o) => o.id === p.value);
  return (
    <select className="tl-input" aria-label={p.aria} value={p.value} onChange={(e) => p.onPick(Number(e.target.value))}>
      {!known && <option value={p.value}>{p.value} (missing)</option>}
      {p.options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function RuleEntry(p: { biome: BiomeDef; index: number; options: readonly { id: number; label: string }[]; send: (next: BiomeDef | null) => void }): JSX.Element {
  const { biome: b, index: i } = p;
  const r = b.rules[i]!;
  const [open, setOpen] = useState(false);
  const aria = `rule ${i + 1}`;
  const label = p.options.find((o) => o.id === r.material)?.label ?? `${r.material} (missing)`;
  const n = conditionCount(r);
  return (
    <div className="tl-dressing__species" aria-label={aria} data-rule={i}>
      <div className="tl-assets__row">
        <button type="button" className="tl-sec__toggle" aria-expanded={open} aria-label={`${aria} fields`} onClick={() => setOpen((o) => !o)}>
          {open ? '▾' : '▸'} {i + 1}. {label} · {n === 0 ? 'everywhere' : `${n} condition${n === 1 ? '' : 's'}`}
        </button>
        <button type="button" className="tl-btn tl-btn--small" aria-label={`${aria} up`} disabled={i === 0} title="Earlier in the list: it wins where both hold" onClick={() => p.send(withRuleMoved(b, i, i - 1))}>
          ↑
        </button>
        <button type="button" className="tl-btn tl-btn--small" aria-label={`${aria} down`} disabled={i === b.rules.length - 1} title="Later in the list" onClick={() => p.send(withRuleMoved(b, i, i + 1))}>
          ↓
        </button>
        <button type="button" className="tl-btn tl-btn--small" aria-label={`${aria} remove`} title="Take the rule out" onClick={() => p.send(withRuleRemoved(b, i))}>
          remove
        </button>
      </div>
      {open && (
        <>
          <label className="tl-field">
            <span className="tl-field__label">material</span>
            <GroundPicker aria={`${aria} material`} value={r.material} options={p.options} onPick={(id) => p.send(withRuleMaterial(b, i, id))} />
          </label>
          <div className="tl-subhead">Where it holds</div>
          <p className="tl-hint">Read on the layers below the biome layer. Water depth, wetness and distance to construction are not offered: no water, wet bank or structure is there yet. A fade thins the rule into the next one.</p>
          <ConditionRows aria={aria} conditions={r.conditions} voxelMaterials={p.options} materialHint="Only where the ground below is one of these materials (none ticked: any)." leaveOut={BIOME_LEFT_OUT} onChange={(name, v) => p.send(withRuleCondition(b, i, name, v))} />
        </>
      )}
    </div>
  );
}

export function BiomeCard(p: BiomeCardProps): JSX.Element {
  const { biome: b } = p;
  const [problem, setProblem] = useState<string | null>(null);
  const options = biomeGroundOptions(p.materials);
  const send = (next: BiomeDef | null): void => {
    if (next === null) return;
    void p.command('setBiome', { biome: next }).then(setProblem);
  };
  return (
    <div className="tl-dressing" aria-label="biome card" data-biome={b.biomeId}>
      <div className="tl-subhead">Biome: the ground it gives</div>
      <label className="tl-field" title="Its region's colour in the editor, and the colour a colour map names it by.">
        <span className="tl-field__label">colour</span>
        <input type="color" className="tl-input" aria-label="biome colour" value={b.colour} onChange={(e) => e.target.value !== b.colour && send(biomeWith(b, { colour: e.target.value.toLowerCase() }))} />
      </label>
      <label className="tl-field" title="Metres of the top surface the chosen material paints, downward (whole cells).">
        <span className="tl-field__label">depth m</span>
        <NumberField aria="biome depth" value={b.depthM} placeholder="" min={BIOME_LIMITS.depthMin} max={BIOME_LIMITS.depthMax} step={BIOME_LIMITS.depthMin} onCommit={(v) => v !== undefined && send(biomeWith(b, { depthM: Math.max(BIOME_LIMITS.depthMin, Math.round(v / BIOME_LIMITS.depthMin) * BIOME_LIMITS.depthMin) }))} />
      </label>
      <p className="tl-hint">At each column the first rule that holds wins; where none holds, the fallback.</p>
      {b.rules.map((_, i) => (
        <RuleEntry key={i} biome={b} index={i} options={options} send={send} />
      ))}
      {b.rules.length === 0 && <p className="tl-hint">No rules yet: the fallback everywhere (a plain material zone).</p>}
      <div className="tl-field">
        <span className="tl-field__label">add rule</span>
        <select className="tl-input" aria-label="add rule material" value="" onChange={(e) => e.target.value !== '' && send(withRuleAdded(b, Number(e.target.value)))}>
          <option value="">— pick a material —</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <label className="tl-field">
        <span className="tl-field__label">fallback</span>
        <GroundPicker aria="biome fallback" value={b.fallback} options={options} onPick={(id) => send(biomeWith(b, { fallback: id }))} />
      </label>
      {problem !== null && (
        <div className="tl-assets__error" role="alert" data-testid="biome-error">
          {problem}
        </div>
      )}
    </div>
  );
}
