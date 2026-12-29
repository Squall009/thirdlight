/**
 * The project's save schema (`content.saveSchema`, v4) —
 * the shape of the project-defined save document and the project settings
 * document, both project data:
 *
 * - `version`: the save document's schema version (a save written by an
 *   older version is migrated on load, one version at a time);
 * - `migrations`: for each older version `from`, the name of the project
 *   script function (registered with `ctx.saves.migration(name, fn)`) that
 *   turns a version-`from` document into a version-`from + 1` one;
 * - `slots`: how many numbered slots the game offers (engine cap 99);
 * - `sections`: engine state included in every save automatically (opt-in):
 *   `grid` (the block-layer cells scripts changed), `materials` (material
 *   parameters scripts set), `spawned` (the spawned prefab copies),
 *   `storage` (the scripts' `ctx.save` values), `environment` (the
 *   environment preset blend scripts set), `dialogue`, `components`
 *   (objects' current health, collected collectibles, where
 *   patrollers are and which primitives scripts switched off), `world`
 *   (where the play stands: the loaded scenes, the active spawn, the scene
 *   list entry and the character's place — a load moves the game there);
 * - `legacyWorld`: `world` decides where a game stands after a load, so it is
 *   opt-in. A schema that neither lists it nor sets `legacyWorld: false`
 *   still gets it, as every save did before (deprecated, with a Problems
 *   line per Play); `false` means the game restores scenes and its player
 *   from its own document;
 * - `thumbnail`: the size and format of a slot's optional picture of the view;
 * - `settings`: the fields of the project settings document the game's own
 *   settings screen writes (with defaults); a field may be bound to an engine
 *   setting (master/music/sfx/ui/voice volume, quality, a graphics setting, a gamepad's rumble) the host applies.
 *
 * Pure: no I/O.
 */
import { isPlainObject, utf8Encode } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';
import { GRAPHICS_SETTING_KEYS, graphicsBaseOf, graphicsSetting, graphicsValue, graphicsValueName, graphicsValueOf, isGraphicsSetting, isGraphicsSwitch, type GraphicsSettingKey } from './graphics-settings';
import { PAD_STYLES } from './input';
import { DEFAULT_QUALITY_LEVELS, QUALITY_AUTOMATIC, QUALITY_LEVEL_ID_RE, qualityLevelOf } from './quality-levels';
import { fieldType, unexpectedField, withFound } from './validate';

/** The save document's format marker (and its engine format version; 2, with `world` when the game keeps it). */
export const PROJECT_SAVE_FORMAT = 'thirdlight.save';
export const PROJECT_SAVE_FORMAT_VERSION = 2;

/** A script's `ctx.save` store (and a play's injected variables, which fill it): keys, and a value's JSON characters. */
export const SCRIPT_SAVE_LIMITS = Object.freeze({ keys: 64, valueChars: 4096 });

/** Engine limits of project saves (documented in docs/manual/features/saves.md). */
export const SAVE_LIMITS = Object.freeze({
  /** Numbered slots a project may offer (1–99). */
  slots: 99,
  /** A save document (its JSON text, UTF-8) per slot: 1 MiB. */
  documentBytes: 1_048_576,
  /** A slot's thumbnail (the encoded image as a data URL): 64 KiB. */
  thumbnailBytes: 65_536,
  /** The longest thumbnail side in pixels. */
  thumbnailSide: 512,
  /** The longest text value of a settings field. */
  settingsText: 256,
  /** The highest schema version. */
  version: 1_000_000,
  /** A slot's title / chapter / location text. */
  metaText: 128,
  /**
   * A slot's own `meta` record as JSON text (UTF-8): what the game shows on a
   * slot card (a leader, a portrait id, a difficulty). Every slot's record is
   * read to list the slots, so the record is bounded, not how many fields it has.
   */
  metaBytes: 4096,
  /** The longest `meta` field name. */
  metaKeyChars: 32,
});

