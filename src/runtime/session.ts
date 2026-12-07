/**
 * Owns one running Godot process plus its bridge connection.
 *
 * The session is the reason this server exists: it keeps a live game handle
 * across many tool calls (screenshots, eval, physics probes, input) instead of
 * starting a process per query.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import net from 'node:net';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BridgeClient, type BridgeResponse } from './client.js';
import { installBridge, isBridgeInstalled } from './installer.js';
import { findGodot } from '../godot.js';

export interface StartOptions {
  projectPath: string;
  scene?: string;
  headless?: boolean;
  softwareRender?: 'auto' | 'always' | 'never';
  port?: number;
  timeoutSec?: number;
  godotPath?: string;
  env?: Record<string, string>;
  extraArgs?: string[];
  logCapacity?: number;
}

export interface SessionInfo {
  projectPath: string;
  port: number;
  pid: number;
  headless: boolean;
  softwareRender: boolean;
  binary: string;
  version: string;
  rendering: string;
  scene: string;
  startedAt: number;
  bridgeInstalledNow: boolean;
}

export interface LogLine {
  seq: number;
  at: number;
  stream: 'stdout' | 'stderr';
  text: string;
}

export interface ParsedError {
  kind: 'script' | 'shader' | 'engine' | 'warning';
  message: string;
  location?: string;
  raw: string[];
  count: number;
}

const GL_FAILURE = /(config_count == 0|glx_context|Your video card drivers|ERR_UNCONFIGURED|Unable to open device)/i;

export class RuntimeSession {
  info: SessionInfo | null = null;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private client: BridgeClient | null = null;
  private lines: LogLine[] = [];
  private seq = 0;
  private capacity: number;
  private stopped = false;

  constructor(capacity = 2000) {
    this.capacity = capacity;
  }

  get running(): boolean {
    return Boolean(this.proc && this.proc.exitCode === null && !this.stopped);
  }

  /** Feed one line into the log ring (also used by tests and log relays). */
  /** Drop everything buffered so far. Called on every start: a new process, a new log. */
  resetLog(): void {
    this.lines = [];
    this.seq = 0;
  }

  ingest(stream: 'stdout' | 'stderr', text: string): void {
    this.seq += 1;
    this.lines.push({ seq: this.seq, at: Date.now(), stream, text });
    if (this.lines.length > this.capacity) this.lines.splice(0, this.lines.length - this.capacity);
  }

  async start(options: StartOptions): Promise<SessionInfo> {
    if (this.running) {
      throw new Error('a runtime session is already running; stop it first');
    }
    const projectPath = options.projectPath;
    if (!existsSync(join(projectPath, 'project.godot'))) {
      throw new Error(`not a Godot project (no project.godot): ${projectPath}`);
    }
    // A fresh process means a fresh log: errors from the previous run must not
    // show up in `godot_errors` for this one (that reads as a live bug).
    this.resetLog();
    let installedNow = false;
    if (!isBridgeInstalled(projectPath)) {
      installBridge(projectPath);
      installedNow = true;
    }
    const binary = await findGodot(options.godotPath);
    const port = options.port ?? (await freePort());
    const headless = options.headless ?? true;
    const mode = options.softwareRender ?? 'auto';

    if (mode === 'always' && !headless) {
      const attempt = await this.spawnAttempt(binary, port, { ...options, projectPath }, true, headless);
      if (attempt.ok) return this.finishStart(attempt, { port, headless, software: true, binary, projectPath, installedNow });
    }

    const attempt = await this.spawnAttempt(
      binary,
      port,
      { ...options, projectPath },
      mode === 'always',
      headless,
      !headless && mode !== 'never',
    );
    if (attempt.ok) {
      return this.finishStart(attempt, {
        port,
        headless,
        software: mode === 'always',
        binary,
        projectPath,
        installedNow,
      });
    }

    // Rendering failed on the user's driver: retry on Mesa's software rasteriser.
    if (!headless && mode === 'auto' && attempt.glFailure) {
      this.ingest('stdout', '--- retrying with LIBGL_ALWAYS_SOFTWARE=1 (software renderer) ---');
      const retry = await this.spawnAttempt(binary, port, { ...options, projectPath }, true, headless);
      if (retry.ok) {
        return this.finishStart(retry, { port, headless, software: true, binary, projectPath, installedNow });
      }
      throw new Error(`Godot did not come up even with software rendering.\n${retry.log.slice(-2000)}`);
    }
    throw new Error(`Godot did not become ready on port ${port}.\n${attempt.log.slice(-2000)}`);
  }

  private finishStart(
    attempt: { version: string; rendering: string; scene: string },
    meta: { port: number; headless: boolean; software: boolean; binary: string; projectPath: string; installedNow: boolean },
  ): SessionInfo {
    this.client = new BridgeClient(meta.port);
    this.info = {
      projectPath: meta.projectPath,
      port: meta.port,
      pid: this.proc?.pid ?? -1,
      headless: meta.headless,
      softwareRender: meta.software,
      binary: meta.binary,
      version: attempt.version,
      rendering: attempt.rendering,
      scene: attempt.scene,
      startedAt: Date.now(),
      bridgeInstalledNow: meta.installedNow,
    };
    return this.info;
  }

  private async spawnAttempt(
    binary: string,
    port: number,
    options: StartOptions,
    software: boolean,
    headless: boolean,
    abortOnGlFailure = false,
  ): Promise<{ ok: boolean; glFailure: boolean; log: string; version: string; rendering: string; scene: string }> {
    const args: string[] = ['--path', options.projectPath];
    if (headless) args.push('--headless');
    if (options.scene) args.push(options.scene);
    if (options.extraArgs?.length) args.push(...options.extraArgs);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...(options.env ?? {}),
      GODOT_DEV_BRIDGE_PORT: String(port),
    };
    if (software && !headless) env.LIBGL_ALWAYS_SOFTWARE = '1';

    const proc = spawn(binary, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = proc;
    this.stopped = false;
    let glFailure = false;
    let bootLog = '';

    const onData = (stream: 'stdout' | 'stderr') => (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      bootLog += text;
      if (bootLog.length > 40_000) bootLog = bootLog.slice(-40_000);
      for (const line of text.split(/\r?\n/)) {
        if (line.trim().length > 0) this.ingest(stream, line);
      }
      if (GL_FAILURE.test(text)) glFailure = true;
    };
    proc.stdout.on('data', onData('stdout'));
    proc.stderr.on('data', onData('stderr'));

    const timeoutMs = (options.timeoutSec ?? 32) * 1000;
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (proc.exitCode !== null) {
        return { ok: false, glFailure, log: bootLog, version: '', rendering: '', scene: '' };
      }
      if (glFailure && abortOnGlFailure) {
        // the driver refused the context and Godot blocks on an error dialog:
        // stop waiting and let the caller retry on the software rasteriser
        await this.kill();
        return { ok: false, glFailure: true, log: bootLog, version: '', rendering: '', scene: '' };
      }
      if (bootLog.includes('GODOT_DEV_BRIDGE_READY')) {
        const client = new BridgeClient(port);
        try {
          const ping = await client.ping(3000);
          if (ping.ok) {
            proc.stdout.removeAllListeners('data');
            proc.stderr.removeAllListeners('data');
            proc.stdout.on('data', onData('stdout'));
            proc.stderr.on('data', onData('stderr'));
            return {
              ok: true,
              glFailure,
              log: bootLog,
              version: String(ping.version ?? ''),
              rendering: String(ping.rendering ?? ''),
              scene: String(ping.scene ?? ''),
            };
          }
        } catch {
          /* not ready yet */
        }
      }
      await sleep(200);
    }
    await this.kill();
    return { ok: false, glFailure, log: bootLog, version: '', rendering: '', scene: '' };
  }

  private ensure(): BridgeClient {
    if (!this.client || !this.info) throw new Error('no runtime session; call godot_runtime_start first');
    return this.client;
  }

  async request(payload: Record<string, unknown>, timeoutMs = 15_000): Promise<BridgeResponse> {
    return this.ensure().request(payload, timeoutMs);
  }

  logs(tail = 100, filter?: string): LogLine[] {
    let selected = this.lines;
    if (filter) {
      const needle = filter.toLowerCase();
      selected = selected.filter((line) => line.text.toLowerCase().includes(needle));
    }
    return selected.slice(-Math.max(1, tail));
  }

  errors(tail = 200): ParsedError[] {
    const lines = this.lines.slice(-tail);
    const found: ParsedError[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].text;
      const match = line.match(/^(SCRIPT ERROR|SHADER ERROR|USER ERROR|ERROR|WARNING):\s*(.*)$/);
      if (!match) continue;
      const kind: ParsedError['kind'] =
        match[1] === 'SCRIPT ERROR' ? 'script' : match[1] === 'SHADER ERROR' ? 'shader' : match[1] === 'WARNING' ? 'warning' : 'engine';
      const raw = [line];
      let location: string | undefined;
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
        const next = lines[j].text.trim();
        raw.push(lines[j].text);
        if (next.startsWith('at:') && !location) location = next.replace(/^at:\s*/, '');
        if (!next.startsWith('at:') && !next.startsWith('GDScript backtrace') && !next.startsWith('[')) break;
      }
      const key = `${kind}|${match[2]}|${location ?? ''}`;
      const existing = found.find((entry) => `${entry.kind}|${entry.message}|${entry.location ?? ''}` === key);
      if (existing) existing.count += 1;
      else found.push({ kind, message: match[2], location, raw, count: 1 });
    }
    return found;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.client) {
      try {
        await this.client.request({ cmd: 'quit' }, 2000);
      } catch {
        /* the process may already be gone */
      }
    }
    await this.kill();
    this.client = null;
    this.info = null;
  }

  private async kill(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      const exited = await waitFor(() => proc.exitCode !== null, 3000);
      if (!exited) proc.kill('SIGKILL');
    }
    this.proc = null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await sleep(100);
  }
  return predicate();
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}
