/**
 * The part of `tl_studio` that is about one asset: what it is made by, and
 * making it by something else. An agent names settings by their ids and
 * choices by their names; what is no setting or out of its range is said
 * here, before Studio makes anything.
 */
import { isStudioSwitch, studioRecipeChange, type StudioAsset, type StudioKeep, type StudioOpened, type StudioRecipe, type StudioRecipeSetting } from '@thirdlight/protocol';
import { canonicalJsonKey, isPlainObject } from '@thirdlight/shared';

import type { BackendClient, BackendResponse } from './backend-client';
import { updated, type StudioToolAnswer } from './studio-answers';

/** Whose a change is, as an agent says it. */
export const STUDIO_WHOSE = ['every_game', 'this_project'] as const;
const KEEP: Readonly<Record<(typeof STUDIO_WHOSE)[number], StudioKeep>> = { every_game: 'studio', this_project: 'game' };

/** The arguments that say what to change. */
export const STUDIO_CHANGE_ARGUMENTS = ['preset', 'settings', 'colours', 'seed', 'whose'] as const;

const listed = (ids: readonly string[]): string => (ids.length === 0 ? 'none' : ids.join(', '));

/** The number of a value of a setting (null: it cannot have it). */
function numberOf(s: StudioRecipeSetting, v: unknown): number | null {
  const n = typeof v === 'boolean' && isStudioSwitch(s) ? Number(v) : typeof v === 'string' ? s.choices.findIndex((c) => c.toLowerCase() === v.toLowerCase()) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= s.min && n <= s.max && (s.choices.length === 0 || n in s.choices) ? n : null;
}

const valueOf = (s: StudioRecipeSetting, r: StudioRecipe): number | string => {
  const n = r.settings[s.id] ?? s.start;
  return s.choices[n] ?? n;
};

/** An asset's recipe with what was asked for changed; a string: what cannot be. */
function changedBy(opened: StudioOpened, a: Record<string, unknown>): StudioRecipe | string {
  const { preset: wanted, settings = {}, colours = {}, seed } = a;
  if (!isPlainObject(settings) || !isPlainObject(colours)) return 'settings and colours are objects: {"width": 2, "lid": "Open"} and {"wood": "#8a5a33"}';
  let { recipe } = opened;
  if (wanted !== undefined) {
    const preset = opened.presets.find((p) => p.id === wanted);
    if (preset === undefined) return `there is no such preset; it has: ${listed(opened.presets.map((p) => p.id))}`;
    recipe = studioRecipeChange.preset(preset)(recipe);
  }
  for (const [id, v] of Object.entries(settings)) {
    const s = opened.settings.find((x) => x.id === id);
    if (s === undefined) return `"${id.slice(0, 64)}" is no setting of it; it has: ${listed(opened.settings.map((x) => x.id))}`;
    const n = numberOf(s, v);
    if (n === null) return `${id} is ${s.choices.length > 0 ? `one of: ${listed(s.choices)}` : `a number from ${s.min} to ${s.max}${s.unit === '' ? '' : ` ${s.unit}`}`}`;
    recipe = studioRecipeChange.setting(id, n)(recipe);
  }
  for (const [id, v] of Object.entries(colours)) {
    if (!opened.slots.some((x) => x.id === id)) return `"${id.slice(0, 64)}" is no material of it; it has: ${listed(opened.slots.map((x) => x.id))}`;
    if (v !== null && (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v))) return 'a colour is "#rrggbb", or null for the material\'s own';
    recipe = studioRecipeChange.colour(id, v === null ? null : v.toLowerCase())(recipe);
  }
  if (seed !== undefined && (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0)) return 'seed is a whole number: another one gives another one of the same sort';
  return seed === undefined ? recipe : studioRecipeChange.seed(seed)(recipe);
}

async function opened(client: BackendClient, projectId: string, asset: StudioAsset): Promise<{ readonly opened: StudioOpened } | { readonly backend: BackendResponse }> {
  const r = await client.studioOpen(projectId, asset.path);
  return isPlainObject(r.body) && r.body['ok'] === true ? { opened: r.body['opened'] as StudioOpened } : { backend: r };
}

/** What an asset is made by, each setting with what it can be. */
export async function settingsOf(client: BackendClient, projectId: string, asset: StudioAsset): Promise<StudioToolAnswer> {
  const got = await opened(client, projectId, asset);
  if ('backend' in got) return got;
  const { recipe, saved, label, pack, settings, slots, presets } = got.opened;
  return {
    said: {
      ok: true,
      name: asset.name,
      assetIds: asset.assetIds,
      sort: label,
      ...(pack ? { pieces: 'a file of pieces that are placed one by one' } : {}),
      savedInStudio: saved,
      seed: recipe.seed,
      settings: Object.fromEntries(settings.map((s) => [s.id, { label: s.label, group: s.group, value: valueOf(s, recipe), ...(s.choices.length > 0 ? { choices: s.choices } : { min: s.min, max: s.max, step: s.step, ...(s.unit !== '' ? { unit: s.unit } : {}) }) }])),
      colours: Object.fromEntries(slots.map((s) => [s.id, recipe.materials[s.id]?.colour ?? null])),
      presets: Object.fromEntries(presets.map((p) => [p.id, p.label])),
      note: `action "change" makes it by other ones: preset (a whole set, taken first), settings {id: value}, colours {id: "#rrggbb" or null for its own}, seed (another one of the same sort). ${saved === null ? 'Only this project has these settings.' : 'A change is saved in Studio too, as the next version, unless whose is "this_project".'}`,
    },
  };
}

/** Make an asset by other settings and put it in the place of the one in the project. */
export async function changeSettings(client: BackendClient, projectId: string, asset: StudioAsset, a: Record<string, unknown>, anyway: boolean): Promise<StudioToolAnswer> {
  const { whose } = a;
  if (whose !== undefined && !(STUDIO_WHOSE as readonly unknown[]).includes(whose)) return { refused: `whose is one of ${STUDIO_WHOSE.join(', ')}` };
  const got = await opened(client, projectId, asset);
  if ('backend' in got) return got;
  const { recipe: was, saved } = got.opened;
  const recipe = changedBy(got.opened, a);
  if (typeof recipe === 'string') return { refused: recipe };
  if (canonicalJsonKey(recipe) === canonicalJsonKey(was)) return { said: { ok: true, updated: [], note: `It has these settings already${asset.state === 'changed' ? '; action "update" brings it up to date with them' : ''}. action "settings" says what can be set about it.` } };
  const keep = whose === undefined ? undefined : KEEP[whose as (typeof STUDIO_WHOSE)[number]];
  return updated(() => client.studioChange(projectId, { path: asset.path, recipe, version: saved?.version ?? null, ...(keep !== undefined ? { keep } : {}), anyway }), () => asset.name, {
    undo: 'Everything that uses it stays where and as it is, and one undo takes it back here.',
    ...(saved !== null && keep !== 'game' ? { more: ' Studio keeps the new settings as its newest version.' } : {}),
    goOn: 'send the same again with anyway naming this asset.',
  });
}
