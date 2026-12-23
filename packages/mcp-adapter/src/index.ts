/**
 * The MCP server executable entry (dependencies.md: `mcp-adapter` `.` =
 * "the MCP server (not importable by any package)" — the process entry).
 *
 * Transport: **stdio** (decision 0001's listed alternative; the
 * `node: []` boundary — no `node:http` — makes streamable HTTP not
 * self-hostable by this package, so the harness spawns this process and
 * speaks MCP over stdin/stdout). The harness (a thin MCP client) configures
 * the connection via environment variables (documented in
 * docs/deployment.md; no credentials are baked in):
 *
 *   THIRDLIGHT_AUTHORING_ORIGIN  e.g. http://127.0.0.1:8501  (required)
 *   THIRDLIGHT_PROJECT_ID        e.g. demo-0001  (optional: without it the project is the
 *                                folder project the harness runs in — the backend finds
 *                                the nearest thirdlight.json above the working folder)
 *   THIRDLIGHT_MCP_TOKEN         the backend's owner token (required)
 *   THIRDLIGHT_MCP_CLIENT_ID     recorded as origin.clientId on MCP commands (optional, default "mcp-harness")
 *   THIRDLIGHT_MCP_TIMEOUT_MS    per-backend-request timeout (optional, default 30000)
 *                                (a content request that converts waits at least CONTENT_CONVERT_WAIT_MS)
 *
 * `stdout` carries ONLY the MCP message stream; all logging goes to `stderr`.
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { BackendClient } from './backend-client';
import { createMcpServer, type McpContextProvider } from './server';
import type { McpContext } from './tools';

function log(msg: string): void {
  try {
    process.stderr.write(`[thirdlight-mcp] ${msg}\n`);
  } catch {
    // Never let logging crash the MCP process.
  }
}

function required(name: string): string {
  const v = process.env[name];
  if (typeof v !== 'string' || v.length === 0) {
    throw new Error(`missing required environment variable ${name}`);
  }
  return v;
}

export interface McpEntryOptions {
  readonly authoringOrigin: string;
  /** Absent ⇒ resolved from `cwd` on the first tool call. */
  readonly projectId?: string;
  /** The folder the harness runs in (default: the process's working folder). */
  readonly cwd?: string;
  readonly token: string;
  readonly clientId?: string;
  readonly timeoutMs?: number;
}

/** What to tell the agent about its folder's copy of the agent skill (nothing when it already was this engine's). */
export function skillNotice(skill: { state?: string; modified?: readonly string[]; updated?: boolean } | undefined, folder: string): string | undefined {
  const update = `node tools/project.mjs skill ${folder} (in the engine's checkout)`;
  const ask = 'Tell the owner; change it only with their word.';
  if (skill?.updated === true) return `Note: this project's Thirdlight agent skill was just updated to the one this engine ships (${folder}/.claude/skills/thirdlight). If you read it before this answer, read it again.`;
  if (skill?.state === 'missing') return `Note: this project has no Thirdlight agent skill (how to work with the engine, performance, making assets). Install it with: ${update}. ${ask}`;
  if (skill?.state === 'outdated') return `Note: this project's Thirdlight agent skill is not the one this engine ships and could not be updated by itself; where they disagree, trust tl_docs. Update it with: ${update}. ${ask}`;
  if (skill?.state === 'modified') return `Note: this project's Thirdlight agent skill was edited (${(skill.modified ?? []).join(', ')}), so it is not updated by itself; where it disagrees with tl_docs, trust tl_docs. ${update} --force replaces it. ${ask}`;
  return undefined;
}

/**
 * The project of the folder the harness runs in, worked out on the first call
 * that needs it (or the given id). A failure keeps the client, so the calls
 * that read only the engine still answer.
 */
