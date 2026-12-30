/**
 * The project's one undo: every undoable edit, a project command or a voxel
 * stroke, on one line in the order it was made, and `undo` / `redo` taking
 * the newest step back or applying the next again, whichever kind it is.
 *
 * The two stores stay what they are: the project history (commands'
 * history.ts, in the workspace session) holds the project's entries, and
 * each voxel world (voxel-worlds.ts) its strokes' records. The line holds
 * only which store each step went to and in what order: a project entry by
 * its request id, a stroke by its world and stroke id. So it lasts as long
 * as they do (in this process; a backend restart starts every project with
 * nothing to undo, as the project history always has) and is shared by
 * every client of the project, as the project history is.
 *
 * Project commands are applied by the workspace's synchronous pipeline,
 * which the line does not sit in front of: before each use the line is
 * brought level with the project history (`reconcile`). Entries the history
 * gained since are new edits, made after everything the line holds: the
 * line's redo tail goes (of both kinds: one line, the usual rule) and they
 * are appended. A stroke made through the line drops the project's redo tail
 * the same way. A project history started afresh (an external change taken
 * in, a project reopened) leaves the strokes on the line, and a world read
 * again, closed or deleted leaves the project entries: a step whose store no
 * longer holds it is skipped and named in the answer (`skipped`), never a
 * wall every later undo stops at.
 *
 * A project entry may carry voxel strokes made with it (a structure's
 * definition changed: the scene edit and the voxels it writes,
 * structure-commands.ts): one step on the line. Its undo takes the project
 * entry back first, then its strokes, newest first; its redo applies the
 * project entry, then the strokes in order. A stroke its world no longer
 * holds is skipped and named, as any.
 *
 * A new voxel world (`createVoxelWorld`, voxel-world-create.ts) is a step
 * of its own: its undo removes the folder it wrote, refused while the world
 * holds a later edit (that edit is the newer step and comes first), its redo
 * writes the same bytes; a folder that is no longer the world it wrote is
 * skipped and named, as a stroke is.
 *
 * A world deleted or renamed (voxel-world-names.ts) is a step of its own
 * too: a delete's undo moves its folders back, its redo aside again; a
 * rename holds the project entries that pointed the objects at the new name
 * (matched with the project history as project entries are), and its undo
 * takes them back with the folders, its redo applies both again.
 *
 * A heightmap imported into a world (heightmap-import.ts) is a step of its
 * own as well: its undo swaps the region files it replaced back (kept aside
 * as they were), its redo swaps the import's in again.
 *
 * Steps of one project run one at a time in arrival order; a request id
 * seen again answers as the first time (an undo resent after a lost answer
 * does not take back a second step).
 */
import { randomBytes } from 'node:crypto';
import type { MutationResult } from '@thirdlight/commands';
import type { MaterialDef } from '@thirdlight/project-model';
import type { WorkspaceService } from './types';
import { ANSWERS_KEPT } from './voxel-world-answers';
import type { VoxelCommandApplied, VoxelCommandResult, VoxelStepDirection, VoxelWorlds } from './voxel-worlds';
import { CREATE_WORLD_OP, WorldCreations, type CreatedWorld } from './voxel-world-create';
import { DELETE_WORLD_OP, RENAME_WORLD_OP, WorldNames, type DeletedWorld, type RenamedWorld } from './voxel-world-names';
import { HeightmapImports, IMPORT_BIOME_MAP_OP, IMPORT_CITY_OP, IMPORT_HEIGHTMAP_OP, IMPORT_VOXELS_OP, type ImportedHeightmap } from './heightmap-import';
import type { HeightmapOpen } from './heightmap-source';
import { landscapeJobsHere, type LandscapeJobs } from './landscape-jobs';
import { withMaskImage } from './voxel-mask-image';

/** A voxel stroke made with a project entry (one step with it). */
export interface AttachedStroke {
  readonly world: string;
  readonly stroke: number;
}

