/**
 * What Thirdlight Studio makes differently now, or by a recipe changed from
 * here, put in the place of what lies in the project: one click. Everything
 * that uses the asset stays as it is, because the asset stays the same one.
 *
 * The order matters. The new files are fetched and held first; then it is
 * said what would stop working or be replaced, and nothing goes on without a
 * yes to that; only then is Studio told, the files placed all or none, and
 * the assets imported again. All of it is one undo step. An asset that cannot
 * take its new file gets its old one back.
 */
import type { StudioConcern, StudioFileSide, StudioKeep, StudioRecipe, StudioUpdateReport } from '@thirdlight/protocol';
import { mapLimited } from '@thirdlight/shared';
import { kitSteps, lostNameLine, lostNames, receiptFilePath, SETUP_SUFFIX, takenBack, writeReceipt, type PlacedFile, type WorkspaceService } from '@thirdlight/workspace';
import { sha256HexNative } from '@thirdlight/workspace/import-files';

import type { AssetFileCheck, FilesAtWork } from './asset-files';
import type { AssetImport } from './asset-import';
import { recordedFile, type RecordWithFile, type UpdateOutcome } from './asset-update';
import type { FolderImport } from './folder-import';
import type { OrderedAsset, StudioAnswer, StudioClient, StudioRefusal, StudioRow } from './studio-client';
import { allCompared, type StudioLooks } from './studio-looks';
import { NOT_SET_UP, type StudioRecipes } from './studio-recipes';
import type { UpdateUndos } from './studio-undo';

/** Files fetched side by side. */
const FETCHED_AT_ONCE = 4;
/** How often Studio is asked whether what was approved is ready. */
const POLL_MS = 1_000;
/** Making one asset again takes minutes at most; it was made a moment ago in any case. */
const READY_WAIT_MS = 10 * 60_000;

export interface StudioUpdateDeps {
  readonly service: WorkspaceService;
  readonly imports: Pick<AssetImport, 'run'>;
  readonly assetFiles: Pick<AssetFileCheck, 'withFiles'>;
  readonly folderImport: Pick<FolderImport, 'importFiles'>;
  readonly looks: StudioLooks;
  readonly recipes: Pick<StudioRecipes, 'make' | 'sharedWith'>;
  readonly undos: UpdateUndos;
  readonly client: () => StudioClient | null;
  readonly nowMs: () => number;
}

export interface StudioUpdateRequest {
  /** The receipts whose assets are to be updated. */
  readonly paths: readonly string[];
  /** The ones a person said yes to, knowing what `confirm` said of them. */
  readonly anyway?: readonly string[];
}

/** One asset by a recipe that was changed from here. */
export interface StudioChangeRequest {
  readonly path: string;
  readonly recipe: StudioRecipe;
  /** The version of what it is saved as in Studio that was changed (null: it is not saved there). */
  readonly version: number | null;
  /** Whose the change is, which has to be said when other games use what it is saved as. */
  readonly keep?: StudioKeep;
  /** A person said yes, knowing what `confirm` said. */
  readonly anyway?: boolean;
}

/** One delivery on its way into the project. */
interface Delivery {
  readonly row: StudioRow;
  readonly files: readonly PlacedFile[];
  /** The project's assets its files are. */
  readonly assetIds: readonly string[];
  /** Set-up files that change: the new text, and what is there now. */
  readonly setups: readonly { readonly path: string; readonly had: string | null; readonly text: string }[];
  readonly notes: string[];
}

type Version = RecordWithFile['versions'][number] & { readonly sourceDigest?: string };
type Content = { readonly assets?: readonly (Omit<RecordWithFile, 'versions'> & { readonly kind: string; readonly versions: readonly Version[]; readonly extractTextures?: boolean })[] } | null;

