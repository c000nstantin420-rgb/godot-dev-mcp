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
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Version from package.json so the handshake cannot drift from the release. */
function packageVersion(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 3; i++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if (pkg?.name === 'godot-dev-mcp' && pkg?.version) return String(pkg.version);
    } catch {
      // keep walking up
    }
    dir = dirname(dir);
  }
  return '0.0.0';
}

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
    { name: 'godot-dev-mcp', version: packageVersion() },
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
