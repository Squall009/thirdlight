/**
 * Material seams dressed twice (the owner's: no winner rule): where two
 * materials of one role meet on a flat wall and both materials' kits fill
 * the seam slot, both pieces draw, and the project's Problems name the two
 * materials and a place until the author leaves the slot filled in one kit
 * only. The pairs come from the kits and materials (project-model
 * `seamOverlapPairs`); a place is looked for in the voxel worlds' cells on
 * disk only when a pair exists (workspace `SeamOverlapIndex`), which is
 * rare: seam kits are set on purpose on a few materials.
 *
 * Read whole when the project loads and after a change to kits or materials,
 * in a pass that yields to the backend's other work as it goes (never on a
 * request's path); after a voxel edit, only the chunks the edit changed and
 * those round them (each coalesced, one pass at a time a project). A line is
 * logged when it appears and withdrawn when it goes.
 */
import type { SeamOverlapPair } from '@thirdlight/project-model';
import { SeamOverlapIndex, seamPairsOf, type SeamOverlapPlace, type WorkspaceService } from '@thirdlight/workspace';

/** The problems log code of a seam both materials' kits dress. */
export const VOXEL_SEAM_OVERLAP_CODE = 'voxel_seam_overlap';

/** The change types that can change which kits fill a seam slot. */
const RELEVANT = new Set(['setVoxelKit', 'deleteVoxelKit', 'setMaterial', 'setMaterials', 'deleteMaterial', 'deleteResources']);

/** How long after a change the check runs (one check for a burst of strokes). */
const SETTLE_MS = 250;

/** The line naming a place a pair's seam is dressed twice. */
export function seamOverlapLine(pair: SeamOverlapPair, place: SeamOverlapPlace): string {
  const kind = place.kind === 'seam-horizontal' ? 'horizontal' : 'vertical';
  const grid = place.grid === 0 ? '' : ` grid ${place.grid}`;
  // The problems log keeps 256 characters a line: the names first, the place, then what to do.
  return `Kits "${pair.kits[0]}" and "${pair.kits[1]}" both dress the ${kind} seam of "${pair.names[0]}" (${pair.materials[0]}) and "${pair.names[1]}" (${pair.materials[1]}): both draw, e.g. world "${place.world}"${grid} cell (${place.cell.join(', ')}). Fill ${place.kind} in one kit only.`;
}

/** What a voxel edit changed, as the backend tells its clients (protocol `VoxelsChangedPayload`): the world's chunks and each structure grid's. */
export interface SeamVoxelEdit {
  readonly world: string;
  readonly chunks: ReadonlyArray<readonly [number, number, number]>;
  /** `box`: the chunks are not listed (every chunk of the change's box may have changed). */
  readonly reread?: 'box';
  readonly grids?: ReadonlyArray<{ readonly grid: number; readonly chunks: ReadonlyArray<readonly [number, number, number]> }>;
}

export interface VoxelSeamProblemChecker {
  /** Read everything again now (the lines once done), or null when the project cannot be read. */
  check(projectId: string): Promise<string[] | null>;
  loaded(projectId: string): void;
  changed(projectId: string, change: unknown): void;
  /** A voxel edit landed (a stroke, an undo or redo of one). */
  voxelsChanged(projectId: string, edit: SeamVoxelEdit): void;
  /** Forgets the lines it recorded for the project (its log was cleared): its next pass records what still holds. */
  forget(projectId: string): void;
  /** The project's index as it stands (null: none yet): what a check has read, counted. */
  index(projectId: string): SeamOverlapIndex | null;
  /** Resolves once every pass asked for so far has run (tests). */
  idle(projectId: string): Promise<void>;
}

/** One project's state: its pairs and index, the edits waiting, and the pass under way (one at a time). */
interface ProjectSeams {
  pairs: readonly SeamOverlapPair[];
  key: string;
  index: SeamOverlapIndex;
  lines: Set<string>;
  edits: Map<string, { world: string; grid: number; chunks: Map<string, readonly [number, number, number]> }>;
  queue: Promise<void>;
}

