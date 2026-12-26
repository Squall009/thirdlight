/**
 * The project problems log (the editor's Problems tab and MCP read it) and the
 * checks that fill it: what the project's open reported, its materials'
 * graphs, missing files, scripts naming unloadable assets, kits, voxel kits,
 * retired systems, vertex paint, height slots, occluders, held model images,
 * stamped objects whose cells pass with no collider, model pieces that are gone and dressing species' models. Each
 * check runs when an editor loads the project and again after a change that
 * can matter to it.
 */
import type { WorkspaceService } from '@thirdlight/workspace';

import { IMPORT_CHANGES } from './asset-changes';
import { audioPlaybackProblems } from './audio-gaps';
import type { AssetFileCheck } from './asset-files';
import { createPrefabProblemChecker } from './prefab-problems';
import { createMigrated2DProblemChecker } from './migrated-2d-problems';
import { createSplineProblemChecker } from './spline-problems';
import { createStampPassProblemChecker } from './stamp-pass-problems';
import { createRetiredSystemsProblemChecker } from './retired-systems-problems';
import { createHeightAlphaProblems, type HeightAlphaChecks } from './height-alpha';
import { createBiomeProblemChecker } from './biome-problems';
import { createHeldImagesChecker } from './held-images';
import { createMaterialProblemChecker, materialProblemLine, type MaterialRow } from './material-problems';
import { createMissingFiles } from './missing-files';
import { createMissingPieceProblemChecker } from './missing-piece-problems';
import { createOccluderProblemChecker } from './occluder-problems';
import { createPaintProblemChecker } from './paint-problems';
import { createScriptNameChecker } from './script-name-problems';
import { createDressingModelProblemChecker } from './dressing-model-problems';
import { createSpriteProblemChecker } from './sprite-problems';
import type { VoxelKitCheckReport } from '@thirdlight/project-model/voxel-kit-check';
import { createVoxelKitProblemChecker } from './voxel-kit-problems';
import { createVoxelSetProblemChecker } from './voxel-set-problems';
import { createVoxelFileProblems } from './voxel-file-problems';
import { PROBLEM_LINE_CHARS } from './problem-line';
import { createVoxelSeamProblemChecker, type SeamVoxelEdit } from './voxel-seam-problems';
import type { TextureEncoder } from './texture-encode';

/** One recorded problem: bounded, log-safe (no secrets, no host paths). */
export interface Problem {
  seq: number;
  at: string;
  source: 'command' | 'import' | 'compile' | 'play' | 'export' | 'workspace' | 'retired-systems';
  code: string;
  message: string;
}

export type RecordProblem = (projectId: string, source: Problem['source'], code: string, message: string) => void;

/** The newest problems a project keeps; older ones fall off the log. */
const PROBLEMS_PER_PROJECT = 200;

/** Take a problem a check has seen settled off the log (every entry with this code and message). */
export type WithdrawProblem = (projectId: string, code: string, message: string) => void;

export interface ProblemLog {
  readonly record: RecordProblem;
  readonly withdraw: WithdrawProblem;
  /** The project's problems, oldest first. */
  list(projectId: string): readonly Problem[];
  /**
   * Takes the project's entries with `seq ≤ upToSeq` off the log (all it holds when absent), in one
   * `problems.withdrawn` frame (none when nothing went); the sequence numbers go on from where they were.
   * Returns how many went.
   */
  clear(projectId: string, upToSeq?: number): number;
}

