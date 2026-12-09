/**
 * A minimal LSP client for Godot's own GDScript language server.
 *
 * Godot serves LSP from the *editor* process (`--headless --editor --lsp-port N`),
 * so "asking the compiler" means running a second Godot instance in editor mode
 * without a display. That instance parses the whole project, keeps a script
 * cache and answers with the same diagnostics the editor shows.
 *
 * Deliberate limits, so callers can be honest about them:
 *   - one language-server process at a time, keyed by project root;
 *   - diagnostics arrive as push notifications (Godot has no pull diagnostic);
 *   - no workspace/symbol: Godot advertises it but answers method-not-found.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer, connect, type Socket } from 'node:net';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export interface LspPosition {
  /** 0-based line, as LSP counts them. */
  line: number;
  character: number;
}

export interface LspDiagnostic {
  message: string;
  severity?: number;
  source?: string;
  code?: number | string;
  range: { start: LspPosition; end: LspPosition };
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const SEVERITY_NAMES: Record<number, string> = {
  1: 'error',
  2: 'warning',
  3: 'information',
  4: 'hint',
};

export function severityName(severity: number | undefined): string {
  return SEVERITY_NAMES[severity ?? 1] ?? 'unknown';
}

/** Picks a free localhost port by binding and immediately releasing one. */
export async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (typeof address === 'object' && address) {
        const { port } = address;
        probe.close(() => resolve(port));
      } else {
        probe.close(() => reject(new Error('could not allocate a local port')));
      }
    });
  });
}

export class GodotLanguageServer {
  readonly projectPath: string;
  readonly port: number;
  private child: ChildProcessWithoutNullStreams;
  private socket: Socket;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private diagnostics = new Map<string, { version: number; entries: LspDiagnostic[] }>();
  private diagnosticsWaiters = new Map<string, Set<() => void>>();
  private notificationCounter = 0;
  private opened = new Map<string, number>();
  private logTail: string[] = [];
  private closed = false;
  private idleTimer: NodeJS.Timeout | null = null;

  private constructor(projectPath: string, port: number, child: ChildProcessWithoutNullStreams, socket: Socket) {
    this.projectPath = projectPath;
    this.port = port;
    this.child = child;
    this.socket = socket;
    this.attachSocket();
  }

  /** Boots the editor process and completes the LSP handshake. */
  static async start(godotBinary: string, projectPath: string, timeoutMs = 120_000): Promise<GodotLanguageServer> {
    const port = await findFreePort();
    const child = spawn(godotBinary, ['--headless', '--editor', '--path', projectPath, '--lsp-port', String(port)], {
      cwd: projectPath,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GODOT_DEV_BRIDGE_DISABLE: '1' },
    });
    const logTail: string[] = [];
    const remember = (chunk: Buffer) => {
      for (const line of String(chunk).split('\n')) {
        if (!line.trim()) continue;
        logTail.push(line);
        if (logTail.length > 40) logTail.shift();
      }
    };
    child.stdout.on('data', remember);
    child.stderr.on('data', remember);

    let exited: string | null = null;
    child.once('exit', (code, signal) => {
      exited = `editor exited early (code ${code}, signal ${signal})\n${logTail.slice(-8).join('\n')}`;
    });

    const socket = await new Promise<Socket>((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const attempt = () => {
        if (exited) return reject(new Error(exited));
        const candidate = connect(port, '127.0.0.1');
        candidate.once('connect', () => resolve(candidate));
        candidate.once('error', () => {
          candidate.destroy();
          if (Date.now() > deadline) {
            return reject(
              new Error(
                `the GDScript language server did not open port ${port} within ${Math.round(timeoutMs / 1000)}s. ` +
                  `Last editor output:\n${logTail.slice(-6).join('\n')}`,
              ),
            );
          }
          setTimeout(attempt, 400);
        });
      };
      attempt();
    });

