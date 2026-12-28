/**
 * What a project says of the engine's in-game graphics menu (`environment.graphicsMenu`): whether players find it in
 * the pause menu without the project doing anything for it, and which of the graphics settings (graphics-settings.ts)
 * it does not offer. A project that leaves it out has the menu, with every setting its game has a use for.
 *
 * A button of the project's own (the `graphics` engine action) opens the menu whatever is set here.
 *
 * Pure: no I/O.
 */
import type { ModelErrorV2 } from './errors';
import { GRAPHICS_SETTING_KEYS, isGraphicsSetting, type GraphicsSettingKey } from './graphics-settings';
import { fieldType, fieldValue, isPlainObject, unexpectedField } from './validate';

export interface GraphicsMenuConfig {
  /** The engine's pause panel has a Graphics button, and a game without a pause menu of its own has that panel (absent: true). */
  inPauseMenu?: boolean;
  /** The settings players are not offered. */
  hidden?: GraphicsSettingKey[];
}

const FIELDS = ['inPauseMenu', 'hidden'] as const;

export function validateGraphicsMenu(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) {
    errors.push(fieldType(path, value, 'object'));
    return;
  }
  for (const k of Object.keys(value)) if (!(FIELDS as readonly string[]).includes(k)) errors.push(unexpectedField(`${path}/${k}`, k, FIELDS.join(', ')));
  if (value['inPauseMenu'] !== undefined && typeof value['inPauseMenu'] !== 'boolean') errors.push(fieldType(`${path}/inPauseMenu`, value['inPauseMenu'], 'boolean'));
  const hidden = value['hidden'];
  if (hidden === undefined) return;
  if (!Array.isArray(hidden)) {
    errors.push(fieldType(`${path}/hidden`, hidden, 'array'));
    return;
  }
  hidden.forEach((k, i) => {
    if (!isGraphicsSetting(k)) errors.push(fieldValue(`${path}/hidden/${i}`, k, GRAPHICS_SETTING_KEYS.join(' | '), `hidden lists graphics settings: ${GRAPHICS_SETTING_KEYS.join(', ')}`));
    else if (hidden.indexOf(k) !== i) errors.push(fieldValue(`${path}/hidden/${i}`, k, 'a setting not listed yet', `"${k}" is listed twice`));
  });
}

/** The stored form: the settings in the table's order, what says nothing left out (undefined: all of it). */
export function canonicalGraphicsMenu(c: GraphicsMenuConfig): GraphicsMenuConfig | undefined {
  const hidden = GRAPHICS_SETTING_KEYS.filter((k) => c.hidden?.includes(k) === true);
  const out: GraphicsMenuConfig = { ...(c.inPauseMenu === false ? { inPauseMenu: false } : {}), ...(hidden.length > 0 ? { hidden } : {}) };
  return Object.keys(out).length > 0 ? out : undefined;
}
