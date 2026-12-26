/**
 * A matching state's part of the Animator's Inspector: the set of clips it
 * finds its way through (from the model's own file and the animation files
 * for it, one by one or a whole file at once), what each of them is for, the
 * bones it goes by (found by themselves unless they are picked), how long a
 * change of clip takes and whether standing feet hold their ground.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';
import type { AnimatorClipRef, AnimatorMatchClip, AnimatorMatchMotion, MatchUse } from '@thirdlight/project-model';
import { findFeet, MATCH_USE_LABELS, MATCH_USES, PARKOUR_MOVES } from '@thirdlight/project-model/animator-graph';
import { MATCH_BLEND } from '@thirdlight/project-model/limits';

import { NumberField } from '../CommitField';
import { clipRef, type BoneInfo, type ClipChoice } from './parts';

/** A clip of any file by what the set knows it by. */
export const matchClipKey = (c: { readonly assetId: string; readonly clip: string }): string => `${c.assetId}/${c.clip}`;

/** The files with clips the set lacks, each with those clips. */
export function missingByFile(set: readonly AnimatorClipRef[], clips: readonly ClipChoice[]): { source: string | null; clips: ClipChoice[] }[] {
  const have = new Set(set.map(matchClipKey));
  const files = new Map<string, { source: string | null; clips: ClipChoice[] }>();
  for (const c of clips) {
    if (have.has(matchClipKey(clipRef(c)))) continue;
    const file = files.get(c.assetId) ?? { source: c.source, clips: [] };
    file.clips.push(c);
    files.set(c.assetId, file);
  }
  return [...files.values()];
}

/** What a clip that is for nothing else is for. */
export const ON_FOOT = 'On foot';
/** What names of clips say they are for: the first of these whose words are all in one. Whoever adds a file of thirty clips does not want to say it thirty times. */
const BY_NAME: readonly (readonly [MatchUse, ...(readonly string[])[]])[] = [
  ['crouch', ['crouch', 'crouched', 'crouching', 'sneak', 'sneaking']],
  ['prone', ['prone', 'crawl', 'crawling', 'lying']],
  ['pushed', ['pushed', 'shoved', 'stagger', 'staggers', 'stumble', 'stumbles', 'knockback']],
  ['vault', ['vault', 'vaults', 'vaulting']],
  ['corner', ['corner']],
  ['grab', ['grab', 'catch']],
  ['climbUp', ['climb', 'pull', 'mantle'], ['up', 'top', 'over', 'onto']],
  ['climbUp', ['mantle']],
  ['hang', ['hang', 'hanging', 'shimmy']],
  ['jumpUp', ['jump'], ['up', 'wall', 'ledge']],
  ['leap', ['leap'], ['left', 'right', 'up', 'down', 'ledge']],
  ['wall', ['wall', 'climb', 'climbing']],
  ['air', ['fall', 'falling', 'falls', 'airborne']],
];

/** What a clip is for by its name (undefined: for going about on foot, or its name does not say). */
export function usedForByName(name: string): MatchUse | undefined {
  const words = new Set(name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/));
  return BY_NAME.find(([, ...each]) => each.every((any) => any.some((w) => words.has(w))))?.[0];
}

/** The clips of a set by what they are for, on foot first; each with its place in the set. */
export function clipsByUse(clips: readonly AnimatorMatchClip[]): { use: MatchUse | undefined; title: string; clips: { clip: AnimatorMatchClip; at: number }[] }[] {
  return [undefined, ...MATCH_USES].flatMap((use) => {
    const its = clips.flatMap((clip, at) => (clip.use === use ? [{ clip, at }] : []));
    return its.length === 0 ? [] : [{ use, title: use === undefined ? ON_FOOT : MATCH_USE_LABELS[use], clips: its }];
  });
}

/** What a set for somebody who climbs has no clip for (nothing for a set without any such clip). */
export function movesWithoutClip(clips: readonly AnimatorMatchClip[]): string[] {
  const has = new Set(clips.map((c) => c.use));
  return PARKOUR_MOVES.some((move) => has.has(move)) ? PARKOUR_MOVES.filter((move) => !has.has(move)).map((move) => MATCH_USE_LABELS[move]) : [];
}

/** The feet the bones' names tell of. */
export function feetOf(bones: readonly BoneInfo[]): [left: string, right: string] | null {
  const at = new Map(bones.map((b, i) => [b.name, i]));
  return findFeet(bones.map((b) => ({ name: b.name, parent: b.parent === null ? -1 : (at.get(b.parent) ?? -1) })));
}

export interface MatchFieldsProps {
  motion: AnimatorMatchMotion;
  clips: readonly ClipChoice[];
  bones: readonly BoneInfo[];
  onChange: (motion: AnimatorMatchMotion) => void;
}

