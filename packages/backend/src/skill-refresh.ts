/**
 * Keeps a folder project's copy of the agent skill the one this engine ships:
 * looked at when the project is opened (an editor session, or an agent's
 * harness started in the folder), so a new engine reaches every game with
 * nobody asking for it.
 *
 * Only a copy an engine installed and nobody touched is replaced. An edited
 * copy is somebody's work and a missing one somebody's choice: both are
 * reported, never written. A failure (a read-only folder, a link on the way)
 * leaves the copy as it is and never fails the open.
 */
import type { WorkspaceService } from '@thirdlight/workspace';
import { installSkill, skillStatus, type SkillStatus } from './skill-install.mjs';

export interface SkillState {
  readonly state: SkillStatus['state'];
  readonly modified: string[];
  /** This look replaced an older engine's copy. */
  readonly updated?: true;
}

export interface SkillRefresh {
  /** Null where there is no engine checkout to compare with, or the copy cannot be read. */
  readonly folder: (folder: string) => SkillState | null;
  /** The folder of a registered project. */
  readonly project: (projectId: string) => void;
}

export function makeSkillRefresh(opts: { readonly engineRoot: string | undefined; readonly service: Pick<WorkspaceService, 'registeredProjects'>; readonly log: (message: string) => void }): SkillRefresh {
  const { engineRoot, service, log } = opts;
  const refresh: SkillRefresh['folder'] = (folder) => {
    if (engineRoot === undefined) return null;
    try {
      const { state, modified } = skillStatus(engineRoot, folder);
      if (state !== 'outdated') return { state, modified };
      try {
        const r = installSkill(engineRoot, folder);
        if (r.action === 'updated') {
          log(`agent skill updated in ${r.target} (${r.stamp ?? 'unknown'})`);
          return { state: 'current', modified: [], updated: true };
        }
      } catch (e) {
        log(`agent skill in ${folder} not updated: ${e instanceof Error ? e.message : String(e)}`);
      }
      return { state, modified };
    } catch {
      return null;
    }
  };
  return {
    folder: refresh,
    project: (projectId) => {
      const home = service.registeredProjects().find((p) => p.projectId === projectId);
      if (home !== undefined) refresh(home.folder);
    },
  };
}