/**
 * A slot `meta` field name: an identifier (letters, digits, _; not a digit
 * first), so a load screen binds it by name (`$item.meta.leader`).
 */
export const SAVE_META_KEY_RE = new RegExp(`^[A-Za-z_][A-Za-z0-9_]{0,${SAVE_LIMITS.metaKeyChars - 1}}$`);

/**
 * Why a slot's `meta` object does not fit (null: it does): names to text
 * values (a slot card shows text), the whole record within
 * `SAVE_LIMITS.metaBytes` as JSON.
 */
export function saveSlotMetaProblem(v: unknown): string | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'meta is an object of text values';
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!SAVE_META_KEY_RE.test(k)) return `meta field "${k.slice(0, 40)}" is not a name (letters, digits and _, at most ${SAVE_LIMITS.metaKeyChars} characters)`;
    if (typeof x !== 'string') return `meta field "${k}" is not text`;
  }
  const bytes = utf8Encode(JSON.stringify(v)).length;
  if (bytes > SAVE_LIMITS.metaBytes) return `meta is ${bytes} bytes as JSON, over the ${SAVE_LIMITS.metaBytes}-byte budget of a slot's own fields`;
  return null;
}

// + dialogue (the dialogue variables and the seen-lines set).
// + components (the state of objects' health, collectibles, patrols and hitboxes).
// + world (where the play stands; saved and loaded outside `sections` in the save document, as `world`).
export const SAVE_SECTIONS = ['grid', 'materials', 'spawned', 'storage', 'environment', 'dialogue', 'components', 'world'] as const;
export type SaveSection = (typeof SAVE_SECTIONS)[number];

/** Engine settings a settings field may drive (the host applies them): the volumes, the quality level and every graphics setting over it, the gamepad's, and how the player looks around. */
export const SETTINGS_ENGINE_BINDINGS = ['master', 'music', 'sfx', 'ui', 'voice', 'quality', ...GRAPHICS_SETTING_KEYS, 'padStyle', 'rumble', 'triggerEffects', 'stickLookSpeed', 'stickLookInvert', 'mouseLookSpeed', 'mouseLookInvert'] as const;
export type SettingsEngineBinding = (typeof SETTINGS_ENGINE_BINDINGS)[number];
/** The bindings that are a volume (a number 0–1): the master over every bus, and each bus. */
export const SETTINGS_VOLUME_BINDINGS = ['master', 'music', 'sfx', 'ui', 'voice'] as const satisfies readonly SettingsEngineBinding[];
export type SettingsVolumeBinding = (typeof SETTINGS_VOLUME_BINDINGS)[number];
export const isVolumeBinding = (b: unknown): b is SettingsVolumeBinding => (SETTINGS_VOLUME_BINDINGS as readonly unknown[]).includes(b);
/** The bindings that are how strongly a gamepad answers: its rumble, and what its triggers do (a pad with adaptive triggers). */
export const SETTINGS_PAD_BINDINGS = ['rumble', 'triggerEffects'] as const satisfies readonly SettingsEngineBinding[];
export type SettingsPadBinding = (typeof SETTINGS_PAD_BINDINGS)[number];
export const isPadBinding = (b: unknown): b is SettingsPadBinding => (SETTINGS_PAD_BINDINGS as readonly unknown[]).includes(b);
/** How the player looks around, over what each camera has: how many times as fast a stick and the mouse turn it (numbers), and whether up looks down (bools). */
export const SETTINGS_LOOK_BINDINGS = ['stickLookSpeed', 'stickLookInvert', 'mouseLookSpeed', 'mouseLookInvert'] as const satisfies readonly SettingsEngineBinding[];
export type SettingsLookBinding = (typeof SETTINGS_LOOK_BINDINGS)[number];
export const isLookBinding = (b: unknown): b is SettingsLookBinding => (SETTINGS_LOOK_BINDINGS as readonly unknown[]).includes(b);
/** The look bindings that are a switch. */
export const isLookSwitch = (b: SettingsLookBinding): boolean => b === 'stickLookInvert' || b === 'mouseLookInvert';
/** How many times as fast a player may have the look turn, and what a step of the `setSetting` action changes. */
export const LOOK_SPEED_RANGE = Object.freeze({ min: 0.1, max: 5, step: 0.1 });

