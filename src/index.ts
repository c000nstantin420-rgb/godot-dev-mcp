#!/usr/bin/env node
/**
 * godot-dev-mcp — MCP server for Godot 4 with a live runtime bridge.
 *
 * Environment:
 *   GODOT_PATH               Godot 4 binary (auto-detected when omitted)
 *   GODOT_DEV_BRIDGE_PORT    Preferred bridge port (a free one is picked anyway)
 *   GODOT_DEV_BRIDGE_TOKEN   Optional shared secret for the bridge
 *   DEBUG=true               Verbose server logging on stderr
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from './server.js';

async function main(): Promise<void> {
  const { server, session } = createServer({
    godotPath: process.env.GODOT_PATH,
    debugMode: process.env.DEBUG === 'true',
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('godot-dev-mcp running on stdio');

  const shutdown = async () => {
    try {
      await session.stop();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error: unknown) => {
  console.error('godot-dev-mcp failed to start:', error instanceof Error ? error.message : error);
  process.exit(1);
});
