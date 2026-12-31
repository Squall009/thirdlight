/**
 * Asking Thirdlight Studio, a server of its own on the owner's network. It
 * answers the addresses it knows and no page of another site, so the backend
 * asks for the editor. Nothing here trusts an answer: it may take its time,
 * be cut short, be from another version, or from something else that listens
 * there. Every way it can go wrong comes back as a refusal in plain words.
 */
import { MAX_CONVERTED_SOURCE_BYTES } from '@thirdlight/project-model/limits';
import { isDigest } from '@thirdlight/project-model/content-helpers';
import { isPlainObject } from '@thirdlight/shared';
import type { StudioAssetState, StudioFileSide, StudioOpened, StudioRecipe, StudioRecipeMaterial, StudioRecipeSetting, StudioSavedAsset } from '@thirdlight/protocol';

/** Why Studio could not be asked, or what it said instead: not there, not willing, too old for this, or an answer that arrived damaged. */
export interface StudioRefusal {
  readonly ok: false;
  readonly code: 'studio_unavailable' | 'studio_refused' | 'studio_unsupported' | 'studio_damaged';
  readonly message: string;
  /** With `studio_refused`: the status Studio refused it with. */
  readonly status?: number;
}
export type StudioAnswer<T> = { readonly ok: true; readonly value: T } | StudioRefusal;

/** What a game folder holds of one delivery: where its receipt is and what it says, word for word, and each file as it is now (null: not there). */
export interface ReportedAsset {
  readonly path: string;
  readonly text: string;
  readonly disk: Readonly<Record<string, StudioFileSide | null>>;
}

/** Studio's word on one delivery. */
export interface StudioRow {
  readonly path: string;
  readonly name: string;
  readonly kind: string;
  readonly sort: string | null;
  readonly state: StudioAssetState;
  readonly why: readonly string[];
  readonly error: string | null;
  readonly opens: string | null;
  readonly files: readonly { readonly name: string; readonly before: StudioFileSide | null; readonly after: StudioFileSide | null }[];
  readonly edited: readonly string[];
  readonly missing: readonly string[];
  readonly decision: 'update' | 'leave' | null;
}

export interface StudioGame {
  readonly rows: readonly StudioRow[];
  readonly toCompare: number;
}

/** One approved update: its files, over the ones that lay in the game, and what the new receipt says (each number as Studio wrote it). */
export interface OrderedAsset {
  readonly path: string;
  readonly disk: Readonly<Record<string, StudioFileSide | null>>;
  readonly files: readonly (StudioFileSide & { readonly name: string })[];
  readonly about: Readonly<Record<string, unknown>>;
}

/** What was approved and lies ready, and how many are still being made. */
export interface StudioOrder {
  readonly preparing: number;
  readonly ready: readonly OrderedAsset[];
}

/** A recipe as it is saved in Studio now, and the game it is filed under. */
export interface SavedRecipe {
  readonly version: number;
  readonly recipe: StudioRecipe;
  readonly project: string | null;
}

/** The same without its recipe, out of the list of all of them. */
export interface SavedSummary extends Pick<StudioSavedAsset, 'name' | 'version' | 'savedAt' | 'picture'> {
  /** The sort of asset it is, by its id in the catalogue. */
  readonly sort: string;
  readonly project: string | null;
}

/** What Studio is to make: a recipe, or the newest version of what is saved under a name. */
export type StudioWanted = { readonly recipe: StudioRecipe } | { readonly name: string };

/** A sort of asset in Studio's catalogue. */
export interface StudioSort extends Pick<StudioOpened, 'label' | 'settings' | 'slots' | 'presets'> {
  readonly id: string;
  readonly family: string;
}

/** Studio is asked for a page of JSON: its own limit for one. */
const JSON_BYTES_MAX = 64 * 1024 * 1024;
/** A small picture of a saved asset. */
const PICTURE_BYTES_MAX = 8 * 1024 * 1024;
/** The largest file taken from Studio: a model as large as an import takes. */
const FILE_BYTES_MAX = MAX_CONVERTED_SOURCE_BYTES;
/** All the files of one asset together: such a model, and half a GiB beside it. */
const EXPORT_BYTES_MAX = MAX_CONVERTED_SOURCE_BYTES + 512 * 1024 * 1024;
const JSON_TIMEOUT_MS = 120_000;
/** A big file over a slow network. */
const FILE_TIMEOUT_MS = 600_000;
/** Whether anything answers at all is known sooner. */
const HEALTH_TIMEOUT_MS = 10_000;