/** How the player looks around, as their settings document has it (what no field drives: as the camera has it). */
export interface LookSettings {
  readonly stick: { readonly speed: number; readonly invert: boolean };
  readonly mouse: { readonly speed: number; readonly invert: boolean };
}
export function lookSettingsOf(fields: readonly SettingsField[], values: Readonly<Record<string, SettingsFieldValue>>): LookSettings {
  const read = (binding: SettingsLookBinding): SettingsFieldValue | undefined => {
    const field = fields.find((f) => f.engine === binding);
    return field === undefined ? undefined : values[field.key];
  };
  const of = (speed: SettingsFieldValue | undefined, invert: SettingsFieldValue | undefined): LookSettings['stick'] => ({ speed: typeof speed === 'number' ? speed : 1, invert: invert === true });
  return { stick: of(read('stickLookSpeed'), read('stickLookInvert')), mouse: of(read('mouseLookSpeed'), read('mouseLookInvert')) };
}
/** How strong a stored or sent value of a pad binding makes it: a switch (on: 1, as the game asks for it), or a number 0–1 (undefined: neither). */
export const padStrengthOf = (v: unknown): number | undefined => (typeof v === 'boolean' ? Number(v) : typeof v === 'number' && v >= 0 && v <= 1 ? v : undefined);

export interface SaveMigration {
  /** The version this migration upgrades from (to `from + 1`). */
  from: number;
  /** The script function registered with `ctx.saves.migration(name, fn)`. */
  name: string;
}

export interface SaveThumbnail {
  width: number;
  height: number;
  format: 'jpeg' | 'webp';
  /** Encoder quality 0.1–1 (absent: 0.8). */
  quality?: number;
}

export type SettingsFieldValue = boolean | number | string;

export interface SettingsField {
  key: string;
  type: 'bool' | 'number' | 'string' | 'enum';
  default: SettingsFieldValue;
  label?: string;
  min?: number;
  max?: number;
  /** enum: the choices. */
  values?: string[];
  /**
   * An engine setting this field drives (master/music/sfx/ui/voice: a number 0–1; quality: an enum of the project's quality level ids (low/medium/high unless it lists its own) and auto, the one the game starts at on the player's device;
   * a graphics setting (`GRAPHICS_SETTINGS`), laid over the quality level: a switch is a bool, a setting with a range a number inside it, any
   * setting an enum of its values (frameRateCap: 30/60/120/none; ambientOcclusion: off/ssao/gtao);
   * padStyle: an enum of auto/xbox/playstation/switch/generic, the pad button labels shown;
   * rumble, triggerEffects: a bool, or a number 0–1, how strongly the gamepad answers;
   * stickLookSpeed, mouseLookSpeed: a number 0.1–5, how many times as fast as the camera has it a stick or the mouse
   * turns the view; stickLookInvert, mouseLookInvert: a bool, up looks down).
   *
   * textureMemory scales the cache-like GPU budgets: it lowers the machine's, and raises it only where the figure the
   * GPU is judged by was not reported: a discrete card's own memory (the desktop build reports none), a shared GPU's
   * system memory. Raise it only on a card that has the memory: past it a game may slow down, not fail.
   */
  engine?: SettingsEngineBinding;
}

export interface SaveSchema {
  version: number;
  slots: number;
  migrations?: SaveMigration[];
  sections?: SaveSection[];
  /** `false`: without `world` in `sections` a save keeps no world (absent: the deprecated always-on world). */
  legacyWorld?: boolean;
  thumbnail?: SaveThumbnail;
  settings?: SettingsField[];
}

