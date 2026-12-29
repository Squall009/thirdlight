/**
 * A voxel world deleted or renamed by command (`deleteVoxelWorld {world}`,
 * `renameVoxelWorld {world, to}`), each one step on the project's undo line
 * (undo-timeline.ts), as a new world is (voxel-world-create.ts).
 *
 * A folder under `voxels/` without its manifest (a write cut short, such as
 * an import that failed) is deleted the same way: it is no world, yet it
 * holds the name a new world would take.
 *
 * A delete is refused while any scene's object names the world (its
 * `voxelWorld`, a structure, a water or a fog body: project-model
 * `worldReferences`), and the answer lists them. Otherwise the world's folder
 * `voxels/<world>/` and its far cache are moved aside into the project's
 * cache (`cache/voxel-trash/`), not removed: the step's undo moves them back,
 * the very files as they were, whatever their size; its redo moves them aside
 * again. What lies aside is this process's own (a folder a process; the first
 * delete or rename of a project in a later process removes what an earlier
 * one left, whose undo line is gone with it).
 *
 * A rename moves `voxels/<world>/` and its far cache to the new name and
 * points every object naming the world at it: one `setComponent` a scene and
 * component (its objects in one transaction), run through the project's own
 * pipeline straight, not the structure follow-ups: no voxel changes, only the
 * name the objects read it by. Its undo takes those commands back and moves
 * the folders back; its redo moves them again and applies the commands again.
 *
 * Either way the world is let go first (VoxelWorlds.release: its queued
 * commands are waited for; a far cache build, a fine bake or a large far
 * rebuild in flight is cut off, so nothing lands under the old name after the
 * move) and closed, its derived caches by name (undo spill, an export's
 * flattened grids) removed. A world closed holds none of its strokes: strokes of it made before, still on the
 * line, are skipped and named at the next step, as for a world read again.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { MutationResult } from '@thirdlight/commands';
import { parseOrigin } from '@thirdlight/commands';
import { worldReferences, type WorldReference } from '@thirdlight/project-model';
import { REQUEST_ID_RE } from '@thirdlight/project-model/request-id';
import { VOXEL_WORLD_NAME_RE } from '@thirdlight/voxel';
import type { WorkspaceService } from './types';
import { farCacheDir } from './voxel-far-cache';
import { farLightDir } from './voxel-far-light';
import { dropPlantLists } from './voxel-plants';
import { ANSWERS_KEPT, NO_CELLS, NO_STROKE, refuse, type VoxelCommandApplied, type VoxelCommandResult, type VoxelStepDirection, type VoxelWorldError } from './voxel-world-answers';
import { worldFolder } from './voxel-world-create';
import { VOXEL_WORLD_MANIFEST } from './voxel-world-manifest';
import { FLAT_CACHE_SEGMENTS, UNDO_SPILL_SEGMENTS } from './voxel-world-open';
import type { VoxelWorlds } from './voxel-worlds';

export const DELETE_WORLD_OP = 'deleteVoxelWorld';
export const RENAME_WORLD_OP = 'renameVoxelWorld';

/** Where a deleted world's folders wait for an undo, in its project (a folder per process under it). */
export const WORLD_TRASH_SEGMENTS = ['cache', 'voxel-trash'] as const;

/** A delete applied: where the world's folder (and its far cache, when it had one) wait. */
export interface DeletedWorld {
  readonly world: string;
  /** The folder aside holding `world/` and `far/`. */
  readonly aside: string;
  /** The folder held no world manifest (a write cut short: an import that failed); its redo needs only the folder. */
  readonly unfinished?: true;
}

/** A rename applied: the names, and the project commands that pointed the objects at the new one (in order). */
export interface RenamedWorld {
  readonly from: string;
  readonly to: string;
  readonly requestIds: readonly string[];
}

/** What the names' commands use. */
export interface WorldNamesDeps {
  readonly service: Pick<WorkspaceService, 'runCommand' | 'undoHistory' | 'projectDir' | 'readCapturedV3' | 'dropRedoTail'>;
  readonly worlds: Pick<VoxelWorlds, 'release' | 'renamed'>;
  /**
   * The Play session reading a world, if one does (null: none). A running game reads the world's files by the name
   * its start saw, so a delete or rename under it would leave it reading a folder that is gone.
   */
  readonly playing?: (projectId: string, world: string) => string | null;
}

