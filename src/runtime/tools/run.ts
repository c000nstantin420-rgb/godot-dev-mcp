import { isAbsolute, resolve } from 'node:path';
import { ToolError, type ToolSpec } from '../registry.js';
import { findGodot, runGodot } from '../../godot.js';

/**
 * Process lifecycle. Everything that starts, stops or shells out to Godot lives
 * here, so an agent has exactly one place to look for "is it running".
 */
export const runTool: ToolSpec = {
  name: 'godot_run',
  description:
    'Start or stop the game process and inspect it. `start` boots the project with the runtime bridge attached (headless by default; pass headless=false for anything that needs a framebuffer), `status` reports pid/port/backend, `stop` shuts it down, `script` runs a GDScript file headless against the project without touching the session.',
  project: true,
  actions: {
    start: {
      description:
        'Start the project with the bridge attached and keep it alive for later calls. Returns port, pid and rendering backend. Installs the bridge when it is missing.',
      args: {
        scene: { type: 'string', description: 'Scene to run instead of the project main scene' },
        headless: { type: 'boolean', description: 'Default true. Must be false for screenshots and input against a real framebuffer.' },
        softwareRender: { type: 'string', enum: ['auto', 'always', 'never'], description: 'auto retries with Mesa llvmpipe when the GL context fails' },
        port: { type: 'number', description: 'Bridge port; a free one is picked when omitted' },
        timeoutSec: { type: 'number', description: 'How long to wait for the bridge handshake (default 60)' },
        godotPath: { type: 'string', description: 'Override the Godot binary for this call' },
        env: { type: 'object', description: 'Extra environment variables for the game process' },
        extraArgs: { type: 'array', items: { type: 'string' }, description: 'Extra CLI arguments passed to Godot' },
      },
      async run(ctx) {
        const info = await ctx.session.start({
          projectPath: ctx.projectPath as string,
          scene: ctx.args.scene,
          headless: ctx.args.headless ?? true,
          softwareRender: ctx.args.softwareRender ?? 'auto',
          port: ctx.args.port,
          timeoutSec: ctx.args.timeoutSec,
          godotPath: ctx.args.godotPath,
          env: ctx.args.env,
          extraArgs: ctx.args.extraArgs,
        });
        return { ok: true, ...info };
      },
    },
    stop: {
      description: 'Stop the running session: bridge quit, then SIGTERM, then SIGKILL.',
      needsProject: false,
      async run(ctx) {
        const wasRunning = Boolean(ctx.session.info);
        await ctx.session.stop();
        return { ok: true, stopped: wasRunning };
      },
    },
    status: {
      description: 'Is a session running, on which port/pid/backend, and does the bridge answer a ping.',
      needsProject: false,
      async run(ctx) {
        if (!ctx.session.info) return { ok: true, running: false };
        let ping: unknown;
        try {
          ping = await ctx.session.request({ cmd: 'ping' }, 3000);
        } catch (error: any) {
          ping = { ok: false, error: error?.message ?? String(error) };
        }
        return { ok: true, running: ctx.session.running, ...ctx.session.info, ping };
      },
    },
    script: {
      description:
        'Run a GDScript file headless against the project and return exit code, stdout, stderr and duration. Print "@@JSON@@<json>" to get a parsed value back — this doubles as a test runner.',
      args: {
        scriptPath: { type: 'string', description: 'Absolute path or path relative to the working directory' },
        scriptArgs: { type: 'array', items: { type: 'string' }, description: 'Arguments after `--`' },
        timeoutSec: { type: 'number', description: 'Default 120' },
        godotPath: { type: 'string' },
      },
      required: ['scriptPath'],
      async run(ctx) {
        const scriptPath = ctx.args.scriptPath;
        if (!scriptPath) throw new ToolError('scriptPath is required');
        const binary = await findGodot(ctx.args.godotPath);
        const target = isAbsolute(scriptPath) ? scriptPath : resolve(String(scriptPath));
        const cliArgs = ['--headless', '--path', ctx.projectPath as string, '--script', target];
        if (Array.isArray(ctx.args.scriptArgs) && ctx.args.scriptArgs.length) {
          cliArgs.push('--', ...ctx.args.scriptArgs.map(String));
        }
        const result = await runGodot(binary, cliArgs, {
          timeoutMs: (ctx.args.timeoutSec ?? 120) * 1000,
          env: { GODOT_DEV_BRIDGE_DISABLE: '1' },
        });
        const jsonLine = result.stdout.split(/\r?\n/).reverse().find((line) => line.startsWith('@@JSON@@'));
        let parsed: unknown = null;
        if (jsonLine) {
          try {
            parsed = JSON.parse(jsonLine.slice('@@JSON@@'.length));
          } catch {
            parsed = null;
          }
        }
        return {
          ok: result.exitCode === 0,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          result: parsed,
          stdout: result.stdout,
          stderr: result.stderr,
        };
      },
    },
  },
};
