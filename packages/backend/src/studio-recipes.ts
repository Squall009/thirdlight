/**
 * What an asset from Thirdlight Studio is made by, changed from here: the
 * settings of its sort with the values it has, its rough shape at once while
 * one of them moves, and the finished asset by the changed recipe. Nothing of
 * it touches the project or what is saved in Studio; bringing it in does
 * (`studio-update.ts`).
 *
 * The recipe an editor or an agent works on is theirs until then: each request
 * brings it along, so two of them never get in each other's way.
 */
import type { StudioFileSide, StudioMade, StudioOpened, StudioRecipe } from '@thirdlight/protocol';
import { isPlainObject, mapLimited } from '@thirdlight/shared';
import { piecesInUse, receiptFilePath, type FoundReceipt, type WorkspaceService } from '@thirdlight/workspace';
import { joinShapes, type RoughShape } from '@thirdlight/workspace/import-files';

import type { AssetImport } from './asset-import';
import { asWritten, filedUnder, type SavedRecipe, type StudioAnswer, type StudioClient, type StudioRefusal, type StudioSort, type StudioWanted } from './studio-client';
import { hasSettings, type StudioLooks } from './studio-looks';

/** Studio's catalogue is a big page, and the same one until Studio itself is updated. */
const SORTS_KEPT_MS = 10 * 60_000;
/** Pieces drawn side by side: Studio works out each on one core. */
const DRAWN_AT_ONCE = 3;
/** Finished assets of a project kept until one is taken (a person's and an agent's, and the one under way), and for how long after the last use. */
const MADE_KEPT = 3;
const MADE_KEPT_MS = 10 * 60_000;

/** A finished asset as Studio handed it out. */
export interface MadeAsset {
  readonly files: readonly (StudioFileSide & { readonly name: string; readonly content: Uint8Array })[];
  /** What a receipt says of it besides its files, each number as Studio wrote it. */
  readonly about: Readonly<Record<string, unknown>>;
  readonly told: StudioMade;
}

/** One that is kept, or still being made (null). */
interface Made {
  readonly key: string;
  readonly work: Promise<StudioAnswer<MadeAsset>>;
  asset: MadeAsset | null;
  at: number;
}

export interface StudioRecipesDeps {
  readonly service: Pick<WorkspaceService, 'readCapturedV3'>;
  readonly imports: Pick<AssetImport, 'run'>;
  readonly looks: Pick<StudioLooks, 'receiptAt' | 'assetsByFile' | 'nameOf' | 'gameDir'>;
  readonly client: () => StudioClient | null;
  readonly nowMs: () => number;
}

const refused = (message: string): StudioRefusal => ({ ok: false, code: 'studio_refused', message });
export const NOT_SET_UP: StudioRefusal = { ok: false, code: 'studio_unavailable', message: 'no Thirdlight Studio is set up on this server' };

/** What an asset of the project is made by now. */
interface Newest {
  readonly recipe: object;
  readonly saved: StudioOpened['saved'];
  /** The game in Studio it is made for. */
  readonly project: string | null;
  /** The project's file of its model, as its receipt names it. */
  readonly model: string | null;
}

/** What a receipt says its asset is saved as in Studio. */
export function savedAs(receipt: FoundReceipt['receipt']): { name: string; version: number } | null {
  const m = typeof receipt['saved_as'] === 'string' ? /^(.+)@(\d+)$/.exec(receipt['saved_as']) : null;
  return m === null ? null : { name: m[1]!, version: Number(m[2]) };
}

/** The game in Studio an asset is made for, whose style is laid over it: what its receipt says, else where its recipe is filed. */
function projectOf(receipt: FoundReceipt['receipt'], saved: SavedRecipe | null): string | null {
  return filedUnder(receipt['project']) ?? filedUnder(saved?.project);
}

/** The triangles of each piece close up, out of a report that lists them by level. */
function trianglesOf(told: unknown): Record<string, number> {
  const closest = (v: unknown): number | null => (Array.isArray(v) && typeof v[0] === 'number' ? v[0] : null);
  const single = closest(told);
  if (single !== null) return { '': single };
  return isPlainObject(told) ? Object.fromEntries(Object.entries(told).flatMap(([name, v]) => (closest(v) === null ? [] : [[name, closest(v)!]]))) : {};
}

