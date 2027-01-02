/**
 * What the player chose in the graphics settings: a preset (a quality level; none: the one their machine starts at)
 * and settings of their own over it.
 *
 * The page has this one record. Whatever shows or changes a graphics setting does it here: the engine's menu, a menu
 * of the project's (the `setSetting` action), a settings field bound to one, and so a script, and the tools. From here
 * it is drawn (the render adapter), paced (the frame-rate limit) and kept for the next run, so that all of them show
 * the same and the last change of any of them holds.
 */
import {
  chosenGraphicsValue,
  frameRateCapOf,
  GRAPHICS_SETTING_KEYS,
  graphicsChoicesOf,
  graphicsSetting,
  graphicsStep,
  graphicsText,
  graphicsValue,
  graphicsValueName,
  graphicsValueOf,
  isGraphicsSetting,
  isGraphicsSwitch,
  NO_GRAPHICS_CHOICES,
  QUALITY_AUTOMATIC,
  qualityLevelOf,
  sameGraphicsValue,
  type FrameRateCap,
  type GraphicsBase,
  type GraphicsChoices,
  type GraphicsGroup,
  type GraphicsMenuConfig,
  type GraphicsNeed,
  type GraphicsSettingKey,
  type GraphicsValue,
  type QualityLevelConfig,
  type SettingsEngineBinding,
  type SettingsField,
  type SettingsFieldValue,
} from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

import type { HostRenderAdapter } from './host-types';
import type { PageWindow } from './page-window';
import { SAVE_MAX_BYTES, writeStored, type SaveStorage } from './storage';

/** What a page gives its host of the game's graphics settings. */
export interface GraphicsConfig {
  /** The presets: the project's quality levels (the engine's where it lists none), the lowest first. */
  readonly levels: readonly QualityLevelConfig[];
  /** What the project's own settings give where a level leaves a setting out. */
  readonly base: GraphicsBase;
  /** The page's address names the level it draws at, whatever is picked here. */
  readonly pinned?: boolean;
  /** What the project says of the engine's menu (absent: it has the menu, with every setting it has a use for). */
  readonly menu?: GraphicsMenuConfig;
  /** What the game has a use for now (the same set until that changes; absent: everything). */
  readonly needs?: () => ReadonlySet<GraphicsNeed>;
  /** The window the game is in (absent: none that a player could change). */
  readonly window?: PageWindow;
  /** Show the picture this bright (1: as it is drawn). */
  readonly brighten?: (brightness: number) => void;
}

export interface GraphicsDeps {
  readonly config: GraphicsConfig;
  readonly adapter: () => Pick<HostRenderAdapter, 'setQuality' | 'setGraphics' | 'startingQuality' | 'qualityLevel'> | null;
  /** The frame-rate limit the game runs under (its own, a script's or the player's; not the level's), and setting it. */
  readonly frameRateCap: () => FrameRateCap | null;
  readonly setFrameRateCap: (fps: FrameRateCap | null) => void;
  /** Where the record is kept (absent: it lasts for this page). */
  readonly storage?: SaveStorage;
  readonly namespace: string;
  readonly log: (message: string) => void;
}

/** A player's record: the preset they picked (null: none) and what they chose over it. */
export interface GraphicsRecord {
  readonly quality: string | null;
  readonly set: GraphicsChoices;
}

/** The graphics settings as an observer sees them. */
export interface GraphicsObservation {
  /** The preset drawn. */
  readonly preset: string;
  /** None is picked: it is the one the game starts at on this machine. */
  readonly automatic: boolean;
  /** What the player set by themselves over it (absent: nothing). */
  readonly chosen?: GraphicsChoices;
  /** The engine's menu is open: the group of settings in view, and what has the focus there. */
  readonly menu?: { readonly page: GraphicsGroup; readonly focus: { readonly widget: string; readonly index?: number } | null };
}

const keyOf = (namespace: string): string => `${namespace}:graphics`;