/** The bounded per-project log; each new problem also goes to the project's connected editor. */
export function createProblemLog(deps: { nowMs: () => number; sendToProject: (projectId: string, frame: Record<string, unknown>) => void }): ProblemLog {
  const problems = new Map<string, Problem[]>();
  let problemSeq = 0;
  const record: RecordProblem = (projectId, source, code, message) => {
    problemSeq += 1;
    const entry: Problem = { seq: problemSeq, at: new Date(deps.nowMs()).toISOString(), source, code, message: message.slice(0, PROBLEM_LINE_CHARS) };
    const list = problems.get(projectId) ?? [];
    list.push(entry);
    if (list.length > PROBLEMS_PER_PROJECT) list.splice(0, list.length - PROBLEMS_PER_PROJECT);
    problems.set(projectId, list);
    // The Problems query returns it anyway when the editor misses this.
    deps.sendToProject(projectId, { type: 'problems.added', problem: entry });
  };
  const withdraw: WithdrawProblem = (projectId, code, message) => {
    const list = problems.get(projectId);
    const text = message.slice(0, PROBLEM_LINE_CHARS);
    const gone = (list ?? []).filter((p) => p.code === code && p.message === text).map((p) => p.seq);
    if (list === undefined || gone.length === 0) return;
    problems.set(projectId, list.filter((p) => !gone.includes(p.seq)));
    deps.sendToProject(projectId, { type: 'problems.withdrawn', seqs: gone });
  };
  const clear = (projectId: string, upToSeq?: number): number => {
    const list = problems.get(projectId) ?? [];
    const gone = list.filter((p) => upToSeq === undefined || p.seq <= upToSeq).map((p) => p.seq);
    if (gone.length === 0) return 0;
    const left = list.filter((p) => upToSeq !== undefined && p.seq > upToSeq);
    if (left.length === 0) problems.delete(projectId);
    else problems.set(projectId, left);
    deps.sendToProject(projectId, { type: 'problems.withdrawn', seqs: gone });
    return gone.length;
  };
  return { record, withdraw, clear, list: (projectId) => problems.get(projectId) ?? [] };
}

export interface ProjectChecksDeps {
  readonly service: WorkspaceService;
  readonly recordProblem: RecordProblem;
  readonly withdrawProblem: WithdrawProblem;
  readonly logStartup: (message: string) => void;
  readonly closed: () => boolean;
  readonly textureEncoder: TextureEncoder;
  readonly heightChecks: HeightAlphaChecks;
  readonly assetFiles: AssetFileCheck;
  /** Structures an older generator wrote (the regenerate-all step is due for them; absent: none known). */
  readonly structuresDue?: (projectId: string) => number;
  /** Splines a `rewriteSplines` would change (absent: none known). */
  readonly splinesDue?: (projectId: string) => Promise<ReadonlyArray<{ readonly entityId: string; readonly world: string }>>;
}

/**
 * Whether a change can change a material's compile: the materials
 * themselves, a standalone graph (a material function), or the texture
 * assets a graph samples. A scene edit or any other content edit cannot,
 * and the check reads the whole project.
 */
const changeReachesMaterials = (change: unknown): boolean => MATERIAL_CHANGES.has((change as { type?: unknown } | null)?.type) || changesAssetRecords(change);
const MATERIAL_CHANGES: ReadonlySet<unknown> = new Set(['setMaterial', 'setMaterials', 'setGraph', 'graphEdit']);
/** Whether a change adds, removes, moves or re-imports an asset record (what the missing-file walk reads). */
const changesAssetRecords = (change: unknown): boolean => RECORD_CHANGES.has((change as { type?: unknown } | null)?.type);
const RECORD_CHANGES: ReadonlySet<unknown> = new Set([...IMPORT_CHANGES, 'removeAsset', 'importResources', 'deleteResources', 'setAssetOptions']);

