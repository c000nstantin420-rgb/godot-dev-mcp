import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { ToolError, type ToolSpec } from '../registry.js';
import { findGodot } from '../../godot.js';
import { GodotLanguageServer, severityName, type LspPosition } from '../../lsp/client.js';

/**
 * The compiler-backed half of the server: diagnostics, symbols, definitions,
 * references, hover and rename, answered by Godot's own GDScript language
 * server rather than by pattern matching in TypeScript.
 *
 * The language server is an editor process, so it is started on demand, kept
 * warm for a while and stopped explicitly — `status` and `stop` are part of the
 * tool for exactly that reason.
 */

const SYMBOL_KINDS: Record<number, string> = {
  1: 'file',
  2: 'module',
  3: 'namespace',
  4: 'package',
  5: 'class',
  6: 'method',
  7: 'property',
  8: 'field',
  9: 'constructor',
  10: 'enum',
  11: 'interface',
  12: 'function',
  13: 'variable',
  14: 'constant',
  15: 'string',
  16: 'number',
  17: 'boolean',
  18: 'array',
  19: 'object',
  20: 'key',
  21: 'null',
  22: 'enum member',
  23: 'struct',
  24: 'event',
  25: 'operator',
  26: 'type parameter',
};

interface Running {
  projectPath: string;
  server: GodotLanguageServer;
}

let running: Running | null = null;
let starting: Promise<Running> | null = null;

/** Resolves a project-relative, `res://` or absolute path to a real file. */
function resolveProjectFile(projectPath: string, file: string): string {
  const cleaned = file.startsWith('res://') ? file.slice('res://'.length) : file;
  const absolute = isAbsolute(cleaned) ? cleaned : resolve(projectPath, cleaned);
  if (!existsSync(absolute)) {
    throw new ToolError(`no such file: ${file} (resolved to ${absolute})`);
  }
  if (!statSync(absolute).isFile()) {
    throw new ToolError(`${file} is a directory, not a script`);
  }
  return absolute;
}

function listProjectScripts(projectPath: string, limit: number): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    if (found.length >= limit) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= limit) return;
      if (entry === '.godot' || entry === '.git' || entry === 'node_modules') continue;
      const full = join(dir, entry);
      let info;
      try {
        info = statSync(full);
      } catch {
        continue;
      }
      if (info.isDirectory()) walk(full);
      else if (entry.endsWith('.gd')) found.push(full);
    }
  };
  walk(projectPath);
  return found;
}

async function getServer(projectPath: string, godotPath?: string): Promise<GodotLanguageServer> {
  if (running && running.projectPath === projectPath && running.server.isAlive()) {
    running.server.touch();
    return running.server;
  }
  if (running) {
    await running.server.stop();
    running = null;
  }
  if (starting) return starting.then((entry) => entry.server);
  starting = (async () => {
    const binary = await findGodot(godotPath);
    if (!binary) {
      throw new ToolError(
        'no Godot binary found. Set GODOT_PATH or pass godotPath; the language server is Godot itself, so it cannot work without it.',
      );
    }
    const started = await GodotLanguageServer.start(binary, projectPath);
    running = { projectPath, server: started };
    started.touch();
    return running;
  })();
  try {
    const entry = await starting;
    return entry.server;
  } finally {
    starting = null;
  }
}

/** 1-based line/column from the caller, or the position of a named symbol. */
async function resolvePosition(
  active: GodotLanguageServer,
  file: string,
  args: Record<string, any>,
): Promise<{ position: LspPosition; resolvedFrom: string }> {
  if (args.symbol) {
    const symbols = await active.documentSymbols(file);
    const wanted = String(args.symbol);
    const found = findSymbol(symbols, wanted);
    if (!found) {
      throw new ToolError(`symbol "${wanted}" not found in ${file}; call the symbols action to see what is there`);
    }
    return { position: found.selectionRange.start, resolvedFrom: `symbol:${wanted}` };
  }
  if (args.line === undefined || args.line === null) {
    throw new ToolError('pass either `symbol` or a 1-based `line` (and optionally `column`)');
  }
  const line = Number(args.line);
  if (!Number.isFinite(line) || line < 1) throw new ToolError('line must be 1-based and >= 1');
  const column = args.column === undefined || args.column === null ? 1 : Number(args.column);
  if (!Number.isFinite(column) || column < 1) throw new ToolError('column must be 1-based and >= 1');
  return { position: { line: line - 1, character: column - 1 }, resolvedFrom: 'line' };
}

function findSymbol(symbols: any[], name: string): any | null {
  for (const symbol of symbols) {
    if (symbol?.name === name) return symbol;
    if (Array.isArray(symbol?.children)) {
      const nested = findSymbol(symbol.children, name);
      if (nested) return nested;
    }
  }
  return null;
}

function flattenSymbols(symbols: any[], container: string | null = null): any[] {
  const flat: any[] = [];
  for (const symbol of symbols) {
    flat.push({
      name: symbol?.name,
      kind: SYMBOL_KINDS[symbol?.kind] ?? `kind ${symbol?.kind}`,
      line: (symbol?.selectionRange?.start?.line ?? 0) + 1,
      column: (symbol?.selectionRange?.start?.character ?? 0) + 1,
      detail: symbol?.detail || undefined,
      container,
    });
    if (Array.isArray(symbol?.children) && symbol.children.length) {
      flat.push(...flattenSymbols(symbol.children, symbol?.name ?? container));
    }
  }
  return flat;
}