const STATES: ReadonlySet<string> = new Set<StudioAssetState>(['waiting', 'comparing', 'changed', 'same', 'once', 'gone', 'failed']);

const refusal = (code: StudioRefusal['code'], message: string): StudioRefusal => ({ ok: false, code, message });
const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

const sideOf = (v: unknown): StudioFileSide | null => (isPlainObject(v) && isDigest(v['sha256']) && typeof v['bytes'] === 'number' ? { sha256: v['sha256'] as string, bytes: v['bytes'] } : null);

function rowOf(v: unknown): StudioRow | null {
  if (!isPlainObject(v) || typeof v['path'] !== 'string' || typeof v['name'] !== 'string' || typeof v['kind'] !== 'string' || !STATES.has(v['state'] as string) || !Array.isArray(v['files'])) return null;
  return {
    path: v['path'],
    name: v['name'],
    kind: v['kind'],
    sort: text(v['sort']),
    state: v['state'] as StudioAssetState,
    why: texts(v['why']),
    error: text(v['error']),
    opens: text(v['opens']),
    files: v['files'].flatMap((f) => (isPlainObject(f) && typeof f['name'] === 'string' ? [{ name: f['name'], before: sideOf(f['before']), after: sideOf(f['after']) }] : [])),
    edited: texts(v['edited']),
    missing: texts(v['missing']),
    decision: v['decision'] === 'update' || v['decision'] === 'leave' ? v['decision'] : null,
  };
}

function gameOf(v: unknown): StudioGame | null {
  if (!isPlainObject(v) || !Array.isArray(v['items']) || typeof v['to_compare'] !== 'number') return null;
  const rows = v['items'].map(rowOf);
  return rows.includes(null) ? null : { rows: rows as StudioRow[], toCompare: v['to_compare'] };
}

/** JSON whose numbers are written again as they stand there: Studio compares them so, and 1.0 read as a number is written 1. */
export function asWritten(json: string): unknown {
  const raw = (JSON as unknown as { rawJSON: (source: string) => unknown }).rawJSON;
  type Reviver = (key: string, value: unknown, context: { source: string }) => unknown;
  const keep: Reviver = (_key, value, context) => (typeof value === 'number' ? raw(context.source) : value);
  return JSON.parse(json, keep as (key: string, value: unknown) => unknown);
}