type Parsed = { ok: true; world: string; to: string | null; requestId: string | null; origin: unknown } | { ok: false; error: VoxelWorldError };

/** A delete's or a rename's envelope checked (unknown fields refused). */
function parseEnvelope(projectId: string, envelope: Record<string, unknown>, op: typeof DELETE_WORLD_OP | typeof RENAME_WORLD_OP): Parsed {
  if (envelope.projectId !== projectId) return refuse('invalid_request', 'validation', 'projectId must name the project of the route', '/projectId');
  const rid = envelope.requestId;
  if (rid !== undefined && (typeof rid !== 'string' || !REQUEST_ID_RE.test(rid))) return refuse('invalid_request', 'validation', 'requestId must be req- + 32 hex', '/requestId');
  if (envelope.origin !== undefined) {
    const origin = parseOrigin(envelope.origin);
    if (!origin.ok) return refuse('invalid_request', 'validation', origin.error.message, origin.error.path ?? '/origin');
  }
  // The world's own revision is not the step's: a rename's scene edits are applied on the project as it stands.
  if (envelope.expectedRevision !== undefined) return refuse('invalid_request', 'validation', `${op} takes no expectedRevision: leave it out`, '/expectedRevision');
  const a = envelope.args;
  if (typeof a !== 'object' || a === null || Array.isArray(a)) return refuse('invalid_request', 'validation', 'args must be an object', '/args');
  const args = a as Record<string, unknown>;
  const fields = op === RENAME_WORLD_OP ? ['world', 'to'] : ['world'];
  const extra = Object.keys(args).find((k) => !fields.includes(k));
  if (extra !== undefined) return refuse('invalid_request', 'validation', `unknown field ${extra}`, `/args/${extra}`);
  if (typeof args.world !== 'string' || !VOXEL_WORLD_NAME_RE.test(args.world)) return refuse('invalid_request', 'validation', `args.world names a world's folder (${VOXEL_WORLD_NAME_RE.source})`, '/args/world');
  let to: string | null = null;
  if (op === RENAME_WORLD_OP) {
    if (typeof args.to !== 'string' || !VOXEL_WORLD_NAME_RE.test(args.to)) return refuse('invalid_request', 'validation', `args.to is the world's new folder name, matching ${VOXEL_WORLD_NAME_RE.source}`, '/args/to');
    if (args.to === args.world) return refuse('invalid_request', 'validation', `the world is named ${args.world} already`, '/args/to');
    to = args.to;
  }
  return { ok: true, world: args.world, to, requestId: typeof rid === 'string' ? rid : null, origin: envelope.origin };
}

/** Moves `from` to `to` when it is there (a parent made first); false: nothing was there. */
function moveIfThere(from: string, to: string): boolean {
  if (!existsSync(from)) return false;
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
  return true;
}

/** The answer of a delete, a rename or a step of either: nothing of any chunk changed, the world's folder moved. */
function answer(op: VoxelCommandApplied['op'], requestId: string | null, world: string, moved: NonNullable<VoxelCommandApplied['moved']>, scenes: readonly MutationResult[], ms: number): VoxelCommandApplied {
  return { ok: true, op, requestId, world, before: 0, revision: 0, far: null, cells: 0, chunks: [], box: NO_CELLS, parts: 0, materialSwaps: [], files: [], undoable: 0, redoable: 0, stroke: NO_STROKE, duplicated: false, ms: { apply: 0, save: ms }, moved, ...(scenes.length > 0 ? { scenes } : {}) };
}

export class WorldNames {
  private readonly answers = new Map<string, { result: VoxelCommandApplied }>();
  /** This process's folder under {@link WORLD_TRASH_SEGMENTS}. */
  private readonly token = randomBytes(8).toString('hex');
  /** Projects whose earlier processes' folders aside were removed. */
  private readonly swept = new Set<string>();
  private next = 1;

  constructor(private readonly deps: WorldNamesDeps) {}

  private scenes(projectId: string): readonly unknown[] {
    const captured = this.deps.service.readCapturedV3(projectId);
    return captured.ok ? [captured.read.scene, ...(captured.read.scenes ?? [])] : [];
  }