export function createStudioUpdate(deps: StudioUpdateDeps) {
  const { service, imports, looks, recipes } = deps;
  const pause = (): Promise<void> => new Promise((go) => setTimeout(go, POLL_MS));

  const project = (projectId: string): { content: Content; scenes: readonly unknown[] } => {
    const captured = service.readCapturedV3(projectId);
    return captured.ok ? { content: captured.read.content as Content, scenes: captured.read.scenes ?? [] } : { content: null, scenes: [] };
  };

  /** Fetch an asset's new files, held here until they are placed (null: they are all here). */
  async function fetchFiles(projectId: string, c: StudioClient, row: StudioRow): Promise<StudioRefusal | null> {
    const newer = row.files.filter((f) => f.after !== null && f.after.sha256 !== f.before?.sha256);
    const held = await imports.run(projectId, 'heldFiles', { digests: newer.map((f) => f.after!.sha256) });
    const fresh = newer.filter((f) => !held.ok || !held.held.includes(f.after!.sha256));
    const answers = await mapLimited(fresh, FETCHED_AT_ONCE, async ({ name, after }): Promise<StudioRefusal | null> => {
      const got = await c.file(after!.sha256, name);
      if (!got.ok) return got;
      const kept = await imports.run(projectId, 'holdFetched', { bytes: got.value, digest: after!.sha256 }, { holds: got.value.length });
      return kept.ok ? null : { ok: false, code: 'studio_damaged', message: `${name} did not arrive whole: ${kept.message}` };
    });
    return answers.find((a) => a !== null) ?? null;
  }

  /** The same; what Studio keeps no longer (it does for a day) is made there once more. */
  async function fetchRow(projectId: string, c: StudioClient, row: StudioRow): Promise<StudioRow | StudioRefusal> {
    const failed = await fetchFiles(projectId, c, row);
    if (failed === null) return row;
    if (failed.code !== 'studio_refused') return failed;
    const mine = (r: StudioRow): boolean => r.path === row.path;
    const again = await looks.until(projectId, c, await c.compare(looks.nameOf(projectId), [row.path]), (g) => allCompared(g.rows.filter(mine)));
    if (!again.ok) return again;
    const now = again.value.rows.find(mine);
    if (now?.state !== 'changed') return { ok: false, code: 'studio_refused', message: now?.error ?? 'Thirdlight Studio has nothing newer for it any more' };
    return (await fetchFiles(projectId, c, now)) ?? now;
  }

  /** What a person should know before this asset's new files take the place of the old ones. */
  async function concernsOf(projectId: string, row: StudioRow, byFile: ReadonlyMap<string, readonly string[]>): Promise<string[]> {
    const changing = row.files.filter((f) => f.before !== null && f.after !== null && f.after.sha256 !== f.before.sha256);
    const lines = changing.filter((f) => row.edited.includes(f.name)).map((f) => `${f.name} was changed in this project after Studio delivered it: the update puts Studio's version in its place.`);
    const { content, scenes } = project(projectId);
    for (const f of changing) {
      const path = receiptFilePath(row.path, f.name);
      const assetIds = byFile.get(path) ?? [];
      if (assetIds.length === 0 || !/\.glb$/i.test(path)) continue;
      const [had, has] = await Promise.all([imports.run(projectId, 'modelNames', { path }), imports.run(projectId, 'modelNames', { held: f.after!.sha256 })]);
      if (!had.ok || !has.ok || had.names === null || has.names === null) continue;
      for (const id of assetIds) lines.push(...lostNames(content, scenes, id, had.names, has.names).map((n) => `The new version no longer has ${lostNameLine(n)}.`));
    }
    return lines;
  }

  /** Say yes to Studio, and take what the new receipts say. */
  async function order(projectId: string, c: StudioClient, paths: readonly string[]): Promise<StudioAnswer<ReadonlyMap<string, OrderedAsset>>> {
    const name = looks.nameOf(projectId);
    const decided = await c.decide(name, paths, 'update');
    if (!decided.ok) return decided;
    for (const since = deps.nowMs(); ; await pause()) {
      const r = await c.order(name);
      if (!r.ok) return r;
      const ready = new Map(r.value.ready.map((o) => [o.path, o]));
      if (r.value.preparing === 0 || paths.every((p) => ready.has(p))) return { ok: true, value: ready };
      if (deps.nowMs() - since > READY_WAIT_MS) return { ok: false, code: 'studio_unavailable', message: 'Thirdlight Studio did not get the update ready in time' };
    }
  }

  /** How a delivery goes into the project: each file over the one that was there, and the receipt that says what they are. */
  async function deliveryOf(projectId: string, row: StudioRow, o: OrderedAsset, byFile: ReadonlyMap<string, readonly string[]>): Promise<Delivery | string> {
    const receipt = looks.of(projectId).receipts.get(row.path);
    if (receipt === undefined) return 'its receipt is no longer there';
    const shown = new Map(row.files.map((f) => [f.name, f.after ?? f.before]));
    if (o.files.some((f) => shown.get(f.name)?.sha256 !== f.sha256)) return 'Studio made it once more meanwhile: look again';
    const at = (name: string): string => receiptFilePath(row.path, name);
    const had = (name: string): StudioFileSide | null => o.disk[name] ?? null;
    // A file of it that somebody took out of the project stays out, unless an asset still waits for it.
    const wanted = o.files.filter((f) => had(f.name) !== null || o.disk[f.name] === undefined || byFile.has(at(f.name)));
    const files = wanted.map((f): PlacedFile => ({ path: at(f.name), had: had(f.name)?.sha256 ?? null, want: f.sha256 })).filter((f) => f.had !== f.want);
    const bytes = new TextEncoder().encode(writeReceipt(o.about, o.files, new Date(deps.nowMs())));
    const digest = sha256HexNative(bytes);
    const held = await imports.run(projectId, 'holdFetched', { bytes, digest });
    if (!held.ok) return held.message;
    // Studio's own connector, watching this game, may have been quicker: its files are the same, and its receipt says so.
    const now = service.gameFileDigest(projectId, row.path);
    const written = now !== null && now !== receipt.digest && files.every((f) => service.gameFileDigest(projectId, f.path) === f.want);
    const notes = Object.entries(o.disk).filter(([name, side]) => side !== null && !o.files.some((f) => f.name === name)).map(([name]) => `${name} is no longer part of it and was left where it is.`);
    const setups = files.filter((f) => f.path.endsWith(SETUP_SUFFIX)).flatMap((f) => {
      const setup = service.readHeldBytes(projectId, f.want!);
      return setup === null ? [] : [{ path: f.path, had: f.had, text: new TextDecoder().decode(setup) }];
    });
    return { row, files: [...files, { path: row.path, had: receipt.digest, want: written ? now : digest }], assetIds: files.flatMap((f) => byFile.get(f.path) ?? []), setups, notes };
  }

  /** What a delivery's set-up file asks of the project's own records (a building kit's), and what it leaves to a person. */
  function followSetup(projectId: string, d: Delivery, files: FilesAtWork): void {
    for (const { path, had, text } of d.setups) {
      const before = had === null ? null : service.readHeldBytes(projectId, had);
      const byFile = looks.assetsByFile(projectId);
      const stems = new Map(d.row.files.flatMap((f) => (byFile.get(receiptFilePath(d.row.path, f.name)) ?? []).slice(0, 1).map((id) => [f.name.replace(/\.[^.]+$/, ''), id])));
      const { content } = project(projectId);
      const digestOf = (assetId: string): string | undefined => {
        const a = content?.assets?.find((x) => x.assetId === assetId);
        return a?.versions.find((v) => v.version === a.currentVersion)?.sourceDigest;
      };
      const steps = kitSteps(path.slice(path.lastIndexOf('/') + 1), before === null ? null : new TextDecoder().decode(before), text, { content, assetOf: (stem) => stems.get(stem), digestOf });
      if (steps === null) {
        if (d.assetIds.length > 0) d.notes.push('How it is set up (its lights, its collision) changed too. What is placed already keeps its own.');
        continue;
      }
      d.notes.push(...steps.notes);
      for (const { op, args } of steps.commands) {
        const r = files.run(op, args);
        if (!r.ok && r.code !== 'no_change') d.notes.push(`Part of the kit's set-up could not be brought up to date: ${r.message}`);
      }
    }
  }

  /** Put the deliveries in place and bring the project in step; the ones that could not go in are back as they were. Answers whether an undo takes it back. */
  async function write(projectId: string, rows: readonly StudioRow[], ready: ReadonlyMap<string, OrderedAsset>, report: Outcome): Promise<boolean> {
    return deps.assetFiles.withFiles(projectId, async (files) => {
      const byFile = looks.assetsByFile(projectId);
      const placed: Delivery[] = [];
      for (const row of rows) {
        const o = ready.get(row.path);
        const d = o === undefined ? 'Studio did not hand it out: look again' : await deliveryOf(projectId, row, o, byFile);
        const put = typeof d === 'string' ? { ok: false as const, message: d } : await imports.run(projectId, 'placeFiles', { files: d.files });
        if (put.ok) placed.push(d as Delivery);
        else report.refused.push({ path: row.path, why: put.message });
      }
      const assetIds = placed.flatMap((d) => d.assetIds);
      const none: UpdateOutcome = { moved: [], reimported: [], rebuilt: [], failed: [], extracted: [] };
      const outcome = assetIds.length === 0 ? none : await files.update(assetIds, placed.map((d) => d.assetIds));
      const taken = new Set(outcome.reimported.map((r) => r.assetId));
      /** What no command's undo takes back: every file that is not the file of an asset. */
      const rest: PlacedFile[] = [];
      for (const d of placed) {
        const failed = outcome.failed.filter((f) => d.assetIds.includes(f.assetId));
        const refused = failed.find((f) => !taken.has(f.assetId));
        if (refused !== undefined) {
          await imports.run(projectId, 'placeFiles', { files: takenBack(d.files) });
          report.refused.push({ path: d.row.path, why: refused.message });
          continue;
        }
        d.notes.push(...failed.map((f) => `${f.message}.`));
        const news = d.files.filter((f) => f.had === null && f.path !== d.row.path && !byFile.has(f.path) && !/\.json$/i.test(f.path)).map((f) => f.path);
        // Only the project of somebody who uses the asset takes in what is new about it.
        if (news.length > 0 && d.assetIds.length > 0) {
          // Pictures are taken out of a new model, or left in it, as with the models it comes with.
          const inside = project(projectId).content?.assets?.some((a) => d.assetIds.includes(a.assetId) && a.kind === 'model' && a.extractTextures !== true) === true;
          d.notes.push(...(await deps.folderImport.importFiles(projectId, news, inside ? { extractTextures: false } : {}, files.run)));
        }
        followSetup(projectId, d, files);
        rest.push(...d.files.filter((f) => !byFile.has(f.path)));
        report.updated.push({ path: d.row.path, assetIds: d.assetIds, notes: d.notes });
      }
      const [first] = files.ran;
      if (first !== undefined) deps.undos.add(projectId, first, rest);
      return first !== undefined;
    });
  }

  /** What became of each asset on the way. */
  interface Outcome {
    readonly updated: StudioUpdateReport['updated'][number][];
    readonly refused: StudioUpdateReport['refused'][number][];
  }
  const answer = (projectId: string, { updated, refused }: Outcome, more: Partial<Pick<StudioUpdateReport, 'confirm' | 'sharedWith' | 'undo'>> = {}): StudioAnswer<StudioUpdateReport> => ({
    ok: true,
    value: { updated, refused, confirm: [], undo: false, revision: service.undoHistory(projectId)?.revision ?? 0, ...more },
  });

  /** Put these in the project: first what a person should know, then (`ready`) what Studio hands out for them, then the files. */
  async function bring(projectId: string, rows: readonly StudioRow[], anyway: ReadonlySet<string>, outcome: Outcome, ready: () => Promise<StudioAnswer<ReadonlyMap<string, OrderedAsset>>>): Promise<StudioAnswer<StudioUpdateReport>> {
    const byFile = looks.assetsByFile(projectId);
    const confirm: StudioConcern[] = [];
    for (const row of rows) {
      const lines = anyway.has(row.path) ? [] : await concernsOf(projectId, row, byFile);
      if (lines.length > 0) confirm.push({ path: row.path, lines });
    }
    if (confirm.length > 0 || rows.length === 0) return answer(projectId, outcome, { confirm });
    // What is there now is held before anybody may replace it: an undo puts it back.
    const there = rows.flatMap((r) => [r.path, ...r.files.flatMap((f) => (f.before !== null && f.after !== null ? [receiptFilePath(r.path, f.name)] : []))]);
    const kept = await imports.run(projectId, 'holdFiles', { paths: there });
    if (!kept.ok) return { ok: false, code: 'studio_refused', message: kept.message };
    const handed = await ready();
    if (!handed.ok) return handed;
    const undo = await write(projectId, rows, handed.value, outcome);
    return answer(projectId, outcome, { undo });
  }

  async function run(projectId: string, c: StudioClient, paths: readonly string[], anyway: ReadonlySet<string>): Promise<StudioAnswer<StudioUpdateReport>> {
    const outcome: Outcome = { updated: [], refused: [] };
    // The files as they are this moment, and Studio's word on them.
    const first = await looks.report(projectId, c);
    const game = first === null ? null : await looks.until(projectId, c, first, (g) => allCompared(g.rows.filter((r) => paths.includes(r.path))));
    if (game?.ok === false) return game;
    const rows: StudioRow[] = [];
    for (const path of paths) {
      const row = game?.value.rows.find((r) => r.path === path);
      if (row?.state !== 'changed') {
        outcome.refused.push({ path, why: row === undefined ? 'nothing of Thirdlight Studio lies there' : (row.error ?? (row.state === 'gone' ? row.why.join('; ') : 'it is as Thirdlight Studio makes it now')) });
        continue;
      }
      const here = await fetchRow(projectId, c, row);
      if (!('ok' in here)) rows.push(here);
      else if (here.code === 'studio_unavailable') return here;
      else outcome.refused.push({ path, why: here.message });
    }
    const before = outcome.refused.length;
    const r = await bring(projectId, rows, anyway, outcome, () => order(projectId, c, rows.map((x) => x.path)));
    // Said in Studio too, where the approval would otherwise wait for somebody to write it.
    const why = Object.fromEntries(outcome.refused.slice(before).map((x) => [x.path, x.why]));
    if (Object.keys(why).length > 0) await c.refused(looks.nameOf(projectId), why);
    return r;
  }

  /** The asset by a changed recipe, over the one in the project; the recipe is saved in Studio first, unless only this game is to have it. */
  async function change(projectId: string, c: StudioClient, { path, recipe, version, keep, anyway }: StudioChangeRequest): Promise<StudioAnswer<StudioUpdateReport>> {
    const outcome: Outcome = { updated: [], refused: [] };
    // The files as they are this moment: what Studio thinks of them does not matter here.
    const game = await looks.report(projectId, c);
    if (game?.ok === false) return game;
    const row = game?.value.rows.find((r) => r.path === path);
    if (row === undefined) return { ok: false, code: 'studio_refused', message: 'nothing of Thirdlight Studio lies there' };
    if (keep === undefined && version !== null) {
      const others = await recipes.sharedWith(projectId, recipe.name);
      if (!others.ok) return others;
      if (others.value.length > 0) return answer(projectId, outcome, { sharedWith: others.value });
    }
    const made = await recipes.make(projectId, path, recipe);
    if (!made.ok) return made;
    const { files, about } = made.value;
    for (const f of files) {
      const kept = await imports.run(projectId, 'holdFetched', { bytes: f.content, digest: f.sha256 }, { holds: f.bytes });
      if (!kept.ok) return { ok: false, code: 'studio_damaged', message: `${f.name} could not be kept: ${kept.message}` };
    }
    const listed = files.map(({ name, sha256, bytes }) => ({ name, sha256, bytes }));
    const [was, is] = [new Map(row.files.map((f) => [f.name, f.before])), new Map(listed.map((f) => [f.name, { sha256: f.sha256, bytes: f.bytes }]))];
    const changed: StudioRow = { ...row, files: [...new Set([...was.keys(), ...is.keys()])].map((name) => ({ name, before: was.get(name) ?? null, after: is.get(name) ?? null })) };
    return bring(projectId, [changed], new Set(anyway === true ? [path] : []), outcome, async () => {
      const saved = keep === 'game' || version === null ? null : await c.save(recipe, version);
      if (saved?.ok === false) return saved;
      const said = { ...about, saved_as: saved === null ? null : `${recipe.name}@${saved.value.version}` };
      return { ok: true, value: new Map([[path, { path, disk: Object.fromEntries(was), files: listed, about: said }]]) };
    });
  }

  /** Do something about these assets, each marked as being updated meanwhile, and look again afterwards; the ones already under way are said. */
  async function working(projectId: string, paths: readonly string[], work: (c: StudioClient, mine: readonly string[]) => Promise<StudioAnswer<StudioUpdateReport>>): Promise<StudioAnswer<StudioUpdateReport>> {
    const c = deps.client();
    if (c === null) return NOT_SET_UP;
    const { updating } = looks.of(projectId);
    const mine = [...new Set(paths)].filter((p) => !updating.has(p));
    for (const p of mine) updating.add(p);
    looks.tell(projectId);
    try {
      const r = await work(c, mine);
      if (!r.ok) return r;
      const busy = paths.filter((p) => !mine.includes(p)).map((path) => ({ path, why: 'it is being updated already' }));
      if (r.value.updated.length > 0) await looks.done(projectId, r.value.updated.map((u) => u.path));
      return busy.length === 0 ? r : { ok: true, value: { ...r.value, refused: [...r.value.refused, ...busy] } };
    } finally {
      for (const p of mine) updating.delete(p);
      looks.tell(projectId);
      void looks.look(projectId);
    }
  }

  return {
    /** Bring these assets up to date; answers what became of each, or what needs a yes first. */
    update: (projectId: string, { paths, anyway = [] }: StudioUpdateRequest): Promise<StudioAnswer<StudioUpdateReport>> => working(projectId, paths, (c, mine) => run(projectId, c, mine, new Set(anyway))),
    /** Make one asset by a changed recipe and put it in the place of the one that is there. */
    change: (projectId: string, request: StudioChangeRequest): Promise<StudioAnswer<StudioUpdateReport>> =>
      working(projectId, [request.path], (c, mine) => (mine.length === 0 ? Promise.resolve(answer(projectId, { updated: [], refused: [] })) : change(projectId, c, request))),
  };
}
export type StudioUpdate = ReturnType<typeof createStudioUpdate>;
