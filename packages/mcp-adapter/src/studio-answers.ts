/** What the parts of `tl_studio` answer, and what an agent is told of an update. */
import type { StudioUpdateReport } from '@thirdlight/protocol';
import { isPlainObject } from '@thirdlight/shared';

import { isAborted, type BackendResponse } from './backend-client';
import { cutLists } from './short-lists';

/** What the tool answers: its own words, the backend's refusal as it came, or a refusal of its own. */
export type StudioToolAnswer = { readonly said: Record<string, unknown> } | { readonly backend: BackendResponse } | { readonly refused: string; readonly code?: string };

/** The words that depend on what was asked for. */
export interface UpdateWords {
  /** How it is taken back, when it is in the project. */
  readonly undo: string;
  /** What else is said of it then. */
  readonly more?: string;
  /** How to go on after a yes to what would happen. */
  readonly goOn: string;
}

/** Send an update and tell what became of it. `nameOf`: an asset's name by its receipt. */
export async function updated(send: () => Promise<BackendResponse>, nameOf: (path: string) => string, words: UpdateWords): Promise<StudioToolAnswer> {
  let r: BackendResponse;
  try {
    r = await send();
  } catch (e) {
    if (!isAborted(e)) throw e;
    return { refused: 'the backend is still working on this, and goes on with it: action "look" says when they are up to date', code: 'still_working' };
  }
  if (!isPlainObject(r.body) || r.body['ok'] !== true) return { backend: r };
  const { updated: done, refused, confirm, revision, undo, sharedWith = [] } = r.body['update'] as StudioUpdateReport;
  return {
    said: cutLists({
      ok: true,
      updated: done.map((u) => ({ name: nameOf(u.path), assetIds: u.assetIds, ...(u.notes.length > 0 ? { notes: u.notes } : {}) })),
      ...(refused.length > 0 ? { stayed: refused.map((x) => ({ name: nameOf(x.path), why: x.why })) } : {}),
      ...(confirm.length > 0 ? { confirm: confirm.map((c) => ({ name: nameOf(c.path), wouldHappen: c.lines })) } : {}),
      ...(sharedWith.length > 0 ? { otherGames: sharedWith } : {}),
      revision,
      nextExpectedRevision: revision,
      note:
        sharedWith.length > 0
          ? 'Nothing was changed yet: other games use this asset too. Ask the person whose the change is, then send the same again with whose: "every_game" (Studio saves it, and theirs are out of date then) or "this_project" (it gets settings of its own here).'
          : confirm.length > 0
            ? `Nothing was changed yet. Tell the person what would happen; with their yes, ${words.goOn}`
            : done.length > 0
              ? `${undo ? words.undo : 'The files are the same as before, or no asset is made from them: nothing in the project itself changed, and an undo would take back something else.'}${words.more ?? ''}`
              : 'Nothing was changed.',
    }) as Record<string, unknown>,
  };
}
