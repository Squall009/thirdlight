/**
 * `tl_studio`: what of a project came from Thirdlight Studio, for an agent.
 * The backend's Studio routes do the work, the same ones the editor uses;
 * here an asset may be named by its id, its name in Studio or its receipt,
 * a look is waited for, and the answer is short enough to read: how many
 * stand how, and only those that need something. What one asset is made by
 * is `studio-settings-tool.ts`, and what else is saved in Studio
 * `studio-saved-tool.ts`.
 */
import { STUDIO_LOOK_WAIT_MAX_SECONDS, isOutOfDate, type StudioAsset, type StudioView } from '@thirdlight/protocol';
import { isPlainObject } from '@thirdlight/shared';

import type { BackendClient, BackendResponse } from './backend-client';
import { cutLists } from './short-lists';
import { updated, type StudioToolAnswer } from './studio-answers';
import { STUDIO_ADD_ARGUMENTS, STUDIO_SAVED_ARGUMENTS, addFromStudio, savedInStudio } from './studio-saved-tool';
import { STUDIO_CHANGE_ARGUMENTS, changeSettings, settingsOf } from './studio-settings-tool';

export const STUDIO_ACTIONS = ['look', 'update', 'keep', 'offer', 'settings', 'change', 'saved', 'add'] as const;
type StudioAction = (typeof STUDIO_ACTIONS)[number];

/** The arguments that go with one action only. */
const ONLY_WITH: Partial<Record<StudioAction, readonly string[]>> = { change: STUDIO_CHANGE_ARGUMENTS, saved: STUDIO_SAVED_ARGUMENTS, add: STUDIO_ADD_ARGUMENTS };
/** The actions that need nothing named. */
const ABOUT_ALL: readonly StudioAction[] = ['look', 'update', 'saved'];

/** How long a look is waited for by default, at most, and how often it is asked for. */
export const STUDIO_LOOK_WAIT_MS = 2 * 60_000;
export const STUDIO_LOOK_WAIT_MAX_MS = 60 * 60_000;
const POLL_MS = 2_000;

const NONE = 'No Thirdlight Studio is set up on this server, and everything of the engine works without one. The owner sets its address in the editor (File → Thirdlight Studio…).';

/** How an asset stands, in a word an agent can go by. */
function standing(a: StudioAsset): string {
  if (a.state === 'changed') return a.left ? 'kept' : 'out_of_date';
  return { waiting: 'being_compared', comparing: 'being_compared', same: 'up_to_date', once: 'made_once', gone: 'cannot_be_made_again', failed: 'could_not_be_made' }[a.state];
}
const NEEDS_NOTHING: ReadonlySet<string> = new Set(['up_to_date', 'made_once']);

function row(a: StudioAsset): Record<string, unknown> {
  const written = a.files.filter((f) => f.after !== null);
  const sum = (side: 'before' | 'after'): number => written.reduce((n, f) => n + (f[side]?.bytes ?? 0), 0);
  return {
    name: a.name,
    assetIds: a.assetIds,
    receipt: a.path,
    sort: a.sort ?? a.kind,
    standing: standing(a),
    ...(a.why.length > 0 ? { why: a.why } : {}),
    ...(a.error !== null ? { error: a.error } : {}),
    ...(a.edited.length > 0 ? { changedInThisProject: a.edited } : {}),
    ...(a.missing.length > 0 ? { noLongerInThisProject: a.missing } : {}),
    ...(written.length > 0 ? { files: written.map((f) => f.name), bytes: { now: sum('before'), then: sum('after') } } : {}),
  };
}

/** The project against Studio: the counts, and the assets asked for, else those that need something. */
function told(view: StudioView, chosen: readonly StudioAsset[] | undefined): Record<string, unknown> {
  const counts: Record<string, number> = {};
  for (const a of view.items) counts[standing(a)] = (counts[standing(a)] ?? 0) + 1;
  const paths = chosen === undefined ? null : new Set(chosen.map((a) => a.path));
  const rows = view.items.filter((a) => (paths === null ? !NEEDS_NOTHING.has(standing(a)) : paths.has(a.path)));
  return cutLists({
    ok: true,
    studio: view.url,
    state: view.state,
    ...(view.message !== null ? { message: view.message } : {}),
    ...(view.lookedAt !== null ? { lookedAt: new Date(view.lookedAt).toISOString() } : {}),
    fromStudio: view.items.length,
    counts,
    assets: rows.map(row),
    ...(view.state === 'looking' ? { note: `Studio is still making ${view.toCompare} of them again to see what is different; call this again to go on waiting` } : {}),
  }) as Record<string, unknown>;
}

const viewIn = (r: BackendResponse): { readonly view: StudioView | null } | { readonly backend: BackendResponse } =>
  isPlainObject(r.body) && r.body['ok'] === true && 'studio' in r.body ? { view: r.body['studio'] as StudioView | null } : { backend: r };

/** A list of names out of the arguments (null: it is none). */
const namesIn = (v: unknown): readonly string[] | undefined | null => (v === undefined ? undefined : Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null);

/** The assets of these names; a string: what is wrong with one. */
function named(view: StudioView, names: readonly string[]): readonly StudioAsset[] | string {
  const found = new Set<StudioAsset>();
  for (const n of names) {
    const those = view.items.filter((a) => a.path === n || a.name === n || a.assetIds.includes(n));
    if (those.length === 0) return `"${n.slice(0, 128)}" is nothing Studio delivered into this project${view.items.length === 0 ? ' (nothing here is)' : ''}; name an asset by its id, its name in Studio or its receipt, as action "look" lists them`;
    for (const a of those) found.add(a);
  }
  return [...found];
}