export function MatchFields({ motion: m, clips, bones, onChange }: MatchFieldsProps): JSX.Element {
  const named = feetOf(bones);
  // A foot picked while the other is still to be: kept here until both are.
  const [picked, setPicked] = useState<{ left?: string; right?: string }>({});
  const without = (key: 'root' | 'feet' | 'blend' | 'plantFeet'): AnimatorMatchMotion => {
    const { [key]: _drop, ...rest } = m;
    return rest;
  };
  const foot = (side: 'left' | 'right', bone: string): void => {
    if (bone === '') {
      setPicked({});
      if (m.feet !== undefined) onChange(without('feet'));
      return;
    }
    const now = { left: m.feet?.[0] ?? named?.[0], right: m.feet?.[1] ?? named?.[1], ...picked, [side]: bone };
    if (now.left === undefined || now.right === undefined || now.left === now.right) return setPicked({ ...picked, [side]: bone });
    setPicked({});
    onChange({ ...m, feet: [now.left, now.right] });
  };
  const sourceOf = (c: AnimatorClipRef): string | null => clips.find((x) => x.assetId === c.assetId)?.source ?? null;
  const files = missingByFile(m.clips, clips);
  const used = (c: AnimatorMatchClip, use: MatchUse | undefined): AnimatorMatchClip => ({ assetId: c.assetId, clip: c.clip, duration: c.duration, ...(use !== undefined ? { use } : {}) });
  const add = (more: readonly ClipChoice[]): void => onChange({ ...m, clips: [...m.clips, ...more.map((c) => used(clipRef(c), usedForByName(c.name)))] });
  const uncovered = movesWithoutClip(m.clips);
  const seconds = m.clips.reduce((n, c) => n + c.duration, 0);
  return (
    <div aria-label="matching clips">
      <div className="tl-field__label">
        clips ({m.clips.length}, {seconds.toFixed(0)} s)
      </div>
      <p className="tl-hint">
        Recorded movement that goes somewhere: standing, starting, walking, running, turning, stopping. What fits the way the object is going best is found in them by itself. A clip of something else plays while the character does that; what it is for is taken from its name when it is added.
      </p>
      <div className="tl-animator__bones" aria-label="matching clip list">
        {clipsByUse(m.clips).map(({ use, title, clips: its }) => (
          <div key={title} role="group" aria-label={title}>
            <div className="tl-field__label">
              {title} ({its.length})
            </div>
            {its.map(({ clip: c, at }) => (
              <div className="tl-animator__row" key={matchClipKey(c)}>
                <span className="tl-animator__param">
                  {c.clip}
                  {sourceOf(c) !== null ? ` · ${sourceOf(c)!}` : ''} <small>{c.duration.toFixed(2)} s</small>
                </span>
                <select
                  className="tl-input"
                  aria-label={`what ${c.clip} is for`}
                  title="What the character does while this clip may play"
                  value={use ?? ''}
                  onChange={(e) => onChange({ ...m, clips: m.clips.map((x, i) => (i === at ? used(x, MATCH_USES.find((u) => u === e.target.value)) : x)) })}
                >
                  <option value="">{ON_FOOT}</option>
                  {MATCH_USES.map((u) => (
                    <option key={u} value={u}>
                      {MATCH_USE_LABELS[u]}
                    </option>
                  ))}
                </select>
                <button type="button" className="tl-button" aria-label={`remove clip ${c.clip}`} disabled={m.clips.length === 1} title={m.clips.length === 1 ? 'a matching state has a clip at least' : 'Take the clip out of the set'} onClick={() => onChange({ ...m, clips: m.clips.filter((_, i) => i !== at) })}>
                  ×
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
      {uncovered.length > 0 && <p className="tl-hint">No clip for: {uncovered.join(', ')}. The clip that comes nearest is shown for these.</p>}
      {files.length > 0 && (
        <select className="tl-input" aria-label="add a clip" value="" onChange={(e) => add(clips.filter((c) => matchClipKey(clipRef(c)) === e.target.value))}>
          <option value="">Add a clip…</option>
          {files.flatMap((f) => f.clips).map((c) => (
            <option key={matchClipKey(clipRef(c))} value={matchClipKey(clipRef(c))}>
              {c.name}
              {c.source !== null ? ` · ${c.source}` : ''} ({c.duration.toFixed(2)} s)
            </option>
          ))}
        </select>
      )}
      {files.map((f) => (
        <button key={f.source ?? ''} type="button" className="tl-button" onClick={() => add(f.clips)}>
          Add {f.clips.length === 1 ? 'the clip' : `all ${f.clips.length} clips`} of {f.source ?? 'the model'}
        </button>
      ))}
      <BoneSelect title="Travel bone" label="travel bone" none="found in the clips" value={m.root} bones={bones} onPick={(b) => onChange(b === '' ? without('root') : { ...m, root: b })} />
      <BoneSelect title="Left foot" label="left foot" none={named !== null ? `found: ${named[0]}` : 'not found by name: pick it'} value={picked.left ?? m.feet?.[0]} bones={bones} onPick={(b) => foot('left', b)} />
      <BoneSelect title="Right foot" label="right foot" none={named !== null ? `found: ${named[1]}` : 'not found by name: pick it'} value={picked.right ?? m.feet?.[1]} bones={bones} onPick={(b) => foot('right', b)} />
      <label className="tl-field">
        <span>Fade (s)</span>
        <NumberField optional label="matching fade" placeholder={String(MATCH_BLEND.default)} value={m.blend ?? null} min={MATCH_BLEND.min} max={MATCH_BLEND.max} outOfRange="clamp" onCommit={(v) => onChange(v === null ? without('blend') : { ...m, blend: v })} />
      </label>
      <label className="tl-field tl-field--check" title="A foot that stands stays on its spot, and the leg bends to reach it">
        <input type="checkbox" aria-label="plant feet" checked={m.plantFeet !== false} onChange={(e) => onChange(e.target.checked ? without('plantFeet') : { ...m, plantFeet: false })} />
        <span>Standing feet hold their ground</span>
      </label>
    </div>
  );
}

function BoneSelect({ title, label, none, value, bones, onPick }: { title: string; label: string; none: string; value: string | undefined; bones: readonly BoneInfo[]; onPick: (bone: string) => void }): JSX.Element {
  return (
    <label className="tl-field">
      <span>{title}</span>
      <select className="tl-input" aria-label={label} value={value ?? ''} onChange={(e) => onPick(e.target.value)}>
        <option value="">— {none} —</option>
        {value !== undefined && !bones.some((b) => b.name === value) && <option value={value}>{value} (not in this model)</option>}
        {bones.map((b) => (
          <option key={b.name} value={b.name}>
            {b.name}
          </option>
        ))}
      </select>
    </label>
  );
}
