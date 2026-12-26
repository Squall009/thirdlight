/**
 * What an asset from Thirdlight Studio is made by, in the Inspector: how it
 * looks by the settings now, and each of them as a slider, a menu or a
 * switch. The Scene view follows them (`useStudio`), and nothing is in the
 * project until Apply.
 *
 * Browser-only (React).
 */
import { useEffect, useRef, useState, type JSX, type RefObject } from 'react';

import { isStudioSwitch, studioRecipeChange, type StudioOpened, type StudioRecipe, type StudioRecipeSetting } from '@thirdlight/protocol';

import { anotherSeed, presetOf, readingOf, settingGroups, tweakLine, valueText, whereKept } from '../../session/studio-recipe';
import type { Tweak, TweakModel } from '../../session/studio-tweak';
import { ChangingModel } from '../../viewport/changing-model';
import type { ModelFiles } from '../../viewport/model-files';
import { PreviewRenderer } from '../../viewport/preview-renderer';
import { SliderField } from '../brush/SliderField';
import type { StudioModel } from './studio-context';

/** Groups that are open from the start; the others open with a click. */
const GROUPS_OPEN = 2;

/** The asset by itself; drag to turn it. */
function LookedAt(p: { assetId: string; model: TweakModel | null; files: RefObject<ModelFiles | null> }): JSX.Element {
  const { assetId, model, files } = p;
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const subject = useRef<ChangingModel | null>(null);
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (canvas.current === null) return;
    // It is drawn with the textures in or beside its own file.
    const stage = new PreviewRenderer(canvas.current, { loadTexture: () => Promise.resolve(null) });
    const shown = new ChangingModel();
    subject.current = shown;
    stage.show(shown);
    return () => {
      subject.current = null;
      stage.dispose();
    };
  }, []);
  useEffect(() => {
    void subject.current?.show(() => files.current?.shown(assetId, model ?? undefined) ?? Promise.resolve('the model could not be read')).then((r) => {
      if (r !== null) setSaid(typeof r === 'string' ? `It cannot be shown: ${r}` : `${r.map((n) => n.toFixed(2)).join(' × ')} m`);
    });
  }, [assetId, files, model]);
  return (
    <div className="tl-studio-tweak__view">
      <canvas ref={canvas} aria-label="the asset by its settings now" data-stage={model?.stage ?? 'own'} />
      <span className="tl-studio-tweak__size" title="Width × height × depth">
        {said}
      </span>
    </div>
  );
}

