/**
 * The fields of a sprite track's key: an animation from its start or one
 * frame held, how fast its animations play from here on, and where the
 * figure faces. Where an animator plays the sprite only the last is offered:
 * the animator says what is shown.
 *
 * Browser-only (React).
 */
import type { JSX } from 'react';
import type { SpriteSheet, TimelineKey } from '@thirdlight/project-model';
import { SPRITE_COMPONENT_LIMITS, SPRITE_DIRECTIONS, SPRITE_TURNS } from '@thirdlight/project-model/limits';

import { NumberField } from '../CommitField';
import { SpriteAnimationSelect, SpriteFrameField } from '../sprite/SpriteFields';

export interface SpriteKeyFieldsProps {
  k: TimelineKey;
  sheet: SpriteSheet | undefined;
  /** An animator plays the bound object's sprite. */
  animated: boolean;
  setKey: (patch: Partial<TimelineKey>) => void;
}

export function SpriteKeyFields({ k, sheet, animated, setKey }: SpriteKeyFieldsProps): JSX.Element {
  // A key says at least one thing: the last one it says is not taken away.
  const says = (['animation', 'frame', 'speed', 'direction'] as const).filter((f) => k[f] !== undefined).length;
  // One already in the key stays editable, so that it can be taken out of a track an animator was given since.
  const shows = !animated || k.animation !== undefined || k.frame !== undefined;
  const { min, max } = SPRITE_COMPONENT_LIMITS.speed;
  return (
    <>
      {shows && (
        <>
          <label className="tl-timeline__field">
            animation
            <SpriteAnimationSelect
              sheet={sheet}
              value={k.animation ?? ''}
              label="Key animation"
              none="—"
              onPick={(a) => {
                if (a !== null) setKey({ animation: a.name, frame: undefined });
                else if (says > 1) setKey({ animation: undefined });
              }}
            />
          </label>
          <label className="tl-timeline__field">
            or one frame
            <SpriteFrameField sheet={sheet} value={k.frame ?? ''} label="Key frame" onCommit={(f) => (f !== '' ? setKey({ frame: f, animation: undefined }) : says > 1 && setKey({ frame: undefined }))} />
          </label>
        </>
      )}
      {!animated && (
        <label className="tl-timeline__field">
          speed
          <NumberField optional label="Key speed" placeholder="as before" value={k.speed ?? null} min={min} max={max} step={0.1} onCommit={(v) => (v !== null || says > 1) && setKey({ speed: v ?? undefined })} />
        </label>
      )}
      <label className="tl-timeline__field">
        direction
        <select className="tl-input" aria-label="Key direction" value={k.direction ?? ''} onChange={(e) => (e.target.value !== '' || says > 1) && setKey({ direction: e.target.value === '' ? undefined : (e.target.value as TimelineKey['direction']) })}>
          <option value="">as before</option>
          {[...SPRITE_TURNS, ...SPRITE_DIRECTIONS].map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </label>
      {animated && <span className="tl-hint">The object&apos;s animator says what the sprite plays; use an Animator track for that.</span>}
    </>
  );
}