  private seen(rid: string | null): VoxelCommandApplied | null {
    const s = rid === null ? undefined : this.answers.get(rid);
    return s === undefined ? null : { ...s.result, duplicated: true };
  }

  /** Refused while a Play reads the world (null: no Play does). */
  private inPlay(projectId: string, world: string, what: string): { ok: false; error: VoxelWorldError } | null {
    const play = this.deps.playing?.(projectId, world) ?? null;
    return play === null ? null : refuse('world_in_play', 'conflict', `voxel world ${world} is read by the running Play (${play}): stop the Play, then ${what} it`, '/args/world');
  }

  private keep(rid: string | null, result: VoxelCommandApplied): void {
    if (rid === null) return;
    this.answers.set(rid, { result });
    if (this.answers.size > ANSWERS_KEPT) this.answers.delete(this.answers.keys().next().value!);
  }

  /** The folders aside of a project, this process's (earlier processes' removed the first time). */
  private trash(projectDir: string): string {
    const root = join(projectDir, ...WORLD_TRASH_SEGMENTS);
    if (!this.swept.has(projectDir)) {
      this.swept.add(projectDir);
      if (existsSync(root)) for (const d of readdirSync(root)) if (d !== this.token) rmSync(join(root, d), { recursive: true, force: true });
    }
    return join(root, this.token);
  }

  /** The caches kept of a world by its name, made again from its folder (an undo spill, an export's flattened grids, a far cache swap cut off). */
  private dropCaches(projectDir: string, world: string): void {
    // A far build's own folder is its own to remove (a cancelled build may still be writing it).
    for (const d of [join(projectDir, ...UNDO_SPILL_SEGMENTS, world), join(projectDir, ...FLAT_CACHE_SEGMENTS, world), `${farCacheDir(projectDir, world)}.old`]) rmSync(d, { recursive: true, force: true });
    // The plants' decoded lists held for the name (read again from wherever a world of that name lands).
    dropPlantLists(worldFolder(projectDir, world));
  }

  /** `deleteVoxelWorld`: the world moved aside, or why not (nothing moved then). */
  async delete(projectId: string, envelope: Record<string, unknown>): Promise<{ result: VoxelCommandResult; put?: DeletedWorld }> {
    const p = parseEnvelope(projectId, envelope, DELETE_WORLD_OP);
    if (!p.ok) return { result: p };
    const again = this.seen(p.requestId);
    if (again !== null) return { result: again };
    const projectDir = this.deps.service.projectDir(projectId);
    if (projectDir === null) return { result: refuse('project_not_found', 'not_found', `project ${projectId} cannot be opened`) };
    // A folder without its manifest (a write cut short) is no world, yet holds the name: it is deleted the same way.
    const folder = worldFolder(projectDir, p.world);
    if (!existsSync(folder)) return { result: refuse('world_not_found', 'not_found', `the project has no voxel world ${p.world}`, '/args/world') };
    const unfinished = !existsSync(join(folder, VOXEL_WORLD_MANIFEST));
    const named = worldReferences(this.scenes(projectId), p.world);
    if (named.length > 0) return { result: inUse(p.world, named) };
    const playing = this.inPlay(projectId, p.world, 'delete');
    if (playing !== null) return { result: playing };
    const put: DeletedWorld = { world: p.world, aside: join(this.trash(projectDir), `${this.next++}-${p.world}`), ...(unfinished ? { unfinished: true as const } : {}) };
    const t0 = performance.now();
    await this.deps.worlds.release(projectId, p.world, { gone: true });
    const moved = this.putAside(projectDir, put);
    if (!moved.ok) return { result: moved };
    const result = answer(DELETE_WORLD_OP, p.requestId, p.world, { from: p.world, to: null }, [], performance.now() - t0);
    this.keep(p.requestId, result);
    return { result, put };
  }

