/** What a `setSetting` action of a button does: an engine setting, one step on or back, or to one of its values. */
import type { JSX } from 'react';
import type { SettingsEngineBinding, UiAction } from '@thirdlight/project-model';
import { SETTINGS_ENGINE_BINDINGS } from '@thirdlight/project-model/limits';
import { engineSettingLabel, engineSettingValues, type LevelName } from '../../session/engine-settings';

type EngineAction = Extract<UiAction, { do: 'engine' }>;

export function SettingAction(p: { action: EngineAction; aria: string; levels: readonly LevelName[]; onChange: (next: EngineAction) => void }): JSX.Element {
  const { setting = 'music', value, step, ...rest } = p.action;
  const values = engineSettingValues(setting, p.levels);
  // A value the list does not offer (set through the tools) is shown as it is.
  const own = value !== undefined && !values.some((v) => v.value === String(value)) ? String(value) : null;
  return (
    <>
      <select className="tl-input" aria-label={`${p.aria} setting`} value={setting} onChange={(e) => p.onChange({ ...rest, setting: e.target.value as SettingsEngineBinding, step: step ?? 1 })}>
        {SETTINGS_ENGINE_BINDINGS.map((s) => (
          <option key={s} value={s}>
            {engineSettingLabel(s)}
          </option>
        ))}
      </select>
      <select
        className="tl-input"
        aria-label={`${p.aria} step`}
        value={value !== undefined ? `= ${String(value)}` : String(step ?? 1)}
        onChange={(e) => {
          const picked = e.target.value;
          p.onChange({ ...rest, setting, ...(picked.startsWith('= ') ? { value: picked.slice(2) } : { step: Number(picked) }) });
        }}
      >
        <option value="1">+1 step</option>
        <option value="-1">−1 step</option>
        {values.map((v) => (
          <option key={v.value} value={`= ${v.value}`}>
            to {v.label}
          </option>
        ))}
        {own !== null && <option value={`= ${own}`}>to {own}</option>}
      </select>
    </>
  );
}