/** Defaults (genre-neutral): a 16:9 picture small enough for a slot list, JPEG (every browser encodes it). */
export const SAVE_THUMBNAIL_DEFAULT: Readonly<SaveThumbnail> = Object.freeze({ width: 256, height: 144, format: 'jpeg', quality: 0.8 });

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const MIGRATION_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/;
const SCHEMA_KEYS = new Set(['version', 'slots', 'migrations', 'sections', 'legacyWorld', 'thumbnail', 'settings']);
const FIELD_KEYS = new Set(['key', 'type', 'default', 'label', 'min', 'max', 'values', 'engine']);

const intIn = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const bad = (path: string, found: unknown, message: string, expected: string): ModelErrorV2 => withFound({ code: 'field_value', path, message, expected }, found);

/** Whether a value fits a settings field (type, range, choices). */
export function settingsValueFits(field: SettingsField, v: unknown): v is SettingsFieldValue {
  switch (field.type) {
    case 'bool':
      return typeof v === 'boolean';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) && (field.min === undefined || v >= field.min) && (field.max === undefined || v <= field.max);
    case 'string':
      return typeof v === 'string' && v.length <= SAVE_LIMITS.settingsText;
    case 'enum':
      return typeof v === 'string' && (field.values ?? []).includes(v);
  }
}

/** What a settings field has to be to drive a graphics setting (null: every value it can have is one of the setting's). */
function graphicsFieldProblem(key: GraphicsSettingKey, f: Record<string, unknown>): string | null {
  const { choices, range } = graphicsSetting(key);
  if (isGraphicsSwitch(key)) return f['type'] === 'bool' ? null : 'a bool';
  const list = f['type'] === 'enum' && Array.isArray(f['values']) && f['values'].every((v) => graphicsValueOf(key, v) !== undefined);
  const inside = range !== undefined && f['type'] === 'number' && typeof f['min'] === 'number' && typeof f['max'] === 'number' && f['min'] >= range.min && f['max'] <= range.max;
  if (list || inside) return null;
  const names = `an enum of ${choices.map((c) => graphicsValueName(key, c.value)).join(', ')}`;
  return range === undefined ? names : `a number with min ≥ ${range.min} and max ≤ ${range.max}, or ${names}`;
}

/**
 * What a new field that drives an engine setting is: its type, its values or its range, and a default. (A graphics
 * setting's field shows what the player's game draws with, so its default is only what it holds until then; not so the
 * frame-rate limit's, which is the game's own.) `levels`: the project's quality levels.
 */
export function drivingField(engine: SettingsEngineBinding, levels: readonly { readonly id: string }[] = DEFAULT_QUALITY_LEVELS): Pick<SettingsField, 'type' | 'default' | 'min' | 'max' | 'values'> {
  if (engine === 'quality') return { type: 'enum', values: [QUALITY_AUTOMATIC, ...levels.map((l) => l.id)], default: QUALITY_AUTOMATIC };
  if (engine === 'padStyle') return { type: 'enum', values: [...PAD_STYLES], default: 'auto' };
  if (isLookBinding(engine)) return isLookSwitch(engine) ? { type: 'bool', default: false } : { type: 'number', min: LOOK_SPEED_RANGE.min, max: LOOK_SPEED_RANGE.max, default: 1 };
  if (!isGraphicsSetting(engine)) return { type: 'number', min: 0, max: 1, default: 1 };
  const { choices, range } = graphicsSetting(engine);
  const value = graphicsValue(engine, qualityLevelOf(DEFAULT_QUALITY_LEVELS, null), graphicsBaseOf(null));
  if (typeof value === 'boolean') return { type: 'bool', default: value };
  if (typeof value === 'number' && range !== undefined) return { type: 'number', min: range.min, max: range.max, default: value };
  return { type: 'enum', values: choices.map((c) => graphicsValueName(engine, c.value)), default: graphicsValueName(engine, value) };
}