export function createProjectChecks(deps: ProjectChecksDeps) {
  const { service, recordProblem, logStartup, closed } = deps;
  const as = (source: Problem['source']) => (projectId: string, code: string, message: string): void => recordProblem(projectId, source, code, message);

  // The missing asset files (read at the first problems query and after each file check or asset change).
  const missingFiles = createMissingFiles({ service, recordProblem: as('workspace'), logStartup, closed });
  // Scripts that name an asset that is not loadable (checked on load and after a change that can matter).
  const scriptNames = createScriptNameChecker({ service, recordProblem: as('compile'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  // Voxel kits against the case catalogue, their meshes' files and (opted in) the draft trim layout.
  const voxelKitProblems = createVoxelKitProblemChecker({ service, recordProblem: as('workspace'), logStartup, closed });
  // Material seams both materials' kits dress (no winner rule): the two materials and a place, until one kit leaves the slot.
  const seamProblems = createVoxelSeamProblemChecker({ service, recordProblem: as('workspace'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  // Linked prefab copies assembly could not make as stored (checked on load and after changes to copies or prefabs).
  const prefabProblems = createPrefabProblemChecker({ service, recordProblem: as('workspace'), logStartup, closed });
  // What the upgrade of a former 2D project converted, until each item is saved again (checked on load and after changes while any is open).
  const migrated2D = createMigrated2DProblemChecker({ service, recordProblem: as('workspace'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  // The formats the voxel world retired that the project still holds (checked on load and after changes while it holds any).
  const splineProblems = createSplineProblemChecker({ due: deps.splinesDue ?? (() => Promise.resolve([])), recordProblem: as('workspace'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  const retiredSystems = createRetiredSystemsProblemChecker({ service, recordProblem: as('retired-systems'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  // Voxel sets naming a texture that is not a single-image KTX2 with its whole chain (drawn flat; checked on load and after changes).
  const voxelSets = createVoxelSetProblemChecker({ service, recordProblem: as('import'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  // Voxel world files that cannot be read (told each time a page opens a world).
  const voxelFiles = createVoxelFileProblems({ recordProblem: as('workspace'), withdrawProblem: deps.withdrawProblem });
  // Biomes naming a material the project no longer has as ground (checked on load and after biome and material changes).
  const biomeProblems = createBiomeProblemChecker({ service, recordProblem: as('workspace'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  // Vertex paint a reimport left without its mesh (checked on load and after changes that can matter).
  const paintProblems = createPaintProblemChecker({ service, recordProblem: as('workspace'), logStartup, closed });
  // Textures in a layered surface's height slots without height in A (checked on load and after material and texture changes).
  const heightProblems = createHeightAlphaProblems({ service, checks: deps.heightChecks, recordProblem: as('import'), logStartup, closed });
  // Models' `_OCC` stand-ins that are ignored, being outside their piece (checked on load and after imports).
  const occluderProblems = createOccluderProblemChecker({ service, recordProblem: as('import'), logStartup, closed });
  // Stamped objects whose cells do not collide with no collider of their own (checked on load and after changes).
  const stampPasses = createStampPassProblemChecker({ service, recordProblem: as('workspace'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  // Objects showing a piece their model's file no longer holds (checked on load and after changes).
  const missingPieces = createMissingPieceProblemChecker({ service, recordProblem: as('workspace'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  // Dressing species whose model is missing, has one level only, or ends on a heavy level (checked on load and after changes).
  const dressingModels = createDressingModelProblemChecker({ service, recordProblem: as('workspace'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  // Sprite sheets whose images are missing, changed, or compressed with their frames too close (checked on load and after sheet and asset changes).
  const spriteProblems = createSpriteProblemChecker({ service, recordProblem: as('workspace'), withdrawProblem: deps.withdrawProblem, logStartup, closed });
  // Models still holding images when the project extracts every model's: extracted where their files are, the rest listed.
  const heldImages = createHeldImagesChecker({ service, extract: deps.assetFiles.extractModels, recordProblem: as('import'), logStartup, closed });

  // Graph materials' problems (checked on load and after every change).
  const materialChecker = createMaterialProblemChecker();
  const materialCheckTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Check a project's materials now; problems that appeared or changed go to the problems log. Null: the project cannot be read. */
  const checkMaterials = (projectId: string): MaterialRow[] | null => {
    if (closed()) return null;
    const t = materialCheckTimers.get(projectId);
    if (t !== undefined) {
      clearTimeout(t);
      materialCheckTimers.delete(projectId);
    }
    const captured = service.readCapturedV3(projectId);
    if (!captured.ok) return null;
    const { rows, changed } = materialChecker.update(projectId, captured.read.content);
    for (const r of changed) recordProblem(projectId, 'compile', 'material_graph_problems', materialProblemLine(r));
    return rows;
  };
  const checkMaterialsLogged = (projectId: string): void => {
    try {
      checkMaterials(projectId);
    } catch (e) {
      logStartup(`material check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  /** After a change: check soon (coalesced; off the request's path). */
  const scheduleMaterialCheck = (projectId: string): void => {
    if (closed() || materialCheckTimers.has(projectId)) return;
    const t = setTimeout(() => {
      materialCheckTimers.delete(projectId);
      checkMaterialsLogged(projectId);
    }, 25);
    (t as { unref?: () => void }).unref?.();
    materialCheckTimers.set(projectId, t);
  };

  return {
    missingFiles,
    heightProblems,
    /** The project's material rows: the last check, else a check now (the load). */
    /** Every voxel kit's whole check report now (each rule's row, every slot mesh's triangles and textures); null: the project cannot be read. */
    voxelKitReports: (projectId: string): VoxelKitCheckReport[] | null => voxelKitProblems.check(projectId),
    materialRows: (projectId: string): MaterialRow[] | null => (materialCheckTimers.has(projectId) ? null : materialChecker.last(projectId)) ?? checkMaterials(projectId),
    /** The project was read for an editor or the Problems query: the checks that run on load run (each once). */
    loaded(projectId: string): void {
      // What the open's format upgrade did (files written, older versions kept, the report's name) goes to the log once.
      for (const note of service.takeUpgradeNotes(projectId)) recordProblem(projectId, 'workspace', 'project_upgraded', note);
      for (const p of service.takeOpenProblems(projectId)) recordProblem(projectId, 'workspace', p.code, p.message);
      scriptNames.loaded(projectId);
      voxelKitProblems.loaded(projectId);
      seamProblems.loaded(projectId);
      heldImages.loaded(projectId);
      prefabProblems.loaded(projectId);
      migrated2D.loaded(projectId);
      retiredSystems.loaded(projectId);
      voxelSets.loaded(projectId);
      biomeProblems.loaded(projectId);
      paintProblems.loaded(projectId);
      heightProblems.loaded(projectId);
      occluderProblems.loaded(projectId);
      stampPasses.loaded(projectId);
      missingPieces.loaded(projectId);
      dressingModels.loaded(projectId);
      spriteProblems.loaded(projectId);
      // A diagnostic only: regenerating is a command the designer sends (one undoable step), never done on open.
      const due = deps.structuresDue?.(projectId) ?? 0;
      splineProblems.loaded(projectId);
      if (due > 0) recordProblem(projectId, 'workspace', 'structures_need_regenerating', `${due} structure${due === 1 ? '' : 's'} need${due === 1 ? 's' : ''} regenerating: written by an older building generator; send regenerateStructures (one undo step) to write them again`);
    },
    /** A voxel edit landed: the seams both kits dress are looked for again (only while a pair of seam kits exists). */
    voxelsChanged: (projectId: string, edit: SeamVoxelEdit): void => seamProblems.voxelsChanged(projectId, edit),
    /** A page opened a voxel world: its files that cannot be read, a line each. */
    voxelFilesRead: voxelFiles.read,
    /** The seam overlap check (tests read what its passes read, and wait for them). */
    seams: seamProblems,
    /** A `rewriteSplines` ran: the splines' lines checked again. */
    splinesRewritten: (projectId: string): Promise<void> => splineProblems.rewritten(projectId),
    /**
     * The project's log was cleared: each check forgets what it recorded, so its next ordinary run (the next
     * Problems query, editor load or change that matters to it) records again what still holds. Nothing runs now.
     */
    cleared(projectId: string): void {
      for (const c of [missingFiles, scriptNames, voxelKitProblems, seamProblems, heldImages, prefabProblems, migrated2D, retiredSystems, voxelSets, biomeProblems, paintProblems, heightProblems, occluderProblems, stampPasses, missingPieces, dressingModels, spriteProblems, splineProblems, voxelFiles]) c.forget(projectId);
      materialChecker.forget(projectId);
    },
    /** An editor loading the project: its materials are checked (once; after that, after each change). */
    loadedByEditor(projectId: string): void {
      if (materialChecker.last(projectId) === null) checkMaterialsLogged(projectId);
    },
    /** An applied change: the checks it can matter to run again. */
    changed(projectId: string, change: unknown): void {
      // Materials are checked again after a change that can change what they compile to.
      if (changeReachesMaterials(change)) {
        scheduleMaterialCheck(projectId);
        // Only an asset-record change can change which files are missing (the walk stats every asset, which
        // on a big project costs a noticeable main-thread pause per burst of graph edits); a material or
        // graph edit can only change what uses the files already listed.
        if (changesAssetRecords(change)) missingFiles.schedule(projectId);
        else missingFiles.scheduleUses(projectId);
      }
      scriptNames.changed(projectId, change);
      voxelKitProblems.changed(projectId, change);
      seamProblems.changed(projectId, change);
      heldImages.changed(projectId, change);
      prefabProblems.changed(projectId, change);
      migrated2D.changed(projectId);
      retiredSystems.changed(projectId);
      voxelSets.changed(projectId, change);
      biomeProblems.changed(projectId, change);
      paintProblems.changed(projectId, change);
      heightProblems.changed(projectId, change);
      occluderProblems.changed(projectId, change);
      stampPasses.changed(projectId);
      missingPieces.changed(projectId);
      dressingModels.changed(projectId);
      spriteProblems.changed(projectId, change);
      for (const line of audioPlaybackProblems(change)) recordProblem(projectId, 'import', 'audio_browser_support', line);
    },
    /** No material check after close (it would open the project again). */
    dispose(): void {
      for (const t of materialCheckTimers.values()) clearTimeout(t);
      materialCheckTimers.clear();
    },
  };
}

export type ProjectChecks = ReturnType<typeof createProjectChecks>;