/** One step on the line: a project history entry, a voxel world's stroke, a new voxel world, a world deleted or renamed. */
export type TimelineEntry =
  | { readonly kind: 'project'; readonly requestId: string }
  | { readonly kind: 'voxel'; readonly world: string; readonly stroke: number }
  | { readonly kind: 'world'; readonly world: string; readonly made: CreatedWorld }
  | { readonly kind: 'delete'; readonly world: string; readonly put: DeletedWorld }
  | { readonly kind: 'rename'; readonly world: string; readonly made: RenamedWorld }
  | { readonly kind: 'import'; readonly world: string; readonly made: ImportedHeightmap };

/** The project history entries a step holds (a project entry its own, a rename the commands it ran). */
const projectIdsOf = (e: TimelineEntry): readonly string[] => (e.kind === 'project' ? [e.requestId] : e.kind === 'rename' ? e.made.requestIds : []);
/** The worlds a step names (a rename both names). */
const worldsOf = (e: TimelineEntry): readonly string[] => (e.kind === 'project' ? [] : e.kind === 'rename' ? [e.made.from, e.made.to] : [e.world]);

/** A step the line held whose store no longer has it: left out of the undo (or redo) and named in its answer. */
export interface SkippedStep {
  readonly world: string;
  readonly stroke: number;
  readonly reason: string;
}

/** What one `undo` / `redo` did. */
export type TimelineStep =
  /** The project's own pipeline ran it (a project entry, or nothing left to step: its refusal); `voxels`: the strokes stepped with it. */
  | { readonly kind: 'project'; readonly result: MutationResult; readonly skipped: readonly SkippedStep[]; readonly voxels?: readonly VoxelCommandApplied[] }
  /** A voxel world's stroke; `revision` is the project's (unchanged by a stroke). */
  | { readonly kind: 'voxel'; readonly result: VoxelCommandResult; readonly revision: number; readonly skipped: readonly SkippedStep[] }
  /** Refused before any store was asked (the project moved on since the revision the caller saw). */
  | { readonly kind: 'refused'; readonly error: { code: string; cls: 'conflict'; message: string; expectedRevision: number; currentRevision: number }; readonly skipped: readonly SkippedStep[] };

/** Notes of strokes left out between steps kept for the next step's answer. */
const SKIPPED_KEPT = 64;

