/**
 * `tl_studio`: what of a project came from Thirdlight Studio, for an agent.
 * The backend's Studio routes do the work, the same ones the editor uses;
 * here an asset may be named by its id, its name in Studio or its receipt,
 * a look is waited for, and the answer is short enough to read: how many
 * stand how, and only those that need something.
 */
import { STUDIO_LOOK_WAIT_MAX_SECONDS, isOutOfDate, type StudioAsset, type StudioUpdateReport, type StudioView } from '@thirdlight/protocol';
import { isPlainObject } from '@thirdlight/shared';

import { isAborted, type BackendClient, type BackendResponse } from './backend-client';
import { cutLists } from './short-lists';

export const STUDIO_ACTIONS = ['look', 'update', 'keep', 'offer'] as const;
type StudioAction = (typeof STUDIO_ACTIONS)[number];

/** How long a look is waited for by default, at most, and how often it is asked for. */
export const STUDIO_LOOK_WAIT_MS = 2 * 60_000;
export const STUDIO_LOOK_WAIT_MAX_MS = 60 * 60_000;
const POLL_MS = 2_000;

const NONE = 'No Thirdlight Studio is set up on this server, and everything of the engine works without one. The owner sets its address in the editor (File → Thirdlight Studio…).';

/** What the tool answers: its own words, the backend's refusal as it came, or a refusal of its own. */
export type StudioToolAnswer = { readonly said: Record<string, unknown> } | { readonly backend: BackendResponse } | { readonly refused: string; readonly code?: string };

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
  if (anyway !== undefined && action !== 'update') return { refused: 'anyway goes with action "update"' };
  if (names === undefined && (action === 'keep' || action === 'offer')) return { refused: `action "${action}" needs assets` };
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
  if (action === 'update') return update(client, projectId, view, chosen ?? view.items.filter(isOutOfDate), anyway);
  const kept = viewIn(await client.studioLeave(projectId, chosen!.map((x) => x.path), action === 'keep'));
  return 'backend' in kept ? kept : { said: told(kept.view!, chosen) };
}

async function update(client: BackendClient, projectId: string, view: StudioView, chosen: readonly StudioAsset[], anyway: readonly string[] | undefined): Promise<StudioToolAnswer> {
  if (chosen.length === 0) return { said: { ok: true, updated: [], note: view.state === 'unavailable' ? (view.message ?? 'Studio could not be asked') : 'Nothing from Studio is out of date.' } };
  const yes = named(view, anyway ?? []);
  if (typeof yes === 'string') return { refused: yes, code: 'not_from_studio' };
  let r: BackendResponse;
  try {
    r = await client.studioUpdate(projectId, chosen.map((x) => x.path), yes.map((x) => x.path));
  } catch (e) {
    if (!isAborted(e)) throw e;
    return { refused: 'the backend is still working on this update, and goes on with it: action "look" says when they are up to date', code: 'still_working' };
  }
  if (!isPlainObject(r.body) || r.body['ok'] !== true) return { backend: r };
  const { updated, refused, confirm, revision } = r.body['update'] as StudioUpdateReport;
  const name = (path: string): string => view.items.find((x) => x.path === path)?.name ?? path;
  return {
    said: cutLists({
      ok: true,
      updated: updated.map((u) => ({ name: name(u.path), assetIds: u.assetIds, ...(u.notes.length > 0 ? { notes: u.notes } : {}) })),
      ...(refused.length > 0 ? { stayed: refused.map((x) => ({ name: name(x.path), why: x.why })) } : {}),
      ...(confirm.length > 0 ? { confirm: confirm.map((c) => ({ name: name(c.path), wouldHappen: c.lines })) } : {}),
      revision,
      nextExpectedRevision: revision,
      note: confirm.length > 0 ? 'Nothing was updated yet. Tell the person what would happen; with their yes, send the same again with anyway naming these assets, or leave them out of assets.' : updated.length > 0 ? 'One undo takes all of it back.' : 'Nothing was updated.',
    }) as Record<string, unknown>,
  };
}
