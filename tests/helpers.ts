import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { findGodot } from '../src/godot.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..', '..');
export const SERVER_ENTRY = join(ROOT, 'build', 'src', 'index.js');
export const FIXTURE = join(ROOT, 'tests', 'fixtures', 'probe_project');

export interface TempProject {
  dir: string;
  cleanup: () => void;
}

/** Copy of the fixture without any bridge leftovers, in a throwaway directory. */
export function copyFixture(): TempProject {
  const work = mkdtempSync(join(tmpdir(), 'godot-dev-mcp-test-'));
  const dir = join(work, 'probe');
  cpSync(FIXTURE, dir, { recursive: true });
  rmSync(join(dir, 'addons'), { recursive: true, force: true });
  rmSync(join(dir, '.godot'), { recursive: true, force: true });
  const projectFile = join(dir, 'project.godot');
  const text = readFileSync(projectFile, 'utf8').split('[autoload]')[0].trimEnd();
  writeFileSync(projectFile, `${text}\n`);
  return { dir, cleanup: () => rmSync(work, { recursive: true, force: true }) };
}

export async function hasGodot(): Promise<boolean> {
  if (process.env.SKIP_GODOT_TESTS === '1') return false;
  try {
    await findGodot(process.env.GODOT_PATH);
    return true;
  } catch {
    return false;
  }
}

export interface ConnectedClient {
  client: Client;
  close: () => Promise<void>;
}

export async function connect(): Promise<ConnectedClient> {
  if (!existsSync(SERVER_ENTRY)) {
    throw new Error(`built server missing at ${SERVER_ENTRY}; run npm run build`);
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env: { ...process.env } as Record<string, string>,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'godot-dev-mcp-tests', version: '0.0.1' }, { capabilities: {} });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      try {
        await client.close();
      } catch {
        /* already closed */
      }
    },
  };
}

export interface ToolCall {
  ok: boolean;
  isError: boolean;
  data: any;
  text: string;
}

export async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolCall> {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ type: string; text?: string }> | undefined)
    ?.filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('\n') ?? '';
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { ok: !result.isError, isError: Boolean(result.isError), data, text };
}
