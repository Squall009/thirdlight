/**
 * Project Settings → Quality: the presets a game's players pick from, setting by setting (`QualityPresets`: the
 * environment's `qualityLevels`, or the engine's Low, Medium and High), the preset a game starts at (`quality`: the
 * player's setting, so the project's and not a scene's), the engine's graphics menu in the game (`graphicsMenu`), what
 * else a preset holds, and the settings that draw the game at every preset (the settings registry's Rendering group).
 *
 * Every edit is an ordinary command: `setEnvironment` without a scene, or a partial `setSettings`.
 */
import { useState, type JSX } from 'react';
import type { DescriptorRegistry, EnvironmentConfig, FieldDescriptor, ObjectFieldDescriptor, QualityLevelConfig } from '@thirdlight/project-model';
import { GRAPHICS_LEVEL_FIELDS, graphicsBaseOf, qualityLevelsOf, RENDERING_SETTINGS_GROUP } from '@thirdlight/project-model/limits';
import { setAt } from '../../session/descriptor-fields';
import { editLevel, renameLevel, withMenu } from '../../session/quality-presets';
import { ObjectFields, type FieldContext } from '../DescriptorFields';
import { SettingsFields, type GameplayBackendError } from '../GameplayPanel';
import { QualityPresets } from './QualityPresets';

interface Props {
  registry: DescriptorRegistry | null;
  /** The project's part of the environment (quality levels, the starting level and presets). */
  environment: EnvironmentConfig | null;
  onSaveEnvironment: (environment: EnvironmentConfig) => void;
  environmentError: string | null;
  settings: Record<string, unknown> | null;
  onSaveSettings: (settings: Record<string, number>) => void;
  settingsError: GameplayBackendError | null;
  fieldContext: FieldContext;
}

/** The fields of a level the table shows whole, and its name (over its column). */
const IN_TABLE: readonly string[] = ['name', ...GRAPHICS_LEVEL_FIELDS];

const objectOf = (f: FieldDescriptor | undefined): ObjectFieldDescriptor | null => (f?.type === 'object' ? f : f?.type === 'list' ? objectOf(f.item) : null);

/** The preset a game starts at: one of them, or the one each player's graphics card can hold. */
function StartingPreset(p: { environment: EnvironmentConfig | null; onSave: (next: EnvironmentConfig) => void }): JSX.Element {
  const levels = qualityLevelsOf(p.environment);
  const { quality, ...rest } = p.environment ?? {};
  return (
    <label className="tl-field">
      <span className="tl-field__label">Players start at</span>
      <select className="tl-input" aria-label="starting preset" value={levels.some((l) => l.id === quality) ? quality : ''} onChange={(e) => p.onSave({ ...rest, ...(e.target.value !== '' ? { quality: e.target.value } : {}) })}>
        <option value="">Automatic: the highest their graphics card can hold</option>
        {levels.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name ?? l.id}
          </option>
        ))}
      </select>
    </label>
  );
}

export function QualityPanel(p: Props): JSX.Element {
  const [error, setError] = useState<string | null>(null);
  if (p.registry === null) return <p className="tl-note">Loading the settings…</p>;
  const desc = objectOf(p.registry.content.find((b) => b.key === 'environment')?.value);
  const field = (key: string): ObjectFieldDescriptor | null => objectOf(desc?.fields.find((f) => f.key === key));
  const [levelDesc, menuDesc] = [field('qualityLevels'), field('graphicsMenu')];
  const env = p.environment;
  const base = graphicsBaseOf(p.settings);
  const save = (next: EnvironmentConfig): void => {
    setError(null);
    p.onSaveEnvironment(next);
  };
  /** A field of a level the table does not show. */
  const editField = (level: QualityLevelConfig, path: readonly (string | number)[], value: unknown): void => {
    if (path[0] !== 'id') save(editLevel(env, level.id, (l) => setAt(l, path, value) as QualityLevelConfig));
    else if (typeof value === 'string') save(renameLevel(env, level.id, value, base));
  };
  const shown = error ?? p.environmentError;
  return (
    <div className="tl-panel tl-quality">
      <div className="tl-panel__title">Quality</div>
      <p className="tl-note">Players pick a preset in the game&apos;s graphics menu and change any setting over it. The game keeps what they chose.</p>
      <div className="tl-quality__game">
        <StartingPreset environment={env} onSave={save} />
        {menuDesc !== null && (
          <div>
            <span className="tl-field__label">Graphics menu in the game</span>
            <ObjectFields desc={menuDesc} value={{ ...env?.graphicsMenu }} path={[]} component="graphicsMenu" ctx={p.fieldContext} skip={['hidden']} onFail={setError} onEdit={(path, next) => save(withMenu(env, { ...env?.graphicsMenu, [String(path[0])]: next }))} />
            <p className="tl-note">A button of your own opens the menu too: give it the engine action “graphics” in the UI editor.</p>
          </div>
        )}
      </div>
      <div className="tl-panel__subtitle">Presets</div>
      <p className="tl-note">
        What each setting is at each preset, the lowest preset first. Dimmed values are not the preset&apos;s own: they follow its lighting tier, the project&apos;s settings below or the scene&apos;s look. A preset turns an effect of a scene off, never one on that the scene does not have.
      </p>
      {shown !== null && (
        <div className="tl-prop__error" role="alert">
          {shown}
        </div>
      )}
      <QualityPresets environment={env} base={base} onSave={save} />
      {levelDesc !== null && (
        <details className="tl-quality__more">
          <summary>More of each preset: lighting tier, memory, techniques and how strong effects are</summary>
          <div className="tl-quality__cards">
            {qualityLevelsOf(env).map((l) => (
              <section key={l.id} className="tl-quality__card" aria-label={`more of preset ${l.name ?? l.id}`} data-level={l.id}>
                <strong>{l.name ?? l.id}</strong>
                <ObjectFields desc={levelDesc} value={{ ...l }} path={[l.id]} component="level" ctx={p.fieldContext} skip={IN_TABLE} onFail={setError} onEdit={(path, next) => editField(l, path.slice(1), next)} />
              </section>
            ))}
          </div>
        </details>
      )}
      <div className="tl-panel__subtitle">At every preset</div>
      <SettingsFields settings={p.settings} backendError={p.settingsError} onSaveSettings={p.onSaveSettings} registry={p.registry} fieldContext={p.fieldContext} group={{ only: RENDERING_SETTINGS_GROUP }} label="quality settings" />
    </div>
  );
}
