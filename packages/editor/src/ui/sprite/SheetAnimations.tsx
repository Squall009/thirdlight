/**
 * The sheet's animations, below the page: their list, and for the one worked
 * on its name, how it runs, its sides and its steps. Every field and every
 * gesture is one command.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';
import type { SpriteAnimation, SpriteDirection, SpriteSheet } from '@thirdlight/project-model';
import { SPRITE_DIRECTION_SETS, SPRITE_LIMITS } from '@thirdlight/project-model/sprite-sheet-edit';

import {
  directionsOf, framesInLines, insertSteps, listSide, removeSteps, renameAnimation, replaceFrames, setAnimation, setStepEvents, setStepMs, withDirections, type SpriteSheetEdit,
} from '../../session/sprite-sheet-edit';
import { CommitField, NumberField } from '../CommitField';
import { ToolButton } from '../chrome/EditorChrome';
import { Segmented, Toggle } from '../editmode/controls';
import { NewAnimation } from './NewAnimation';
import type { PageImageState } from './page-image';
import { SheetSteps } from './SheetSteps';
import { animationSeconds, SpriteFrameField } from './SpriteFields';

export interface SheetAnimationsProps {
  readonly sheet: SpriteSheet;
  /** The one worked on (null: the sheet has none). */
  readonly animation: SpriteAnimation | null;
  readonly images: ReadonlyMap<number, PageImageState>;
  /** Frames chosen on the page. */
  readonly frames: ReadonlySet<string>;
  readonly side: SpriteDirection;
  readonly steps: ReadonlySet<number>;
  readonly playing: number | null;
  readonly onAnimation: (name: string | null) => void;
  readonly onSide: (d: SpriteDirection) => void;
  readonly onSteps: (steps: ReadonlySet<number>) => void;
  readonly onEdit: (edit: SpriteSheetEdit) => void;
  /** The chosen frames are in an animation now. */
  readonly onUsed: () => void;
}

/** The set of sides an animation has, by how many. */
const SIDES = SPRITE_DIRECTION_SETS.map((set) => ({ id: set.length, label: String(set.length), hint: set.length === 1 ? 'One picture for every side' : set.join(', ') }));

/** The one value several steps share (null: they differ). */
function shared<T>(values: readonly T[]): T | null {
  return values.length > 0 && values.every((v) => v === values[0]) ? values[0]! : null;
}

/** What a step's events are written as, and read back: names between commas. */
const eventsIn = (text: string): string[] => [...new Set(text.split(',').map((t) => t.trim()).filter((t) => t !== ''))];

/** What the chosen steps show and send, and the frames chosen on the page put into them. */
function StepFields({ sheet, animation: a, frames, side, steps, onEdit, onUsed }: SheetAnimationsProps & { readonly animation: SpriteAnimation }): JSX.Element {
  const places = [...steps].filter((i) => i < a.steps.length).sort((x, y) => x - y);
  const ms = shared((places.length === 0 ? a.steps : places.map((i) => a.steps[i]!)).map((s) => s[0]));
  const one = places.length === 1 ? places[0]! : null;
  const save = (next: SpriteAnimation): void => onEdit(setAnimation(next));
  const { min, max } = SPRITE_LIMITS.stepMs;
  const list = a.directions[listSide(a, side)] as string[];
  const lines = framesInLines(sheet, frames).flat();
  const last = steps.size === 0 ? a.steps.length : Math.max(...steps) + 1;
  return (
    <div className="tl-sheet-anim__step">
      <span className="tl-hint">{places.length === 0 ? `all ${a.steps.length} steps` : one !== null ? `step ${one + 1}` : `${places.length} steps`}</span>
      <label className="tl-sheet-anim__field" title="How long each of these shows, in milliseconds">
        shows
        <NumberField label="step time" type="number" step={10} min={min} max={max} outOfRange="clamp" optional value={ms} placeholder="—" onCommit={(v) => v !== null && save(setStepMs(a, new Set(places), v))} />
        ms
      </label>
      {one !== null && (
        <>
          <label className="tl-sheet-anim__field" title="What it sends as it starts, names between commas: a script, a sound or a blow hears it">
            sends
            <CommitField label="step events" value={a.steps[one]!.slice(1).join(', ')} placeholder="nothing" onCommit={(t) => save(setStepEvents(a, one, eventsIn(t)))} />
          </label>
          <label className="tl-sheet-anim__field">
            frame
            <SpriteFrameField sheet={sheet} value={list[one]!} label="step frame" onCommit={(f) => save(replaceFrames(a, side, one, [f]))} />
          </label>
        </>
      )}
      <span className="tl-editor-toolbar__spacer" />
      <ToolButton action="add" label="Add steps" disabled={lines.length === 0} title={lines.length === 0 ? 'Choose frames on the page: each is a new step' : `Put the ${lines.length} chosen frames in ${steps.size === 0 ? 'at the end' : `after step ${last}`}`} onClick={() => {
        save(insertSteps(a, side, last, lines));
        onUsed();
      }} />
      <ToolButton action="layer" label="Use for this side" disabled={lines.length === 0} title={`The ${side} side shows the chosen frames, from ${steps.size === 0 ? 'the first step' : `step ${Math.min(...steps) + 1}`} on`} onClick={() => {
        save(replaceFrames(a, side, steps.size === 0 ? 0 : Math.min(...steps), lines));
        onUsed();
      }} />
    </div>
  );
}