interface Line {
  entries: TimelineEntry[];
  /** Entries below it are applied; the rest are the redo tail. */
  cursor: number;
  readonly answers: Map<string, TimelineStep>;
  queue: Promise<unknown>;
  /** A step or stroke under way: a world's stacks may be between states, so strokes are not checked meanwhile. */
  busy: number;
  /** Strokes left out by a read of the line (depths, next) since the last step: the next step's answer names them. */
  skipped: SkippedStep[];
  /** The voxel strokes made with a project entry, by its request id (one step with it). */
  readonly attached: Map<string, AttachedStroke[]>;
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export class UndoTimeline {
  private readonly lines = new Map<string, Line>();
  /** The new worlds' writes and their steps. */
  private readonly created: WorldCreations;
  /** The worlds' deletes and renames and their steps. */
  private readonly names: WorldNames;
  /** The heightmaps imported into worlds and their steps. */
  private readonly imports: HeightmapImports;
  /** The worlds being made from images and the imports under way, each with its project. */
  private readonly landscapes = new Map<Promise<unknown>, string>();

  constructor(
    private readonly service: Pick<WorkspaceService, 'runCommand' | 'undoHistory' | 'dropRedoTail' | 'projectDir' | 'gameDir' | 'readCapturedV3'>,
    private readonly worlds: Pick<VoxelWorlds, 'command' | 'step' | 'strokeSide' | 'newestStroke' | 'clearRedo' | 'farInfo' | 'release' | 'renamed'> & { readonly layers?: Pick<VoxelWorlds['layers'], 'adopt'> },
    /** The Play session reading a world (a delete or rename of it is refused meanwhile). */
    playing?: (projectId: string, world: string) => string | null,
    /** The heightmap readers (the backend's decoders; absent: a heightmap start or import is refused). */
    private readonly open?: HeightmapOpen,
    /** Where the worlds made from images and the imports are written (absent: here, with `open`). */
    jobs: LandscapeJobs | undefined = open === undefined ? undefined : landscapeJobsHere(open),
  ) {
    this.names = new WorldNames({ service, worlds, ...(playing !== undefined ? { playing } : {}) });
    const materials = (projectId: string): readonly MaterialDef[] => {
      const captured = service.readCapturedV3(projectId);
      return captured.ok ? ((captured.read.content as { materials?: readonly MaterialDef[] }).materials ?? []) : [];
    };
    const biomes = (projectId: string): readonly string[] => {
      const captured = service.readCapturedV3(projectId);
      return captured.ok ? ((captured.read.content as { biomes?: ReadonlyArray<{ biomeId: string }> }).biomes ?? []).map((b) => b.biomeId) : [];
    };
    // A world's far cache is built at once after a new world or an import, as after any change (its first read would build it too).
    const written = (projectId: string, world: string): void => void worlds.farInfo(projectId, world).catch(() => undefined);
    this.created = new WorldCreations({ projectDir: (projectId) => service.projectDir(projectId), gameDir: (projectId) => service.gameDir(projectId), materials, biomes, written, ...(jobs !== undefined ? { jobs } : {}) });
    this.imports = new HeightmapImports({ projectDir: (projectId) => service.projectDir(projectId), gameDir: (projectId) => service.gameDir(projectId), materials, biomes, worlds, written, ...(jobs !== undefined ? { jobs } : {}), ...(playing !== undefined ? { playing } : {}) });
  }

  private line(projectId: string): Line {
    let l = this.lines.get(projectId);
    if (l === undefined) this.lines.set(projectId, (l = { entries: [], cursor: 0, answers: new Map(), queue: Promise.resolve(), busy: 0, skipped: [], attached: new Map() }));
    return l;
  }

  private serial<T>(l: Line, fn: () => Promise<T>): Promise<T> {
    const run = l.queue.then(async () => {
      l.busy++;
      try {
        return await fn();
      } finally {
        l.busy--;
      }
    });
    l.queue = run.catch(() => undefined);
    return run;
  }

  /** A landscape's write, known while it runs ({@link landscapesWritten}). */
  private landscape<T>(projectId: string, write: Promise<T>): Promise<T> {
    this.landscapes.set(write, projectId);
    const ended = (): void => void this.landscapes.delete(write);
    write.then(ended, ended);
    return write;
  }

  /**
   * Once no landscape of the project (or of any) is being written: each written or its files put back. A project let go
   * of before that would be written to afterwards, perhaps while another process has it open.
   */
  async landscapesWritten(projectId?: string): Promise<void> {
    const of = [...this.landscapes].filter(([, id]) => projectId === undefined || id === projectId);
    await Promise.allSettled(of.map(([write]) => write));
  }

  /**
   * The project's line started afresh (nothing to undo or redo), with the project history's own `forgetHistory`: a
   * project made from a template begins where the setup left it, so the world its setup made is no step to undo.
   * False while a step is running on the line (it is then left as it is).
   */
  forget(projectId: string): boolean {
    const l = this.lines.get(projectId);
    if (l !== undefined && l.busy > 0) return false;
    this.lines.delete(projectId);
    return true;
  }

  /**
   * A voxel world command (a stroke) applied through the line: the stroke it made becomes the line's newest step,
   * after the redo tail of both kinds is dropped.
   */
  voxelCommand(projectId: string, envelope: Record<string, unknown>): Promise<VoxelCommandResult> {
    const l = this.line(projectId);
    return this.serial(l, async () => {
      l.skipped.push(...this.reconcile(projectId, l, true));
      if (envelope.op === CREATE_WORLD_OP) {
        const { result, made } = await this.landscape(projectId, this.created.create(projectId, envelope));
        if (result.ok && !result.duplicated && made !== undefined) this.recordEntry(projectId, l, { kind: 'world', world: made.world, made });
        return result;
      }
      if (envelope.op === IMPORT_HEIGHTMAP_OP || envelope.op === IMPORT_BIOME_MAP_OP || envelope.op === IMPORT_CITY_OP || envelope.op === IMPORT_VOXELS_OP) {
        const run = envelope.op === IMPORT_HEIGHTMAP_OP ? this.imports.import(projectId, envelope) : envelope.op === IMPORT_BIOME_MAP_OP ? this.imports.importBiomes(projectId, envelope) : envelope.op === IMPORT_CITY_OP ? this.imports.importCity(projectId, envelope) : this.imports.importVoxels(projectId, envelope);
        const { result, made } = await this.landscape(projectId, run);
        if (result.ok && !result.duplicated && made !== undefined) this.recordEntry(projectId, l, { kind: 'import', world: made.world, made });
        return result;
      }
      if (envelope.op === DELETE_WORLD_OP) {
        const { result, put } = await this.names.delete(projectId, envelope);
        if (result.ok && !result.duplicated && put !== undefined) this.recordEntry(projectId, l, { kind: 'delete', world: put.world, put });
        return result;
      }
      if (envelope.op === RENAME_WORLD_OP) {
        const { result, made } = await this.names.rename(projectId, envelope);
        if (result.ok && !result.duplicated && made !== undefined) this.recordEntry(projectId, l, { kind: 'rename', world: made.to, made });
        return result;
      }
      // A fill's mask held in an image is read into the stroke's runs here, where the game folder and its readers are.
      const read = await withMaskImage(envelope, this.service.gameDir(projectId), this.open);
      if (!read.ok) return read;
      const r = await this.worlds.command(projectId, read.envelope);
      // A partial write applied the stroke too (the refusal says which files hold it): it is undoable all the same.
      const world = (envelope.args as { world?: unknown } | undefined)?.world;
      if (r.ok && !r.duplicated) this.recordStroke(projectId, l, r.world, r.stroke);
      else if (!r.ok && r.error.code === 'write_partial' && typeof world === 'string') this.recordPartial(projectId, l, world);
      return r;
    });
  }

  /**
   * A project command that writes voxels with it (structure-commands.ts), applied through the line: `run` applies
   * the project command, then the strokes it makes, and answers both; the project entry becomes the line's newest
   * step with the strokes attached (one undo takes all of it back).
   */
  structureCommand<T extends { readonly result: MutationResult; readonly strokes: readonly AttachedStroke[] }>(projectId: string, run: () => Promise<T>): Promise<T> {
    const l = this.line(projectId);
    return this.serial(l, async () => {
      l.skipped.push(...this.reconcile(projectId, l, true));
      const out = await run();
      l.skipped.push(...this.reconcile(projectId, l, true));
      if (out.result.ok && !out.result.duplicated && out.strokes.length > 0) l.attached.set(out.result.requestId, [...out.strokes]);
      return out;
    });
  }

  /**
   * A step's follow-up that writes what follows from it (its large plants' overlay cells, plant-follow-ups.ts) after
   * the step answered: run on the line in turn with the steps, so it never writes between a step's reads and its
   * writes; it adds no step (what it writes follows from the records, and an undo writes it again from them).
   */
  followUp<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    return this.serial(this.line(projectId), fn);
  }

