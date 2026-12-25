/**
 * Biomes naming a voxel material the project no longer has as ground (the
 * material deleted, or its id or use changed after the biome was set): one
 * Problems line a biome and material id, saying where it names it. The
 * biome stands as it is; `setBiome` refuses only an id the biome newly
 * names, so it is still edited.
 *
 * Checked when the project loads (once a backend run), then after a change
 * to a biome or a material; a line whose cause is gone is withdrawn.
 */
import { biomeGroundIds, biomeMissingMaterials, type BiomeDef } from '@thirdlight/project-model/biome';
import type { BindableMaterial } from '@thirdlight/project-model';
import type { WorkspaceService } from '@thirdlight/workspace';

/** The Problems code of a biome naming a material that is not one of the project's ground materials. */
export const BIOME_MATERIAL_MISSING = 'biome_material_missing';

export interface BiomeProblemChecker {
  loaded(projectId: string): void;
  /** Forgets what it recorded for the project (its log was cleared): its next check records what still holds. */
  forget(projectId: string): void;
  /** `change`: the applied change (its `type`, the kind of change). */
  changed(projectId: string, change: unknown): void;
  /** Checks run since start (the tests count them). */
  readonly stats: { checks: number };
}

/** Changes that can change what a biome names or what the project's ground materials are. */
const CHANGES = new Set(['setBiome', 'setMaterial', 'setMaterials', 'deleteMaterial', 'deleteResources']);

/** The lines of a content block: one a biome and missing id. */
export function biomeProblemLines(content: { readonly biomes?: readonly BiomeDef[]; readonly materials?: readonly BindableMaterial[] } | null): string[] {
  const biomes = content?.biomes ?? [];
  if (biomes.length === 0) return [];
  const ground = biomeGroundIds(content?.materials ?? []);
  const out: string[] = [];
  for (const b of biomes) {
    for (const m of biomeMissingMaterials(b, ground)) out.push(`biome "${b.name}" (${b.biomeId}) names voxel material ${m.material} at ${m.path}, which no terrain or construction material of the project has: those columns keep the ground below; pick another material in its Biome card`);
  }
  return out;
}

export function createBiomeProblemChecker(deps: {
  service: Pick<WorkspaceService, 'readCapturedV3'>;
  recordProblem: (projectId: string, code: string, message: string) => void;
  withdrawProblem: (projectId: string, code: string, message: string) => void;
  logStartup: (line: string) => void;
  closed: () => boolean;
}): BiomeProblemChecker {
  /** Per project: the lines last logged. */
  const last = new Map<string, Set<string>>();
  const stats = { checks: 0 };
  const check = (projectId: string): void => {
    try {
      stats.checks++;
      const captured = deps.service.readCapturedV3(projectId);
      if (!captured.ok) return;
      const before = last.get(projectId);
      const now = new Set(biomeProblemLines(captured.read.content as never));
      for (const line of before ?? []) if (!now.has(line)) deps.withdrawProblem(projectId, BIOME_MATERIAL_MISSING, line);
      for (const line of now) if (before?.has(line) !== true) deps.recordProblem(projectId, BIOME_MATERIAL_MISSING, line);
      last.set(projectId, now);
    } catch (e) {
      deps.logStartup(`biome check of ${projectId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    forget(projectId) {
      last.delete(projectId);
    },
    stats,
    loaded(projectId) {
      if (!last.has(projectId)) check(projectId);
    },
    changed(projectId, change) {
      if (deps.closed() || !last.has(projectId)) return;
      const type = (change as { type?: unknown } | null)?.type;
      if (typeof type === 'string' && CHANGES.has(type)) check(projectId);
    },
  };
}