function orderOf(v: unknown, json: string): StudioOrder | null {
  if (!isPlainObject(v) || !Array.isArray(v['ready'])) return null;
  const said = (asWritten(json) as { ready: { about?: unknown }[] }).ready;
  const ready = v['ready'].map((r, i): OrderedAsset | null => {
    const about = said[i]?.about;
    if (!isPlainObject(r) || typeof r['path'] !== 'string' || !isPlainObject(r['disk']) || !Array.isArray(r['files']) || !isPlainObject(about)) return null;
    const files = r['files'].flatMap((f) => {
      const side = sideOf(f);
      return side !== null && isPlainObject(f) && typeof f['name'] === 'string' ? [{ ...side, name: f['name'] }] : [];
    });
    return files.length < r['files'].length ? null : { path: r['path'], disk: Object.fromEntries(Object.entries(r['disk']).map(([n, d]) => [n, sideOf(d)])), files, about };
  });
  return ready.includes(null) ? null : { preparing: Number(v['preparing']) || 0, ready: ready as OrderedAsset[] };
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A recipe with the parts that are changed from here (null: it is none, or not of a sort that has them). */
export function recipeOf(v: unknown): StudioRecipe | null {
  if (!isPlainObject(v) || typeof v['name'] !== 'string' || typeof v['kind'] !== 'string' || !isNumber(v['seed'])) return null;
  const { settings, materials } = v;
  if (!isPlainObject(settings) || !Object.values(settings).every(isNumber) || !isPlainObject(materials)) return null;
  const dyed = (m: unknown): boolean => isPlainObject(m) && (m['colour'] === null || typeof m['colour'] === 'string');
  return Object.values(materials).every(dyed) ? (v as unknown as StudioRecipe) : null;
}

function savedOf(v: unknown): SavedRecipe | null {
  const recipe = isPlainObject(v) ? recipeOf(v['recipe']) : null;
  return recipe !== null && isPlainObject(v) && isNumber(v['version']) ? { version: v['version'], recipe, project: text(v['project']) } : null;
}

function checkedOf(v: unknown): { recipe: StudioRecipe; pieces: string[] } | null {
  const recipe = isPlainObject(v) ? recipeOf(v['recipe']) : null;
  return recipe !== null && isPlainObject(v) ? { recipe, pieces: texts(v['pieces']) } : null;
}

const listOf = <T>(v: unknown, of: (x: Record<string, unknown>) => T | null): T[] => (Array.isArray(v) ? v.flatMap((x) => (isPlainObject(x) ? (of(x) ?? []) : [])) : []);
const idOf = (x: Record<string, unknown>): { id: string; label: string } | null => (typeof x['id'] === 'string' ? { id: x['id'], label: text(x['label']) ?? x['id'] } : null);

/** The game a recipe is filed under (null: none, which Studio has a word for). */
export const filedUnder = (project: unknown): string | null => (typeof project === 'string' && project !== '' && project !== 'unsorted' ? project : null);

/** Every recipe that is saved; one of a sort that cannot be read is left out, not the list. */
function summariesOf(v: unknown): SavedSummary[] | null {
  if (!isPlainObject(v) || !Array.isArray(v['recipes'])) return null;
  return listOf(v['recipes'], (r) => {
    const { name, version, saved_at: at, recipe } = r;
    const sort = isPlainObject(recipe) ? recipe['kind'] : null;
    return typeof name === 'string' && isNumber(version) && isNumber(at) && typeof sort === 'string' ? { name, version, sort, savedAt: Math.round(at * 1000), picture: r['thumb'] === true, project: filedUnder(r['project']) } : null;
  });
}

function settingOf(x: Record<string, unknown>): StudioRecipeSetting | null {
  const named = idOf(x);
  const { min, max, start, step } = x;
  if (named === null || !isNumber(min) || !isNumber(max) || !isNumber(start) || !isNumber(step)) return null;
  return { ...named, group: text(x['group']) ?? '', min, max, start, step, unit: text(x['unit']) ?? '', main: x['main'] === true, choices: texts(x['choices']) };
}

/** The materials a recipe of a sort starts with, and over them the ones a preset names. */
function materialsOf(usual: unknown, named: unknown): Record<string, StudioRecipeMaterial> {
  const [start, own] = [usual, named].map((m) => (isPlainObject(m) ? m : {}));
  const of = (m: unknown): Record<string, unknown> => (isPlainObject(m) ? m : {});
  return Object.fromEntries(Object.keys(start!).map((slot) => [slot, { colour: null, ...of(start![slot]), ...of(own![slot]) }]));
}

function sortsOf(v: unknown): StudioSort[] | null {
  if (!isPlainObject(v) || !Array.isArray(v['kinds'])) return null;
  return listOf(v['kinds'], (k): StudioSort | null => {
    const named = idOf(k);
    const usual = isPlainObject(k['default']) ? k['default']['materials'] : null;
    const presets = listOf(k['presets'], (p) => {
      const preset = idOf(p);
      const { settings } = p;
      return preset !== null && isPlainObject(settings) && Object.values(settings).every(isNumber) ? { ...preset, settings: settings as Record<string, number>, materials: materialsOf(usual, p['materials']) } : null;
    });
    return named === null ? null : { ...named, family: text(k['family']) ?? '', settings: listOf(k['settings'], settingOf), slots: listOf(k['materials'], idOf), presets };
  });
}

/** A failed connection in words. */
function whyNot(e: unknown): string {
  if (e instanceof Error && e.name === 'TimeoutError') return 'it did not answer in time';
  const code = (e as { cause?: { code?: unknown } } | null)?.cause?.code;
  if (code === 'ECONNREFUSED') return 'nothing is running there';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'that address is not known';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'that machine cannot be reached';
  return typeof code === 'string' ? `the connection broke (${code})` : 'the connection broke';
}

/** A body read up to `max` bytes (null: it is longer). */
async function bodyOf(res: Response, max: number): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  for (let r = await reader?.read(); r?.value !== undefined; r = await reader!.read()) {
    size += r.value.length;
    parts.push(r.value);
    if (size <= max) continue;
    await reader!.cancel();
    return null;
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** A server's address out of what somebody typed or copied from their browser's address bar (null: it is none). */
export function studioAddress(text: string): string | null {
  const typed = text.trim();
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `http://${typed}`);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === '' && url.hostname !== '' ? url.origin : null;
  } catch {
    return null;
  }
}

