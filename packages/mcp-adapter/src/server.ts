/**
 * The MCP server (decision 0001: "the backend exposes an MCP server"). Built on the supported
 * `@modelcontextprotocol/sdk` (pinned in tools/check-deps.mjs) low-level `Server`, using the
 * protocol's `tools/list` + `tools/call` primitives.
 *
 * `createMcpServer(ctx)` returns an UNCONNECTED `Server`. The caller wires a
 * transport:
 *   - production: `StdioServerTransport` (the `. ` executable entry, index.ts);
 *   - tests: an `InMemoryTransport` linked pair (a real MCP client connects).
 *
 * Using the low-level `Server` (rather than `McpServer` + `registerTool`)
 * keeps the input schemas plain JSON Schema objects and avoids a direct `zod`
 * dependency (zod is not a pinned dependency; it is only a transitive dep of the SDK).
 * The SDK's own protocol schemas (`ListToolsRequestSchema`,
 * `CallToolRequestSchema`) are imported from the SDK and used unchanged.
 *
 * Pure Node (no `node:` imports) — this module does no I/O itself.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { TOOL_DEFINITIONS, handleProjectFreeCall, handleToolCall, type McpContext } from './tools';
import type { BackendClient } from './backend-client';

/**
 * The server instructions (the protocol's `instructions`, which a client
 * shows its model once per session): where to start and how to learn the
 * engine from the running build rather than from memory or the engine's
 * source.
 */
export const MCP_INSTRUCTIONS =
  'Thirdlight is a browser game editor and engine; these tools work on the game project of the folder you run in. ' +
  'Start with tl_docs {topic: "getting-started/first-project"} and the contents (tl_docs with no topic). ' +
  'Before you use an op, a component or a script call, look it up: tl_docs {topic: "op.<op>"}, "component.<name>", "ctx.<member>" ' +
  '(the reference comes from the running build; tl_inspect target="engine" names that build). ' +
  'There is one way to change a project: tl_command (and tl_script_publish for script code), the same commands the editor sends; ' +
  'do not edit the project\'s files by hand while the backend has it open. Read with tl_inspect and tl_content_query; ' +
  'test with tl_play_start, tl_input_exercise, tl_game_observe, tl_screenshot and tl_playtest.';

export interface McpServerInfo {
  readonly name: string;
  readonly version: string;
}

/** Resolves the project context lazily (the project is worked out from the harness's folder). */
export type McpContextProvider = () => Promise<
  // An unresolved project still carries the backend client: the manual and the build answer without a project.
  // `notice`: something about the folder the agent should know, told once a session.
  { ok: true; ctx: McpContext; notice?: string } | { ok: false; message: string; client?: BackendClient }
>;

/**
 * Build the Thirdlight MCP server with the charter's tool surface. The
 * server auto-handles `initialize` (the SDK `Server` base registers the
 * `InitializeRequestSchema` handler); we register `tools/list` + `tools/call`.
 */
export function createMcpServer(ctx: McpContext | McpContextProvider, info?: McpServerInfo): Server {
  const serverInfo = info ?? { name: 'thirdlight-mcp', version: '0.1.0' };
  const server = new Server(serverInfo, {
    capabilities: { tools: { listChanged: false } },
    instructions: MCP_INSTRUCTIONS,
  });

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: TOOL_DEFINITIONS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
  }));

  let noticed = false;
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params?.name;
    const args = req.params?.arguments;
    if (typeof ctx !== 'function') return handleToolCall(ctx, name, args);
    const resolved = await ctx();
    if (!resolved.ok) {
      const free = resolved.client !== undefined ? await handleProjectFreeCall(resolved.client, name, args) : null;
      if (free !== null) return free;
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code: 'project_not_resolved', message: resolved.message } }) }] };
    }
    const result = await handleToolCall(resolved.ctx, name, args);
    if (resolved.notice === undefined || noticed) return result;
    noticed = true;
    // Last, so a client that reads an answer's blocks by place finds them where they always are.
    return { ...result, content: [...result.content, { type: 'text' as const, text: resolved.notice }] };
  });

  return server;
}

export { TOOL_DEFINITIONS, MCP_TOOL_NAMES } from './tools';
export type { McpContext, CallToolResult, ToolDefinition } from './tools';