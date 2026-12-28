/**
 * The engine settings a settings field drives or a button of a UI document sets, as the editor's pickers show them:
 * what each is called, and the values a button can set it to.
 *
 * Pure: no I/O.
 */
import type { SettingsEngineBinding } from '@thirdlight/project-model';
import { graphicsSetting, graphicsValueName, isGraphicsSetting, PAD_STYLES, QUALITY_AUTOMATIC } from '@thirdlight/project-model/limits';

/** A quality level as the pickers name it. */
export interface LevelName {
  readonly id: string;
  readonly name?: string;
}

const LABELS: Readonly<Record<string, string>> = {
  master: 'Volume: everything',
  music: 'Volume: music',
  sfx: 'Volume: effects',
  ui: 'Volume: interface',
  voice: 'Volume: voices',
  quality: 'Graphics: the preset',
  padStyle: 'Gamepad: button labels',
  rumble: 'Gamepad: rumble',
  triggerEffects: 'Gamepad: trigger effects',
};

export function engineSettingLabel(setting: SettingsEngineBinding): string {
  return isGraphicsSetting(setting) ? `Graphics: ${graphicsSetting(setting).label.toLowerCase()}` : (LABELS[setting] ?? setting);
}

/** The values a button can set (none: a volume or a strength, which it raises and lowers). */
export function engineSettingValues(setting: SettingsEngineBinding, levels: readonly LevelName[]): readonly { readonly value: string; readonly label: string }[] {
  if (isGraphicsSetting(setting)) return graphicsSetting(setting).choices.map((c) => ({ value: graphicsValueName(setting, c.value), label: c.label }));
  if (setting === 'quality') return [{ value: QUALITY_AUTOMATIC, label: 'Automatic' }, ...levels.map((l) => ({ value: l.id, label: l.name ?? l.id }))];
  return setting === 'padStyle' ? PAD_STYLES.map((s) => ({ value: s, label: s })) : [];
}