/** Legacy quality choice written before the dedicated `graphics` record existed. */
function legacyQuality(storage: SaveStorage | undefined, namespace: string): string | null {
  try {
    const text = storage?.get(`${namespace}:shell-settings`) ?? null;
    const raw: unknown = text !== null && text.length <= SAVE_MAX_BYTES ? JSON.parse(text) : null;
    return isPlainObject(raw) && typeof raw['quality'] === 'string' ? raw['quality'] : null;
  } catch {
    return null;
  }
}

/** The record of an earlier run (without one, falls back to legacy shell-settings quality; damaged: nothing chosen). */
export function keptGraphics(storage: SaveStorage | undefined, namespace: string): GraphicsRecord {
  try {
    const text = storage?.get(keyOf(namespace)) ?? null;
    if (text === null) return { quality: legacyQuality(storage, namespace), set: NO_GRAPHICS_CHOICES };
    const raw: unknown = text.length <= SAVE_MAX_BYTES ? JSON.parse(text) : null;
    if (isPlainObject(raw)) return { quality: typeof raw['quality'] === 'string' ? raw['quality'] : null, set: graphicsChoicesOf(raw['set']) };
  } catch {
    // A damaged record: as if there were none.
  }
  return { quality: null, set: NO_GRAPHICS_CHOICES };
}

/** Whether a settings field's binding is one of these settings (its storage is this record, not the settings document's). */
export const isGraphicsBinding = (binding: SettingsEngineBinding | undefined): binding is 'quality' | GraphicsSettingKey => binding === 'quality' || isGraphicsSetting(binding);

/** A setting's value as a settings field bound to it holds it. */
function fieldValue(field: SettingsField, key: GraphicsSettingKey, value: GraphicsValue): SettingsFieldValue {
  return typeof value === 'boolean' || (typeof value === 'number' && field.type === 'number') ? value : graphicsValueName(key, value);
}

/** The fields of a settings document a player's record speaks for before anything is drawn: those of what they chose. */
export function keptGraphicsFields(fields: readonly SettingsField[], record: GraphicsRecord): Record<string, SettingsFieldValue> {
  const out: Record<string, SettingsFieldValue> = {};
  for (const f of fields) {
    if (f.engine === 'quality') {
      if (record.quality !== null) out[f.key] = record.quality;
    } else if (isGraphicsSetting(f.engine)) {
      const own = record.set[f.engine];
      if (own !== undefined) out[f.key] = fieldValue(f, f.engine, own);
    }
  }
  return out;
}

/** The choices that stay when another preset is picked: what a player sets for their machine and their eyes. */
function besidePreset(choices: GraphicsChoices): GraphicsChoices {
  const kept = Object.entries(choices).filter(([key]) => !graphicsSetting(key as GraphicsSettingKey).withPreset);
  return kept.length > 0 ? Object.fromEntries(kept) : NO_GRAPHICS_CHOICES;
}

export class Graphics {
  private quality: string | null;
  private own: GraphicsChoices;
  /** A level drawn for this page only, as it is (a tool compares levels); the player's next change ends it. */
  private compared: string | null = null;
  /** The game's own frame-rate limit, under the player's. */
  private gameCap: FrameRateCap | null;
  /** Goes up with every change. */
  private changes = 0;
  private read: { readonly of: string; readonly values: Readonly<Record<string, unknown>> } | null = null;

  constructor(private readonly deps: GraphicsDeps) {
    const { quality, set } = keptGraphics(deps.storage, deps.namespace);
    // A level the project no longer has is no choice.
    this.quality = this.known(quality) ? quality : null;
    const { fullscreen: _window, ...own } = set;
    this.own = own;
    this.gameCap = deps.config.base.frameRateCap;
  }

  /** The renderer is made: it draws by the player's choices from its first frame on. */
  start(): void {
    this.draw();
    if (this.own.frameRateCap !== undefined) this.pace();
  }

  // ---- What it is now --------------------------------------------------------------------

  /** The presets, the lowest first. */
  get levels(): readonly QualityLevelConfig[] {
    return this.deps.config.levels;
  }

  /** The preset drawn, as the project has it. */
  get level(): QualityLevelConfig {
    return qualityLevelOf(this.levels, this.deps.adapter()?.qualityLevel?.() ?? this.compared ?? this.quality);
  }