  /**
   * `undo` (or `redo`) of the project: the newest applied step (or the next undone one) is taken back (or applied
   * again) by its own store. `envelope` is the project command envelope (`expectedRevision` the project's revision
   * the caller saw: a stroke is refused against it as a project entry is).
   */
  step(projectId: string, op: VoxelStepDirection, envelope: Record<string, unknown>): Promise<TimelineStep> {
    const l = this.line(projectId);
    return this.serial(l, async () => {
      const requestId = typeof envelope.requestId === 'string' ? envelope.requestId : null;
      const seen = requestId === null ? undefined : l.answers.get(requestId);
      if (seen !== undefined) {
        // The project pipeline answers its own repeats (duplicated: true); a stroke's answer is kept here.
        return seen.kind === 'project' ? { ...seen, result: this.service.runCommand(envelope) } : seen.kind === 'voxel' && seen.result.ok ? { ...seen, result: { ...seen.result, duplicated: true } } : seen;
      }
      const skipped: SkippedStep[] = l.skipped.splice(0);
      for (;;) {
        skipped.push(...this.reconcile(projectId, l, true));
        const at = op === 'undo' ? l.cursor - 1 : l.cursor;
        const e = l.entries[at];
        if (e === undefined || e.kind === 'project') {
          const result = this.service.runCommand(envelope);
          const strokes = e === undefined ? undefined : l.attached.get(e.requestId);
          if (!result.ok || result.duplicated || strokes === undefined || strokes.length === 0) {
            if (result.ok && !result.duplicated && e !== undefined) l.cursor += op === 'undo' ? -1 : 1;
            return this.answered(l, requestId, { kind: 'project', result, skipped });
          }
          // The strokes made with the entry: taken back newest first, applied again in order.
          const voxels: VoxelCommandApplied[] = [];
          for (const s of op === 'undo' ? [...strokes].reverse() : strokes) {
            const r = await this.worlds.step(projectId, s.world, op, s.stroke, null);
            if (r.ok) voxels.push(r);
            else if (r.error.code === 'history_gone') {
              strokes.splice(strokes.indexOf(s), 1);
              skipped.push({ world: s.world, stroke: s.stroke, reason: r.error.message });
            } else {
              // The voxels could not follow (a write failed): the scene edit is put back, and the step refused.
              for (const done of voxels.reverse()) await this.worlds.step(projectId, done.world, op === 'undo' ? 'redo' : 'undo', done.stroke, null);
              this.service.runCommand({ op: op === 'undo' ? 'redo' : 'undo', projectId, requestId: `req-${randomBytes(16).toString('hex')}`, expectedRevision: result.revision, args: {} });
              return { kind: 'voxel', result: r, revision: this.service.undoHistory(projectId)?.revision ?? 0, skipped };
            }
          }
          l.cursor += op === 'undo' ? -1 : 1;
          return this.answered(l, requestId, { kind: 'project', result, skipped, voxels });
        }
        const h = this.service.undoHistory(projectId);
        const expected = envelope.expectedRevision;
        if (h !== null && typeof expected === 'number' && expected !== h.revision) {
          return { kind: 'refused', error: { code: 'revision_conflict', cls: 'conflict', message: `the project is at revision ${h.revision}, not ${expected}: an ${op} now would step a change this view has not seen`, expectedRevision: expected, currentRevision: h.revision }, skipped };
        }
        const result =
          e.kind === 'world'
            ? await this.worldStep(projectId, l, at, op, e, requestId)
            : e.kind === 'import'
              ? await this.imports.step(projectId, op, e.made, requestId)
              : e.kind === 'delete'
              ? await this.names.stepDelete(projectId, op, e.put, requestId)
              : e.kind === 'rename'
                ? await this.names.stepRename(projectId, op, e.made, requestId, envelope.origin)
                : await this.worlds.step(projectId, e.world, op, e.stroke, requestId);
        if (!result.ok && result.error.code === 'history_gone') {
          l.entries.splice(at, 1);
          if (at < l.cursor) l.cursor--;
          skipped.push({ world: e.world, stroke: e.kind === 'voxel' ? e.stroke : -1, reason: result.error.message });
          continue;
        }
        if (result.ok && !result.duplicated) l.cursor += op === 'undo' ? -1 : 1;
        return this.answered(l, requestId, { kind: 'voxel', result, revision: h?.revision ?? 0, skipped });
      }
    });
  }