function formatLocations(projectPath: string, locations: any): any[] {
  const list = Array.isArray(locations) ? locations : locations ? [locations] : [];
  return list.map((entry) => {
    const uri = String(entry?.uri ?? entry?.targetUri ?? '');
    const range = entry?.range ?? entry?.targetSelectionRange ?? entry?.targetRange;
    const path = decodeURIComponent(uri.replace(/^file:\/\//, ''));
    return {
      file: relative(projectPath, path) || path,
      line: (range?.start?.line ?? 0) + 1,
      column: (range?.start?.character ?? 0) + 1,
    };
  });
}

export const codeTool: ToolSpec = {
  name: 'godot_code',
  description:
    'The compiler-backed half: diagnostics from Godot\'s own GDScript language server, plus document symbols, go-to-definition, references, hover and rename. Starts a headless editor process on demand and keeps it warm; `status` and `stop` control it.',
  project: true,
  actions: {
    diagnostics: {
      description:
        'Parse the project (or one file) with Godot\'s language server and return errors and warnings with file:line:column and severity. This is the same pass the editor runs, so it finds unresolved identifiers, wrong member calls and unused variables — not just syntax.',
      args: {
        file: { type: 'string', description: 'One script to check (res:// or project-relative); omit to check every .gd file' },
        limit: { type: 'number', description: 'Maximum number of scripts to open when checking the whole project (default 200)' },
        includeWarnings: { type: 'boolean', description: 'Include severity 2 (warnings); default true' },
        waitMs: { type: 'number', description: 'Per-file wait for pushed diagnostics (default 20000)' },
        godotPath: { type: 'string', description: 'Override the Godot binary (defaults to GODOT_PATH)' },
      },
      async run(ctx) {
        const projectPath = ctx.projectPath!;
        const active = await getServer(projectPath, ctx.args.godotPath);
        const includeWarnings = ctx.args.includeWarnings !== false;
        const files = ctx.args.file
          ? [resolveProjectFile(projectPath, String(ctx.args.file))]
          : listProjectScripts(projectPath, Math.max(1, Math.min(2000, Number(ctx.args.limit ?? 200))));
        if (!files.length) throw new ToolError('no .gd files found in this project');

        const waitMs = Math.max(2000, Math.min(120_000, Number(ctx.args.waitMs ?? 20_000)));
        const entries: any[] = [];
        const perFile: Record<string, number> = {};
        let pushed = 0;
        for (const file of files) {
          const result = await active.diagnosticsFor(file, waitMs);
          if (result.pushed) pushed++;
          const kept = result.entries.filter((entry) => includeWarnings || (entry.severity ?? 1) === 1);
          perFile[relative(projectPath, file)] = kept.length;
          for (const entry of kept) {
            entries.push({
              file: relative(projectPath, file),
              line: entry.range.start.line + 1,
              column: entry.range.start.character + 1,
              endLine: entry.range.end.line + 1,
              severity: severityName(entry.severity),
              message: entry.message,
              source: entry.source,
            });
          }
        }
        const errors = entries.filter((entry) => entry.severity === 'error').length;
        const warnings = entries.filter((entry) => entry.severity === 'warning').length;
        return {
          scanned: files.length,
          pushed,
          clean: entries.length === 0,
          errors,
          warnings,
          counts: { error: errors, warning: warnings, other: entries.length - errors - warnings },
          perFile,
          entries,
        };
      },
    },

    symbols: {
      description:
        'Document symbols of one script: classes, functions, variables, constants, signals, with 1-based line numbers, exactly as the language server sees them (nested members are flattened with their container).',
      args: {
        file: { type: 'string', description: 'Script to inspect (res:// or project-relative)' },
        godotPath: { type: 'string', description: 'Override the Godot binary' },
      },
      required: ['file'],
      async run(ctx) {
        const projectPath = ctx.projectPath!;
        const file = resolveProjectFile(projectPath, String(ctx.args.file));
        const active = await getServer(projectPath, ctx.args.godotPath);
        const raw = await active.documentSymbols(file);
        const symbols = flattenSymbols(raw);
        return { file: relative(projectPath, file), count: symbols.length, symbols };
      },
    },

    definition: {
      description:
        'Go to definition: give a file and either a `symbol` name or a 1-based line/column; returns the definition location(s) as project-relative file + 1-based line/column.',
      args: {
        file: { type: 'string', description: 'Script containing the usage' },
        symbol: { type: 'string', description: 'Symbol name to locate first (easier than counting columns)' },
        line: { type: 'number', description: '1-based line of the usage (ignored when `symbol` is given)' },
        column: { type: 'number', description: '1-based column of the usage, default 1' },
        godotPath: { type: 'string', description: 'Override the Godot binary' },
      },
      required: ['file'],
      async run(ctx) {
        const projectPath = ctx.projectPath!;
        const file = resolveProjectFile(projectPath, String(ctx.args.file));
        const active = await getServer(projectPath, ctx.args.godotPath);
        const { position, resolvedFrom } = await resolvePosition(active, file, ctx.args);
        const found = await active.definition(file, position);
        const locations = formatLocations(projectPath, found);
        return { resolvedFrom, at: { line: position.line + 1, column: position.character + 1 }, count: locations.length, locations };
      },
    },

    references: {
      description:
        'Find every reference to the symbol at a position (or by name): returns each use as project-relative file + 1-based line/column, so a rename can be planned before it happens.',
      args: {
        file: { type: 'string', description: 'Script containing the symbol' },
        symbol: { type: 'string', description: 'Symbol name to locate first' },
        line: { type: 'number', description: '1-based line of the symbol occurrence' },
        column: { type: 'number', description: '1-based column, default 1' },
        includeDeclaration: { type: 'boolean', description: 'Include the declaration itself (default true)' },
        godotPath: { type: 'string', description: 'Override the Godot binary' },
      },
      required: ['file'],
      async run(ctx) {
        const projectPath = ctx.projectPath!;
        const file = resolveProjectFile(projectPath, String(ctx.args.file));
        const active = await getServer(projectPath, ctx.args.godotPath);
        const { position, resolvedFrom } = await resolvePosition(active, file, ctx.args);
        const locations = formatLocations(
          projectPath,
          await active.references(file, position, ctx.args.includeDeclaration !== false),
        );
        return { resolvedFrom, count: locations.length, locations };
      },
    },

    hover: {
      description:
        'Hover information for a symbol (type signature, documentation) from the language server, returned as plain text/markdown.',
      args: {
        file: { type: 'string', description: 'Script containing the symbol' },
        symbol: { type: 'string', description: 'Symbol name to locate first' },
        line: { type: 'number', description: '1-based line' },
        column: { type: 'number', description: '1-based column, default 1' },
        godotPath: { type: 'string', description: 'Override the Godot binary' },
      },
      required: ['file'],
      async run(ctx) {
        const projectPath = ctx.projectPath!;
        const file = resolveProjectFile(projectPath, String(ctx.args.file));
        const active = await getServer(projectPath, ctx.args.godotPath);
        const { position } = await resolvePosition(active, file, ctx.args);
        const result = await active.hover(file, position);
        const contents = result?.contents;
        const text = typeof contents === 'string' ? contents : Array.isArray(contents) ? contents.map((part: any) => part?.value ?? '').join('\n') : contents?.value ?? '';
        return { text: String(text).trim(), range: result?.range };
      },
    },

    rename: {
      description:
        'Rename a symbol across the project using the language server edits. Dry run by default (returns the edits); pass apply:true to write them. Multi-line edits are refused instead of guessed.',
      args: {
        file: { type: 'string', description: 'Script containing the symbol' },
        symbol: { type: 'string', description: 'Current symbol name' },
        line: { type: 'number', description: '1-based line (when not using `symbol`)' },
        column: { type: 'number', description: '1-based column, default 1' },
        newName: { type: 'string', description: 'New identifier' },
        apply: { type: 'boolean', description: 'Write the edits to disk (default false = dry run)' },
        godotPath: { type: 'string', description: 'Override the Godot binary' },
      },
      required: ['file', 'newName'],
      async run(ctx) {
        const projectPath = ctx.projectPath!;
        const newName = String(ctx.args.newName);
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(newName)) {
          throw new ToolError('newName must be a valid GDScript identifier');
        }
        const file = resolveProjectFile(projectPath, String(ctx.args.file));
        const active = await getServer(projectPath, ctx.args.godotPath);
        const { position } = await resolvePosition(active, file, ctx.args);
        const edit = await active.rename(file, position, newName);
        const changes = edit?.changes ?? {};
        const summary = Object.entries(changes).map(([uri, edits]) => ({
          file: relative(projectPath, decodeURIComponent(String(uri).replace(/^file:\/\//, ''))),
          edits: Array.isArray(edits) ? edits.length : 0,
        }));
        const total = summary.reduce((sum, entry) => sum + entry.edits, 0);
        if (!ctx.args.apply) {
          return { applied: false, newName, files: summary, editCount: total, edits: changes, hint: 'pass apply:true to write these edits' };
        }
        const result = active.applyWorkspaceEdit(edit);
        return { applied: true, newName, files: summary, editCount: total, written: result.files.map((path) => relative(projectPath, path)), writtenEdits: result.edits };
      },
    },

    status: {
      description: 'Is the GDScript language server running, for which project, on which port, and since when.',
      needsProject: false,
      async run() {
        if (!running) return { running: false };
        return {
          running: running.server.isAlive(),
          projectPath: running.projectPath,
          port: running.server.port,
        };
      },
    },

    stop: {
      description: 'Stop the language server process (the editor instance started on demand) and free its port.',
      needsProject: false,
      async run() {
        if (!running) return { stopped: false, note: 'no language server was running' };
        const projectPath = running.projectPath;
        await running.server.stop();
        running = null;
        return { stopped: true, projectPath };
      },
    },
  },
};
