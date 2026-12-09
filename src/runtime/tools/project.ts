import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { ToolError, type ToolSpec } from '../registry.js';
import { findGodot, runGodot } from '../../godot.js';
import { isBridgeInstalled } from '../installer.js';
import { projectSetting, unquote } from '../util.js';

const TEXT_EXTENSIONS = new Set(['.gd', '.tscn', '.tres', '.cfg', '.json', '.md', '.txt', '.gdshader', '.import']);
const SKIP_DIRS = new Set(['.git', '.godot', 'node_modules', 'build', '.import']);

function readProject(projectPath: string): string {
  const file = join(projectPath, 'project.godot');
  if (!existsSync(file)) throw new ToolError(`no project.godot in ${projectPath}`);
  return readFileSync(file, 'utf8');
}

/** Project-level facts that do not need a running game. */
export const projectTool: ToolSpec = {
  name: 'godot_project',
  description:
    'Read the project itself: name/main scene/features, all project settings, autoloads, UID of a resource, a text search across the project, and web export with artefact verification. None of this needs a running session.',
  project: true,
  actions: {
    info: {
      description: 'Project name, main scene, features, renderer and whether the runtime bridge is installed.',
      async run(ctx) {
        const text = readProject(ctx.projectPath as string);
        const mainScene = projectSetting(text, 'application', 'run/main_scene');
        return {
          ok: true,
          projectPath: ctx.projectPath,
          name: unquote(projectSetting(text, 'application', 'config/name') ?? ''),
          mainScene: mainScene ? unquote(mainScene) : null,
          features: unquote(projectSetting(text, 'application', 'config/features') ?? ''),
          renderer: unquote(projectSetting(text, 'rendering', 'renderer/rendering_method') ?? ''),
          bridgeInstalled: isBridgeInstalled(ctx.projectPath as string),
        };
      },
    },
    settings: {
      description: 'Every [section] key=value pair in project.godot, grouped by section.',
      run(ctx) {
        const text = readProject(ctx.projectPath as string);
        const sections: Record<string, Record<string, string>> = {};
        let current = '';
        for (const raw of text.split(/\r?\n/)) {
          const line = raw.trim();
          if (!line || line.startsWith(';')) continue;
          if (line.startsWith('[') && line.endsWith(']')) {
            current = line.slice(1, -1);
            sections[current] = sections[current] ?? {};
            continue;
          }
          if (!current) continue;
          const eq = line.indexOf('=');
          if (eq < 0) continue;
          sections[current][line.slice(0, eq).trim()] = unquote(line.slice(eq + 1));
        }
        return { ok: true, projectPath: ctx.projectPath, sections };
      },
    },
    autoloads: {
      description: 'Autoload singletons declared in the project, with their target script or scene.',
      run(ctx) {
        const text = readProject(ctx.projectPath as string);
        const start = text.indexOf('[autoload]');
        const autoloads: Array<{ name: string; target: string; enabled: boolean }> = [];
        if (start >= 0) {
          const block = text.slice(start + '[autoload]'.length).split(/\r?\n\[/)[0];
          for (const raw of block.split(/\r?\n/)) {
            const line = raw.trim();
            if (!line || line.startsWith(';')) continue;
            const eq = line.indexOf('=');
            if (eq < 0) continue;
            const target = line.slice(eq + 1).trim().replace(/^"|"$/g, '');
            autoloads.push({
              name: line.slice(0, eq).trim(),
              target: target.replace(/^\*/, ''),
              enabled: !target.startsWith('*') || target.startsWith('*res://') || target.startsWith('*uid://'),
            });
          }
        }
        return { ok: true, count: autoloads.length, autoloads };
      },
    },
    uid: {
      description: 'Read the stable UID Godot stores next to a resource (.gd/.tscn file -> <file>.uid).',
      args: { file: { type: 'string', description: 'Path inside the project, absolute or relative' } },
      required: ['file'],
      run(ctx) {
        const file = String(ctx.args.file ?? '');
        if (!file) throw new ToolError('file is required');
        const absolute = resolve(ctx.projectPath as string, file);
        const uidFile = `${absolute}.uid`;
        if (!existsSync(uidFile)) return { ok: true, file: relative(ctx.projectPath as string, absolute), uid: null };
        return { ok: true, file: relative(ctx.projectPath as string, absolute), uid: readFileSync(uidFile, 'utf8').trim() };
      },
    },
    search: {
      description: 'Regex search across the project text files (*.gd, *.tscn, *.tres, *.cfg, *.gdshader, …), returning file, line and the matching line.',
      args: {
        pattern: { type: 'string', description: 'Regular expression' },
        limit: { type: 'number', description: 'Default 100 matches' },
        ignoreCase: { type: 'boolean', description: 'Default true' },
      },
      required: ['pattern'],
      run(ctx) {
        const pattern = String(ctx.args.pattern ?? '');
        if (!pattern) throw new ToolError('pattern is required');
        let regex: RegExp;
        try {
          regex = new RegExp(pattern, ctx.args.ignoreCase === false ? '' : 'i');
        } catch (error: any) {
          throw new ToolError(`invalid regex: ${error?.message ?? error}`);
        }
        const limit = Math.max(1, Number(ctx.args.limit ?? 100));
        const root = ctx.projectPath as string;
        const matches: Array<{ file: string; line: number; text: string }> = [];
        const walk = (dir: string) => {
          if (matches.length >= limit) return;
          let entries: string[];
          try {
            entries = readdirSync(dir);
          } catch {
            return;
          }
          for (const entry of entries) {
            if (matches.length >= limit) return;
            if (SKIP_DIRS.has(entry)) continue;
            const full = join(dir, entry);
            let info;
            try {
              info = statSync(full);
            } catch {
              continue;
            }
            if (info.isDirectory()) {
              walk(full);
              continue;
            }
            const ext = entry.slice(entry.lastIndexOf('.'));
            if (!TEXT_EXTENSIONS.has(ext)) continue;
            if (info.size > 2_000_000) continue;
            let content: string;
            try {
              content = readFileSync(full, 'utf8');
            } catch {
              continue;
            }
            content.split(/\r?\n/).forEach((line, index) => {
              if (matches.length >= limit) return;
              if (regex.test(line)) matches.push({ file: relative(root, full), line: index + 1, text: line.trim().slice(0, 200) });
            });
          }
        };
        walk(root);
        return { ok: true, pattern, count: matches.length, truncated: matches.length >= limit, matches };
      },
    },
    export_web: {
      description:
        'Export the project to the web (single-threaded preset by default) and verify the artefacts with sizes and the .pck hash. Warns when the dev bridge is still installed, because it then ships inside the .pck.',
      args: {
        preset: { type: 'string', description: 'Export preset name, default Web' },
        outDir: { type: 'string', description: 'Output directory, default <project>/build' },
        verify: { type: 'boolean', description: 'Default true: fail when an artefact is missing' },
        godotPath: { type: 'string' },
      },
      async run(ctx) {
        const projectPath = ctx.projectPath as string;
        const binary = await findGodot(ctx.args.godotPath);
        const preset = ctx.args.preset ?? 'Web';
        const outDir = resolve(ctx.args.outDir ?? join(projectPath, 'build'));
        const warnings: string[] = [];
        const projectFile = join(projectPath, 'project.godot');
        if (existsSync(projectFile) && readFileSync(projectFile, 'utf8').includes('godot_dev_bridge')) {
          warnings.push(
            'the runtime bridge is still installed in this project: its script is inside the exported .pck. Run godot_health action=uninstall_bridge before shipping this build.',
          );
        }
        const target = join(outDir, 'index.html');
        const result = await runGodot(binary, ['--headless', '--path', projectPath, '--export-release', preset, target], {
          timeoutMs: 15 * 60 * 1000,
        });
        const artifacts = ['index.html', 'index.js', 'index.wasm', 'index.pck'].map((file) => {
          const full = join(outDir, file);
          if (!existsSync(full)) return { file, exists: false };
          const bytes = statSync(full).size;
          const entry: Record<string, unknown> = { file, exists: true, bytes };
          if (file.endsWith('.pck')) entry.sha256 = createHash('sha256').update(readFileSync(full)).digest('hex');
          return entry;
        });
        const pck = artifacts.find((entry) => entry.file === 'index.pck') as { bytes?: number } | undefined;
        const complete = artifacts.every((entry) => entry.exists) && (pck?.bytes ?? 0) > 1024;
        return {
          ok: result.exitCode === 0 && (ctx.args.verify === false ? true : complete),
          preset,
          outDir,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          artifacts,
          warnings,
          stderr: result.stderr.slice(-4000),
        };
      },
    },
  },
};
