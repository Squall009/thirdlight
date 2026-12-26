/**
 * Online play, as project data (`content.online`; absent: the game is played
 * on one machine).
 *
 * One machine is the server and decides what everybody shares (`sharing.ts`):
 * a program of its own on a server somewhere, or the game of the player who
 * hosts on their network. How many can play is the project's `players.max`.
 *
 * - `port`: where a server listens when its settings name no other.
 * - `rate`: how many times a second news of the game goes out.
 * - `menu`: whether the game shows the engine's own screen for hosting and
 *   joining (absent: yes; false: the game's scripts do it, `ctx.online`).
 * - `scene`, `mode`: what a server starts the game with, where the game itself
 *   starts with a title screen nobody on a server would leave (absent: as the
 *   game starts).
 * - `options`: what whoever runs a server may choose (friendly fire, how many
 *   rounds): each is a line in the server's settings file and a field on the
 *   host's screen, and scripts read it (`ctx.online.option`).
 *
 * Pure: no I/O.
 */
import { isPlainObject } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';
import { fieldMissing, fieldType, fieldValue, ID_RE, pointerSegment, unexpectedField, withFound } from './validate';

export const GAME_OPTION_TYPES = ['switch', 'number', 'text', 'choice'] as const;
export type GameOptionType = (typeof GAME_OPTION_TYPES)[number];
export type GameOptionValue = boolean | number | string;

/** Something about the game whoever runs a server may choose. */
export interface GameOption {
  /** The name scripts and the settings file use. */
  id: string;
  type: GameOptionType;
  default: GameOptionValue;
  /** Shown on the host's screen (absent: the id). */
  label?: string;
  /** What it does, in a sentence: beside the field and above the line in the settings file. */
  help?: string;
  /** number: its bounds, and whether it is a whole number. */
  min?: number;
  max?: number;
  whole?: boolean;
  /** choice: what can be chosen. */
  choices?: string[];
}

export interface OnlineConfig {
  port?: number;
  rate?: number;
  menu?: boolean;
  scene?: string;
  mode?: string;
  options?: GameOption[];
}

/** The block with every absent field at its default. */
export interface ResolvedOnline {
  readonly port: number;
  readonly rate: number;
  readonly menu: boolean;
  /** The scene and the mode a server starts with (null: as the game starts). */
  readonly scene: string | null;
  readonly mode: string | null;
  readonly options: readonly GameOption[];
}

export const ONLINE_FIELDS = ['port', 'rate', 'menu', 'scene', 'mode', 'options'] as const;
export const GAME_OPTION_FIELDS = ['id', 'type', 'default', 'label', 'help', 'min', 'max', 'whole', 'choices'] as const;

/**
 * 27750: no registered service listens there, and a server somebody runs
 * needs no privileges for it. 30 times a second: a player's step at a run is
 * 20 cm, which the machines that show it fill in.
 */
export const ONLINE_DEFAULTS = Object.freeze({ port: 27750, rate: 30, menu: true });
export const ONLINE_LIMITS = Object.freeze({
  /** Ports below 1024 need an administrator's rights on most systems. */
  port: Object.freeze({ min: 1024, max: 65535 }),
  /** Below 5 a second everybody is shown late; past 60 a home line's upload fills with a few players. */
  rate: Object.freeze({ min: 5, max: 60 }),
  label: 64,
  help: 256,
  /** A text option's value. */
  text: 256,
  choices: 32,
  choice: 64,
});

/** An option's name: a lower-case word a settings file and a script can both spell. */
const OPTION_ID_RE = /^[a-z][a-z0-9_]{0,31}$/;

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Why a value does not fit an option, in words for whoever set it (null: it fits). */
export function gameOptionProblem(option: Pick<GameOption, 'type' | 'min' | 'max' | 'whole' | 'choices'>, v: unknown): string | null {
  switch (option.type) {
    case 'switch':
      return typeof v === 'boolean' ? null : 'it is true or false';
    case 'number': {
      const { min, max, whole } = option;
      const kind = whole === true ? 'a whole number' : 'a number';
      const range = min !== undefined && max !== undefined ? `${kind} from ${min} to ${max}` : min !== undefined ? `${kind}, ${min} or more` : max !== undefined ? `${kind}, ${max} or less` : kind;
      return isNumber(v) && (whole !== true || Number.isInteger(v)) && (min === undefined || v >= min) && (max === undefined || v <= max) ? null : `it is ${range}`;
    }
    case 'text':
      return typeof v === 'string' && v.length <= ONLINE_LIMITS.text ? null : `it is a text of at most ${ONLINE_LIMITS.text} characters`;
    case 'choice':
      return typeof v === 'string' && (option.choices ?? []).includes(v) ? null : `it is one of ${(option.choices ?? []).join(', ')}`;
  }
}