function AnimationEditor(p: SheetAnimationsProps & { readonly animation: SpriteAnimation }): JSX.Element {
  const { sheet, animation: a, side, steps, onEdit } = p;
  const [refused, setRefused] = useState<string | null>(null);
  const save = (next: SpriteAnimation): void => onEdit(setAnimation(next));
  const flag = (key: 'loop' | 'pingPong', on: boolean): void => {
    const { [key]: _was, ...rest } = a;
    save(on ? { ...rest, [key]: true } : rest);
  };
  const ms = shared(a.steps.map((s) => s[0]));
  const removeChosen = (): void => {
    if (steps.size === 0) return;
    const next = removeSteps(a, steps);
    onEdit(next === null ? { removeAnimations: [a.name] } : setAnimation(next));
    if (next === null) p.onAnimation(null);
    p.onSteps(new Set());
  };
  return (
    <div className="tl-sheet-anim__one">
      <div className="tl-sheet-anim__head">
        <CommitField
          label="animation name"
          value={a.name}
          onCommit={(t) => {
            const edit = renameAnimation(sheet, a.name, t.trim());
            setRefused(edit === null && t.trim() !== a.name ? `the sheet has an animation called "${t.trim()}"` : null);
            if (edit === null) return;
            onEdit(edit);
            p.onAnimation(t.trim());
          }}
        />
        <Toggle label="Loop" hint="Starts again at its end. Off: its last picture stays" on={a.loop === true} onChange={(on) => flag('loop', on)} />
        <Toggle label="There and back" hint="Plays its steps back before it ends or starts again" on={a.pingPong === true} onChange={(on) => flag('pingPong', on)} />
        <label className="tl-sheet-anim__field" title="The same time for every step">
          <NumberField label="pictures per second" type="number" step={1} min={0.1} max={1000} outOfRange="clamp" optional value={ms === null ? null : Math.round(10_000 / ms) / 10} placeholder="—" onCommit={(v) => v !== null && save(setStepMs(a, new Set(), 1000 / v))} />
          a second
        </label>
        <span className="tl-hint">{animationSeconds(a).toFixed(2)} s</span>
        <span className="tl-sheet-anim__field" title="How many sides of the figure the animation has: the game shows the one the view looks at">
          sides
          <Segmented small aria="sides" value={directionsOf(a).length} options={SIDES} onChange={(n) => save(withDirections(a, SPRITE_DIRECTION_SETS.find((set) => set.length === n)!))} />
        </span>
        <span className="tl-editor-toolbar__spacer" />
        <ToolButton action="delete" aria={steps.size > 0 ? 'delete the chosen steps' : 'delete the animation'} title={steps.size > 0 ? 'Delete the chosen steps' : `Delete the animation "${a.name}"`} onClick={() => {
          if (steps.size > 0) return removeChosen();
          onEdit({ removeAnimations: [a.name] });
          p.onAnimation(null);
        }} />
      </div>
      {refused !== null && (
        <p className="tl-sheet__problem" role="alert">
          {refused}
        </p>
      )}
      <SheetSteps sheet={sheet} animation={a} images={p.images} side={side} chosen={steps} playing={p.playing} onSide={p.onSide} onChoose={p.onSteps} onChange={save} onDelete={removeChosen} />
      <StepFields {...p} />
    </div>
  );
}

export function SheetAnimations(p: SheetAnimationsProps): JSX.Element {
  const { sheet, animation } = p;
  const [making, setMaking] = useState(false);
  return (
    <section className="tl-sheet-anim" aria-label="animations">
      <div className="tl-sheet-anim__list">
        <div className="tl-subhead">Animations</div>
        <ul role="listbox" aria-label="animations of the sheet">
          {sheet.animations.map((a) => (
            <li key={a.name} role="option" aria-selected={a.name === animation?.name} className={a.name === animation?.name ? 'is-selected' : ''} onClick={() => {
              setMaking(false);
              p.onAnimation(a.name);
            }}>
              <span>{a.name}</span>
              <small>{a.steps.length}</small>
            </li>
          ))}
        </ul>
        <ToolButton action="add" label="New animation" disabled={sheet.frames.length === 0} title="An animation of the frames chosen on the page" pressed={making} onClick={() => setMaking((m) => !m)} />
      </div>
      {making ? (
        <NewAnimation
          sheet={sheet}
          chosen={p.frames}
          onClose={() => setMaking(false)}
          onMake={(edit, show) => {
            p.onEdit(edit);
            p.onAnimation(show);
            p.onUsed();
            setMaking(false);
          }}
        />
      ) : animation !== null ? (
        <AnimationEditor {...p} animation={animation} key={animation.name} />
      ) : (
        <p className="tl-hint tl-sheet-anim__none">{sheet.frames.length === 0 ? 'Cut the page into frames first.' : 'Choose the frames of a walk on the page (drag over them), then press New animation.'}</p>
      )}
    </section>
  );
}