export function createStudioRecipes(deps: StudioRecipesDeps) {
  const { service, imports, looks, client, nowMs } = deps;
  let sorts: { of: StudioClient; at: number; list: readonly StudioSort[] } | null = null;
  /** The finished assets, by project, the newest first; each by what it is made from. */
  const made = new Map<string, Made[]>();
  let sweeping: ReturnType<typeof setTimeout> | null = null;

  /** Studio's catalogue: the one that was read a while ago, unless it lacks one of `wanted` (Studio has been updated since). */
  async function catalogue(c: StudioClient, wanted: Iterable<string>): Promise<StudioAnswer<readonly StudioSort[]>> {
    const known = sorts?.of === c && nowMs() - sorts.at < SORTS_KEPT_MS ? sorts.list : null;
    if (known !== null && [...wanted].every((id) => known.some((k) => k.id === id))) return { ok: true, value: known };
    const r = await c.sorts();
    if (r.ok) sorts = { of: c, at: nowMs(), list: r.value };
    return r;
  }

  async function sortOf(c: StudioClient, id: string): Promise<StudioAnswer<StudioSort>> {
    const r = await catalogue(c, [id]);
    if (!r.ok) return r;
    const sort = r.value.find((k) => k.id === id);
    return sort === undefined ? refused(`Thirdlight Studio has no such sort of asset (${id})`) : { ok: true, value: sort };
  }

  /** What an asset is made by now: the newest version of what it is saved as, else what its receipt says. */
  async function newest(projectId: string, c: StudioClient, path: string): Promise<StudioAnswer<Newest>> {
    const receipt = (await looks.receiptAt(projectId, path))?.receipt;
    if (receipt === undefined) return refused('nothing of Thirdlight Studio lies there');
    const own = receipt['recipe'];
    if (!isPlainObject(own) || !hasSettings(receipt.kind, own['kind'])) return refused('this one is changed in Thirdlight Studio itself');
    const was = savedAs(receipt);
    const r = was === null ? { ok: true as const, value: null } : await c.saved(was.name);
    if (!r.ok) return r;
    // Deleted since, or another thing that was given its name.
    const saved = r.value !== null && r.value.version >= was!.version && r.value.recipe.kind === own['kind'] ? r.value : null;
    const model = receipt.files.find((f) => /\.glb$/i.test(f.name))?.name;
    return {
      ok: true,
      value: { recipe: saved?.recipe ?? own, saved: saved === null ? null : { name: was!.name, version: saved.version }, project: projectOf(receipt, saved), model: model === undefined ? null : receiptFilePath(path, model) },
    };
  }

  /** The same, for a recipe that was changed: it has to be of the same thing still, whose files are named after it. */
  async function changed(projectId: string, c: StudioClient, path: string, recipe: StudioRecipe): Promise<StudioAnswer<Newest>> {
    const now = await newest(projectId, c, path);
    if (!now.ok) return now;
    const { name, kind } = now.value.recipe as Partial<StudioRecipe>;
    return recipe.name === name && recipe.kind === kind ? now : refused(`that recipe is of another asset: this one is "${String(name)}", of the sort "${String(kind)}"`);
  }

  /** An asset with what can be set about it. */
  async function open(projectId: string, path: string): Promise<StudioAnswer<StudioOpened>> {
    const c = client();
    if (c === null) return NOT_SET_UP;
    const now = await newest(projectId, c, path);
    if (!now.ok) return now;
    const checked = await c.check(now.value.recipe);
    if (!checked.ok) return checked;
    const { recipe, pieces } = checked.value;
    const sort = await sortOf(c, recipe.kind);
    if (!sort.ok) return sort;
    const { label, settings, slots, presets } = sort.value;
    // A recipe older than its sort's newest setting has it filled in; one that Studio no longer has is not shown.
    return { ok: true, value: { path, recipe, saved: now.value.saved, label, pack: pieces.some((p) => p !== ''), settings: settings.filter((s) => s.id in recipe.settings), slots: slots.filter((s) => s.id in recipe.materials), presets } };
  }

  /** Which of `pieces` the project shows of a model, in these scenes. */
  function shownIn(projectId: string, model: string | null, scenes: readonly string[], pieces: readonly string[]): readonly string[] {
    const captured = service.readCapturedV3(projectId);
    if (!captured.ok || model === null) return [];
    const inView = (captured.read.scenes ?? []).filter((sc) => scenes.includes((sc as { sceneId: string }).sceneId));
    const used = (looks.assetsByFile(projectId).get(model) ?? []).map((id) => piecesInUse(captured.read.content, inView, id));
    return used.includes(null) ? pieces : pieces.filter((p) => used.some((u) => u!.includes(p)));
  }

  /**
   * The rough shape of an asset by a recipe, as one model file. For `scenes`: a single thing, or those pieces of a pack
   * that are shown there (null: none is), named and standing as in the finished file. Else (null) all of it to be looked
   * at by itself, a pack laid out as Studio shows it.
   */
  async function shape(projectId: string, path: string, recipe: StudioRecipe, scenes: readonly string[] | null): Promise<StudioAnswer<Uint8Array | null>> {
    const c = client();
    if (c === null) return NOT_SET_UP;
    const [now, checked] = await Promise.all([changed(projectId, c, path, recipe), c.check(recipe)]);
    if (!now.ok) return now;
    if (!checked.ok) return checked;
    const { project, model } = now.value;
    const pieces = checked.value.pieces.filter((p) => p !== '');
    if (scenes === null && pieces.length > 0) return c.draft(recipe, project, null);
    const wanted = pieces.length === 0 ? [null] : shownIn(projectId, model, scenes ?? [], pieces);
    if (wanted.length === 0) return { ok: true, value: null };
    const [own, drawn] = await Promise.all([
      model === null ? null : imports.run(projectId, 'piecesOfModel', { path: model }),
      mapLimited(wanted, DRAWN_AT_ONCE, async (piece): Promise<StudioAnswer<RoughShape>> => {
        const r = await c.draft(recipe, project, piece);
        return r.ok ? { ok: true, value: { name: piece ?? recipe.name, glb: r.value } } : r;
      }),
    ]);
    const shapes: RoughShape[] = [];
    for (const d of drawn) if (d.ok) shapes.push(d.value);
    else return d;
    const joined = joinShapes(shapes, Object.fromEntries((own?.ok === true ? own.pieces : []).map((p) => [p.name, p.min[1]])));
    return joined === null ? { ok: false, code: 'studio_damaged', message: 'what Thirdlight Studio drew cannot be read' } : { ok: true, value: joined };
  }

  /** Let go of finished assets nobody came back for. */
  function sweep(): void {
    sweeping = null;
    for (const [projectId, list] of made) {
      const used = list.filter((m) => nowMs() - m.at < MADE_KEPT_MS);
      if (used.length === 0) made.delete(projectId);
      else made.set(projectId, used);
    }
    if (made.size > 0) sweepLater();
  }
  function sweepLater(): void {
    sweeping ??= setTimeout(sweep, MADE_KEPT_MS).unref();
  }

  /** What a receipt will say, from an export's own recipe and report. */
  function aboutOf(recipeText: string, reportText: string, project: string | null): { about: Record<string, unknown>; told: Omit<StudioMade, 'files'> } | null {
    try {
      const report: unknown = JSON.parse(reportText);
      const [recipe, said] = [asWritten(recipeText), asWritten(reportText)];
      if (!isPlainObject(report) || !isPlainObject(said) || typeof report['name'] !== 'string') return null;
      const checks = Array.isArray(report['checks']) ? report['checks'].filter(isPlainObject) : [];
      return {
        about: { kind: 'asset', name: report['name'], project, saved_as: said['saved_as'] ?? null, made_with: said['made_with'] ?? null, recipe, style: said['style'] ?? null, graphs: said['graphs'] ?? null, engine: said['engine'] ?? null },
        told: { triangles: trianglesOf(report['triangles']), warnings: checks.flatMap((x) => (x['ok'] === false && typeof x['name'] === 'string' ? [x['name']] : [])) },
      };
    } catch {
      return null;
    }
  }

  async function makeNow(projectId: string, c: StudioClient, what: StudioWanted, project: string | null): Promise<StudioAnswer<MadeAsset>> {
    const zip = await c.export(what, project);
    if (!zip.ok) return zip;
    const damaged = (why: string): StudioRefusal => ({ ok: false, code: 'studio_damaged', message: `what Thirdlight Studio made did not arrive whole: ${why}` });
    const { length } = zip.value;
    const read = await imports.run(projectId, 'readDelivery', { zip: zip.value }, { holds: 2 * length });
    if (!read.ok) return damaged(read.message);
    const said = aboutOf(read.recipe, read.report, project);
    if (said === null) return damaged('its report cannot be read');
    const files = read.delivered.map(({ name, sha256, bytes }) => ({ name, sha256, bytes: bytes.length, content: bytes }));
    return { ok: true, value: { files, about: said.about, told: { ...said.told, files: files.map(({ name, sha256, bytes }) => ({ name, sha256, bytes })) } } };
  }

  /** The finished asset by a recipe: the one made a moment ago or being made, else made now, which takes Studio seconds. */
  async function make(projectId: string, path: string, recipe: StudioRecipe): Promise<StudioAnswer<MadeAsset>> {
    const c = client();
    if (c === null) return NOT_SET_UP;
    const now = await changed(projectId, c, path, recipe);
    if (!now.ok) return now;
    const { project } = now.value;
    const key = JSON.stringify([c.url, recipe, project]);
    const known = made.get(projectId)?.find((m) => m.key === key);
    const m: Made = known ?? { key, work: makeNow(projectId, c, { recipe }, project), asset: null, at: nowMs() };
    if (known === undefined) made.set(projectId, [m, ...(made.get(projectId) ?? [])].slice(0, MADE_KEPT));
    const r = await m.work;
    if (r.ok) [m.asset, m.at] = [r.value, nowMs()];
    else made.set(projectId, (made.get(projectId) ?? []).filter((x) => x !== m));
    sweepLater();
    return r;
  }

  /** The other games in Studio's list with an asset that is saved as `name`. */
  async function sharedWith(projectId: string, name: string): Promise<StudioAnswer<string[]>> {
    const c = client();
    if (c === null) return NOT_SET_UP;
    const games = await c.games();
    if (!games.ok) return games;
    // This very game may be in the list twice: as Studio's own connector calls it, and as it is called here.
    const others = games.value.filter((g) => g.name !== looks.nameOf(projectId) && g.folder !== looks.gameDir(projectId));
    const rows = await mapLimited(others, DRAWN_AT_ONCE, async (g) => ({ name: g.name, game: await c.game(g.name) }));
    const failed = rows.find((r) => !r.game.ok);
    if (failed?.game.ok === false) return failed.game;
    return { ok: true, value: rows.flatMap((r) => (r.game.ok && r.game.value.rows.some((a) => a.kind === 'asset' && a.opens === name) ? [r.name] : [])) };
  }

  return {
    open,
    shape,
    make,
    sharedWith,
    catalogue,
    /** What is saved under a name, finished for this project's game. */
    makeSaved: (projectId: string, c: StudioClient, name: string): Promise<StudioAnswer<MadeAsset>> => makeNow(projectId, c, { name }, looks.nameOf(projectId)),
    /** A file of a finished asset that was made for a project a moment ago (null: none has it). */
    file: (projectId: string, digest: string): Uint8Array | null => made.get(projectId)?.flatMap((m) => m.asset?.files ?? []).find((f) => f.sha256 === digest)?.content ?? null,
    /** The project is closed, or another Studio is asked from now on. */
    forget: (): void => {
      made.clear();
      sorts = null;
      if (sweeping !== null) clearTimeout(sweeping);
      sweeping = null;
    },
  };
}
export type StudioRecipes = ReturnType<typeof createStudioRecipes>;
