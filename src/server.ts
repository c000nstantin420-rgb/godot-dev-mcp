/**
 * MCP server wiring: one `Server`, one registry, one dispatch path.
 *
 * The registry owns the surface (see runtime/tools/index.ts); this file only
 * connects it to the protocol and keeps the version honest.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { RuntimeSession } from './runtime/session.js';
import { createRegistry } from './runtime/tools/index.js';
import { fail, ToolError } from './runtime/registry.js';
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
  const session = new RuntimeSession(options.logCapacity ?? 2000);
  const registry = createRegistry(session);

  const server = new Server(
    { name: 'godot-dev-mcp', version: packageVersion() },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: registry.listTools() }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, any>;
    try {
      return await registry.call(name, args);
    } catch (error: any) {
      // Unknown tool/action and bridge failures are tool errors, not protocol
      // errors: the agent should see the message and the valid alternatives.
      if (error instanceof ToolError) return fail(error.message, error.payload);
      return fail(error?.message ?? String(error));
    }
  });

  return { server, session, registry };
}

export { McpError, ErrorCode };
