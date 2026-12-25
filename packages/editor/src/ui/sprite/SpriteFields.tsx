/**
 * Pickers of what a sprite sheet holds, for every panel that names one of its
 * animations or frames (an animator's state, a timeline's key, the sprite itself).
 *
 * The sheet may lack the name stored: a costume that is still to be drawn, an
 * animation renamed in the sheet. It is shown as stored and stays until
 * another is picked; Problems says what lacks it.
 *
 * Browser-only (React).
 */
import { useId, type JSX } from 'react';
import type { SpriteAnimation, SpriteSheet } from '@thirdlight/project-model';

import { useSpriteSheet } from '../catalog/catalog-context';
import { CommitField } from '../CommitField';
import { DIFFERS_LABEL, DIFFERS_OPTION } from '../other-values';

/** How long an animation takes from its start to its last picture's end, once (back and forth: there and back). */
export function animationSeconds(a: Pick<SpriteAnimation, 'steps' | 'pingPong'>): number {
  const sum = (steps: SpriteAnimation['steps']): number => steps.reduce((ms, step) => ms + step[0], 0);
  return (sum(a.steps) + (a.pingPong === true ? sum(a.steps.slice(1, -1)) : 0)) / 1000;
}

export interface SpriteAnimationSelectProps {
  /** The sheet whose animations are offered (undefined: not read yet, or none). */
  sheet: SpriteSheet | undefined;
  value: string;
  /** Several objects are shown whose values differ. */
  differs?: boolean;
  label: string;
  /** An entry that picks none, by its text. */
  none?: string;
  className?: string;
  onPick: (animation: SpriteAnimation | null) => void;
}

/** An animation of a sheet, picked by name. */
export function SpriteAnimationSelect({ sheet, value, differs, label, none, className, onPick }: SpriteAnimationSelectProps): JSX.Element {
  const known = sheet?.animations.some((a) => a.name === value) === true;
  return (
    <select
      className={className ?? 'tl-input'}
      aria-label={label}
      value={differs === true ? DIFFERS_LABEL : value}
      onChange={(e) => {
        const a = sheet?.animations.find((x) => x.name === e.target.value);
        if (a !== undefined || e.target.value === '') onPick(a ?? null);
      }}
    >
      {differs === true && DIFFERS_OPTION}
      {none !== undefined && <option value="">{none}</option>}
      {!known && value !== '' && (
        <option value={value}>
          {value}
          {sheet !== undefined ? ` (not in ${sheet.name})` : ''}
        </option>
      )}
      {!known && value === '' && none === undefined && <option value="">—</option>}
      {(sheet?.animations ?? []).map((a) => (
        <option key={a.name} value={a.name}>
          {a.name} ({animationSeconds(a).toFixed(2)} s{a.loop === true ? ', loops' : ''})
        </option>
      ))}
    </select>
  );
}

/** A frame of a sheet by its id: typed, with the sheet's own offered (a sheet has up to thousands). */
export function SpriteFrameField({ sheet, value, differs, label, className, onCommit }: { sheet: SpriteSheet | undefined; value: string; differs?: boolean; label: string; className?: string; onCommit: (frame: string) => void }): JSX.Element {
  const listId = useId();
  return (
    <>
      <CommitField value={differs === true ? '' : value} label={label} list={listId} placeholder={differs === true ? DIFFERS_LABEL : 'frame'} onCommit={(t) => onCommit(t.trim())} {...(className !== undefined ? { className } : {})} />
      <datalist id={listId}>
        {(sheet?.frames ?? []).map((f) => (
          <option key={f[0]} value={f[0]} />
        ))}
      </datalist>
    </>
  );
}

export interface SpriteShownFieldProps {
  of: 'animation' | 'frame';
  sheetId: string | null;
  value: string;
  /** Several objects are shown whose values differ. */
  differs: boolean;
  label: string;
  /** Null: none is named. */
  onPick: (name: string | null) => void;
}

/** What a component shows of the sheet it names: one of its animations, or one of its frames. */
export function SpriteShownField({ of, sheetId, value, differs, label, onPick }: SpriteShownFieldProps): JSX.Element {
  const sheet = useSpriteSheet(sheetId);
  if (of === 'frame') return <SpriteFrameField sheet={sheet} value={value} differs={differs} label={label} onCommit={(frame) => onPick(frame === '' ? null : frame)} />;
  const first = sheet?.animations[0]?.name;
  return <SpriteAnimationSelect sheet={sheet} value={value} differs={differs} label={label} none={first === undefined ? 'none' : `the first: ${first}`} onPick={(a) => onPick(a?.name ?? null)} />;
}
