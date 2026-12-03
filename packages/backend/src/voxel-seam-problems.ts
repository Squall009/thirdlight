/**
 * Material seams dressed twice (owner 2026-12-02: no winner rule): where two
 * materials of one role meet on a flat wall and both materials' kits fill
 * the seam slot, both pieces draw, and the project's Problems name the two
 * materials and a place until the author leaves the slot filled in one kit
 * only. The pairs come from the kits and materials (project-model
 * `seamOverlapPairs`); a place is looked for in the voxel worlds' cells on
 * disk only when a pair exists (workspace `seamOverlapPlaces`), which is
 * rare: seam kits are set on purpose on a few materials.
 *
 * Checked when the project loads, after a change to kits or materials and
 * after a voxel edit (each coalesced); a line is logged when it appears and
 * withdrawn when it goes.
 */
import { seamOverlapPairs, type BindableMaterial, type SeamOverlapPair, type SeamPairKit } from '@thirdlight/project-model';
import { seamOverlapPlaces, type SeamOverlapPlace, type WorkspaceService } from '@thirdlight/workspace';

/** The problems log code of a seam both materials' kits dress. */
export const VOXEL_SEAM_OVERLAP_CODE = 'voxel_seam_overlap';

/** The change types that can change which kits fill a seam slot. */
const RELEVANT = new Set(['setVoxelKit', 'deleteVoxelKit', 'setMaterial', 'setMaterials', 'deleteMaterial']);

/** How long after a change the check runs (one check for a burst of strokes). */
const SETTLE_MS = 250;

/** The line naming a place a pair's seam is dressed twice. */
export function seamOverlapLine(pair: SeamOverlapPair, place: SeamOverlapPlace): string {
  const kind = place.kind === 'seam-horizontal' ? 'horizontal' : 'vertical';
  const grid = place.grid === 0 ? '' : ` grid ${place.grid}`;
  // The problems log keeps 256 characters a line: the names first, the place, then what to do.
  return `Kits "${pair.kits[0]}" and "${pair.kits[1]}" both dress the ${kind} seam of "${pair.names[0]}" (${pair.materials[0]}) and "${pair.names[1]}" (${pair.materials[1]}): both draw, e.g. world "${place.world}"${grid} cell (${place.cell.join(', ')}). Fill ${place.kind} in one kit only.`;
}

export interface VoxelSeamProblemChecker {
  /** Check now (logging lines that appeared, withdrawing those gone); the lines, or null when the project cannot be read. */
  check(projectId: string): string[] | null;
  loaded(projectId: string): void;
  changed(projectId: string, change: unknown): void;
  /** A voxel edit landed (a stroke, an undo or redo of one). */
  voxelsChanged(projectId: string): void;
}

export function createVoxelSeamProblemChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3' | 'projectDir'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): VoxelSeamProblemChecker {
  const last = new Map<string, Set<string>>();
  /** Per project: whether any pair exists (no pair: a voxel edit cannot make an overlap). */
  const paired = new Map<string, boolean>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const check = (projectId: string): string[] | null => {
    const captured = deps.service.readCapturedV3(projectId);
    if (!captured.ok) return null;
    const content = captured.read.content as unknown as { voxelKits?: SeamPairKit[]; materials?: (BindableMaterial & { name?: string })[] };
    const pairs = seamOverlapPairs(content.voxelKits ?? [], content.materials ?? []);
    paired.set(projectId, pairs.length > 0);
    const dir = deps.service.projectDir(projectId);
    const places = pairs.length === 0 || dir === null ? [] : seamOverlapPlaces(dir, pairs.map((p) => ({ materials: p.materials, kinds: p.kinds })));
    const now = new Set(places.map((place) => seamOverlapLine(pairs.find((p) => p.materials[0] === place.pair.materials[0] && p.materials[1] === place.pair.materials[1])!, place)));
    const before = last.get(projectId);
    for (const line of before ?? []) if (!now.has(line)) deps.withdrawProblem(projectId, VOXEL_SEAM_OVERLAP_CODE, line);
    for (const line of now) if (before?.has(line) !== true) deps.recordProblem(projectId, VOXEL_SEAM_OVERLAP_CODE, line);
    last.set(projectId, now);
    return [...now];
  };
  const safeCheck = (projectId: string): void => {
    try {
      check(projectId);
    } catch (e) {
      deps.logStartup(`voxel seam check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const schedule = (projectId: string): void => {
    if (deps.closed() || timers.has(projectId)) return;
    const t = setTimeout(() => {
      timers.delete(projectId);
      if (!deps.closed()) safeCheck(projectId);
    }, SETTLE_MS);
    (t as { unref?: () => void }).unref?.();
    timers.set(projectId, t);
  };
  return {
    check,
    loaded(projectId) {
      if (!last.has(projectId)) safeCheck(projectId);
    },
    changed(projectId, change) {
      const type = (change as { type?: unknown } | null)?.type;
      if (typeof type === 'string' && RELEVANT.has(type)) schedule(projectId);
    },
    voxelsChanged(projectId) {
      if (paired.get(projectId) === true) schedule(projectId);
    },
  };
}
