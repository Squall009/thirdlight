/**
 * An animation made from the frames chosen on the page. Frames in one line
 * are its steps; frames in several are taken as the sheet was drawn: each line
 * a side of the figure, each line an animation, or all of them one after
 * another.
 *
 * Browser-only (React).
 */
import { useMemo, useState, type JSX } from 'react';
import type { SpriteDirection, SpriteSheet } from '@thirdlight/project-model';
import { SPRITE_DIRECTIONS } from '@thirdlight/project-model/sprite-sheet-edit';

import { animationNames, animationOf, animationOfLines, framesInLines, freeName, NEW_STEP_MS, usualSides, type SpriteSheetEdit } from '../../session/sprite-sheet-edit';
import { CommitField, NumberField } from '../CommitField';
import { Segmented } from '../editmode/controls';
import { Row } from './fields';

export interface NewAnimationProps {
  readonly sheet: SpriteSheet;
  readonly chosen: ReadonlySet<string>;
  /** Make them (`show`: the animation to look at). */
  readonly onMake: (edit: SpriteSheetEdit, show: string) => void;
  readonly onClose: () => void;
}

type Lines = 'sides' | 'animations' | 'one';

export function NewAnimation({ sheet, chosen, onMake, onClose }: NewAnimationProps): JSX.Element {
  const lines = useMemo(() => framesInLines(sheet, chosen), [sheet, chosen]);
  const even = lines.length > 1 && lines.length <= SPRITE_DIRECTIONS.length && lines.every((l) => l.length === lines[0]!.length);
  const [picked, setPicked] = useState<Lines | null>(null);
  const as: Lines = lines.length < 2 ? 'one' : (picked ?? (even ? 'sides' : 'animations'));
  const [name, setName] = useState('walk');
  const [ms, setMs] = useState(NEW_STEP_MS);
  const [named, setNamed] = useState<Readonly<Record<number, SpriteDirection>>>({});
  const usual = usualSides(lines.length);
  const sides = lines.map((_, i) => named[i] ?? usual[i] ?? 'front');
  const taken = animationNames(sheet);

  const made = ((): { edit: SpriteSheetEdit; show: string } | string => {
    if (lines.length === 0) return 'Choose frames on the page first: drag over them, or click with Shift.';
    if (as === 'animations') {
      const names: string[] = [];
      const animations = lines.map((l) => {
        const n = freeName(name, [...taken, ...names]);
        names.push(n);
        return animationOf(n, l, ms);
      });
      return { edit: { animations }, show: names[0]! };
    }
    const own = freeName(name, taken);
    const a = as === 'sides' ? animationOfLines(own, lines, sides, ms) : animationOf(own, lines.flat(), ms);
    return typeof a === 'string' ? a : { edit: { animations: [a] }, show: own };
  })();
  return (
    <div className="tl-sheet-new" role="group" aria-label="new animation">
      <Row label="Name">
        <CommitField label="new animation name" value={name} onCommit={(t) => setName(t.trim() === '' ? 'walk' : t.trim())} />
      </Row>
      <Row label="Each frame" title="How long each frame shows, in milliseconds: every step can have its own time after">
        <NumberField label="new animation frame time" type="number" step={10} min={1} value={ms} onCommit={(v) => setMs(Math.round(v))} />
        <span className="tl-hint">ms</span>
      </Row>
      {lines.length > 1 && (
        <Segmented
          small
          aria="what the lines are"
          value={as}
          onChange={setPicked}
          options={[
            { id: 'sides', label: 'Each line a side', hint: 'One animation; each line of frames shows the figure from another side' },
            { id: 'animations', label: 'Each line an animation' },
            { id: 'one', label: 'One after another', hint: 'One animation through all the lines' },
          ]}
        />
      )}
      {as === 'sides' && (
        <div className="tl-sheet-new__sides">
          {lines.map((l, i) => (
            <label key={l[0]} className="tl-sheet-new__side">
              line {i + 1}
              <select className="tl-input" aria-label={`side of line ${i + 1}`} value={sides[i]} onChange={(e) => setNamed((n) => ({ ...n, [i]: e.target.value as SpriteDirection }))}>
                {SPRITE_DIRECTIONS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      {typeof made === 'string' && <p className="tl-sheet__problem">{made}</p>}
      <div className="tl-sheet__row">
        <button type="button" className="tl-btn tl-btn--primary" disabled={typeof made === 'string'} onClick={() => typeof made !== 'string' && onMake(made.edit, made.show)}>
          Make {as === 'animations' ? `${lines.length} animations` : 'the animation'}
        </button>
        <button type="button" className="tl-btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