    const server = new GodotLanguageServer(projectPath, port, child, socket);
    server.logTail = logTail;
    await server.handshake(timeoutMs);
    return server;
  }

  private attachSocket() {
    this.socket.on('data', (chunk) => this.consume(chunk));
    this.socket.on('error', () => {
      /* the exit handler reports the useful message */
    });
    this.socket.on('close', () => this.failAllPending(new Error('the language server closed the connection')));
  }

  private consume(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString('utf8');
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const start = headerEnd + 4;
      if (this.buffer.length < start + length) return;
      const raw = this.buffer.subarray(start, start + length).toString('utf8');
      this.buffer = this.buffer.subarray(start + length);
      let message: any;
      try {
        message = JSON.parse(raw);
      } catch {
        continue;
      }
      this.route(message);
    }
  }

  private route(message: any) {
    if (message.id !== undefined && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id)!;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message ?? 'LSP error'));
      else pending.resolve(message.result);
      return;
    }
    if (message.method === 'textDocument/publishDiagnostics') {
      const uri = String(message.params?.uri ?? '');
      const entries = (message.params?.diagnostics ?? []) as LspDiagnostic[];
      this.diagnostics.set(uri, { version: ++this.notificationCounter, entries });
      for (const waiter of this.diagnosticsWaiters.get(uri) ?? []) waiter();
      return;
    }
    if (message.method === 'window/showMessage') {
      this.logTail.push(String(message.params?.message ?? ''));
      if (this.logTail.length > 40) this.logTail.shift();
    }
  }

  private write(message: unknown): void {
    if (this.closed) return;
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    this.socket.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.socket.write(body);
  }

  private request(method: string, params: unknown, timeoutMs = 30_000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`the language server did not answer ${method} within ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  private async handshake(timeoutMs: number): Promise<void> {
    await this.request(
      'initialize',
      {
        processId: process.pid,
        rootUri: pathToFileURL(this.projectPath).toString(),
        workspaceFolders: [{ uri: pathToFileURL(this.projectPath).toString(), name: 'project' }],
        capabilities: {
          workspace: { workspaceFolders: true },
          textDocument: {
            synchronization: { didSave: true, dynamicRegistration: false },
            publishDiagnostics: { relatedInformation: false },
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            definition: {},
            references: {},
            hover: {},
            rename: { prepareSupport: false },
          },
        },
      },
      timeoutMs,
    );
    this.notify('initialized', {});
  }

  private failAllPending(error: Error) {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  /** Opens (or re-opens) a file and returns the diagnostics pushed for it. */
  async diagnosticsFor(file: string, waitMs = 20_000): Promise<{ entries: LspDiagnostic[]; pushed: boolean }> {
    const uri = pathToFileURL(file).toString();
    const text = readFileSync(file, 'utf8');
    const version = (this.opened.get(uri) ?? 0) + 1;
    this.opened.set(uri, version);
    if (version > 1) this.notify('textDocument/didClose', { textDocument: { uri } });
    this.diagnostics.delete(uri);
    this.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: 'gdscript', version, text },
    });
    const pushed = await this.waitForDiagnostics(uri, waitMs);
    return { entries: this.diagnostics.get(uri)?.entries ?? [], pushed };
  }

  private waitForDiagnostics(uri: string, waitMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      const waiters = this.diagnosticsWaiters.get(uri) ?? new Set<() => void>();
      let done = false;
      const finish = (pushed: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        waiters.delete(onPush);
        resolve(pushed);
      };
      const onPush = () => finish(true);
      waiters.add(onPush);
      this.diagnosticsWaiters.set(uri, waiters);
      const timer = setTimeout(() => finish(false), waitMs);
    });
  }

  /** Waits until no new diagnostics arrived for `quietMs`, or `capMs` elapsed. */
  async settle(quietMs = 1200, capMs = 60_000): Promise<void> {
    const started = Date.now();
    let last = this.notificationCounter;
    for (;;) {
      await delay(250);
      const now = this.notificationCounter;
      const quiet = Date.now() - started > quietMs && now === last;
      if (quiet || Date.now() - started > capMs) return;
      last = now;
    }
  }

  async documentSymbols(file: string): Promise<any[]> {
    const uri = pathToFileURL(file).toString();
    await this.ensureOpen(file);
    const result = await this.request('textDocument/documentSymbol', { textDocument: { uri } });
    return Array.isArray(result) ? result : [];
  }

  async ensureOpen(file: string): Promise<string> {
    const uri = pathToFileURL(file).toString();
    if (!this.opened.has(uri)) {
      this.opened.set(uri, 1);
      this.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'gdscript', version: 1, text: readFileSync(file, 'utf8') },
      });
      await delay(120);
    }
    return uri;
  }

  async definition(file: string, position: LspPosition): Promise<any> {
    const uri = await this.ensureOpen(file);
    return this.request('textDocument/definition', { textDocument: { uri }, position });
  }

  async references(file: string, position: LspPosition, includeDeclaration = true): Promise<any[]> {
    const uri = await this.ensureOpen(file);
    const result = await this.request('textDocument/references', {
      textDocument: { uri },
      position,
      context: { includeDeclaration },
    });
    return Array.isArray(result) ? result : [];
  }

  async hover(file: string, position: LspPosition): Promise<any> {
    const uri = await this.ensureOpen(file);
    return this.request('textDocument/hover', { textDocument: { uri }, position });
  }

  async rename(file: string, position: LspPosition, newName: string): Promise<any> {
    const uri = await this.ensureOpen(file);
    return this.request('textDocument/rename', {
      textDocument: { uri },
      position,
      newName,
    });
  }

  /** Applies a WorkspaceEdit to disk and reports what it touched. */
  applyWorkspaceEdit(edit: any): { files: string[]; edits: number } {
    const changes: Record<string, any[]> = edit?.changes ?? {};
    if (!Object.keys(changes).length && Array.isArray(edit?.documentChanges)) {
      for (const change of edit.documentChanges) {
        if (change?.textDocument?.uri && Array.isArray(change.edits)) {
          changes[change.textDocument.uri] = change.edits;
        }
      }
    }
    const touched: string[] = [];
    let applied = 0;
    for (const [uri, edits] of Object.entries(changes)) {
      const file = decodeURIComponent(uri.replace(/^file:\/\//, ''));
      const original = readFileSync(file, 'utf8');
      const lines = original.split('\n');
      const ordered = [...edits].sort(
        (a, b) => b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character,
      );
      for (const entry of ordered) {
        const { start, end } = entry.range;
        if (start.line === end.line) {
          const line = lines[start.line] ?? '';
          lines[start.line] = line.slice(0, start.character) + entry.newText + line.slice(end.character);
        } else {
          // Multi-line ranges are rare in GDScript renames; refuse rather than corrupt.
          throw new Error(`multi-line edit at ${file}:${start.line + 1} is not supported by apply`);
        }
        applied++;
      }
      writeFileSync(file, lines.join('\n'));
      touched.push(file);
    }
    return { files: touched, edits: applied };
  }

  /** Refreshes the idle timer; a stale server shuts itself down. */
  touch(idleMs = 10 * 60_000): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.stop(), idleMs);
    this.idleTimer.unref?.();
  }

  isAlive(): boolean {
    return !this.closed && this.child.exitCode === null;
  }

  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    try {
      this.write({ jsonrpc: '2.0', id: this.nextId++, method: 'shutdown' });
      this.write({ jsonrpc: '2.0', method: 'exit' });
    } catch {
      /* the socket may already be gone */
    }
    await delay(200);
    this.socket.destroy();
    if (this.child.exitCode === null) {
      this.child.kill('SIGTERM');
      await delay(1200);
      if (this.child.exitCode === null) this.child.kill('SIGKILL');
    }
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
