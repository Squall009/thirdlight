/**
 * An animation's steps in a strip: a column for each step with how long it
 * shows and what it sends, a line for each side with the frame it shows then.
 *
 * - Click a step to look at it (Ctrl or Shift: several); drag one to another
 *   place. Delete takes the chosen ones out.
 * - A side can be the mirror image of the one across from it: it follows what
 *   that one shows.
 *
 * Browser-only (React).
 */
import { useState, type DragEvent, type JSX, type KeyboardEvent, type MouseEvent } from 'react';
import type { SpriteAnimation, SpriteDirection, SpriteSheet } from '@thirdlight/project-model';
import { spriteDirectionFrames, spriteFrame } from '@thirdlight/project-model/sprite-sheet-edit';

import { directionsOf, mirrorOf, moveSteps, setMirrored } from '../../session/sprite-sheet-edit';
import { Toggle } from '../editmode/controls';
import { FrameThumb } from './FrameThumb';
import type { PageImageState } from './page-image';

export interface SheetStepsProps {
  readonly sheet: SpriteSheet;
  readonly animation: SpriteAnimation;
  readonly images: ReadonlyMap<number, PageImageState>;
  /** The side worked on: frames that are added go into it. */
  readonly side: SpriteDirection;
  readonly chosen: ReadonlySet<number>;
  /** The step the preview shows. */
  readonly playing: number | null;
  readonly onSide: (d: SpriteDirection) => void;
  readonly onChoose: (steps: ReadonlySet<number>) => void;
  readonly onChange: (a: SpriteAnimation) => void;
  readonly onDelete: () => void;
}

/** What a dragged step carries: nothing another panel would take. */
const STEP_DRAG_TYPE = 'application/x-thirdlight-sprite-step';

/** The steps from one to another, both with them. */
const between = (a: number, b: number): number[] => Array.from({ length: Math.abs(a - b) + 1 }, (_, i) => Math.min(a, b) + i);

export function SheetSteps(p: SheetStepsProps): JSX.Element {
  const { sheet, animation, chosen } = p;
  const [last, setLast] = useState(0);
  const [over, setOver] = useState<number | null>(null);
  const rows = new Map(sheet.frames.map((f) => [f[0], f] as const));
  const sides = directionsOf(animation);
  const room = Object.values(animation.directions).flat().reduce<[number, number]>(
    (most, id) => {
      const row = typeof id === 'string' ? rows.get(id) : undefined;
      const f = row === undefined ? null : spriteFrame(row);
      return f === null ? most : [Math.max(most[0], f.fullW), Math.max(most[1], f.fullH)];
    },
    [1, 1],
  );
  const choose = (i: number, e: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>): void => {
    setLast(i);
    if (e.shiftKey) return p.onChoose(new Set([...chosen, ...between(last, i)]));
    const next = new Set(e.ctrlKey || e.metaKey ? chosen : []);
    if (!((e.ctrlKey || e.metaKey) && next.delete(i))) next.add(i);
    p.onChoose(next);
  };
  const takes = (e: DragEvent): boolean => e.dataTransfer.types.includes(STEP_DRAG_TYPE);
  const drag = (i: number): Pick<JSX.IntrinsicElements['button'], 'draggable' | 'onDragStart' | 'onDragOver' | 'onDragLeave' | 'onDrop'> => ({
    draggable: true,
    onDragStart: (e) => {
      if (!chosen.has(i)) p.onChoose(new Set([i]));
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData(STEP_DRAG_TYPE, [...(chosen.has(i) ? chosen : [i])].join(' '));
    },
    onDragOver: (e) => {
      if (!takes(e)) return;
      e.preventDefault();
      const box = e.currentTarget.getBoundingClientRect();
      setOver(e.clientX < box.left + box.width / 2 ? i : i + 1);
    },
    onDragLeave: () => setOver(null),
    onDrop: (e) => {
      if (!takes(e)) return;
      e.preventDefault();
      const steps = new Set(e.dataTransfer.getData(STEP_DRAG_TYPE).split(' ').map(Number));
      if (over !== null) {
        p.onChange(moveSteps(animation, steps, over));
        const at = over - [...steps].filter((s) => s < over).length;
        p.onChoose(new Set([...steps].map((_, n) => at + n)));
      }
      setOver(null);
    },
  });
  const onKeyDown = (e: KeyboardEvent): void => {
    const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (e.key === 'Delete' || e.key === 'Backspace') p.onDelete();
    else if (e.key === 'Escape') p.onChoose(new Set());
    else if (by !== 0) choose(Math.max(0, Math.min(animation.steps.length - 1, last + by)), e);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const classOf = (i: number, base: string): string =>
    `${base}${chosen.has(i) ? ' is-selected' : ''}${p.playing === i ? ' is-playing' : ''}${over === i ? ' is-before' : ''}${over === i + 1 && i === animation.steps.length - 1 ? ' is-after' : ''}`;
  return (
    <div className="tl-sheet-steps" role="grid" aria-label={`steps of ${animation.name}`} onKeyDown={onKeyDown}>
      <div className="tl-sheet-steps__line" role="row">
        <span className="tl-sheet-steps__side" />
        {animation.steps.map(([ms, ...events], i) => (
          <button key={i} type="button" className={classOf(i, 'tl-sheet-steps__time')} aria-label={`step ${i + 1}`} aria-pressed={chosen.has(i)} data-ms={ms} title={events.length > 0 ? `sends ${events.join(', ')}` : `step ${i + 1}`} onClick={(e) => choose(i, e)} {...drag(i)}>
            {ms}
            {events.length > 0 && <span className="tl-sheet-steps__event" aria-hidden="true" />}
          </button>
        ))}
      </div>
      {sides.map((d) => {
        const { frames, mirrored } = spriteDirectionFrames(animation, d)!;
        const across = mirrorOf(d);
        const canMirror = across !== null && Array.isArray(animation.directions[across]);
        return (
          <div key={d} className={`tl-sheet-steps__line${d === p.side ? ' is-active' : ''}`} role="row" data-side={d}>
            <span className="tl-sheet-steps__side">
              <button type="button" className="tl-sheet-steps__name" aria-pressed={d === p.side} title="Work on this side: frames that are added go into it" onClick={() => p.onSide(d)}>
                {d}
              </button>
              {across !== null && sides.includes(across) && (
                <Toggle label="mirror" aria={`${d} is the mirror image of ${across}`} hint={`Show the ${across} side flipped`} on={mirrored} disabled={!mirrored && !canMirror} onChange={(on) => {
                  const next = setMirrored(animation, d, on);
                  if (next !== null) p.onChange(next);
                }} />
              )}
            </span>
            {frames.map((id, i) => (
              <button
                key={i}
                type="button"
                className={classOf(i, 'tl-sheet-steps__cell')}
                aria-label={`${d}, step ${i + 1}: ${id}`}
                title={id}
                onClick={(e) => {
                  p.onSide(d);
                  choose(i, e);
                }}
                {...drag(i)}
              >
                <FrameThumb row={rows.get(id)} image={p.images.get(rows.get(id)?.[1] ?? -1)} room={room} mirrored={mirrored} />
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}
