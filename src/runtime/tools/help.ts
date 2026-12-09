import { ToolError, type Registry, type ToolSpec } from '../registry.js';
import { findGodot, runGodot } from '../../godot.js';
import { scriptPath } from '../util.js';

/**
 * The surface documents itself. Nothing here is written twice: `tools` and
 * `describe` render the live registry, so an action that exists is an action
 * that is documented by construction.
 */
let boundRegistry: Registry | null = null;

export function bindHelpRegistry(registry: Registry): void {
  boundRegistry = registry;
}

function registry(): Registry {
  if (!boundRegistry) throw new ToolError('help is not bound to a registry (server wiring bug)');
  return boundRegistry;
}

export const helpTool: ToolSpec = {
  name: 'godot_help',
  description:
    'The manual for this server. `tools` lists every tool and its actions, `describe` explains one action with its exact arguments and a copyable example, `api` looks up a Godot class from the engine ClassDB. Start here when you do not know which action to call.',
  actions: {
    tools: {
      description: 'List every tool with its one-line purpose and its actions.',
      run() {
        return registry().help();
      },
    },
    describe: {
      description: 'Explain one action: description, JSON arguments, required fields and an example call.',
      args: {
        tool: { type: 'string', description: 'Tool name, e.g. godot_scene' },
        action_name: { type: 'string', description: 'Action inside that tool, e.g. eval' },
      },
      required: ['tool'],
      run(ctx) {
        const tool = String(ctx.args.tool ?? '');
        if (!tool) throw new ToolError('tool is required');
        return registry().help(tool, ctx.args.action_name ? String(ctx.args.action_name) : undefined);
      },
    },
    api: {
      description:
        'Look up a Godot class, method, property, signal or constant from the engine ClassDB without leaving the session.',
      args: {
        className: { type: 'string', description: 'Class name, e.g. CharacterBody2D' },
        member: { type: 'string', description: 'Optional member name to narrow the answer' },
        godotPath: { type: 'string' },
      },
      required: ['className'],
      async run(ctx) {
        const className = String(ctx.args.className ?? '');
        if (!className) throw new ToolError('className is required');
        const binary = await findGodot(ctx.args.godotPath);
        const script = scriptPath('docs.gd');
        const cliArgs = ['--headless', '--script', script, '--', className];
        if (ctx.args.member) cliArgs.push(String(ctx.args.member));
        const result = await runGodot(binary, cliArgs, { timeoutMs: 60_000 });
        const jsonLine = result.stdout.split(/\r?\n/).find((line) => line.startsWith('@@JSON@@'));
        if (!jsonLine) {
          throw new ToolError('class lookup failed', {
            exitCode: result.exitCode,
            stdout: result.stdout.slice(-2000),
            stderr: result.stderr.slice(-2000),
          });
        }
        return JSON.parse(jsonLine.slice('@@JSON@@'.length));
      },
    },
  },
};