  /** `renameVoxelWorld`: the folders moved and the objects pointed at the new name, or why not (nothing changed then). */
  async rename(projectId: string, envelope: Record<string, unknown>): Promise<{ result: VoxelCommandResult; made?: RenamedWorld }> {
    const p = parseEnvelope(projectId, envelope, RENAME_WORLD_OP);
    if (!p.ok) return { result: p };
    const again = this.seen(p.requestId);
    if (again !== null) return { result: again };
    const to = p.to!;
    const projectDir = this.deps.service.projectDir(projectId);
    if (projectDir === null) return { result: refuse('project_not_found', 'not_found', `project ${projectId} cannot be opened`) };
    if (!existsSync(join(worldFolder(projectDir, p.world), VOXEL_WORLD_MANIFEST))) return { result: refuse('world_not_found', 'not_found', `the project has no voxel world ${p.world}`, '/args/world') };
    const taken = this.taken(projectId, projectDir, to);
    if (taken !== null) return { result: taken };
    const playing = this.inPlay(projectId, p.world, 'rename');
    if (playing !== null) return { result: playing };
    const t0 = performance.now();
    await this.deps.worlds.release(projectId, p.world);
    const moved = this.move(projectDir, p.world, to);
    if (!moved.ok) return { result: moved };
    const scenes = this.pointAll(projectId, p.world, to, p.origin);
    if (!scenes.ok) {
      this.move(projectDir, to, p.world);
      return { result: scenes };
    }
    this.deps.worlds.renamed(projectId, p.world, to);
    const result = answer(RENAME_WORLD_OP, p.requestId, to, { from: p.world, to }, scenes.results, performance.now() - t0);
    this.keep(p.requestId, result);
    return { result, made: { from: p.world, to, requestIds: scenes.results.flatMap((r) => (r.ok ? [r.requestId] : [])) } };
  }

  /** A delete taken back (its folders back where they were) or applied again. `history_gone`: the step can no longer be taken (the line skips it). */
  async stepDelete(projectId: string, op: VoxelStepDirection, put: DeletedWorld, requestId: string | null): Promise<VoxelCommandResult> {
    const projectDir = this.deps.service.projectDir(projectId);
    if (projectDir === null) return refuse('project_not_found', 'not_found', `project ${projectId} cannot be opened`);
    const t0 = performance.now();
    const dir = worldFolder(projectDir, put.world);
    if (op === 'undo') {
      if (!existsSync(join(put.aside, 'world'))) return refuse('history_gone', 'conflict', `voxel world ${put.world}'s deleted files are no longer kept`);
      if (existsSync(dir)) return refuse('history_gone', 'conflict', `voxels/${put.world}/ was made again since the world was deleted`);
      // A far cache made under the name meanwhile is not this world's.
      rmSync(farCacheDir(projectDir, put.world), { recursive: true, force: true });
      this.dropCaches(projectDir, put.world);
      moveIfThere(join(put.aside, 'far'), farCacheDir(projectDir, put.world));
      rmSync(farLightDir(projectDir, put.world), { recursive: true, force: true });
      moveIfThere(join(put.aside, 'light'), farLightDir(projectDir, put.world));
      renameSync(join(put.aside, 'world'), dir);
      rmSync(put.aside, { recursive: true, force: true });
      return answer('undo', requestId, put.world, { from: null, to: put.world }, [], performance.now() - t0);
    }
    if (!existsSync(put.unfinished === true ? dir : join(dir, VOXEL_WORLD_MANIFEST))) return refuse('history_gone', 'conflict', `voxels/${put.world}/ no longer holds the world deleted`);
    const named = worldReferences(this.scenes(projectId), put.world);
    if (named.length > 0) return inUse(put.world, named);
    const playing = this.inPlay(projectId, put.world, 'delete');
    if (playing !== null) return playing;
    await this.deps.worlds.release(projectId, put.world, { gone: true });
    const moved = this.putAside(projectDir, put);
    return moved.ok ? answer('redo', requestId, put.world, { from: put.world, to: null }, [], performance.now() - t0) : moved;
  }