  /**
   * A new world's step: undo removes its folder, refused `world_in_use` while the world holds an edit made after it
   * (a later step on the line, or one its world holds undoable), which is taken back first; redo writes it again.
   */
  private worldStep(projectId: string, l: Line, at: number, op: VoxelStepDirection, e: Extract<TimelineEntry, { kind: 'world' }>, requestId: string | null): Promise<VoxelCommandResult> {
    if (op === 'undo') {
      const later = l.entries.slice(at + 1, l.cursor).some((x) => (x.kind === 'project' ? (l.attached.get(x.requestId) ?? []).some((s) => s.world === e.world) : worldsOf(x).includes(e.world)));
      if (later || this.worlds.newestStroke(projectId, e.world) !== null) {
        return Promise.resolve({ ok: false, error: { code: 'world_in_use', cls: 'conflict', message: `voxel world ${e.world} holds edits made after it was created: undo them first` } });
      }
    }
    return this.landscape(projectId, this.created.step(projectId, op, e.made, requestId));
  }

  /** Which store the next `undo` (or `redo`) goes to (null: nothing to step; a new world's step is the voxel side's). */
  next(projectId: string, op: VoxelStepDirection): 'project' | 'voxel' | null {
    const l = this.line(projectId);
    this.read(projectId, l);
    const kind = l.entries[op === 'undo' ? l.cursor - 1 : l.cursor]?.kind;
    return kind === undefined ? null : kind === 'project' ? 'project' : 'voxel';
  }

