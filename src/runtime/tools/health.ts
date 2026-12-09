import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ToolError, type ToolSpec } from '../registry.js';
import { findGodot, runGodot } from '../../godot.js';
import { installBridge, isBridgeInstalled, uninstallBridge } from '../installer.js';
import { projectSetting, unquote } from '../util.js';

/**
 * Is this machine able to run the project, and is the project in a state worth
 * running? One call that answers "why is nothing working" before tool calls
 * start failing one by one.
 */
export const healthTool: ToolSpec = {
  name: 'godot_health',
  description:
    'Check the environment before blaming the project: `check` reports the Godot binary, its version, project parse, main scene and bridge state; `install_bridge` / `uninstall_bridge` manage the autoload the runtime tools need.',
  actions: {
    check: {
      description:
        'Godot binary path + version, whether project.godot parses, the main scene, the renderer, and whether the runtime bridge is installed. Works without a project path (project fields are then null).',
      args: {
        godotPath: { type: 'string', description: 'Override the Godot binary to check' },
        projectPath: { type: 'string', description: 'Project to check; defaults to GODOT_PROJECT_PATH' },
      },
      async run(ctx) {
        const projectPath =
          (typeof ctx.args.projectPath === 'string' && ctx.args.projectPath) || process.env.GODOT_PROJECT_PATH || null;
        const result: Record<string, unknown> = { ok: true };
        try {
          const binary = await findGodot(ctx.args.godotPath);
          let version = '';
          try {
            const printed = await runGodot(binary, ['--version'], { timeoutMs: 20_000 });
            version = (printed.stdout || printed.stderr).trim().split(/\r?\n/)[0] ?? '';
          } catch (error: any) {
            version = `unknown (${error?.message ?? error})`;
          }
          result.godot = { ok: true, path: binary, version };
        } catch (error: any) {
          result.godot = { ok: false, error: error?.message ?? String(error) };
        }
        if (!projectPath) {
          result.project = null;
        } else {
          const file = join(projectPath, 'project.godot');
          if (!existsSync(file)) {
            result.project = { ok: false, projectPath, error: 'no project.godot in that directory' };
          } else {
            const text = readFileSync(file, 'utf8');
            result.project = {
              ok: true,
              projectPath,
              name: unquote(projectSetting(text, 'application', 'config/name') ?? ''),
              mainScene: unquote(projectSetting(text, 'application', 'run/main_scene') ?? ''),
              renderer: unquote(projectSetting(text, 'rendering', 'renderer/rendering_method') ?? ''),
              bridgeInstalled: isBridgeInstalled(projectPath),
            };
          }
        }
        return result;
      },
    },
    install_bridge: {
      description: 'Install the runtime bridge (one autoload script) into the project. Idempotent; godot_run action=start does this automatically.',
      args: {
        projectPath: { type: 'string' },
        force: { type: 'boolean', description: 'Overwrite an existing bridge copy' },
      },
      run(ctx) {
        const projectPath = (ctx.args.projectPath as string) || ctx.projectPath;
        if (!projectPath) throw new ToolError('projectPath is required');
        return { ok: true, ...installBridge(projectPath, { force: Boolean(ctx.args.force) }) };
      },
    },
    uninstall_bridge: {
      description:
        'Remove the bridge from the project: deletes the autoload line and the addons/godot_dev_bridge folder. Run before exporting, because Godot packs every res:// file into the .pck.',
      args: { projectPath: { type: 'string' } },
      run(ctx) {
        const projectPath = (ctx.args.projectPath as string) || ctx.projectPath;
        if (!projectPath) throw new ToolError('projectPath is required');
        const removed = uninstallBridge(projectPath);
        return { ok: true, projectPath, ...removed, installed: isBridgeInstalled(projectPath) };
      },
    },
  },
};