function validateField(f: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(f)) {
    errors.push(fieldType(path, f, 'object'));
    return;
  }
  for (const k of Object.keys(f)) if (!FIELD_KEYS.has(k)) errors.push(unexpectedField(`${path}/${k}`, k, [...FIELD_KEYS].join(', ')));
  if (typeof f['key'] !== 'string' || !KEY_RE.test(f['key'])) errors.push(bad(`${path}/key`, f['key'], 'a settings key is a letter or _ then up to 31 letters, digits or _', 'an identifier'));
  const type = f['type'];
  if (type !== 'bool' && type !== 'number' && type !== 'string' && type !== 'enum') {
    errors.push(bad(`${path}/type`, type, 'a settings field is bool, number, string or enum', 'bool | number | string | enum'));
    return;
  }
  if (f['label'] !== undefined && (typeof f['label'] !== 'string' || f['label'].length < 1 || f['label'].length > 64)) errors.push(bad(`${path}/label`, f['label'], 'a label is 1–64 characters', 'text'));
  for (const k of ['min', 'max'] as const) {
    if (f[k] === undefined) continue;
    if (type !== 'number') errors.push(bad(`${path}/${k}`, f[k], `${k} belongs to a number field`, 'absent'));
    else if (typeof f[k] !== 'number' || !Number.isFinite(f[k])) errors.push(fieldType(`${path}/${k}`, f[k], 'number'));
  }
  if (typeof f['min'] === 'number' && typeof f['max'] === 'number' && f['min'] > f['max']) errors.push(bad(`${path}/max`, f['max'], 'min ≤ max', 'a number ≥ min'));
  if (type === 'enum') {
    const vals = f['values'];
    if (!Array.isArray(vals) || vals.length < 1 || vals.length > 32 || !vals.every((s) => typeof s === 'string' && s.length >= 1 && s.length <= 64) || new Set(vals).size !== vals.length) {
      errors.push(bad(`${path}/values`, vals, 'an enum field lists 1–32 unique choices of 1–64 characters', 'a list of choices'));
    }
  } else if (f['values'] !== undefined) errors.push(bad(`${path}/values`, f['values'], 'values belong to an enum field', 'absent'));
  const engine = f['engine'];
  if (engine !== undefined) {
    if (!(SETTINGS_ENGINE_BINDINGS as readonly unknown[]).includes(engine)) errors.push(bad(`${path}/engine`, engine, `engine is one of ${SETTINGS_ENGINE_BINDINGS.join(', ')}`, SETTINGS_ENGINE_BINDINGS.join(' | ')));
    else if (isGraphicsSetting(engine)) {
      const wanted = graphicsFieldProblem(engine, f);
      if (wanted !== null) errors.push(bad(`${path}/engine`, engine, `a field driving "${graphicsSetting(engine).label}" is ${wanted}`, wanted));
    } else if (engine === 'padStyle') {
      if (type !== 'enum' || !Array.isArray(f['values']) || !f['values'].every((v) => (PAD_STYLES as readonly unknown[]).includes(v))) errors.push(bad(`${path}/engine`, engine, `a field driving the pad button style is an enum of ${PAD_STYLES.join(', ')}`, `an enum of ${PAD_STYLES.join(' | ')}`));
    } else if (isLookBinding(engine)) {
      const { min, max } = LOOK_SPEED_RANGE;
      const wanted = isLookSwitch(engine) ? 'a bool' : `a number with min ≥ ${min} and max ≤ ${max}`;
      const fits = isLookSwitch(engine) ? type === 'bool' : type === 'number' && (f['min'] === undefined || (f['min'] as number) >= min) && (f['max'] === undefined || (f['max'] as number) <= max);
      if (!fits) errors.push(bad(`${path}/engine`, engine, `a field driving ${engine} is ${wanted}`, wanted));
    } else if (engine === 'quality') {
      // Which levels the project has is the environment's (content.ts checks the two together).
      if (type !== 'enum' || !Array.isArray(f['values']) || !f['values'].every((v) => typeof v === 'string' && QUALITY_LEVEL_ID_RE.test(v))) errors.push(bad(`${path}/engine`, engine, 'a field driving the quality is an enum of quality level ids (the project\'s levels: low, medium and high unless it lists its own)', 'an enum of level ids'));
    } else {
      const share = type === 'number' && (f['min'] === undefined || (f['min'] as number) >= 0) && (f['max'] === undefined || (f['max'] as number) <= 1);
      if (isPadBinding(engine)) {
        if (type !== 'bool' && !share) errors.push(bad(`${path}/engine`, engine, `a field driving ${engine === 'rumble' ? 'the rumble' : 'the trigger effects'} is a bool, or a number within 0–1`, 'a bool field, or a number field (min ≥ 0, max ≤ 1)'));
      } else if (!share) errors.push(bad(`${path}/engine`, engine, 'a field driving a volume is a number within 0–1', 'a number field (min ≥ 0, max ≤ 1)'));
    }
  }
  // (the caller passes a fresh list per field: no problem so far means the field itself is sound)
  if (errors.length === 0) {
    if (!settingsValueFits(effectiveField(f as unknown as SettingsField), f['default'])) errors.push(bad(`${path}/default`, f['default'], 'the default fits the field (type, range, choices)', `a ${type} value`));
  }
}