  /** The undo and redo depths of the one line (what the editor's Edit menu and MCP read as the project's history). */
  depths(projectId: string): { undoDepth: number; redoDepth: number } {
    const l = this.line(projectId);
    this.read(projectId, l);
    return { undoDepth: l.cursor, redoDepth: l.entries.length - l.cursor };
  }

  /** The line as it stands (tests and diagnostics). */
  entries(projectId: string): { entries: readonly TimelineEntry[]; cursor: number } {
    const l = this.line(projectId);
    this.read(projectId, l);
    return { entries: [...l.entries], cursor: l.cursor };
  }

  /** The line brought level for a read; what it leaves out waits for the next step's answer. */
  private read(projectId: string, l: Line): void {
    l.skipped.push(...this.reconcile(projectId, l, l.busy === 0));
    // Bounded: a line read often and never stepped keeps the newest notes.
    if (l.skipped.length > SKIPPED_KEPT) l.skipped.splice(0, l.skipped.length - SKIPPED_KEPT);
  }

  private answered(l: Line, requestId: string | null, step: TimelineStep): TimelineStep {
    // Only what moved the line is kept: a refusal may be sent again and find the line as it was.
    const moved = step.kind === 'project' ? step.result.ok : step.kind === 'voxel' && step.result.ok;
    if (requestId !== null && moved) {
      l.answers.set(requestId, step);
      if (l.answers.size > ANSWERS_KEPT) l.answers.delete(l.answers.keys().next().value!);
    }
    return step;
  }

  /** A new stroke: the redo tail of both kinds goes, the stroke is the newest step. */
  private recordStroke(projectId: string, l: Line, world: string, stroke: number): void {
    if (l.entries.some((e) => e.kind === 'voxel' && e.world === world && e.stroke === stroke)) return;
    this.recordEntry(projectId, l, { kind: 'voxel', world, stroke });
  }

  /** A new step of the voxel side: the redo tail of both kinds goes, it is the newest step. */
  private recordEntry(projectId: string, l: Line, entry: TimelineEntry): void {
    this.dropTail(projectId, l);
    l.entries.push(entry);
    l.cursor = l.entries.length;
  }

  /** A stroke written only in part is applied in the backend and undoable: found as its world's newest undoable one. */
  private recordPartial(projectId: string, l: Line, world: string): void {
    // Every earlier stroke of the world came through the line, so its newest is the one the line lacks.
    const newest = this.worlds.newestStroke(projectId, world);
    if (newest !== null) this.recordStroke(projectId, l, world, newest);
  }

  private dropTail(projectId: string, l: Line): void {
    const tail = l.entries.splice(l.cursor);
    if (tail.some((e) => projectIdsOf(e).length > 0)) this.service.dropRedoTail(projectId);
    const attached = tail.flatMap((e) => (e.kind === 'project' ? (l.attached.get(e.requestId) ?? []) : []));
    for (const e of tail) if (e.kind === 'project') l.attached.delete(e.requestId);
    for (const world of new Set([...tail.flatMap((e) => (e.kind === 'voxel' ? [e.world] : [])), ...attached.map((s) => s.world)])) void this.worlds.clearRedo(projectId, world);
  }

