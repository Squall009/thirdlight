/**
 * Rows of fields in the sheet editor's column: a label, and one or two numbers.
 *
 * Browser-only (React).
 */
import type { JSX, ReactNode } from 'react';

import { NumberField } from '../CommitField';

export type Pair = readonly [number, number];

export function Row({ label, title, children }: { label: string; title?: string; children: ReactNode }): JSX.Element {
  return (
    <div className="tl-frow" title={title}>
      <span className="tl-frow__label">{label}</span>
      {children}
    </div>
  );
}

/** Two numbers that belong together (`step` 1: whole ones). */
export function PairRow(p: { label: string; names: readonly [string, string]; value: Pair; min?: number; step?: number; title?: string; onCommit: (v: Pair) => void }): JSX.Element {
  const step = p.step ?? 1;
  const kept = (v: number): number => (step === 1 ? Math.round(v) : v);
  return (
    <Row label={p.label} {...(p.title !== undefined ? { title: p.title } : {})}>
      {([0, 1] as const).map((i) => (
        <NumberField
          key={p.names[i]}
          label={p.names[i]}
          type="number"
          step={step}
          {...(p.min !== undefined ? { min: p.min } : {})}
          value={p.value[i]}
          onCommit={(v) => p.onCommit(i === 0 ? [kept(v), p.value[1]] : [p.value[0], kept(v)])}
        />
      ))}
    </Row>
  );
}
