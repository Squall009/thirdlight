/**
 * Thirdlight Studio beside this backend: the owner's asset program, a server
 * of its own. Set up by its address, here (kept in the data root, for every
 * project) or by the server's environment; without one, every answer is
 * "none is set up" and nothing is asked of anybody. Projects open, play and
 * export the same either way: what Studio delivered are files like any other.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { StudioAddReport, StudioMade, StudioOpened, StudioRecipe, StudioSetting, StudioShelf, StudioUpdateReport, StudioView } from '@thirdlight/protocol';
import { isPlainObject } from '@thirdlight/shared';
import type { WorkspaceService } from '@thirdlight/workspace';

import type { AssetFileCheck } from './asset-files';
import type { AssetImport } from './asset-import';
import type { FolderImport } from './folder-import';
import { createStudioAdd, type StudioAddRequest } from './studio-add';
import { createStudioClient, studioAddress, type StudioAnswer, type StudioClient, type StudioRefusal } from './studio-client';
import { createStudioLooks } from './studio-looks';
import { createStudioRecipes, NOT_SET_UP } from './studio-recipes';
import { createUpdateUndos } from './studio-undo';
import { createStudioUpdate, type StudioChangeRequest, type StudioUpdateRequest } from './studio-update';

/** The data root's file with the address set in the editor. */
const SETTING_FILE = '.thirdlight-studio.json';

export interface StudioDeps {
  readonly service: WorkspaceService;
  readonly imports: Pick<AssetImport, 'run'>;
  readonly assetFiles: Pick<AssetFileCheck, 'withFiles'>;
  readonly folderImport: Pick<FolderImport, 'importFiles'>;
  readonly dataRoot: string;
  /** The address the server's environment gives (it wins over the one set in the editor). */
  readonly url?: string;
  readonly sendToProject: (projectId: string, frame: Record<string, unknown>) => void;
  readonly nowMs: () => number;
}

