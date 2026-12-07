/**
 * The runtime toolset: everything that talks to a live Godot process, plus the
 * project-agnostic CLI helpers (script runner, web export, API docs).
 *
 * Tool names are prefixed `godot_` so they never collide with the editor tools
 * inherited from the upstream server.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RuntimeSession } from './session.js';
import { installBridge, isBridgeInstalled, uninstallBridge } from './installer.js';
import { findGodot, runGodot } from '../godot.js';

const HERE = dirname(fileURLToPath(import.meta.url));

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function fail(message: string, extra?: unknown): ToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message, ...(extra as object ?? {}) }, null, 2) }],
    isError: true,
  };
}

function snake(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    out[key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = entry;
  }
  return out;
}

function scriptPath(name: string): string {
  const candidates = [join(HERE, '..', 'scripts', name), join(HERE, '..', '..', 'src', 'scripts', name)];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  throw new Error(`helper script ${name} not found next to the server`);
}

const OBJ = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
});

export class RuntimeTools {
  constructor(private readonly session: RuntimeSession) {}

  listTools(): ToolDef[] {
    return [
      {
        name: 'godot_install_bridge',
        description:
          'Install the runtime bridge (one autoload script) into a Godot 4 project. Idempotent. Every godot_runtime_* and live-inspection tool needs it; godot_runtime_start installs it automatically.',
        inputSchema: OBJ({ projectPath: { type: 'string' }, force: { type: 'boolean' } }, ['projectPath']),
      },
      {
        name: 'godot_uninstall_bridge',
        description:
          'Remove the runtime bridge from a project: deletes the autoload line and the addons/godot_dev_bridge folder. Use before shipping a build.',
        inputSchema: OBJ({ projectPath: { type: 'string' } }, ['projectPath']),
      },
      {
        name: 'godot_runtime_start',
        description:
          'Start a Godot project with the runtime bridge attached and keep it alive for later calls. Returns the port, pid and rendering backend. Use headless=false when you need screenshots; softwareRender="auto" retries on Mesa llvmpipe when the GPU context fails.',
        inputSchema: OBJ(
          {
            projectPath: { type: 'string' },
            scene: { type: 'string', description: 'Optional scene to run instead of the main scene' },
            headless: { type: 'boolean', description: 'Default true. Must be false for screenshots.' },
            softwareRender: { type: 'string', enum: ['auto', 'always', 'never'] },
            port: { type: 'number', description: 'Bridge port; a free one is picked when omitted' },
            timeoutSec: { type: 'number' },
            godotPath: { type: 'string' },
            env: { type: 'object', description: 'Extra environment variables for the game process' },
            extraArgs: { type: 'array', items: { type: 'string' } },
          },
          ['projectPath'],
        ),
      },
      {
        name: 'godot_runtime_status',
        description: 'Report the running session (pid, port, version, rendering backend) and whether the bridge answers.',
        inputSchema: OBJ({}),
      },
      {
        name: 'godot_runtime_stop',
        description: 'Stop the running session gracefully (bridge quit, then SIGTERM, then SIGKILL).',
        inputSchema: OBJ({}),
      },
      {
        name: 'godot_eval',
        description:
          'Run GDScript inside the live game and return the JSON value. mode="script" (default) gives full statements with `scene` (current scene) and `tree` (SceneTree) in scope, plus `bridge.node(path)`; mode="expr" evaluates a single expression.',
        inputSchema: OBJ(
          { code: { type: 'string' }, mode: { type: 'string', enum: ['script', 'expr'] } },
          ['code'],
        ),
      },
      {
        name: 'godot_call',
        description: 'Call a method on a live node by scene-relative path and return its value.',
        inputSchema: OBJ({ path: { type: 'string' }, method: { type: 'string' }, args: { type: 'array' } }, ['path', 'method']),
      },
      {
        name: 'godot_scene_tree',
        description: 'Dump the live scene tree (name, class, path, position/rect, visibility) to a depth limit.',
        inputSchema: OBJ({ path: { type: 'string' }, maxDepth: { type: 'number' }, internal: { type: 'boolean' } }),
      },
      {
        name: 'godot_node_get',
        description: 'Read properties of a live node. Without props it lists every editor-visible property name.',
        inputSchema: OBJ({ path: { type: 'string' }, props: { type: 'array', items: { type: 'string' } } }, ['path']),
      },
      {
        name: 'godot_node_set',
        description:
          'Write properties on a live node. Values are coerced to the property type (Vector2/Color/Rect2 from arrays or hex strings).',
        inputSchema: OBJ({ path: { type: 'string' }, props: { type: 'object' } }, ['path', 'props']),
      },
      {
        name: 'godot_physics_raycast',
        description:
          'Cast a ray through the live 2D physics space. Returns the first collider with position, normal, shape index and limb metadata — the fastest way to debug "why did my bullet miss".',
        inputSchema: OBJ(
          {
            from: { type: 'array', items: { type: 'number' } },
            to: { type: 'array', items: { type: 'number' } },
            mask: { type: 'number' },
            areas: { type: 'boolean' },
            bodies: { type: 'boolean' },
            hitFromInside: { type: 'boolean' },
          },
          ['from', 'to'],
        ),
      },
      {
        name: 'godot_physics_overlap',
        description: 'Query the live 2D physics space with a point or a rectangle and list every collider.',
        inputSchema: OBJ({
          mode: { type: 'string', enum: ['point', 'rect'] },
          point: { type: 'array', items: { type: 'number' } },
          position: { type: 'array', items: { type: 'number' } },
          size: { type: 'array', items: { type: 'number' } },
          mask: { type: 'number' },
          limit: { type: 'number' },
          areas: { type: 'boolean' },
          bodies: { type: 'boolean' },
        }),
      },
      {
        name: 'godot_input',
        description:
          'Inject input into the live game: key, mouse_button, mouse_move or touch. Lets you test controls without touching the device.',
        inputSchema: OBJ(
          {
            type: { type: 'string', enum: ['key', 'mouse_button', 'mouse_move', 'touch'] },
            keycode: { type: 'number' },
            physicalKeycode: { type: 'number' },
            pressed: { type: 'boolean' },
            button: { type: 'number' },
            position: { type: 'array', items: { type: 'number' } },
            relative: { type: 'array', items: { type: 'number' } },
            index: { type: 'number' },
          },
          ['type'],
        ),
      },
      {
        name: 'godot_profiler',
        description: 'Frame time, fps, node/object counts, draw calls, primitives and video memory of the live game.',
        inputSchema: OBJ({}),
      },
      {
        name: 'godot_screenshot',
        description:
          'Capture the live framebuffer to a PNG (optionally a region, optionally upscaled with nearest-neighbour). Requires a rendering run (headless=false).',
        inputSchema: OBJ({
          path: { type: 'string', description: 'Absolute output path; defaults to a file in the project user dir' },
          region: {
            type: 'object',
            properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
          },
          scale: { type: 'number' },
        }),
      },
      {
        name: 'godot_logs',
        description: 'Tail the session stdout/stderr with an optional substring filter.',
        inputSchema: OBJ({ tail: { type: 'number' }, filter: { type: 'string' } }),
      },
      {
        name: 'godot_errors',
        description:
          'Grouped SCRIPT/SHADER/ERROR lines from the live session with their source locations and repeat counts.',
        inputSchema: OBJ({ tail: { type: 'number' } }),
      },
      {
        name: 'godot_run_script',
        description:
          'Run a GDScript file headless against a project and return exit code, stdout, stderr and duration. With `--script` this is a test runner: print "@@JSON@@<json>" to get parsed results back.',
        inputSchema: OBJ(
          {
            projectPath: { type: 'string' },
            scriptPath: { type: 'string' },
            args: { type: 'array', items: { type: 'string' } },
            timeoutSec: { type: 'number' },
            godotPath: { type: 'string' },
          },
          ['projectPath', 'scriptPath'],
        ),
      },
      {
        name: 'godot_export_web',
        description:
          'Export a project to the web (single-threaded by default preset) and optionally verify the artefacts with sizes and the .pck hash.',
        inputSchema: OBJ(
          {
            projectPath: { type: 'string' },
            preset: { type: 'string' },
            outDir: { type: 'string' },
            verify: { type: 'boolean' },
            godotPath: { type: 'string' },
          },
          ['projectPath'],
        ),
      },
      {
        name: 'godot_docs',
        description:
          'Look up a Godot class, method, property, signal or constant from the engine ClassDB without leaving the session.',
        inputSchema: OBJ(
          { className: { type: 'string' }, member: { type: 'string' }, godotPath: { type: 'string' } },
          ['className'],
        ),
      },
    ];
  }

  async callTool(name: string, args: any): Promise<ToolResult | null> {
    try {
      switch (name) {
        case 'godot_install_bridge':
          return this.install(args);
        case 'godot_uninstall_bridge':
          return this.uninstall(args);
        case 'godot_runtime_start':
          return await this.start(args);
        case 'godot_runtime_status':
          return await this.status();
        case 'godot_runtime_stop':
          return await this.stop();
        case 'godot_eval':
          return await this.eval(args);
        case 'godot_call':
          return await this.bridgeCall(args);
        case 'godot_scene_tree':
          return await this.tree(args);
        case 'godot_node_get':
          return await this.nodeGet(args);
        case 'godot_node_set':
          return await this.nodeSet(args);
        case 'godot_physics_raycast':
          return await this.raycast(args);
        case 'godot_physics_overlap':
          return await this.overlap(args);
        case 'godot_input':
          return await this.input(args);
        case 'godot_profiler':
          return await this.profiler();
        case 'godot_screenshot':
          return await this.screenshot(args);
        case 'godot_logs':
          return this.logs(args);
        case 'godot_errors':
          return this.errors(args);
        case 'godot_run_script':
          return await this.runScript(args);
        case 'godot_export_web':
          return await this.exportWeb(args);
        case 'godot_docs':
          return await this.docs(args);
        default:
          return null;
      }
    } catch (error: any) {
      return fail(error?.message ?? String(error));
    }
  }

  // --------------------------------------------------------------- handlers

  private install(args: any): ToolResult {
    if (!args?.projectPath) return fail('projectPath is required');
    const result = installBridge(args.projectPath, { force: Boolean(args.force) });
    return ok({ ok: true, ...result });
  }

  private uninstall(args: any): ToolResult {
    if (!args?.projectPath) return fail('projectPath is required');
    const result = uninstallBridge(args.projectPath);
    return ok({ ok: true, projectPath: args.projectPath, ...result, installed: isBridgeInstalled(args.projectPath) });
  }

  private async start(args: any): Promise<ToolResult> {
    if (!args?.projectPath) return fail('projectPath is required');
    const info = await this.session.start({
      projectPath: args.projectPath,
      scene: args.scene,
      headless: args.headless ?? true,
      softwareRender: args.softwareRender ?? 'auto',
      port: args.port,
      timeoutSec: args.timeoutSec,
      godotPath: args.godotPath,
      env: args.env,
      extraArgs: args.extraArgs,
    });
    return ok({ ok: true, ...info });
  }

  private async status(): Promise<ToolResult> {
    if (!this.session.info) return ok({ ok: true, running: false });
    const info = this.session.info;
    let ping: unknown = null;
    try {
      ping = await this.session.request({ cmd: 'ping' }, 3000);
    } catch (error: any) {
      ping = { ok: false, error: error?.message ?? String(error) };
    }
    return ok({ ok: true, running: this.session.running, ...info, ping });
  }

  private async stop(): Promise<ToolResult> {
    const wasRunning = Boolean(this.session.info);
    await this.session.stop();
    return ok({ ok: true, stopped: wasRunning });
  }

  private async eval(args: any): Promise<ToolResult> {
    if (!args?.code) return fail('code is required');
    const mode = args.mode === 'expr' ? 'expr' : 'script';
    return this.forward({ cmd: 'eval', mode, code: String(args.code) });
  }

  private async bridgeCall(args: any): Promise<ToolResult> {
    if (!args?.path || !args?.method) return fail('path and method are required');
    return this.forward({ cmd: 'call', path: args.path, method: args.method, args: args.args ?? [] });
  }

  private async tree(args: any): Promise<ToolResult> {
    return this.forward({
      cmd: 'tree',
      path: args?.path ?? '',
      max_depth: args?.maxDepth ?? 6,
      internal: Boolean(args?.internal),
    });
  }

  private async nodeGet(args: any): Promise<ToolResult> {
    if (!args?.path) return fail('path is required');
    return this.forward({ cmd: 'node_get', path: args.path, props: args.props ?? [] });
  }

  private async nodeSet(args: any): Promise<ToolResult> {
    if (!args?.path || !args?.props) return fail('path and props are required');
    return this.forward({ cmd: 'node_set', path: args.path, props: args.props });
  }

  private async raycast(args: any): Promise<ToolResult> {
    if (!Array.isArray(args?.from) || !Array.isArray(args?.to)) return fail('from and to are required');
    return this.forward({
      cmd: 'raycast',
      from: args.from,
      to: args.to,
      mask: args.mask ?? 0xffffffff,
      areas: args.areas ?? true,
      bodies: args.bodies ?? true,
      hit_from_inside: Boolean(args.hitFromInside),
    });
  }

  private async overlap(args: any): Promise<ToolResult> {
    const payload: Record<string, unknown> = {
      cmd: 'overlap',
      mode: args?.mode ?? (args?.size ? 'rect' : 'point'),
      mask: args?.mask ?? 0xffffffff,
      limit: args?.limit ?? 32,
      areas: args?.areas ?? true,
      bodies: args?.bodies ?? true,
    };
    if (Array.isArray(args?.point)) payload.point = args.point;
    if (Array.isArray(args?.position)) payload.position = args.position;
    if (Array.isArray(args?.size)) payload.size = args.size;
    return this.forward(payload);
  }

  private async input(args: any): Promise<ToolResult> {
    if (!args?.type) return fail('type is required');
    const payload = snake({ cmd: 'input', type: args.type, keycode: args.keycode, physicalKeycode: args.physicalKeycode, pressed: args.pressed, button: args.button, position: args.position, relative: args.relative, index: args.index });
    return this.forward(payload);
  }

  private async profiler(): Promise<ToolResult> {
    return this.forward({ cmd: 'profiler' });
  }

  private async screenshot(args: any): Promise<ToolResult> {
    const path = args?.path ? resolve(String(args.path)) : '';
    const payload: Record<string, unknown> = { cmd: 'screenshot', scale: args?.scale ?? 1 };
    if (path) payload.path = path;
    if (args?.region) payload.region = args.region;
    const result = await this.forwardRaw(payload, 30_000);
    if (result.ok && typeof result.absolute === 'string' && existsSync(result.absolute)) {
      (result as any).bytes = statSync(result.absolute).size;
    }
    return result.ok ? ok(result) : fail(String(result.error ?? 'screenshot failed'), result);
  }

  private logs(args: any): ToolResult {
    const lines = this.session.logs(args?.tail ?? 100, args?.filter);
    return ok({ ok: true, count: lines.length, lines });
  }

  private errors(args: any): ToolResult {
    const grouped = this.session.errors(args?.tail ?? 300);
    const totals = grouped.reduce(
      (acc, entry) => {
        acc[entry.kind] = (acc[entry.kind] ?? 0) + entry.count;
        return acc;
      },
      {} as Record<string, number>,
    );
    return ok({ ok: true, totals, errors: grouped });
  }

  private async runScript(args: any): Promise<ToolResult> {
    if (!args?.projectPath || !args?.scriptPath) return fail('projectPath and scriptPath are required');
    const binary = await findGodot(args.godotPath);
    const cliArgs = ['--headless', '--path', args.projectPath, '--script', isAbsolute(args.scriptPath) ? args.scriptPath : resolve(String(args.scriptPath))];
    if (Array.isArray(args.args) && args.args.length) cliArgs.push('--', ...args.args.map(String));
    const result = await runGodot(binary, cliArgs, {
      timeoutMs: (args.timeoutSec ?? 120) * 1000,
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
    return ok({
      ok: result.exitCode === 0,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      result: parsed,
      stdout: result.stdout,
      stderr: result.stderr,
    });
  }

  private async exportWeb(args: any): Promise<ToolResult> {
    if (!args?.projectPath) return fail('projectPath is required');
    const binary = await findGodot(args.godotPath);
    const preset = args.preset ?? 'Web';
    const outDir = resolve(args.outDir ?? join(args.projectPath, 'build'));
    // A dev bridge left in the project ships inside the .pck: Godot packs every
    // resource under res://. Say so instead of publishing RCE by accident.
    const warnings: string[] = [];
    const projectFile = join(args.projectPath, 'project.godot');
    if (existsSync(projectFile) && readFileSync(projectFile, 'utf8').includes('godot_dev_bridge')) {
      warnings.push(
        'the runtime bridge is still installed in this project: its script is inside the exported .pck. Run godot_uninstall_bridge before shipping this build.',
      );
    }
    const target = join(outDir, 'index.html');
    const result = await runGodot(
      binary,
      ['--headless', '--path', args.projectPath, '--export-release', preset, target],
      { timeoutMs: 15 * 60 * 1000 },
    );
    const artifacts = ['index.html', 'index.js', 'index.wasm', 'index.pck'].map((file) => {
      const full = join(outDir, file);
      if (!existsSync(full)) return { file, exists: false };
      const bytes = statSync(full).size;
      const entry: Record<string, unknown> = { file, exists: true, bytes };
      if (file.endsWith('.pck')) {
        entry.sha256 = createHash('sha256').update(readFileSync(full)).digest('hex');
      }
      return entry;
    });
    const pck = artifacts.find((entry) => entry.file === 'index.pck') as { bytes?: number } | undefined;
    const complete = artifacts.every((entry) => entry.exists) && (pck?.bytes ?? 0) > 1024;
    return ok({
      ok: result.exitCode === 0 && (args.verify === false ? true : complete),
      preset,
      outDir,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      artifacts,
      warnings,
      stderr: result.stderr.slice(-4000),
    });
  }

  private async docs(args: any): Promise<ToolResult> {
    if (!args?.className) return fail('className is required');
    const binary = await findGodot(args.godotPath);
    const cliArgs = ['--headless', '--script', scriptPath('docs.gd'), '--', args.className];
    if (args.member) cliArgs.push(String(args.member));
    const result = await runGodot(binary, cliArgs, { timeoutMs: 60_000, cwd: dirname(scriptPath('docs.gd')) });
    const jsonLine = result.stdout.split(/\r?\n/).find((line) => line.startsWith('@@JSON@@'));
    if (!jsonLine) {
      return fail('class lookup failed', { exitCode: result.exitCode, stdout: result.stdout.slice(-2000), stderr: result.stderr.slice(-2000) });
    }
    return ok(JSON.parse(jsonLine.slice('@@JSON@@'.length)));
  }

  // --------------------------------------------------------------- plumbing

  private async forward(payload: Record<string, unknown>): Promise<ToolResult> {
    const result = await this.forwardRaw(payload);
    return result.ok ? ok(result) : fail(String(result.error ?? 'bridge error'), result);
  }

  private async forwardRaw(payload: Record<string, unknown>, timeoutMs = 15_000): Promise<Record<string, any>> {
    if (!this.session.info) throw new Error('no runtime session; call godot_runtime_start first');
    return (await this.session.request(payload, timeoutMs)) as Record<string, any>;
  }
}

export { isBridgeInstalled };