/** Validate `content.saveSchema` (pushes one error per problem). */
export function validateSaveSchema(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) {
    errors.push(fieldType(path, v, 'object'));
    return;
  }
  for (const k of Object.keys(v)) if (!SCHEMA_KEYS.has(k)) errors.push(unexpectedField(`${path}/${k}`, k, [...SCHEMA_KEYS].join(', ')));
  const version = v['version'];
  if (!intIn(version, 1, SAVE_LIMITS.version)) errors.push(bad(`${path}/version`, version, `the save document version is an integer 1–${SAVE_LIMITS.version}`, 'an integer'));
  if (!intIn(v['slots'], 1, SAVE_LIMITS.slots)) errors.push(bad(`${path}/slots`, v['slots'], `a project offers 1–${SAVE_LIMITS.slots} save slots (engine limit)`, `an integer 1–${SAVE_LIMITS.slots}`));
  if (v['migrations'] !== undefined) {
    const m = v['migrations'];
    // No count: one migration per older version (so the version bounds them), run one at a time on a load; the schema is one setSaveSchema, bounded by the request's bytes.
    if (!Array.isArray(m)) errors.push(bad(`${path}/migrations`, m, 'migrations is a list of { from, name }', 'a list'));
    else {
      const seen = new Set<number>();
      m.forEach((x, i) => {
        const p = `${path}/migrations/${i}`;
        if (!isPlainObject(x)) return void errors.push(bad(p, x, 'a migration is { from, name }', '{ from, name }'));
        for (const k of Object.keys(x)) if (k !== 'from' && k !== 'name') errors.push(unexpectedField(`${p}/${k}`, k, 'from, name'));
        if (!intIn(x['from'], 1, SAVE_LIMITS.version - 1) || (intIn(version, 1, SAVE_LIMITS.version) && (x['from'] as number) >= version)) errors.push(bad(`${p}/from`, x['from'], 'a migration upgrades from an older version (1 ≤ from < version) to from + 1', 'an integer below version'));
        else if (seen.has(x['from'] as number)) errors.push(bad(`${p}/from`, x['from'], 'one migration per version', 'a version not listed yet'));
        else seen.add(x['from'] as number);
        if (typeof x['name'] !== 'string' || !MIGRATION_NAME_RE.test(x['name'])) errors.push(bad(`${p}/name`, x['name'], 'a migration name is a letter or _ then up to 63 letters, digits, _ . : -', 'a name'));
      });
    }
  }
  if (v['sections'] !== undefined) {
    const s = v['sections'];
    if (!Array.isArray(s) || s.length > SAVE_SECTIONS.length) errors.push(bad(`${path}/sections`, s, `sections lists some of ${SAVE_SECTIONS.join(', ')}`, 'a list of sections'));
    else s.forEach((x, i) => {
      if (!(SAVE_SECTIONS as readonly unknown[]).includes(x)) errors.push(bad(`${path}/sections/${i}`, x, `a section is one of ${SAVE_SECTIONS.join(', ')}`, SAVE_SECTIONS.join(' | ')));
    });
  }
  if (v['legacyWorld'] !== undefined && typeof v['legacyWorld'] !== 'boolean') errors.push(fieldType(`${path}/legacyWorld`, v['legacyWorld'], 'boolean'));
  if (v['thumbnail'] !== undefined) {
    const t = v['thumbnail'];
    const p = `${path}/thumbnail`;
    if (!isPlainObject(t)) errors.push(bad(p, t, 'a thumbnail is { width, height, format, quality? }', '{ width, height, format }'));
    else {
      for (const k of Object.keys(t)) if (k !== 'width' && k !== 'height' && k !== 'format' && k !== 'quality') errors.push(unexpectedField(`${p}/${k}`, k, 'width, height, format, quality'));
      if (!intIn(t['width'], 16, SAVE_LIMITS.thumbnailSide)) errors.push(bad(`${p}/width`, t['width'], `16–${SAVE_LIMITS.thumbnailSide} pixels`, 'an integer'));
      if (!intIn(t['height'], 16, SAVE_LIMITS.thumbnailSide)) errors.push(bad(`${p}/height`, t['height'], `16–${SAVE_LIMITS.thumbnailSide} pixels`, 'an integer'));
      if (t['format'] !== 'jpeg' && t['format'] !== 'webp') errors.push(bad(`${p}/format`, t['format'], 'jpeg or webp', 'jpeg | webp'));
      if (t['quality'] !== undefined && (typeof t['quality'] !== 'number' || !(t['quality'] >= 0.1 && t['quality'] <= 1))) errors.push(bad(`${p}/quality`, t['quality'], 'a quality 0.1–1', 'a number'));
    }
  }
  if (v['settings'] !== undefined) {
    const s = v['settings'];
    // No count: a game's settings screen has as many fields as it needs; the schema is one setSaveSchema, bounded by the request's bytes, and the document is read through these fields only.
    if (!Array.isArray(s)) errors.push(bad(`${path}/settings`, s, 'settings is a list of settings fields', 'a list'));
    else {
      const keys = new Set<string>();
      s.forEach((f, i) => {
        const local: ModelErrorV2[] = [];
        validateField(f, `${path}/settings/${i}`, local);
        errors.push(...local);
        const key = isPlainObject(f) ? f['key'] : undefined;
        if (typeof key === 'string') {
          if (keys.has(key)) errors.push(bad(`${path}/settings/${i}/key`, key, 'settings keys are unique', 'a new key'));
          keys.add(key);
        }
      });
      const bound = s.map((f) => (isPlainObject(f) ? f['engine'] : undefined)).filter((e) => e !== undefined);
      if (new Set(bound).size !== bound.length) errors.push(bad(`${path}/settings`, bound, 'an engine setting is driven by one field at most', 'distinct engine bindings'));
    }
  }
}