export function folderContextProvider(
  client: BackendClient,
  where: { readonly origin: string; readonly cwd: string; readonly clientId: string; readonly projectId?: string },
): McpContextProvider {
  const { origin, cwd, clientId, projectId } = where;
  let resolved: McpContext | null = projectId !== undefined ? { client, projectId, clientId } : null;
  let notice: string | undefined;
  const answer = (ctx: McpContext): Awaited<ReturnType<McpContextProvider>> => ({ ok: true, ctx, ...(notice !== undefined ? { notice } : {}) });
  const provider: McpContextProvider = async () => {
    if (resolved !== null) return answer(resolved);
    let res;
    try {
      res = await client.resolveFolder(cwd);
    } catch (e) {
      return { ok: false, client, message: `the Thirdlight backend at ${origin} is not reachable (${e instanceof Error ? e.message : String(e)})` };
    }
    const body = res.body as { ok?: boolean; projectId?: string; folder?: string; skill?: { state?: string; modified?: string[]; updated?: boolean }; error?: { code?: string; message?: string; reason?: string; folder?: string; markerProjectId?: string } } | null;
    if (body?.ok === true && typeof body.projectId === 'string') {
      resolved = { client, projectId: body.projectId, clientId };
      notice = skillNotice(body.skill, body.folder ?? cwd);
      log(`project ${body.projectId} (from ${cwd})`);
      return answer(resolved);
    }
    const e = body?.error;
    if (e?.code === 'unauthorized') {
      // A project-scoped token is told only whether the folder is in its project, never why not.
      return { ok: false, client, message: `${cwd} is not in the project this token covers (or has no thirdlight.json in it or any parent folder). Run the harness inside that project's folder, set THIRDLIGHT_PROJECT_ID, or use the owner token.` };
    }
    if (e?.reason === 'not_registered') {
      return { ok: false, client, message: `${e.folder ?? cwd}/thirdlight.json (project "${e.markerProjectId ?? '?'}") is not registered with the backend. Open it in the editor's project picker ("Open project folder…"), or run: node tools/project.mjs register ${e.folder ?? cwd}` };
    }
    if (e?.reason === 'no_marker') {
      return { ok: false, client, message: `no thirdlight.json in ${cwd} or any parent folder. Run the harness inside a Thirdlight project folder, or set THIRDLIGHT_PROJECT_ID.` };
    }
    return { ok: false, client, message: e?.message ?? `could not resolve the project for ${cwd} (status ${res.status})` };
  };
  return provider;
}

/** Build the connected stdio MCP server from options (used by `main`). */
export async function startStdioMcpServer(opts: McpEntryOptions): Promise<() => Promise<void>> {
  const client = new BackendClient({
    authoringOrigin: opts.authoringOrigin,
    token: opts.token,
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
  });
  const clientId = opts.clientId ?? 'mcp-harness';
  const cwd = opts.cwd ?? process.cwd();
  const provider = folderContextProvider(client, { origin: opts.authoringOrigin, cwd, clientId, ...(opts.projectId !== undefined ? { projectId: opts.projectId } : {}) });
  const server = createMcpServer(provider);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log(`ready (${opts.projectId !== undefined ? `project ${opts.projectId}` : `project from ${cwd}`}, origin ${opts.authoringOrigin}); MCP over stdio`);
  return async () => {
    await server.close();
  };
}

export async function main(): Promise<void> {
  let close: () => Promise<void>;
  try {
    const clientId = process.env.THIRDLIGHT_MCP_CLIENT_ID;
    const timeoutRaw = process.env.THIRDLIGHT_MCP_TIMEOUT_MS;
    const timeoutNum = Number(timeoutRaw ?? '');
    const opts: McpEntryOptions = {
      authoringOrigin: required('THIRDLIGHT_AUTHORING_ORIGIN'),
      ...(process.env.THIRDLIGHT_PROJECT_ID ? { projectId: process.env.THIRDLIGHT_PROJECT_ID } : {}),
      token: required('THIRDLIGHT_MCP_TOKEN'),
      ...(typeof clientId === 'string' && clientId.length > 0 ? { clientId } : {}),
      ...(Number.isInteger(timeoutNum) && timeoutNum > 0 ? { timeoutMs: timeoutNum } : {}),
    };
    close = await startStdioMcpServer(opts);
  } catch (err) {
    log(`startup failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  // Keep the process alive for the stdio transport until signalled.
  process.on('SIGINT', () => {
    void close().then(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    void close().then(() => process.exit(0));
  });
}

// Execute when run as the process entry (the `.` subpath). A guard so this
// module can also be imported for its exports without starting the server.
if (typeof process !== 'undefined' && process.env.THIRDLIGHT_MCP_RUN === '1') {
  void main();
}