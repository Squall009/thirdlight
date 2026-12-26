/**
 * What of each project's assets came from Thirdlight Studio, and which of it
 * Studio would make differently now. The receipts in the game folder say what
 * was delivered; Studio, told of them, makes again what it has to compare and
 * answers for each. A look is one such round. The editor's file check starts
 * one, so do an update and its undo; the project's editors are told when what
 * there is to say has changed.
 *
 * Nothing here can hold up the project: without a Studio nothing is looked
 * for, a game without receipts asks nothing of it, and one that does not
 * answer is a line in the view.
 */
import { basename } from 'node:path';

import { STUDIO_CHANGED_FRAME, type StudioAsset, type StudioFileSide, type StudioView } from '@thirdlight/protocol';
import { receiptFilePath, type FoundReceipt, type SetupContext, type WorkspaceService } from '@thirdlight/workspace';

import { hashUnread } from './asset-files';
import type { AssetImport } from './asset-import';
import { recordedFile, type RecordWithFile } from './asset-update';
import type { ReportedAsset, StudioAnswer, StudioClient, StudioGame, StudioRow } from './studio-client';

/** Coming back to the editor's window looks again no sooner than this after the last time. */
const LOOK_AGAIN_MS = 30_000;
/** How often Studio is asked whether it is done comparing. */
const POLL_MS = 1_000;
/** One asset may take minutes to make again; a Studio that gets no further for this long is not waited for. */
const STUCK_MS = 15 * 60_000;

/** What is known of one project. */
export interface ProjectLook {
  state: StudioView['state'];
  message: string | null;
  lookedAt: number | null;
  /** The last look started, done or not. */
  askedAt: number | null;
  toCompare: number;
  receipts: ReadonlyMap<string, FoundReceipt>;
  rows: readonly StudioRow[];
  readonly updating: Set<string>;
  current: Promise<void>;
  /** The last look's number: an older one still waiting for Studio gives way. */
  round: number;
  told: string;
}

export interface StudioLooksDeps {
  readonly service: WorkspaceService;
  readonly imports: Pick<AssetImport, 'run'>;
  /** The Studio to ask (null: none is set up). */
  readonly client: () => StudioClient | null;
  readonly sendToProject: (projectId: string, frame: Record<string, unknown>) => void;
  readonly nowMs: () => number;
}

/** More than a model: a building kit is blocks with their rules, a tile sheet is painted. */
const CHANGED_THERE: ReadonlySet<string> = new Set(['kit', 'tileset']);
/** Whether an asset is one whose settings can be changed from a project (the other kinds are changed in Studio). */
export const hasSettings = (kind: string, sort: unknown): boolean => kind === 'asset' && typeof sort === 'string' && !CHANGED_THERE.has(sort);

const settled = (rows: readonly StudioRow[]): boolean => rows.every((r) => r.state !== 'waiting' && r.state !== 'comparing');

/** The name a game goes by in Studio: its folder's, as Studio's own connector spells it, so both speak of the same game. */
export function gameNameOf(folder: string, projectId: string): string {
  const spell = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return spell(basename(folder)) || spell(projectId);
}

