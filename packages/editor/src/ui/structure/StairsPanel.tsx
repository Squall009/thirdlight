/**
 * The structure mode's Stairs column: the storey whose floor a drag draws a
 * flight on (a flight climbs to the storey above it, so the top storey has
 * none), and every flight of the structure listed (its storeys, the way it
 * climbs, its foot) with select and delete. Each change is one
 * `setComponent` of the definition's `stairs[]`, the building generator's
 * check first.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';

import { stairWords, withoutStair } from '../../session/structure-stairs';
import { definitionOf, structureProblem, type StructureValue } from '../../session/structure-shape';
import { Section, Segmented } from '../editmode/controls';
import type { StructureTools } from '../shell/useStructureTools';

/** The storey a drag draws on: one of 0 … storeys − 2 (a flight needs a storey above it). */
export function StairStoreyPicker({ storeys, storey, onChange }: { storeys: number; storey: number; onChange: (s: number) => void }): JSX.Element {
  if (storeys < 2) return <p className="tl-hint">A flight climbs to the storey above: give the building a second storey first (Shape, the arrow over the roof).</p>;
  const options = Array.from({ length: storeys - 1 }, (_, k) => ({ id: k, label: `${k} → ${k + 1}`, hint: `Draw on storey ${k}'s floor, climbing to storey ${k + 1}` }));
  return <Segmented aria="stairs storey" small options={options} value={Math.min(storey, storeys - 2)} onChange={onChange} />;
}

interface StairsListProps {
  readonly entityId: string;
  readonly value: StructureValue;
  readonly tools: StructureTools;
  readonly selected: string | null;
  readonly onSelect: (id: string | null) => void;
}

export function StairsList({ entityId, value, tools, selected, onSelect }: StairsListProps): JSX.Element {
  const [problem, setProblem] = useState<string | null>(null);
  const def = definitionOf(value);
  return (
    <Section title="Stairs" aside={<span className="tl-sec__note">{def.stairs.length}</span>}>
      {def.stairs.length === 0 && <p className="tl-hint">None yet: drag on the floor from where the stairs start toward where they climb.</p>}
      <ul className="tl-structure__openings" aria-label="structure stairs">
        {def.stairs.map((s) => (
          <li key={s.id} data-stair={s.id}>
            <button type="button" className={`tl-structure__opening${s.id === selected ? ' is-active' : ''}`} aria-pressed={s.id === selected} onClick={() => onSelect(s.id === selected ? null : s.id)}>
              {stairWords(s)}
            </button>
            <button
              type="button"
              className="tl-btn tl-btn--small"
              aria-label={`delete stairs ${s.id}`}
              onClick={() => {
                const next = withoutStair(def, s.id);
                const why = structureProblem(next);
                setProblem(why);
                if (why === null) void tools.define(entityId, value, next);
                if (s.id === selected) onSelect(null);
              }}
            >
              delete
            </button>
          </li>
        ))}
      </ul>
      {problem !== null && (
        <p className="tl-prop__error" role="alert" aria-label="stairs refused">
          {problem}
        </p>
      )}
    </Section>
  );
}