export function createStudio(deps: StudioDeps) {
  const file = join(deps.dataRoot, SETTING_FILE);
  const readSetting = (): string | null => {
    try {
      const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
      return isPlainObject(v) && typeof v['url'] === 'string' ? studioAddress(v['url']) : null;
    } catch {
      return null;
    }
  };
  let client: StudioClient | null = null;
  const use = (url: string | null): void => void (client = url === null ? null : createStudioClient(url));
  use(deps.url ?? readSetting());

  const { service, imports, nowMs } = deps;
  const current = (): StudioClient | null => client;
  const looks = createStudioLooks({ service, imports, client: current, sendToProject: deps.sendToProject, nowMs });
  const recipes = createStudioRecipes({ service, imports, looks, client: current, nowMs });
  const undos = createUpdateUndos(service, (projectId) => void looks.look(projectId));
  const parts = { service, imports, assetFiles: deps.assetFiles, folderImport: deps.folderImport, looks, recipes, undos, client: current, nowMs };
  const { update, change } = createStudioUpdate(parts);
  const { shelf, add } = createStudioAdd(parts);

  const setting = (): StudioSetting => ({ url: client?.url ?? null, fixed: deps.url !== undefined });
  const refusal = (code: StudioRefusal['code'], message: string): StudioRefusal => ({ ok: false, code, message });

  /** Ask Studio something about a project's assets, and take its answer as what is known of them. */
  async function asked(projectId: string, ask: (c: StudioClient, game: string) => ReturnType<StudioClient['game']>): Promise<StudioAnswer<StudioView>> {
    if (client === null) return NOT_SET_UP;
    const r = await ask(client, looks.nameOf(projectId));
    if (!r.ok) return r;
    looks.take(projectId, r.value);
    return { ok: true, value: looks.view(projectId)! };
  }

  return {
    setting,
    /**
     * Set the address (null: none), for every project of this server. One where nothing answers is kept all the same
     * (Studio may be off just now) and `problem` says so; one where something else answers is refused.
     */
    set: async (text: string | null): Promise<StudioAnswer<StudioSetting>> => {
      if (deps.url !== undefined) return refusal('studio_refused', `the address of Thirdlight Studio is set by the server itself (${deps.url})`);
      const url = text === null || text.trim() === '' ? null : studioAddress(text);
      if (url === null && text !== null && text.trim() !== '') return refusal('studio_refused', 'an address looks like http://192.168.1.20:8080');
      const answers = url === null ? null : await createStudioClient(url).health();
      if (answers?.ok === false && answers.code === 'studio_unsupported') return answers;
      if (url === null) rmSync(file, { force: true });
      else {
        writeFileSync(`${file}.tmp`, JSON.stringify({ url }));
        renameSync(`${file}.tmp`, file);
      }
      use(url);
      recipes.forget();
      looks.forget();
      return { ok: true, value: { ...setting(), problem: answers?.ok === false ? answers.message : null } };
    },
    view: (projectId: string): StudioView | null => looks.view(projectId),
    look: looks.look,
    /** The project's files were just checked (it was opened, or its window was come back to): look, when the last time is a while ago. */
    checked: looks.lookIfDue,
    /** Have these made and compared once more (Studio could not make them last time). */
    again: (projectId: string, paths: readonly string[]): Promise<StudioAnswer<StudioView>> => asked(projectId, (c, game) => c.compare(game, paths)).then((r) => (void looks.look(projectId), r)),
    /** Keep these as they are although they are out of date (`leave` false: not any more). */
    leave: (projectId: string, paths: readonly string[], leave: boolean): Promise<StudioAnswer<StudioView>> => asked(projectId, (c, game) => c.decide(game, paths, leave ? 'leave' : null)),
    update: (projectId: string, request: StudioUpdateRequest): Promise<StudioAnswer<StudioUpdateReport>> => update(projectId, request),
    /** An asset with what can be set about it. */
    open: (projectId: string, path: string): Promise<StudioAnswer<StudioOpened>> => recipes.open(projectId, path),
    /** Its rough shape by a changed recipe, at once: what these scenes show of it (null: nothing), or (null) all of it to be looked at by itself. */
    shape: (projectId: string, path: string, recipe: StudioRecipe, scenes: readonly string[] | null): Promise<StudioAnswer<Uint8Array | null>> => recipes.shape(projectId, path, recipe, scenes),
    /** The finished asset by a changed recipe, to be looked at before it is taken. */
    make: async (projectId: string, path: string, recipe: StudioRecipe): Promise<StudioAnswer<StudioMade>> => {
      const r = await recipes.make(projectId, path, recipe);
      return r.ok ? { ok: true, value: r.value.told } : r;
    },
    change: (projectId: string, request: StudioChangeRequest): Promise<StudioAnswer<StudioUpdateReport>> => change(projectId, request),
    /** What is saved in Studio, and what of it the project has already. */
    shelf: (projectId: string): Promise<StudioAnswer<StudioShelf>> => shelf(projectId),
    /** A small picture of something saved there. */
    picture: (name: string): Promise<StudioAnswer<Uint8Array>> => (client === null ? Promise.resolve(NOT_SET_UP) : client.picture(name)),
    /** Bring something saved there into the project, set up as it is meant to be used. */
    add: (projectId: string, request: StudioAddRequest): Promise<StudioAnswer<StudioAddReport>> => add(projectId, request),
    /** A new file of one of the project's assets, to be shown before it is taken (null: no asset here has it). */
    newFile: async (projectId: string, digest: string): Promise<StudioAnswer<Uint8Array> | null> => {
      const made = recipes.file(projectId, digest);
      if (made !== null) return { ok: true, value: made };
      const f = looks.of(projectId).rows.flatMap((r) => r.files).find((x) => x.after?.sha256 === digest);
      return client === null || f === undefined ? null : client.file(digest, f.name);
    },
    /** A command of the project was applied, undone or done again. */
    applied: undos.follow,
  };
}
export type Studio = ReturnType<typeof createStudio>;