/** The canonical form (members in a fixed order; empty lists dropped). Assumes a valid schema. */
export function canonicalSaveSchema(s: SaveSchema): SaveSchema {
  return {
    version: s.version,
    slots: s.slots,
    ...(s.migrations !== undefined && s.migrations.length > 0 ? { migrations: [...s.migrations].sort((a, b) => a.from - b.from).map((m) => ({ from: m.from, name: m.name })) } : {}),
    ...(s.sections !== undefined && s.sections.length > 0 ? { sections: SAVE_SECTIONS.filter((x) => s.sections!.includes(x)) } : {}),
    // true is the default (absent).
    ...(s.legacyWorld === false ? { legacyWorld: false } : {}),
    ...(s.thumbnail !== undefined ? { thumbnail: { width: s.thumbnail.width, height: s.thumbnail.height, format: s.thumbnail.format, ...(s.thumbnail.quality !== undefined ? { quality: s.thumbnail.quality } : {}) } } : {}),
    ...(s.settings !== undefined && s.settings.length > 0
      ? {
          settings: s.settings.map((f) => ({
            key: f.key,
            type: f.type,
            default: f.default,
            ...(f.label !== undefined ? { label: f.label } : {}),
            ...(f.min !== undefined ? { min: f.min } : {}),
            ...(f.max !== undefined ? { max: f.max } : {}),
            ...(f.values !== undefined ? { values: [...f.values] } : {}),
            ...(f.engine !== undefined ? { engine: f.engine } : {}),
          })),
        }
      : {}),
  };
}