  /** The preset the game starts at on this machine while none is picked. */
  get starting(): QualityLevelConfig {
    return qualityLevelOf(this.levels, this.deps.adapter()?.startingQuality?.());
  }

  /** No preset is picked: the machine's holds. */
  get automatic(): boolean {
    return this.quality === null && this.compared === null;
  }

  /** What the player has other than the preset gives it, or the game where no preset sets it. */
  get changed(): readonly GraphicsSettingKey[] {
    const choices = this.choices();
    return GRAPHICS_SETTING_KEYS.filter((key) => {
      const own = choices[key];
      return own !== undefined && !sameGraphicsValue(own, this.presetValue(key));
    });
  }

  /** The player changed something of the preset. */
  get custom(): boolean {
    return this.changed.some((key) => graphicsSetting(key).withPreset);
  }

  /** There is something for {@link reset} to take back. */
  get touched(): boolean {
    return !this.automatic || Object.keys(this.own).length > 0;
  }

  /** What a setting is. */
  value(key: GraphicsSettingKey): GraphicsValue {
    if (key === 'fullscreen') return this.deps.config.window?.full === true;
    const cap = this.deps.frameRateCap();
    if (key === 'frameRateCap' && this.own.frameRateCap !== undefined) return cap;
    return chosenGraphicsValue(key, this.level, { ...this.deps.config.base, frameRateCap: cap }, this.choices());
  }

  /** Changes whenever anything read here may have. */
  get revision(): string {
    return `${this.changes}|${this.level.id}|${this.starting.id}|${String(this.deps.frameRateCap())}|${String(this.value('fullscreen'))}`;
  }

  /** `$flow.graphics`: what a menu of the project's own shows (the same object while nothing changed). */
  values(): Readonly<Record<string, unknown>> {
    const of = this.revision;
    if (this.read?.of !== of) {
      const { level } = this;
      const switches = GRAPHICS_SETTING_KEYS.filter(isGraphicsSwitch);
      this.read = {
        of,
        values: Object.freeze({
          preset: level.name ?? level.id,
          picked: Object.freeze(Object.fromEntries(this.levels.map((l) => [l.id, l.id === level.id]))),
          automatic: this.automatic,
          recommended: this.starting.name ?? this.starting.id,
          custom: this.custom,
          settings: Object.freeze(Object.fromEntries(GRAPHICS_SETTING_KEYS.map((key) => [key, graphicsText(key, this.value(key))]))),
          on: Object.freeze(Object.fromEntries(switches.map((key) => [key, this.value(key) === true]))),
        }),
      };
    }
    return this.read.values;
  }

  /** What an observer is told. */
  observe(): Pick<GraphicsObservation, 'preset' | 'automatic' | 'chosen'> {
    const chosen = this.choices();
    return { preset: this.level.id, automatic: this.automatic, ...(Object.keys(chosen).length > 0 ? { chosen: { ...chosen } } : {}) };
  }

  /** What a settings field bound to one of these settings reads now (undefined: it is bound to none of them). */
  field(field: SettingsField): SettingsFieldValue | undefined {
    if (field.engine === 'quality') return this.automatic && field.values?.includes(QUALITY_AUTOMATIC) === true ? QUALITY_AUTOMATIC : this.level.id;
    return isGraphicsSetting(field.engine) ? fieldValue(field, field.engine, this.value(field.engine)) : undefined;
  }

  // ---- What changes it -------------------------------------------------------------------

  /** Pick a preset (null: the one this machine starts at) as it is: what was changed of another goes. False: there is no such one. */
  pick(quality: string | null): boolean {
    if (quality !== null && !this.known(quality)) return false;
    this.quality = quality;
    this.change(besidePreset(this.own));
    return true;
  }

  /** Set one of the settings; the preset's own value is no choice, it follows the preset. */
  choose(key: GraphicsSettingKey, value: GraphicsValue): void {
    if (key === 'fullscreen') {
      if (value !== this.value(key)) this.deps.config.window?.set(value === true);
      return;
    }
    const { [key]: _was, ...rest } = this.own;
    // An anti-aliasing the level names is drawn where a look has any; one the player names is drawn everywhere.
    const presets = key !== 'antialias' && sameGraphicsValue(value, this.presetValue(key));
    this.change(presets ? rest : { ...rest, [key]: value }, key === 'frameRateCap');
  }

