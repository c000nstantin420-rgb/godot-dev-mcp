/**
 * Godot binary discovery and one-shot CLI helpers.
 *
 * Everything here is project-agnostic: no paths, scene names or conventions of a
 * specific game are baked in.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);

let cachedPath: string | null = null;

export function candidatePaths(): string[] {
  const out: string[] = [];
  const env = process.env.GODOT_PATH || process.env.GODOT_BIN;
  if (env) out.push(env);
  out.push('godot4', 'godot', 'godot4.7', 'godot4.6', 'godot4.5');
  const home = homedir();
  const roots = [join(home, 'godot'), join(home, 'Downloads'), join(home, 'bin'), join(home, '.local/bin'), '/usr/local/bin', '/opt'];
  for (const root of roots) {
    try {
      for (const entry of readdirSync(root)) {
        if (!/^Godot(_v?\d|\.)/i.test(entry)) continue;
        const full = join(root, entry);
        try {
          if (statSync(full).isFile()) out.push(full);
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* directory missing */
    }
  }
  out.push('/usr/bin/godot', '/usr/games/godot');
  return out;
}

async function works(candidate: string): Promise<boolean> {
  if (candidate.includes('/') && !existsSync(candidate)) return false;
  try {
    const { stdout } = await execFileAsync(candidate, ['--version'], { timeout: 15000 });
    return /\d+\.\d+/.test(stdout);
  } catch {
    return false;
  }
}

export async function findGodot(explicit?: string): Promise<string> {
  if (explicit) {
    if (await works(explicit)) return explicit;
    throw new Error(`GODOT_PATH points at "${explicit}" but it does not answer --version`);
  }
  if (cachedPath && (await works(cachedPath))) return cachedPath;
  for (const candidate of candidatePaths()) {
    if (await works(candidate)) {
      cachedPath = candidate;
      return candidate;
    }
  }
  throw new Error(
    'No Godot 4 binary found. Set GODOT_PATH=/path/to/godot or pass godotPath in the tool call.',
  );
}

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export async function runGodot(
  binary: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<CliResult> {
  const started = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(binary, args, {
      cwd: options.cwd,
      timeout: options.timeoutMs ?? 120_000,
      env: { ...process.env, ...(options.env ?? {}) },
      maxBuffer: 32 * 1024 * 1024,
    });
    return { exitCode: 0, stdout: stdout ?? '', stderr: stderr ?? '', durationMs: Date.now() - started };
  } catch (error: any) {
    return {
      exitCode: typeof error?.code === 'number' ? error.code : 1,
      stdout: error?.stdout ?? '',
      stderr: error?.stderr ?? String(error?.message ?? error),
      durationMs: Date.now() - started,
    };
  }
}

/** Godot prints its version as "4.7.2.stable.official.<hash>". */
export function parseGodotVersion(raw: string): string {
  const match = raw.match(/(\d+\.\d+(?:\.\d+)?(?:\.[a-z]+)*)/i);
  return match ? match[1] : raw.trim();
}
