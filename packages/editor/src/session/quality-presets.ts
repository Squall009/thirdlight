/**
 * The project's quality presets as Project Settings → Quality and the Lighting window edit them: each edit gives the
 * project environment to save. A project lists its levels only when they are not the engine's: the first edit starts
 * from a copy of those, and one that leads back to them takes the list away.
 *
 * Pure: no I/O.
 */
import type { EnvironmentConfig, GraphicsBase, GraphicsSettingKey, GraphicsValue, QualityLevelConfig } from '@thirdlight/project-model';
import { DEFAULT_QUALITY_LEVELS, editLevelGraphics, GRAPHICS_SETTING_KEYS, levelWithOwnScaling, qualityLevelsOf } from '@thirdlight/project-model/limits';

/** JSON with every object's keys sorted (stored levels come back in another key order). */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_, x: unknown) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
}

/** The environment with these levels (null: the engine's), starting at one of them or at the device's own. */
export function withLevels(env: EnvironmentConfig | null, levels: readonly QualityLevelConfig[] | null, start: string | undefined = env?.quality): EnvironmentConfig {
  const { qualityLevels: _levels, quality: _quality, ...rest } = env ?? {};
  const own = levels === null || levels.length === 0 || canonical(levels) === canonical(DEFAULT_QUALITY_LEVELS) ? null : levels;
  const known = start !== undefined && (own ?? DEFAULT_QUALITY_LEVELS).some((l) => l.id === start);
  return { ...rest, ...(known ? { quality: start } : {}), ...(own !== null ? { qualityLevels: structuredClone(own) as QualityLevelConfig[] } : {}) };
}

/** One level changed (`edit` gives its next form). */
export function editLevel(env: EnvironmentConfig | null, id: string, edit: (level: QualityLevelConfig) => QualityLevelConfig): EnvironmentConfig {
  let start = env?.quality;
  const next = qualityLevelsOf(env).map((l) => {
    if (l.id !== id) return l;
    const to = edit(l);
    // A renamed level the game starts at stays the one it starts at.
    if (start === id) start = to.id;
    return to;
  });
  return withLevels(env, next, start);
}

/** One setting of a level (undefined: without one of its own, so that its lighting tier, the project or the scene sets it). */
export const setLevelGraphics = (env: EnvironmentConfig | null, id: string, key: GraphicsSettingKey, value: GraphicsValue | undefined, base: GraphicsBase): EnvironmentConfig => editLevel(env, id, (l) => editLevelGraphics(key, l, value, base));

/** The level by another id (what it draws stays: the engine's ids stand for defaults under the project's scale). */
export const renameLevel = (env: EnvironmentConfig | null, id: string, to: string, base: GraphicsBase): EnvironmentConfig => editLevel(env, id, (l) => ({ ...levelWithOwnScaling(l, base), id: to }));

/** A level one place lower (-1) or higher (1) in the list. */
export function moveLevel(env: EnvironmentConfig | null, id: string, by: -1 | 1): EnvironmentConfig {
  const next = [...qualityLevelsOf(env)];
  const at = next.findIndex((l) => l.id === id);
  const other = next[at + by];
  if (at < 0 || other === undefined) return env ?? {};
  [next[at], next[at + by]] = [other, next[at]!];
  return withLevels(env, next);
}

export const removeLevel = (env: EnvironmentConfig | null, id: string): EnvironmentConfig => withLevels(env, qualityLevelsOf(env).filter((l) => l.id !== id));

/** One more level above the others, as the highest is. */
export function addLevel(env: EnvironmentConfig | null, base: GraphicsBase): EnvironmentConfig {
  const levels = qualityLevelsOf(env);
  let n = levels.length + 1;
  while (levels.some((l) => l.id === `level${n}`)) n += 1;
  return withLevels(env, [...levels, { ...levelWithOwnScaling(levels[levels.length - 1]!, base), id: `level${n}`, name: `Preset ${n}` }]);
}

/** Whether players may change a setting in the engine's menu. */
export const isOffered = (env: EnvironmentConfig | null, key: GraphicsSettingKey): boolean => env?.graphicsMenu?.hidden?.includes(key) !== true;

export function setOffered(env: EnvironmentConfig | null, keys: readonly GraphicsSettingKey[], on: boolean): EnvironmentConfig {
  const hidden = GRAPHICS_SETTING_KEYS.filter((k) => (keys.includes(k) ? !on : !isOffered(env, k)));
  return withMenu(env, { ...env?.graphicsMenu, hidden });
}

/** The environment with the project's say over the engine's menu (what says nothing left out). */
export function withMenu(env: EnvironmentConfig | null, menu: NonNullable<EnvironmentConfig['graphicsMenu']>): EnvironmentConfig {
  const { graphicsMenu: _menu, ...rest } = env ?? {};
  const next = { ...(menu.inPauseMenu === false ? { inPauseMenu: false } : {}), ...(menu.hidden !== undefined && menu.hidden.length > 0 ? { hidden: menu.hidden } : {}) };
  return { ...rest, ...(Object.keys(next).length > 0 ? { graphicsMenu: next } : {}) };
}