  /** One choice further (1: dearer, -1: cheaper); at the end the value stays, or goes round with `wrap`. */
  step(key: GraphicsSettingKey, way: 1 | -1, wrap = false): void {
    const now = this.value(key);
    const next = graphicsStep(key, now, way, wrap);
    if (next !== now) this.choose(key, next);
  }

  /** Everything as the game starts on this machine. */
  reset(): void {
    this.quality = null;
    this.change(NO_GRAPHICS_CHOICES, this.own.frameRateCap !== undefined);
  }

  /** Give a setting the value a settings field or an action holds; false: it is none of its values. */
  set(setting: 'quality' | GraphicsSettingKey, raw: unknown): boolean {
    if (setting === 'quality') return typeof raw === 'string' && this.pick(raw === QUALITY_AUTOMATIC ? null : raw);
    const value = graphicsValueOf(setting, raw);
    if (value !== undefined) this.choose(setting, value);
    return value !== undefined;
  }

  /** The `setSetting` action: a value, or a step along the presets or the choices, past the last one the first again. False: the setting is none of these. */
  act(a: { readonly setting?: string | undefined; readonly value?: unknown; readonly step?: number | undefined }): boolean {
    const { setting } = a;
    if (setting !== 'quality' && !isGraphicsSetting(setting)) return false;
    const way = (a.step ?? 1) < 0 ? -1 : 1;
    if (a.value !== undefined) {
      if (!this.set(setting, a.value)) this.deps.log(`setSetting: ${JSON.stringify(a.value)} is no value of "${setting}" here`);
    } else if (setting === 'quality') {
      const { levels } = this;
      this.pick(levels[(levels.indexOf(this.level) + way + levels.length) % levels.length]!.id);
    } else this.step(setting, way, true);
    return true;
  }

  /** Draw at a level for the rest of this page, as it is, with nothing kept of it. False: there is no such level. */
  compare(quality: string): boolean {
    if (!this.known(quality)) return false;
    this.compared = quality;
    this.changes++;
    this.draw();
    return true;
  }

  /** The game's own frame-rate limit (a settings field's default), while the player chose none. */
  setGameCap(fps: unknown): void {
    const cap = frameRateCapOf(fps);
    if (cap === undefined) return;
    this.gameCap = cap;
    if (this.own.frameRateCap === undefined) this.pace();
  }

  // ---- How it is done --------------------------------------------------------------------

  private known(quality: string | null): boolean {
    return this.levels.some((l) => l.id === quality);
  }

  /** What the drawn preset gives a setting by itself. */
  private presetValue(key: GraphicsSettingKey): GraphicsValue {
    return graphicsValue(key, this.level, { ...this.deps.config.base, frameRateCap: this.gameCap });
  }

  /** What is drawn over the preset: all the player chose, or only what no preset sets while a level is compared. */
  private choices(): GraphicsChoices {
    return this.compared === null ? this.own : besidePreset(this.own);
  }

  private change(own: GraphicsChoices, capped = false): void {
    this.compared = null;
    this.own = own;
    this.changes++;
    this.draw();
    if (capped) this.pace();
    const { storage, namespace, log } = this.deps;
    if (storage === undefined) return;
    const record = { ...(this.quality !== null ? { quality: this.quality } : {}), ...(Object.keys(own).length > 0 ? { set: own } : {}) };
    // Refused (full, or no storage): the choices still hold for this page.
    const refused = writeStored(storage, keyOf(namespace), JSON.stringify(record));
    if (refused !== null) log(`the graphics settings were not kept (${refused.code}): ${refused.reason}`);
  }

  private draw(): void {
    const adapter = this.deps.adapter();
    adapter?.setQuality?.(this.compared ?? this.quality);
    adapter?.setGraphics?.(this.choices());
    this.deps.config.brighten?.(Number(this.value('brightness')));
  }

  private pace(): void {
    const own = this.own.frameRateCap;
    this.deps.setFrameRateCap(own === undefined ? this.gameCap : (own as FrameRateCap | null));
  }
}