export async function studioTool(client: BackendClient, projectId: string, a: Record<string, unknown>): Promise<StudioToolAnswer> {
  const action = (a['action'] ?? 'look') as StudioAction;
  if (!STUDIO_ACTIONS.includes(action)) return { refused: `action must be one of ${STUDIO_ACTIONS.join(', ')}` };
  const [names, anyway] = [namesIn(a['assets']), namesIn(a['anyway'])];
  if (names === null || anyway === null) return { refused: 'assets and anyway are lists of asset ids (or names in Studio, or receipts)' };
  if (anyway !== undefined && action !== 'update' && action !== 'change') return { refused: 'anyway goes with action "update" or "change"' };
  if (names === undefined && !ABOUT_ALL.includes(action)) return { refused: `action "${action}" needs assets` };
  for (const [only, args] of Object.entries(ONLY_WITH)) {
    const stray = only === action ? undefined : args.find((k) => a[k] !== undefined);
    if (stray !== undefined) return { refused: `${stray} goes with action "${only}"` };
  }
  if (a['again'] !== undefined && (typeof a['again'] !== 'boolean' || action !== 'look')) return { refused: 'again is true or false, with action "look"' };
  const wait = a['timeoutMs'] ?? STUDIO_LOOK_WAIT_MS;
  if (typeof wait !== 'number' || !Number.isInteger(wait) || wait < 0 || wait > STUDIO_LOOK_WAIT_MAX_MS) return { refused: `timeoutMs must be an integer 0–${STUDIO_LOOK_WAIT_MAX_MS}` };

  const until = Date.now() + wait;
  /** Look now, and wait for what Studio says. */
  const look = async (again?: readonly string[]): Promise<ReturnType<typeof viewIn>> => {
    let r = viewIn(await client.studioLook(projectId, Math.min(STUDIO_LOOK_WAIT_MAX_SECONDS, wait / 1000), again));
    while ('view' in r && r.view?.state === 'looking' && Date.now() < until) {
      await new Promise((go) => setTimeout(go, Math.min(POLL_MS, Math.max(0, until - Date.now()))));
      r = viewIn(await client.studio(projectId));
    }
    return r;
  };
  let got = viewIn(await client.studio(projectId));
  if ('backend' in got) return got;
  if (got.view === null) return action === 'look' ? { said: { ok: true, studio: null, note: NONE } } : { refused: NONE, code: 'studio_unavailable' };
  if (action === 'saved') return savedInStudio(client, projectId, a);
  if (action === 'add') {
    const [name, second] = names!;
    return name === undefined || second !== undefined ? { refused: 'action "add" brings in one asset at a time: assets: ["<its name in Studio>"], as action "saved" lists them' } : addFromStudio(client, projectId, name, a);
  }
  // What is only told or changed goes by the last look, when there was one.
  if (action === 'look' || got.view.state === 'never') got = await look();
  if ('backend' in got) return got;
  let view = got.view!;
  let chosen = names === undefined ? undefined : named(view, names);
  if (typeof chosen === 'string') return { refused: chosen, code: 'not_from_studio' };

  if (action === 'look') {
    const failed = a['again'] === true ? (chosen ?? view.items).filter((x) => x.state === 'failed') : [];
    if (failed.length === 0) return { said: told(view, chosen) };
    const once = await look(failed.map((x) => x.path));
    if ('backend' in once) return once;
    view = once.view!;
    chosen = names === undefined ? undefined : (named(view, names) as readonly StudioAsset[]);
    return { said: told(view, chosen) };
  }
  const yes = named(view, anyway ?? []);
  if (typeof yes === 'string') return { refused: yes, code: 'not_from_studio' };
  if (action === 'update') return update(client, projectId, view, chosen ?? view.items.filter(isOutOfDate), yes);
  if (action === 'settings' || action === 'change') {
    const [one, second] = chosen!;
    if (one === undefined || second !== undefined) return { refused: `action "${action}" is about one asset at a time${second !== undefined ? `; these are ${chosen!.length}: name it by its receipt` : ''}` };
    return action === 'settings' ? settingsOf(client, projectId, one) : changeSettings(client, projectId, one, a, yes.includes(one));
  }
  const kept = viewIn(await client.studioLeave(projectId, chosen!.map((x) => x.path), action === 'keep'));
  return 'backend' in kept ? kept : { said: told(kept.view!, chosen) };
}

async function update(client: BackendClient, projectId: string, view: StudioView, chosen: readonly StudioAsset[], yes: readonly StudioAsset[]): Promise<StudioToolAnswer> {
  if (chosen.length === 0) return { said: { ok: true, updated: [], note: view.state === 'unavailable' ? (view.message ?? 'Studio could not be asked') : 'Nothing from Studio is out of date.' } };
  const paths = (assets: readonly StudioAsset[]): string[] => assets.map((x) => x.path);
  return updated(() => client.studioUpdate(projectId, paths(chosen), paths(yes)), (path) => view.items.find((x) => x.path === path)?.name ?? path, {
    undo: 'One undo takes all of it back.',
    goOn: 'send the same again with anyway naming these assets, or leave them out of assets.',
  });
}