  /**
   * A rename taken back (the objects' commands undone, newest first, then the folders moved back) or applied again
   * (the folders moved, the commands redone). `history_gone`: the project history or the folders no longer hold it.
   */
  async stepRename(projectId: string, op: VoxelStepDirection, made: RenamedWorld, requestId: string | null, origin: unknown): Promise<VoxelCommandResult> {
    const projectDir = this.deps.service.projectDir(projectId);
    if (projectDir === null) return refuse('project_not_found', 'not_found', `project ${projectId} cannot be opened`);
    const [from, to] = op === 'undo' ? [made.to, made.from] : [made.from, made.to];
    const h = this.deps.service.undoHistory(projectId);
    const n = made.requestIds.length;
    const ids = h === null ? [] : op === 'undo' ? h.requestIds.slice(h.cursor - n, h.cursor) : h.requestIds.slice(h.cursor, h.cursor + n);
    if (n > 0 && (ids.length !== n || ids.some((id, i) => id !== made.requestIds[i]))) return refuse('history_gone', 'conflict', `the scene edits of voxel world ${made.from}'s rename are no longer the project's next to ${op}`);
    if (!existsSync(join(worldFolder(projectDir, from), VOXEL_WORLD_MANIFEST))) return refuse('history_gone', 'conflict', `voxels/${from}/ no longer holds the renamed world`);
    if (existsSync(worldFolder(projectDir, to))) return refuse('history_gone', 'conflict', `voxels/${to}/ was made since the rename`);
    const playing = this.inPlay(projectId, from, 'rename');
    if (playing !== null) return playing;
    const t0 = performance.now();
    await this.deps.worlds.release(projectId, from);
    const moved = this.move(projectDir, from, to);
    if (!moved.ok) return moved;
    const scenes: MutationResult[] = [];
    for (let i = 0; i < n; i++) {
      const r = this.deps.service.runCommand({ op, projectId, requestId: `req-${randomBytes(16).toString('hex')}`, expectedRevision: this.deps.service.undoHistory(projectId)?.revision ?? 0, ...(origin !== undefined && origin !== null ? { origin } : {}), args: {} });
      if (!r.ok) {
        // Put back what ran: the commands stepped the other way, the folders moved back.
        for (let j = 0; j < scenes.length; j++) this.deps.service.runCommand({ op: op === 'undo' ? 'redo' : 'undo', projectId, requestId: `req-${randomBytes(16).toString('hex')}`, expectedRevision: this.deps.service.undoHistory(projectId)?.revision ?? 0, args: {} });
        this.move(projectDir, to, from);
        return refuse(r.error.code, r.error.cls === 'conflict' ? 'conflict' : 'internal', `the scene edits of voxel world ${made.from}'s rename could not be ${op === 'undo' ? 'undone' : 'redone'}: ${r.error.message ?? r.error.code}`);
      }
      scenes.push(r);
    }
    this.deps.worlds.renamed(projectId, from, to);
    return answer(op, requestId, to, { from, to }, scenes, performance.now() - t0);
  }

  /** Why `to` cannot be a world's new name (null: it can): a folder of that name, or an object naming it. */
  private taken(projectId: string, projectDir: string, to: string): { ok: false; error: VoxelWorldError } | null {
    if (existsSync(worldFolder(projectDir, to))) return refuse('world_exists', 'conflict', `voxels/${to}/ is there already${existsSync(join(worldFolder(projectDir, to), VOXEL_WORLD_MANIFEST)) ? ' (a voxel world)' : ''}: choose another name`, '/args/to');
    const named = worldReferences(this.scenes(projectId), to);
    if (named.length > 0) return refuse('world_exists', 'conflict', `objects of the scenes name a world ${to} already (${describe(named)}): choose another name`, '/args/to');
    return null;
  }