export function createStudioClient(url: string) {
  const unavailable = (e: unknown): StudioRefusal => refusal('studio_unavailable', `Thirdlight Studio at ${url} cannot be asked: ${whyNot(e)}`);
  const strange = refusal('studio_unsupported', `what answers at ${url} is not a Thirdlight Studio this engine can work with`);

  async function ask(method: string, path: string, options: { body?: string; timeoutMs?: number; max?: number } = {}): Promise<StudioAnswer<Uint8Array>> {
    try {
      const res = await fetch(`${url}${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(options.timeoutMs ?? JSON_TIMEOUT_MS),
        ...(options.body !== undefined ? { body: options.body, headers: { 'content-type': 'application/json' } } : {}),
      });
      const bytes = await bodyOf(res, options.max ?? JSON_BYTES_MAX);
      if (bytes === null) return refusal('studio_refused', 'Thirdlight Studio sent more than this engine takes in at once');
      if (res.ok) return { ok: true, value: bytes };
      const detail = saidIn(bytes);
      // A server without these routes says so in these words, whatever was asked.
      if (res.status === 405 || (res.status === 404 && (detail === null || detail === 'Not Found'))) return strange;
      return { ...refusal('studio_refused', `Thirdlight Studio says: ${detail ?? `error ${res.status}`}`), status: res.status };
    } catch (e) {
      return unavailable(e);
    }
  }

  async function json<T>(method: string, path: string, read: (v: unknown, json: string) => T | null, body?: string, timeoutMs?: number): Promise<StudioAnswer<T>> {
    const r = await ask(method, path, { ...(body !== undefined ? { body } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
    if (!r.ok) return r;
    let value: T | null;
    try {
      const said = new TextDecoder().decode(r.value);
      value = read(JSON.parse(said), said);
    } catch {
      value = null;
    }
    return value === null ? strange : { ok: true, value };
  }

  const health = (): Promise<StudioAnswer<true>> => json('GET', '/health', (v) => (isPlainObject(v) && v['service'] === 'thirdlight-studio' ? true : null), undefined, HEALTH_TIMEOUT_MS);
  /** An answer from its Games page. A Studio from before it had one says that there is no such thing, as anything else would that listens there. */
  const ofGames = async <T>(asked: Promise<StudioAnswer<T>>): Promise<StudioAnswer<T>> => {
    const r = await asked;
    return !r.ok && r.code === 'studio_unsupported' && (await health()).ok ? refusal('studio_unsupported', `Thirdlight Studio at ${url} has no Games page yet, and it is that page which compares assets and updates them: bring Studio up to date for it. Adding what is saved there works without`) : r;
  };

  const recipeAt = (name: string): string => `/assets/recipes/${encodeURIComponent(name)}`;
  /** Something to be made for a game, whose style in Studio is laid over it (left out: none is). */
  const made = (what: StudioWanted, project: string | null, more: object = {}): string => JSON.stringify({ ...what, ...(project !== null ? { project } : {}), ...more });
  const game = (name: string, rest = ''): string => `/games/${encodeURIComponent(name)}${rest}`;
  const post = (name: string, what: string, body: object): Promise<StudioAnswer<StudioGame>> => ofGames(json('POST', game(name, what), gameOf, JSON.stringify(body)));
  return {
    url,
    /** Whether a Thirdlight Studio is there. */
    health,
    /** Tell it what the game folder holds; it starts making again what it has to compare. */
    report: (name: string, folder: string, items: readonly ReportedAsset[]): Promise<StudioAnswer<StudioGame>> =>
      ofGames(json('PUT', game(name), gameOf, `{"folder":${JSON.stringify(folder)},"items":{${items.map((i) => `${JSON.stringify(i.path)}:{"receipt":${i.text},"disk":${JSON.stringify(i.disk)}}`).join(',')}}}`)),
    game: (name: string): Promise<StudioAnswer<StudioGame>> => ofGames(json('GET', game(name), gameOf)),
    /** Have these made again: they failed, or what was made is not kept any more. */
    compare: (name: string, paths: readonly string[]) => post(name, '/compare', { paths, again: true }),
    decide: (name: string, paths: readonly string[], what: 'update' | 'leave' | null) => post(name, '/decide', { paths, what }),
    /** Say why what was approved was not written after all. */
    refused: (name: string, why: Readonly<Record<string, string>>) => post(name, '/refused', { paths: why }),
    order: (name: string): Promise<StudioAnswer<StudioOrder>> => ofGames(json('GET', game(name, '/order'), orderOf)),
    /** Every game Studio knows of, and the folder each is in. */
    games: (): Promise<StudioAnswer<{ name: string; folder: string }[]>> => ofGames(json('GET', '/games', (v) => (isPlainObject(v) && Array.isArray(v['games']) ? listOf(v['games'], (g) => (typeof g['name'] === 'string' ? { name: g['name'], folder: text(g['folder']) ?? '' } : null)) : null))),
    /** Its catalogue: what can be set about each sort of asset. */
    sorts: (): Promise<StudioAnswer<StudioSort[]>> => json('GET', '/assets/catalog', sortsOf),
    /** The recipe saved under a name, as it is now (null: none is). */
    saved: async (name: string): Promise<StudioAnswer<SavedRecipe | null>> => {
      const r = await json('GET', recipeAt(name), savedOf);
      return !r.ok && (r.status === 404 || r.status === 422) ? { ok: true, value: null } : r;
    },
    /** Every recipe that is saved, the newest first. */
    all: (): Promise<StudioAnswer<SavedSummary[]>> => json('GET', '/assets/recipes', summariesOf),
    /** The small picture of a saved one. */
    picture: (name: string): Promise<StudioAnswer<Uint8Array>> => ask('GET', `${recipeAt(name)}/thumb`, { max: PICTURE_BYTES_MAX }),
    /** Save a recipe over version `expect` of its name (0: a new one); it answers the version it is now. */
    save: (recipe: StudioRecipe, expect: number): Promise<StudioAnswer<SavedRecipe>> => json('PUT', recipeAt(recipe.name), savedOf, JSON.stringify({ recipe, expect })),
    /** The recipe with everything filled in that it leaves out, and the names of its pieces (none: a single thing). */
    check: (recipe: object): Promise<StudioAnswer<{ recipe: StudioRecipe; pieces: string[] }>> => json('POST', '/assets/check', checkedOf, JSON.stringify({ recipe })),
    /** Its bare shape at once, each material in one colour: all of it, or one piece. */
    draft: (recipe: StudioRecipe, project: string | null, piece: string | null): Promise<StudioAnswer<Uint8Array>> => ask('POST', '/assets/draft', { body: made({ recipe }, project, piece !== null ? { piece } : {}), max: FILE_BYTES_MAX }),
    /** The finished asset: a zip of its files, its recipe and Studio's report. */
    export: (what: StudioWanted, project: string | null): Promise<StudioAnswer<Uint8Array>> => ask('POST', '/assets/export', { body: made(what, project), timeoutMs: FILE_TIMEOUT_MS, max: EXPORT_BYTES_MAX }),
    /** One of the files it made (its bytes are checked by whoever keeps them). */
    file: (digest: string, name: string): Promise<StudioAnswer<Uint8Array>> => ask('GET', `/games/files/${digest}/${encodeURIComponent(name)}`, { timeoutMs: FILE_TIMEOUT_MS, max: FILE_BYTES_MAX }),
  };
}
export type StudioClient = ReturnType<typeof createStudioClient>;

/** What Studio says in a refusal (null: nothing it says is understood). */
function saidIn(bytes: Uint8Array): string | null {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isPlainObject(v) ? text(v['detail']) : null;
  } catch {
    return null;
  }
}