export function createStudioLooks(deps: StudioLooksDeps) {
  const { service, imports, client, nowMs } = deps;
  const projects = new Map<string, ProjectLook>();

  const of = (projectId: string): ProjectLook => {
    let p = projects.get(projectId);
    if (p === undefined) projects.set(projectId, (p = { state: 'never', message: null, lookedAt: null, askedAt: null, toCompare: 0, receipts: new Map(), rows: [], updating: new Set(), current: Promise.resolve(), round: 0, told: '' }));
    return p;
  };

  /** The project's assets by the file each is made from. */
  function assetsByFile(projectId: string): Map<string, string[]> {
    const captured = service.readCapturedV3(projectId);
    const assets = captured.ok ? ((captured.read.content as { assets?: readonly RecordWithFile[] } | null)?.assets ?? []) : [];
    const out = new Map<string, string[]>();
    for (const a of assets) {
      const file = recordedFile(a);
      if (file !== undefined) out.set(file, [...(out.get(file) ?? []), a.assetId]);
    }
    return out;
  }

  /** What a delivery's set-up file speaks of, as it is in this project: `names` are its files, beside the receipt at `path`. */
  function namesIn(projectId: string, path: string, names: readonly string[]): Pick<SetupContext, 'content' | 'assetOf' | 'digestOf'> {
    const byFile = assetsByFile(projectId);
    const stems = new Map(names.flatMap((name) => (byFile.get(receiptFilePath(path, name)) ?? []).slice(0, 1).map((id) => [name.replace(/\.[^.]+$/, ''), id])));
    const captured = service.readCapturedV3(projectId);
    const content = captured.ok ? (captured.read.content as { assets?: readonly RecordWithFile[] } | null) : null;
    const digestOf = (assetId: string): string | undefined => {
      const a = content?.assets?.find((x) => x.assetId === assetId);
      return (a?.versions.find((v) => v.version === a.currentVersion) as { sourceDigest?: string } | undefined)?.sourceDigest;
    };
    return { content, assetOf: (stem) => stems.get(stem), digestOf };
  }

  function assetOf(row: StudioRow, byFile: ReadonlyMap<string, readonly string[]>): StudioAsset {
    const files = row.files.map((f) => {
      const at = receiptFilePath(row.path, f.name);
      return { ...f, path: at, assetIds: byFile.get(at) ?? [] };
    });
    const { path, name, kind, sort, state, why, error, edited, missing, opens } = row;
    return { path, name, kind, sort, state, why, error, left: row.decision === 'leave', edited, missing, files, assetIds: files.flatMap((f) => f.assetIds), opens, hasSettings: hasSettings(kind, sort) };
  }

  /** What there is to say of a project (null: no Studio is set up). */
  function view(projectId: string): StudioView | null {
    const url = client()?.url;
    if (url === undefined) return null;
    const p = of(projectId);
    const byFile = p.rows.length > 0 ? assetsByFile(projectId) : new Map<string, string[]>();
    return { url, state: p.state, message: p.message, lookedAt: p.lookedAt, toCompare: p.toCompare, updating: [...p.updating].sort(), items: p.rows.map((r) => assetOf(r, byFile)) };
  }

  /** Tell the project's editors when what the view says is not what they were told of last. */
  function tell(projectId: string): void {
    const p = of(projectId);
    const now = JSON.stringify(view(projectId));
    if (now === p.told) return;
    p.told = now;
    deps.sendToProject(projectId, { type: STUDIO_CHANGED_FRAME });
  }

  /** Take Studio's word on the project's assets. */
  function take(projectId: string, game: StudioGame): void {
    const p = of(projectId);
    p.rows = game.rows;
    p.toCompare = game.toCompare;
    tell(projectId);
  }

  const nameOf = (projectId: string): string => gameNameOf(service.gameDir(projectId) ?? projectId, projectId);

  /** Read the receipts the game folder has now. */
  async function readReceipts(projectId: string): Promise<StudioAnswer<readonly FoundReceipt[]>> {
    const found = await imports.run(projectId, 'findReceipts', {});
    if (!found.ok) return { ok: false, code: 'studio_unavailable', message: `the game folder could not be read: ${found.message}` };
    of(projectId).receipts = new Map(found.receipts.map((r) => [r.path, r]));
    return { ok: true, value: found.receipts };
  }

  /** The receipt that lies there: as it was read last, or now when it was not there or nobody has looked yet. */
  async function receiptAt(projectId: string, path: string): Promise<FoundReceipt | undefined> {
    const known = of(projectId).receipts.get(path);
    if (known === undefined) await readReceipts(projectId);
    return known ?? of(projectId).receipts.get(path);
  }

  /** Tell Studio what the game folder holds now, and take what it says; null: nothing in there is Studio's. */
  async function report(projectId: string, c: StudioClient): Promise<StudioAnswer<StudioGame> | null> {
    const found = await readReceipts(projectId);
    if (!found.ok) return found;
    const receipts = found.value;
    if (receipts.length === 0) return null;
    const files = receipts.map((r) => r.receipt.files.map((f) => receiptFilePath(r.path, f.name)));
    await hashUnread(service, imports, projectId, files.flat());
    const items = receipts.map((r, i): ReportedAsset => {
      const facts = service.gameFileFacts(projectId, files[i]!);
      return { path: r.path, text: r.text, disk: Object.fromEntries(r.receipt.files.map((f, n): [string, StudioFileSide | null] => [f.name, facts[n] == null ? null : { sha256: facts[n].digest, bytes: facts[n].byteLength }])) };
    });
    const game = await c.report(nameOf(projectId), service.gameDir(projectId) ?? '', items);
    if (game.ok) take(projectId, game.value);
    return game;
  }

  /** Wait until Studio has said `enough` (its first answer is `game`), as long as it gets on with it and `wanted`. */
  async function until(projectId: string, c: StudioClient, game: StudioAnswer<StudioGame>, enough: (g: StudioGame) => boolean, wanted: () => boolean = () => true): Promise<StudioAnswer<StudioGame>> {
    let last = '';
    let since = nowMs();
    while (game.ok && !enough(game.value) && wanted()) {
      const states = game.value.rows.map((r) => r.state).join();
      if (states !== last) [last, since] = [states, nowMs()];
      else if (nowMs() - since > STUCK_MS) return { ok: false, code: 'studio_unavailable', message: 'Thirdlight Studio has been making one asset again for a long time and gets no further' };
      await new Promise((go) => setTimeout(go, POLL_MS));
      game = await c.game(nameOf(projectId));
      if (game.ok && wanted()) take(projectId, game.value);
    }
    return game;
  }

  async function round(projectId: string, p: ProjectLook, c: StudioClient, mine: number): Promise<void> {
    const current = (): boolean => p.round === mine && client() === c;
    const first = await report(projectId, c);
    const game = first === null ? null : await until(projectId, c, first, (g) => g.toCompare === 0, current);
    if (!current()) return;
    if (game === null) [p.rows, p.toCompare] = [[], 0];
    if (game?.ok === false) [p.state, p.message] = ['unavailable', game.message];
    else [p.state, p.message, p.lookedAt] = ['ready', null, nowMs()];
    tell(projectId);
  }

  /** Look now; answers when it, or one begun meanwhile, is done. */
  async function look(projectId: string): Promise<void> {
    const c = client();
    if (c === null) return;
    const p = of(projectId);
    const mine = (p.round += 1);
    [p.state, p.message, p.askedAt] = ['looking', null, nowMs()];
    tell(projectId);
    const work = round(projectId, p, c, mine).catch((e: unknown) => {
      if (p.round !== mine) return;
      [p.state, p.message] = ['unavailable', `looking for what is out of date stopped: ${e instanceof Error ? e.message : String(e)}`];
      tell(projectId);
    });
    p.current = work;
    for (let now = p.current; ; now = p.current) {
      await now;
      if (now === p.current) return;
    }
  }

  /** These were just updated: nothing is newer than them until Studio says so again. */
  async function done(projectId: string, paths: readonly string[]): Promise<void> {
    const p = of(projectId);
    await readReceipts(projectId);
    p.rows = p.rows.map((r) => (paths.includes(r.path) ? { ...r, state: 'same', why: [], error: null, edited: [], decision: null, files: r.files.map((f) => ({ ...f, before: f.after ?? f.before, after: null })) } : r));
  }

  return {
    view,
    look,
    done,
    tell,
    take,
    of,
    readReceipts,
    receiptAt,
    assetsByFile,
    namesIn,
    nameOf,
    /** The folder a project's game is in, as Studio is told. */
    gameDir: (projectId: string): string => service.gameDir(projectId) ?? '',
    report,
    until,
    /** Look again when the last time is a while ago (the editor's window was come back to). */
    lookIfDue: (projectId: string): void => {
      if (client() === null) return;
      const p = of(projectId);
      if (p.state !== 'looking' && (p.askedAt === null || nowMs() - p.askedAt >= LOOK_AGAIN_MS)) void look(projectId);
    },
    /** Another Studio (or none) is set up: nothing known holds any more; the projects it was known of are looked at again. */
    forget: (): void => {
      const known = [...projects.keys()];
      projects.clear();
      for (const projectId of known) {
        deps.sendToProject(projectId, { type: STUDIO_CHANGED_FRAME });
        void look(projectId);
      }
    },
  };
}
export type StudioLooks = ReturnType<typeof createStudioLooks>;
export { settled as allCompared };