  /**
   * Brings the line level with its stores: strokes their world no longer holds on the side the line has them
   * (`checkStrokes`) are left out (and returned), and the project history's entries are matched by request id.
   * The history's applied entries are the line's applied project entries followed by any it gained since (new
   * edits, newer than everything on the line: the line's redo tail goes); anything else (a history started afresh)
   * keeps the strokes in their order and the history's entries in theirs, applied ones last among the applied.
   */
  private reconcile(projectId: string, l: Line, checkStrokes: boolean): SkippedStep[] {
    const skipped: SkippedStep[] = [];
    if (checkStrokes) {
      for (let i = l.entries.length - 1; i >= 0; i--) {
        const e = l.entries[i]!;
        if (e.kind === 'project') {
          // A stroke made with a project entry stands where the entry does, or it is no longer held.
          const strokes = l.attached.get(e.requestId);
          for (const s of [...(strokes ?? [])]) {
            if (this.worlds.strokeSide(projectId, s.world, s.stroke) === (i < l.cursor ? 'undo' : 'redo')) continue;
            strokes!.splice(strokes!.indexOf(s), 1);
            skipped.push({ world: s.world, stroke: s.stroke, reason: `voxel world ${s.world} no longer holds stroke ${s.stroke} (the world was read again, closed or deleted since)` });
          }
          continue;
        }
        // A new, deleted or renamed world's folder is checked when it is stepped (a folder no longer its own is skipped then).
        if (e.kind !== 'voxel') continue;
        const side = this.worlds.strokeSide(projectId, e.world, e.stroke);
        if (side === (i < l.cursor ? 'undo' : 'redo')) continue;
        l.entries.splice(i, 1);
        if (i < l.cursor) l.cursor--;
        skipped.push({ world: e.world, stroke: e.stroke, reason: `voxel world ${e.world} no longer holds stroke ${e.stroke} (the world was read again, closed or deleted since)` });
      }
    }
    const h = this.service.undoHistory(projectId);
    const ids = h?.requestIds ?? [];
    const applied = ids.slice(0, h?.cursor ?? 0);
    const redo = ids.slice(h?.cursor ?? 0);
    const projectIds = (from: number, to: number): string[] => l.entries.slice(from, to).flatMap(projectIdsOf);
    const lineApplied = projectIds(0, l.cursor);
    const lineRedo = projectIds(l.cursor, l.entries.length);
    if (same(lineApplied, applied) && same(lineRedo, redo)) return skipped;
    if (redo.length === 0 && applied.length > lineApplied.length && same(applied.slice(0, lineApplied.length), lineApplied)) {
      // New project edits: everything undone before them is no longer redoable.
      this.dropTail(projectId, l);
      for (const requestId of applied.slice(lineApplied.length)) l.entries.push({ kind: 'project', requestId });
      l.cursor = l.entries.length;
      return skipped;
    }
    // The history started afresh or lost entries: its entries in its order, the strokes kept in theirs. A rename whose
    // scene edits the history no longer holds whole can no longer be stepped: it leaves the line, named; one it holds
    // whole stays a step of the voxel side, and its edits are not project entries of their own.
    const held = new Set(ids);
    for (let i = l.entries.length - 1; i >= 0; i--) {
      const e = l.entries[i]!;
      if (e.kind !== 'rename' || e.made.requestIds.every((id) => held.has(id))) continue;
      l.entries.splice(i, 1);
      if (i < l.cursor) l.cursor--;
      skipped.push({ world: e.world, stroke: -1, reason: `voxel world ${e.made.from}'s rename to ${e.made.to} can no longer be stepped: the project's history no longer holds its scene edits` });
    }
    const renamed = new Set(l.entries.flatMap((e) => (e.kind === 'rename' ? e.made.requestIds : [])));
    const keptApplied = l.entries.slice(0, l.cursor).filter((e) => e.kind !== 'project' || held.has(e.requestId));
    const keptRedo = l.entries.slice(l.cursor).filter((e) => e.kind !== 'project' || held.has(e.requestId));
    const strokesApplied = keptApplied.filter((e) => e.kind !== 'project');
    const strokesRedo = keptRedo.filter((e) => e.kind !== 'project');
    const asEntries = (list: readonly string[]): TimelineEntry[] => list.filter((id) => !renamed.has(id)).map((requestId) => ({ kind: 'project', requestId }));
    const nowApplied = same(projectIds(0, l.cursor).filter((id) => held.has(id)), applied) ? keptApplied : [...strokesApplied, ...asEntries(applied)];
    const nowRedo = same(projectIds(l.cursor, l.entries.length).filter((id) => held.has(id)), redo) ? keptRedo : [...asEntries(redo), ...strokesRedo];
    l.entries = [...nowApplied, ...nowRedo];
    l.cursor = nowApplied.length;
    return skipped;
  }
}
