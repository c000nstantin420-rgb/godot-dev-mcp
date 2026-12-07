/**
 * Composite MCP server: the vendored editor/project toolset plus the runtime
 * bridge toolset, behind one `Server` instance and one dispatch table.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { LegacyGodotServer } from './legacy/server.js';
import { RuntimeTools } from './runtime/tools.js';
import { RuntimeSession } from './runtime/session.js';

export interface ServerOptions {
  godotPath?: string;
  debugMode?: boolean;
  logCapacity?: number;
}

export function createServer(options: ServerOptions = {}) {
  const legacy = new LegacyGodotServer({
    godotPath: options.godotPath,
    debugMode: options.debugMode ?? process.env.DEBUG === 'true',
  } as any);
  const session = new RuntimeSession(options.logCapacity ?? 2000);
  const runtime = new RuntimeTools(session);

  const server = new Server(
    { name: 'godot-dev-mcp', version: '0.0.1' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...legacy.listTools(), ...runtime.listTools()],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    // Runtime tools first: their names are namespaced and they never need the
    // editor-side path validation.
    const runtimeResult = await runtime.callTool(name, args);
    if (runtimeResult) return runtimeResult;
    const legacyResult = await legacy.callTool(name, args);
    if (legacyResult) return legacyResult;
    throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
  });

  return { server, session, legacy, runtime };
}