function validateOption(o: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(o)) {
    errors.push(fieldType(path, o, 'object'));
    return;
  }
  const before = errors.length;
  for (const k of Object.keys(o)) if (!(GAME_OPTION_FIELDS as readonly string[]).includes(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, GAME_OPTION_FIELDS.join(', ')));
  if (typeof o['id'] !== 'string' || !OPTION_ID_RE.test(o['id'])) errors.push(fieldValue(`${path}/id`, o['id'], 'a lower-case letter, then up to 31 lower-case letters, digits or _', 'an option is named as scripts and the settings file spell it'));
  const type = o['type'];
  if (!(GAME_OPTION_TYPES as readonly unknown[]).includes(type)) {
    errors.push(fieldValue(`${path}/type`, type, GAME_OPTION_TYPES.join(' | '), 'what kind of value the option has'));
    return;
  }
  for (const [k, most] of [['label', ONLINE_LIMITS.label], ['help', ONLINE_LIMITS.help]] as const) {
    const v = o[k];
    if (v !== undefined && (typeof v !== 'string' || v.length < 1 || v.length > most || /[\r\n]/.test(v))) errors.push(fieldValue(`${path}/${k}`, v, `one line of 1-${most} characters`, k === 'label' ? 'the name on the host\'s screen' : 'what the option does'));
  }
  for (const k of ['min', 'max'] as const) {
    if (o[k] === undefined) continue;
    if (type !== 'number') errors.push(fieldValue(`${path}/${k}`, o[k], 'absent', `${k} belongs to a number`));
    else if (!isNumber(o[k])) errors.push(fieldType(`${path}/${k}`, o[k], 'number'));
  }
  if (isNumber(o['min']) && isNumber(o['max']) && o['min'] > o['max']) errors.push(fieldValue(`${path}/max`, o['max'], 'a number ≥ min', 'min ≤ max'));
  if (o['whole'] !== undefined && (type !== 'number' || typeof o['whole'] !== 'boolean')) errors.push(fieldValue(`${path}/whole`, o['whole'], type === 'number' ? 'true | false' : 'absent', 'whole says that a number has no fraction'));
  const choices = o['choices'];
  if (type === 'choice') {
    if (!Array.isArray(choices) || choices.length < 1 || choices.length > ONLINE_LIMITS.choices || !choices.every((c) => typeof c === 'string' && c.length >= 1 && c.length <= ONLINE_LIMITS.choice && !/[\r\n]/.test(c)) || new Set(choices).size !== choices.length) errors.push(fieldValue(`${path}/choices`, choices, `1-${ONLINE_LIMITS.choices} different texts of 1-${ONLINE_LIMITS.choice} characters`, 'what can be chosen'));
  } else if (choices !== undefined) errors.push(fieldValue(`${path}/choices`, choices, 'absent', 'choices belong to a choice'));
  if (errors.length > before) return;
  if (o['default'] === undefined) errors.push(fieldMissing(`${path}/default`, 'default'));
  else {
    const problem = gameOptionProblem(o as unknown as GameOption, o['default']);
    if (problem !== null) errors.push(fieldValue(`${path}/default`, o['default'], 'a value the option can have', `what the option is when nobody sets it: ${problem}`));
  }
}