/** A settings document: the stored values that still fit their fields, the defaults for the rest. */
export function settingsDocumentOf(fields: readonly SettingsField[], stored: unknown): Record<string, SettingsFieldValue> {
  const out: Record<string, SettingsFieldValue> = {};
  const src = isPlainObject(stored) ? stored : {};
  for (const f of fields) {
    const v = Object.prototype.hasOwnProperty.call(src, f.key) ? src[f.key] : undefined;
    out[f.key] = settingsValueFits(effectiveField(f), v) ? v : f.default;
  }
  return out;
}

/** A field with the implied range of what it drives: 0–1 for a volume or how strongly a gamepad answers, how many times as fast for the look. */
export function effectiveField(f: SettingsField): SettingsField {
  if (f.type === 'number' && isLookBinding(f.engine)) return { ...f, min: f.min ?? LOOK_SPEED_RANGE.min, max: f.max ?? LOOK_SPEED_RANGE.max };
  return f.type === 'number' && (isVolumeBinding(f.engine) || isPadBinding(f.engine)) ? { ...f, min: f.min ?? 0, max: f.max ?? 1 } : f;
}

/**
 * How a save treats `world` under a schema: `section` (listed), `legacy`
 * (neither listed nor `legacyWorld: false`: the deprecated always-on world)
 * or `off` (the game restores scenes and its player itself).
 */
export function saveWorldMode(s: Pick<SaveSchema, 'sections' | 'legacyWorld'>): 'section' | 'legacy' | 'off' {
  if (s.sections?.includes('world') === true) return 'section';
  return s.legacyWorld === false ? 'off' : 'legacy';
}

/**
 * The settings fields bound to the quality name only the project's levels
 * (`environment.qualityLevels`, else the engine's low, medium and high) and
 * `auto`, the one the game starts at on the player's device.
 */
export function validateQualityBindings(saveSchema: unknown, levelIds: readonly string[], path: string, errors: ModelErrorV2[]): void {
  const fields = isPlainObject(saveSchema) && Array.isArray(saveSchema['settings']) ? (saveSchema['settings'] as unknown[]) : [];
  fields.forEach((f, i) => {
    if (!isPlainObject(f) || f['engine'] !== 'quality' || !Array.isArray(f['values'])) return;
    for (const v of f['values']) {
      if (v !== QUALITY_AUTOMATIC && !levelIds.includes(v as string)) errors.push(bad(`${path}/settings/${i}/values`, v, `"${String(v)}" is not one of the project's quality levels (${levelIds.join(', ')}) nor ${QUALITY_AUTOMATIC}`, [...levelIds, QUALITY_AUTOMATIC].join(' | ')));
    }
  });
}
