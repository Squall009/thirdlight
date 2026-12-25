/**
 * The preview pane's sprite controls: play and pause, how fast, and the side
 * shown (as the view turns, or one of the animation's own). The readout says
 * which step shows; the sheet's editor hears of it too, and marks it.
 *
 * Browser-only (React).
 */
import { useEffect, useRef, useState, type JSX } from 'react';
import type { SpriteDirection } from '@thirdlight/project-model';

import { directionsOf } from '../../session/sprite-sheet-edit';
import { SpriteSubject } from '../../viewport/preview-sprite';
import { ToolButton } from '../chrome/EditorChrome';
import { useSubject, type PreviewControlsProps } from './use-subject';

/** How often the readout follows what plays (ms). */
const READOUT_INTERVAL_MS = 50;

export function SpritePreview({ renderer, request, deps }: PreviewControlsProps<'sprite'>): JSX.Element {
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [side, setSide] = useState<SpriteDirection | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const { sheet, animation, frame, hold, onStep } = request;
  const a = sheet.animations.find((x) => x.name === animation);
  const sides = a === undefined ? [] : directionsOf(a);
  // The side of the row the editor works on, until another is picked here.
  useEffect(() => setSide(request.side), [request.side, animation]);
  const shownSide = side !== null && sides.includes(side) ? side : null;
  const subject = useSubject(renderer, () => new SpriteSubject({ sheet, animation, frame, side: shownSide }, { loadTexture: deps.loadTexture, textureKey: deps.textureKey }));
  useEffect(() => subject?.show({ sheet, animation, frame, side: shownSide }), [subject, sheet, animation, frame, shownSide]);
  useEffect(() => subject?.setSpeed(speed), [subject, speed]);
  // A step chosen in the editor is looked at: the animation holds on it.
  useEffect(() => {
    if (subject === null || hold === null) return;
    subject.hold(hold.at);
    setPlaying(false);
  }, [subject, hold]);
  const told = useRef(onStep);
  told.current = onStep;
  useEffect(() => {
    let last: number | null = null;
    const timer = setInterval(() => {
      const now = subject?.step() ?? null;
      if (now === last) return;
      last = now;
      setStep(now);
      told.current?.(now);
    }, READOUT_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [subject]);
  const toggle = (): void => {
    if (subject === null) return;
    if (playing) subject.playing = false;
    else subject.resume();
    setPlaying(!playing);
  };
  return (
    <div className="tl-sprite-preview" aria-label="sprite preview panel">
      <div className="tl-animator__row">
        <ToolButton action={playing ? 'pause' : 'play'} aria={playing ? 'pause the sprite' : 'play the sprite'} disabled={a === undefined} onClick={toggle} />
        <select className="tl-input" aria-label="side shown" title="The game shows the side the view looks at: turn the view to see it change" value={shownSide ?? ''} onChange={(e) => setSide(e.target.value === '' ? null : (e.target.value as SpriteDirection))}>
          <option value="">as the view turns</option>
          {sides.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </div>
      <div className="tl-animator__row">
        <span className="tl-animator__param">speed</span>
        <input type="range" aria-label="sprite preview speed" min={0} max={3} step={0.05} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
        <small aria-label="sprite preview speed value">×{speed.toFixed(2)}</small>
      </div>
      <div className="tl-hint" aria-label="sprite preview" data-animation={animation ?? ''} data-step={step ?? ''}>
        {a !== undefined ? `${a.name}: step ${(step ?? 0) + 1} of ${a.steps.length}` : frame !== null ? `frame ${frame}` : 'Cut the page into frames to see them here.'}
      </div>
    </div>
  );
}