/** Validate `content.online` (that the project has several players: `validateOnlineReferences`). */
export function validateOnline(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) {
    errors.push(fieldType(path, v, `object { ${ONLINE_FIELDS.join(', ')} }`));
    return;
  }
  for (const k of Object.keys(v)) if (!(ONLINE_FIELDS as readonly string[]).includes(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, ONLINE_FIELDS.join(', ')));
  for (const [k, what] of [['port', 'where a server listens'], ['rate', 'how many times a second news of the game goes out']] as const) {
    const L = ONLINE_LIMITS[k];
    const n = v[k];
    if (n !== undefined && !(Number.isInteger(n) && (n as number) >= L.min && (n as number) <= L.max)) errors.push(fieldValue(`${path}/${k}`, n, `an integer ${L.min}-${L.max}`, what));
  }
  if (v['menu'] !== undefined && typeof v['menu'] !== 'boolean') errors.push(fieldType(`${path}/menu`, v['menu'], 'true | false'));
  for (const k of ['scene', 'mode'] as const) if (v[k] !== undefined && (typeof v[k] !== 'string' || !ID_RE.test(v[k]))) errors.push(fieldValue(`${path}/${k}`, v[k], k === 'scene' ? 'a sceneId' : 'a modeId', `the ${k} a server starts the game with`));
  const options = v['options'];
  if (options === undefined) return;
  if (!Array.isArray(options)) {
    errors.push(fieldType(`${path}/options`, options, 'a list of options'));
    return;
  }
  const seen = new Set<unknown>();
  options.forEach((o, i) => {
    validateOption(o, `${path}/options/${i}`, errors);
    const id = isPlainObject(o) ? o['id'] : undefined;
    if (id !== undefined && seen.has(id)) errors.push(withFound({ code: 'id_duplicate', path: `${path}/options/${i}/id`, message: 'two options have the same name', expected: 'a name no other option has' } as ModelErrorV2, id));
    seen.add(id);
  });
}

/** An online game is one of several players (`content.players`), and a server starts with a scene and a mode of the project. */
export function validateOnlineReferences(content: Record<string, unknown>, errors: ModelErrorV2[]): void {
  const online = content['online'];
  if (online === undefined) return;
  for (const [k, list, id] of [['scene', 'scenes', 'sceneId'], ['mode', 'modes', 'modeId']] as const) {
    const named = isPlainObject(online) ? online[k] : undefined;
    const known = Array.isArray(content[list]) ? (content[list] as unknown[]) : [];
    if (named !== undefined && !known.some((x) => isPlainObject(x) && x[id] === named)) errors.push(withFound({ code: 'reference_missing', path: `/online/${k}`, message: `a server starts with a ${k} of this project`, expected: `a ${id} of the project` } as ModelErrorV2, named));
  }
  const players = content['players'];
  const max = isPlainObject(players) ? players['max'] : 1;
  if (typeof max === 'number' && max < 2) errors.push({ code: 'reference_missing', path: '/online', message: 'online play is for a game of several players, and this one is for one', expected: 'the project\'s players with a max of 2 or more' } as ModelErrorV2);
}

export const canonicalGameOption = (o: GameOption): GameOption => {
  const out: Record<string, unknown> = {};
  for (const k of GAME_OPTION_FIELDS) if (o[k] !== undefined) out[k] = k === 'choices' ? [...o.choices!] : o[k];
  return out as unknown as GameOption;
};

/** The canonical block, rebuilt field by field. */
export function canonicalOnline(o: OnlineConfig): OnlineConfig {
  return {
    ...(o.port !== undefined ? { port: o.port } : {}),
    ...(o.rate !== undefined ? { rate: o.rate } : {}),
    ...(o.menu !== undefined ? { menu: o.menu } : {}),
    ...(o.scene !== undefined ? { scene: o.scene } : {}),
    ...(o.mode !== undefined ? { mode: o.mode } : {}),
    ...(o.options !== undefined ? { options: o.options.map(canonicalGameOption) } : {}),
  };
}

/** A block with every absent field at its default. */
export function resolveOnline(o: OnlineConfig): ResolvedOnline {
  return Object.freeze({
    port: o.port ?? ONLINE_DEFAULTS.port,
    rate: o.rate ?? ONLINE_DEFAULTS.rate,
    menu: o.menu ?? ONLINE_DEFAULTS.menu,
    scene: o.scene ?? null,
    mode: o.mode ?? null,
    options: Object.freeze([...(o.options ?? [])]),
  });
}

/** Every option's value: what was chosen where it fits, else its default. */
export function gameOptionValues(options: readonly GameOption[], chosen: Readonly<Record<string, unknown>> = {}): Record<string, GameOptionValue> {
  const out: Record<string, GameOptionValue> = {};
  for (const o of options) out[o.id] = Object.hasOwn(chosen, o.id) && gameOptionProblem(o, chosen[o.id]) === null ? (chosen[o.id] as GameOptionValue) : o.default;
  return out;
}