  /** A world's folder and far cache moved aside into `put.aside`, its caches by name dropped. */
  private putAside(projectDir: string, put: DeletedWorld): { ok: true } | { ok: false; error: VoxelWorldError } {
    try {
      mkdirSync(put.aside, { recursive: true });
      renameSync(worldFolder(projectDir, put.world), join(put.aside, 'world'));
      moveIfThere(farCacheDir(projectDir, put.world), join(put.aside, 'far'));
      moveIfThere(farLightDir(projectDir, put.world), join(put.aside, 'light'));
    } catch (e) {
      // The far cache is the one that may have failed: the folder goes back, the cache is made again from it.
      if (existsSync(join(put.aside, 'world')) && !existsSync(worldFolder(projectDir, put.world))) renameSync(join(put.aside, 'world'), worldFolder(projectDir, put.world));
      return refuse('write_failed', 'internal', `voxels/${put.world}/ could not be moved aside: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.dropCaches(projectDir, put.world);
    return { ok: true };
  }

  /** A world's folder and far cache moved to a new name, its caches by the old name dropped. */
  private move(projectDir: string, from: string, to: string): { ok: true } | { ok: false; error: VoxelWorldError } {
    try {
      renameSync(worldFolder(projectDir, from), worldFolder(projectDir, to));
    } catch (e) {
      return refuse('write_failed', 'internal', `voxels/${from}/ could not be renamed ${to}: ${e instanceof Error ? e.message : String(e)}`);
    }
    // A cache under the new name is not this world's; one that cannot be moved is made again from the folder.
    rmSync(farCacheDir(projectDir, to), { recursive: true, force: true });
    this.dropCaches(projectDir, to);
    try {
      moveIfThere(farCacheDir(projectDir, from), farCacheDir(projectDir, to));
    } catch {
      rmSync(farCacheDir(projectDir, from), { recursive: true, force: true });
    }
    rmSync(farLightDir(projectDir, to), { recursive: true, force: true });
    try {
      moveIfThere(farLightDir(projectDir, from), farLightDir(projectDir, to));
    } catch {
      // The bakes stay behind under the old name: the world is drawn without them until it is baked again.
      rmSync(farLightDir(projectDir, from), { recursive: true, force: true });
    }
    this.dropCaches(projectDir, from);
    return { ok: true };
  }

  /**
   * Every object naming `from` pointed at `to`: one `setComponent` a scene and component, through the project's
   * pipeline. A refusal takes back what ran (the history's redo tail dropped) and answers why.
   */
  private pointAll(projectId: string, from: string, to: string, origin: unknown): { ok: true; results: MutationResult[] } | { ok: false; error: VoxelWorldError } {
    const groups = new Map<string, WorldReference[]>();
    for (const r of worldReferences(this.scenes(projectId), from)) {
      const key = `${r.sceneId ?? ''}\u0000${r.component}`;
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
    }
    const results: MutationResult[] = [];
    for (const refs of groups.values()) {
      const [first, ...rest] = refs;
      const env = { op: 'setComponent', projectId, requestId: `req-${randomBytes(16).toString('hex')}`, expectedRevision: this.deps.service.undoHistory(projectId)?.revision ?? 0, ...(origin !== undefined && origin !== null ? { origin } : {}), args: { entityId: first!.entityId, component: first!.component, value: { world: to }, ...(rest.length > 0 ? { entityIds: rest.map((r) => r.entityId) } : {}) } };
      const r = this.deps.service.runCommand(env);
      if (!r.ok) {
        for (let i = 0; i < results.length; i++) this.deps.service.runCommand({ op: 'undo', projectId, requestId: `req-${randomBytes(16).toString('hex')}`, expectedRevision: this.deps.service.undoHistory(projectId)?.revision ?? 0, args: {} });
        if (results.length > 0) this.deps.service.dropRedoTail(projectId);
        return refuse(r.error.code, r.error.cls === 'conflict' ? 'conflict' : 'validation', `object ${first!.entityId}'s ${first!.component} could not be pointed at ${to}: ${r.error.message ?? r.error.code}`);
      }
      results.push(r);
    }
    return { ok: true, results };
  }
}

/** The objects naming a world, for a message: `scene s (e1 voxelWorld, e2 waterBody)` a scene. */
function describe(named: readonly WorldReference[]): string {
  const by = new Map<string, string[]>();
  for (const r of named) (by.get(r.sceneId ?? 'the main scene') ?? by.set(r.sceneId ?? 'the main scene', []).get(r.sceneId ?? 'the main scene')!).push(`${r.entityId} ${r.component}`);
  return [...by].map(([s, list]) => `scene ${s} (${list.slice(0, 8).join(', ')}${list.length > 8 ? `, … ${list.length}` : ''})`).join('; ');
}

/** A delete refused while objects name the world: the answer names them. */
function inUse(world: string, named: readonly WorldReference[]): { ok: false; error: VoxelWorldError } {
  return { ok: false, error: { code: 'world_in_use', cls: 'conflict', message: `voxel world ${world} is named by ${describe(named)}: point them at another world or delete them first`, path: '/args/world', named: named.map((r) => ({ sceneId: r.sceneId, entityId: r.entityId, component: r.component })) } };
}