function SettingRow(p: { setting: StudioRecipeSetting; value: number; was: number; onSet: (value: number) => void }): JSX.Element {
  const { setting: s, value, was, onSet } = p;
  const back = (
    <button className="tl-studio-tweak__back" disabled={value === was} aria-label={`${s.label.toLowerCase()} as it was`} title={`As it was: ${valueText(s, was)}`} onClick={() => onSet(was)}>
      ↺
    </button>
  );
  const { scale, step, unit } = readingOf(s);
  return (
    <div className={`tl-studio-tweak__row${value === was ? '' : ' is-changed'}`} data-setting={s.id}>
      {isStudioSwitch(s) ? (
        <label className="tl-studio-tweak__switch">
          <input type="checkbox" checked={value === 1} onChange={(e) => onSet(e.target.checked ? 1 : 0)} />
          <span>{s.label}</span>
        </label>
      ) : s.choices.length > 0 ? (
        <label className="tl-studio-tweak__choice">
          <span>{s.label}</span>
          <select className="tl-input" value={value} onChange={(e) => onSet(Number(e.target.value))}>
            {s.choices.map((c, i) => (
              <option key={c} value={i}>
                {c}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <SliderField label={s.label} value={value} min={s.min} max={s.max} step={step} scale={scale} {...(unit !== undefined ? { unit } : {})} scrolls onChange={onSet} />
      )}
      {back}
    </div>
  );
}

function ColourRow(p: { label: string; colour: string | null; onSet: (colour: string | null) => void }): JSX.Element {
  const { label, colour, onSet } = p;
  return (
    <div className="tl-studio-tweak__colour">
      <span>{label}</span>
      {colour === null ? (
        <button className="tl-btn tl-btn--small" onClick={() => onSet('#808080')} title="Draw this material in a colour you choose">
          Give it a colour
        </button>
      ) : (
        <>
          <input type="color" aria-label={`colour of ${label.toLowerCase()}`} value={colour} onChange={(e) => onSet(e.target.value.toLowerCase())} />
          <button className="tl-btn tl-btn--small" onClick={() => onSet(null)} title="Back to the material's own colour">
            Its own
          </button>
        </>
      )}
    </div>
  );
}

function Settings(p: { opened: StudioOpened; recipe: StudioRecipe; studio: StudioModel }): JSX.Element {
  const { opened, recipe } = p;
  const { set } = p.studio.tweaks;
  const was = opened.recipe;
  const row = (s: StudioRecipeSetting): JSX.Element => <SettingRow key={s.id} setting={s} value={recipe.settings[s.id] ?? s.start} was={was.settings[s.id] ?? s.start} onSet={(v) => set(studioRecipeChange.setting(s.id, v))} />;
  return (
    <>
      <div className="tl-studio-tweak__start">
        {opened.presets.length > 0 && (
          <label className="tl-studio-tweak__choice">
            <span>Start from</span>
            <select
              className="tl-input"
              value={presetOf(recipe, opened.presets)?.id ?? ''}
              onChange={(e) => {
                const preset = opened.presets.find((x) => x.id === e.target.value);
                if (preset !== undefined) set(studioRecipeChange.preset(preset));
              }}
            >
              <option value="">its own settings</option>
              {opened.presets.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <button className="tl-btn tl-btn--small" onClick={() => set((r) => studioRecipeChange.seed(anotherSeed(r.seed))(r))} title="Another one of the same sort, by the same settings">
          Another one like it
        </button>
        <button className="tl-studio-tweak__back" disabled={recipe.seed === was.seed} aria-label="the one it was" title="The one it was" onClick={() => set(studioRecipeChange.seed(was.seed))}>
          ↺
        </button>
      </div>
      {settingGroups(opened.settings).map((g, i) => (
        <details key={g.name} className="tl-studio-tweak__group" open={i < GROUPS_OPEN}>
          <summary>{g.name}</summary>
          {g.main.map(row)}
          {g.main.length === 0 && g.more.map(row)}
          {g.main.length > 0 && g.more.length > 0 && (
            <details className="tl-studio-tweak__more">
              <summary>More</summary>
              {g.more.map(row)}
            </details>
          )}
        </details>
      ))}
      {opened.slots.length > 0 && (
        <details className="tl-studio-tweak__group">
          <summary>Its materials' colours</summary>
          {opened.slots.map((slot) => (
            <ColourRow key={slot.id} label={slot.label} colour={recipe.materials[slot.id]?.colour ?? null} onSet={(colour) => set(studioRecipeChange.colour(slot.id, colour))} />
          ))}
        </details>
      )}
    </>
  );
}

export function StudioSettings(p: { tweak: Tweak; studio: StudioModel; assetId: string }): JSX.Element {
  const { tweak, studio } = p;
  const { opened, recipe, made } = tweak;
  return (
    <div className="tl-studio-tweak" aria-label="settings from Studio" data-testid="studio-settings">
      <div className="tl-studio-tweak__top">
        <LookedAt key={p.assetId} assetId={p.assetId} model={tweak.alone} files={studio.files} />
        <p className={`tl-studio-tweak__line${tweak.problem !== null ? ' is-problem' : ''}`} role="status" data-stage={made !== null ? 'finished' : (tweak.alone?.stage ?? 'own')}>
          {tweakLine(tweak)}
        </p>
        {made !== null && made.warnings.length > 0 && <p className="tl-studio-tweak__line is-warning">Studio's own checks: {made.warnings.join('; ')}</p>}
        <div className="tl-studio-tweak__actions">
          <button className="tl-btn tl-btn--small tl-btn--primary" disabled={!tweak.differs || tweak.applying || tweak.problem !== null} onClick={studio.apply} title="Put it in the place of the one in the project. Everything that uses it stays where and as it is, and one undo takes it back">
            {tweak.applying ? 'Applying…' : 'Apply'}
          </button>
          <button className="tl-btn tl-btn--small" disabled={tweak.applying} onClick={studio.tweaks.close} title="Leave everything as it was">
            Cancel
          </button>
          {tweak.problem !== null && opened !== null && (
            <button className="tl-btn tl-btn--small" onClick={studio.tweaks.again}>
              Try again
            </button>
          )}
        </div>
        {opened !== null && <p className="tl-inspector__hint">{whereKept(opened)}</p>}
      </div>
      {opened !== null && recipe !== null && <Settings opened={opened} recipe={recipe} studio={studio} />}
    </div>
  );
}
