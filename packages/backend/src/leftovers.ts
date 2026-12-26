/**
 * What a project keeps on disk that nothing uses any more, for its owner: a
 * GET counts it (nothing changes), a POST deletes the copies among it. The
 * POST is the owner's agreement, too: from then on the backend does the same
 * by itself, after the first file check of each open. What is in use and what
 * is not is the workspace's to say (its leftovers.ts).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { SessionError } from '@thirdlight/protocol';
import type { WorkspaceService } from '@thirdlight/workspace';

import { commandErrorToSession } from './content';
import { sendError, sendJson } from './http';

export function createLeftovers(deps: {
  readonly service: WorkspaceService;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  readonly log: (message: string) => void;
}) {
  const { service, log } = deps;

  const refused = (req: IncomingMessage, res: ServerResponse, projectId: string): boolean => {
    const error = deps.requireAuth(req, projectId, true);
    if (error !== null) sendError(res, error);
    return error !== null;
  };

  return {
    /** GET /api/v1/admin/projects/:projectId/leftovers */
    async listRoute(req: IncomingMessage, res: ServerResponse, projectId: string): Promise<void> {
      if (refused(req, res, projectId)) return;
      const r = await service.leftovers(projectId);
      if (r.ok) sendJson(res, 200, { ok: true, projectId, ...r.leftovers });
      else sendError(res, commandErrorToSession(r.error));
    },

    /** POST /api/v1/admin/projects/:projectId/leftovers */
    async removeRoute(req: IncomingMessage, res: ServerResponse, projectId: string): Promise<void> {
      if (refused(req, res, projectId)) return;
      const r = await service.removeLeftovers(projectId);
      if (r.ok) sendJson(res, 200, { ok: true, projectId, removed: r.removed });
      else sendError(res, commandErrorToSession(r.error));
    },

    /** The project's files were checked: the first time since it was opened, its leftovers go, where the owner agreed to that. */
    async afterCheck(projectId: string): Promise<void> {
      try {
        const r = await service.removeLeftoversAtOpen(projectId);
        if (r === null) return;
        if (!r.ok) throw new Error(r.error.message ?? r.error.code);
        const { stored, converted } = r.removed;
        if (stored.files + converted.files > 0) log(`leftovers of "${projectId}": ${stored.files + converted.files} files nothing uses any more were deleted (${stored.bytes + converted.bytes} bytes)`);
      } catch (e) {
        // They take room and do no harm: the next open tries again.
        log(`leftovers of "${projectId}" were kept: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}
