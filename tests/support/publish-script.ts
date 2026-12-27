/**
 * A script published from its text, as the editor does it over HTTP: stage
 * the bytes, declare it, trust it, publish its source, and put it on an
 * object.
 */
import { createHash } from 'node:crypto';

import { mustCommand, newRequestId, projectRevision, type CommandRoute } from './commands';

/** Where a project's content routes are, and who asks (tests/e2e/backend.ts's `E2EBackend`). */
export interface ContentRoute extends CommandRoute {
  readonly origin: string;
  readonly token: string;
}

/** A TypeScript behavior without properties, attached to `entityId` (`ownedTransforms`: what it moves, e.g. '@self'). */
export async function publishScript(be: ContentRoute, behaviorId: string, source: string, entityId: string, ownedTransforms: readonly string[] = []): Promise<void> {
  const headers = { authorization: `Bearer ${be.token}` };
  const base = `${be.origin}/api/v1/projects/${be.projectId}`;
  const run = async (op: string, args: Record<string, unknown>): Promise<void> => {
    await mustCommand(be, op, args, { clientId: 'e2e-script' });
  };
  const bytes = Buffer.from(`${JSON.stringify({ graphVersion: 1, entryPath: 'src/index.ts', requiredModules: ['@thirdlight/runtime'], ownedTransforms, files: [{ path: 'src/index.ts', text: source }] }, null, 2)}\n`);
  const stage = (await (await fetch(`${base}/content/stages`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' })).json()) as { stageId: string };
  const put = await fetch(`${base}/content/stages/${stage.stageId}/bytes`, { method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) }, body: bytes });
  if (!put.ok) throw new Error(`publishScript ${behaviorId} upload: ${put.status}`);
  const declaration = { properties: [] };
  await run('publishBehavior', { behaviorId, displayName: behaviorId, mode: 'declaration-create', declaration });
  await run('acknowledgeBehaviorTrust', { sourceDigest: createHash('sha256').update(bytes).digest('hex') });
  const published = await fetch(`${base}/content/behaviors/source`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ stageId: stage.stageId, behaviorId, displayName: behaviorId, declaration, expectedRevision: await projectRevision(be), requestId: newRequestId() }),
  });
  if (published.status !== 200) throw new Error(`publishScript ${behaviorId}: ${published.status} ${(await published.text()).slice(0, 400)}`);
  await run('setBehaviorProperties', { entityId, behaviorId, values: {} });
}