/** The backend's turn to answer others between parts of a pass. */
const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export function createVoxelSeamProblemChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3' | 'projectDir'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): VoxelSeamProblemChecker {
  const projects = new Map<string, ProjectSeams>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const publish = (projectId: string, st: ProjectSeams): string[] => {
    const now = new Set(st.index.places().map((place) => seamOverlapLine(st.pairs[st.index.pairs.indexOf(place.pair)]!, place)));
    for (const line of st.lines) if (!now.has(line)) deps.withdrawProblem(projectId, VOXEL_SEAM_OVERLAP_CODE, line);
    for (const line of now) if (!st.lines.has(line)) deps.recordProblem(projectId, VOXEL_SEAM_OVERLAP_CODE, line);
    st.lines = now;
    return [...now];
  };
  /** Runs `job` after the project's pass under way (one at a time a project); a failure is logged. */
  const enqueue = (projectId: string, st: ProjectSeams, job: () => Promise<void>): Promise<void> => {
    st.queue = st.queue.then(async () => {
      if (deps.closed() || projects.get(projectId) !== st) return;
      try {
        await job();
      } catch (e) {
        deps.logStartup(`voxel seam check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    return st.queue;
  };
  /** The pairs read again; a new set (or `force`) reads every world again. Null: the project cannot be read. */
  const refresh = (projectId: string, force: boolean): Promise<string[] | null> => {
    const captured = deps.service.readCapturedV3(projectId);
    const dir = deps.service.projectDir(projectId);
    if (!captured.ok) return Promise.resolve(null);
    const { pairs, asked } = seamPairsOf(captured.read.content);
    const key = JSON.stringify(pairs);
    const before = projects.get(projectId);
    // The same pairs: the index as kept is current (the edits keep it so).
    if (before !== undefined && before.key === key && !force) return before.queue.then(() => [...before.lines]);
    const mine: ProjectSeams = { pairs, key, index: new SeamOverlapIndex(dir ?? '', dir === null ? [] : asked), lines: before?.lines ?? new Set(), edits: new Map(), queue: before?.queue ?? Promise.resolve() };
    projects.set(projectId, mine);
    let out: string[] = [];
    return enqueue(projectId, mine, async () => {
      mine.edits.clear();
      await mine.index.scanAll(pause);
      out = publish(projectId, mine);
    }).then(() => out);
  };
  const flushEdits = (projectId: string): void => {
    const st = projects.get(projectId);
    if (st === undefined) return;
    void enqueue(projectId, st, async () => {
      const edits = [...st.edits.values()];
      st.edits.clear();
      for (const e of edits) await st.index.changed(e.world, e.grid, [...e.chunks.values()], pause);
      publish(projectId, st);
    });
  };
  /** `run` once, SETTLE_MS after the first of a burst of changes of one kind (`what`). */
  const schedule = (projectId: string, what: string, run: (projectId: string) => void): void => {
    const k = `${what}|${projectId}`;
    if (deps.closed() || timers.has(k)) return;
    const t = setTimeout(() => {
      timers.delete(k);
      if (!deps.closed()) run(projectId);
    }, SETTLE_MS);
    (t as { unref?: () => void }).unref?.();
    timers.set(k, t);
  };
  const due = new Set<string>();
  return {
    check: (projectId) => refresh(projectId, true),
    loaded(projectId) {
      // Off the request's path: the pass starts once the request is answered, and yields as it goes.
      if (!projects.has(projectId) && !due.has(projectId)) {
        due.add(projectId);
        setImmediate(() => {
          due.delete(projectId);
          if (!deps.closed()) void refresh(projectId, false);
        });
      }
    },
    changed(projectId, change) {
      const type = (change as { type?: unknown } | null)?.type;
      if (typeof type === 'string' && RELEVANT.has(type)) schedule(projectId, 'pairs', (id) => void refresh(id, false));
    },
    voxelsChanged(projectId, edit) {
      const st = projects.get(projectId);
      if (st === undefined || st.pairs.length === 0) return;
      // A change that lists no chunks (a box re-read): the seams are scanned again whole, as after a load.
      if (edit.reread === 'box') return schedule(projectId, 'reread', (id) => void refresh(id, true));
      const add = (grid: number, chunks: ReadonlyArray<readonly [number, number, number]>): void => {
        const k = `${edit.world}|${grid}`;
        let e = st.edits.get(k);
        if (e === undefined) st.edits.set(k, (e = { world: edit.world, grid, chunks: new Map() }));
        for (const c of chunks) e.chunks.set(c.join(','), c);
      };
      add(0, edit.chunks);
      for (const g of edit.grids ?? []) add(g.grid, g.chunks);
      schedule(projectId, 'edits', flushEdits);
    },
    forget(projectId) {
      const st = projects.get(projectId);
      if (st !== undefined) st.lines = new Set();
    },
    index: (projectId) => projects.get(projectId)?.index ?? null,
    idle: (projectId) => projects.get(projectId)?.queue ?? Promise.resolve(),
  };
}
