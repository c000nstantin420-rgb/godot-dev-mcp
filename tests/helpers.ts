import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { findGodot } from '../src/godot.js';
import { uninstallBridge } from '../src/runtime/installer.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..', '..');
export const SERVER_ENTRY = join(ROOT, 'build', 'src', 'index.js');

export type FixtureName = 'probe2d' | 'probe3d';

/** Absolute path to a checked-in fixture project. */
export function fixtures(name: FixtureName = 'probe2d'): string {
  return join(ROOT, 'tests', 'fixtures', name);
}

/** @deprecated prefer fixtures(name); kept so older tests keep working. */
export const FIXTURE = fixtures('probe2d');

export interface TempProject {
  dir: string;
  cleanup: () => void;
}

/** Drop the bridge autoload and its addon, whatever state the fixture was left in. */
function stripBridge(dir: string): void {
  uninstallBridge(dir);
  rmSync(join(dir, '.godot'), { recursive: true, force: true });
}

/** Copy of a fixture without any bridge leftovers, in a throwaway directory. */
export function copyFixture(name: FixtureName = 'probe2d'): TempProject {
  const work = mkdtempSync(join(tmpdir(), 'godot-dev-mcp-test-'));
  const dir = join(work, name);
  cpSync(fixtures(name), dir, { recursive: true });
  stripBridge(dir);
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

/** Rendering is opt-in: GODOT_RENDER_TEST=1 and a display, never under SKIP_RENDER=1. */
export function renderRequested(): boolean {
  return process.env.GODOT_RENDER_TEST === '1' && process.env.SKIP_RENDER !== '1' && Boolean(process.env.DISPLAY);
}

export interface BootedFixture {
  dir: string;
  name: FixtureName;
  client: Client;
  headless: boolean;
  close: () => Promise<void>;
}

/**
 * Boot one fixture with the runtime bridge: copy to tmp, install via the server
 * tool, start headless (or rendering when GODOT_RENDER_TEST=1).
 */
export async function bootFixture(
  name: FixtureName = 'probe2d',
  options: { headless?: boolean; timeoutSec?: number } = {},
): Promise<BootedFixture> {
  const project = copyFixture(name);
  const { client, close } = await connect();
  const headless = options.headless ?? !renderRequested();
  const shutdown = async () => {
    await callTool(client, 'godot_run', { action: 'stop' }).catch(() => undefined);
    await close();
    project.cleanup();
  };
  try {
    const install = await callTool(client, 'godot_health', { action: 'install_bridge', projectPath: project.dir });
    if (!install.ok) throw new Error(`install bridge failed: ${install.text}`);
    const args: Record<string, unknown> = {
      projectPath: project.dir,
      headless,
      softwareRender: 'auto',
      timeoutSec: options.timeoutSec ?? 60,
    };
    if (!headless) {
      args.env = {
        DISPLAY: process.env.DISPLAY ?? ':0',
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? '/run/user/1000',
        LIBGL_ALWAYS_SOFTWARE: '1',
      };
    }
    const start = await callTool(client, 'godot_run', { action: 'start', ...args });
    if (!start.ok) throw new Error(`runtime start failed: ${start.text}`);
    return { dir: project.dir, name, client, headless, close: shutdown };
  } catch (error) {
    await shutdown();
    throw error;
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
  // The legacy toolset only auto-detects /usr/bin/godot; hand it the same binary
  // the runtime toolset found so the matrix behaves the same locally and in CI.
  const env = { ...process.env } as Record<string, string>;
  if (!env.GODOT_PATH) {
    try {
      env.GODOT_PATH = await findGodot();
    } catch {
      /* no Godot: the caller's hasGodot() gate decides whether to run */
    }
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env,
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
